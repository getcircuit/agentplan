import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { spawn } from 'node:child_process'

import { isPathInside, packageRoot } from './paths.ts'
import { applyConfigEdit, configEditLockRefusal } from './config-pipeline.ts'
import { generateWorkspace } from './generate-workspace.ts'
import type { ConfigOp, McpServerEdit } from './config-edit.ts'
import { resolveState } from './resolve-state.ts'
import type { ResolvedState } from './resolve-state.ts'
import { isRecord } from './validation.ts'
import { isHarnessId } from './agents/index.ts'
import type { DiagnosticCode } from './diagnostics.ts'

/**
 * The browser-facing UI for Agentplan. It is a second frontend over the same
 * engine the CLI drives: GET /state returns the authority-tiered resolveState
 * projection, POST /config-edit mutates agentplan.jsonc through the shared
 * config pipeline (applyConfigEdit), and POST /regenerate runs a full generate
 * over the current config without editing it (to resync after an out-of-band
 * config edit). Because the server reads config and triggers generation, it is
 * bound to loopback only and gated by a per-launch token; see authorizeRequest.
 */

type RequestLike = {
  method?: string
  url?: string
  headers: http.IncomingHttpHeaders
}

/**
 * The serialization tail for every mutating request. Each surface that
 * regenerates is a read-modify-write against agentplan.lock.json: read the
 * config, regenerate artifacts, rewrite the lock. The per-file atomic write
 * keeps any single file from tearing, but it does NOT protect the read-modify-
 * write WINDOW: a double-clicked toggle, or two browser tabs sharing the launch
 * token, can interleave two cycles so the second reads stale state and the
 * lock ends up describing neither edit. Chaining all mutations through this one
 * promise makes them run strictly one after another, so the second always reads
 * the first's committed result. Read-only routes (/state, /pick) never touch the
 * lock and so never join this queue. Module-level on purpose: a process serves a
 * single workspace, so one tail covers every mutation against its lock.
 */
let mutationQueue: Promise<void> = Promise.resolve()

/**
 * Appends `work` to the mutation queue and resolves with its result once every
 * earlier mutation has settled. The tail advances regardless of whether `work`
 * resolves or rejects (a thrown handler must not wedge the queue), while the
 * returned promise still carries `work`'s own outcome to its caller.
 */
function serializeMutation<T>(work: () => Promise<T>): Promise<T> {
  const result = mutationQueue.then(work)

  mutationQueue = result.then(
    () => undefined,
    () => undefined,
  )

  return result
}

type AuthResult = { ok: true } | { ok: false; status: number; message: string }

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/**
 * The Svelte app bundle at `dist/ui`, produced by `yarn build:ui` (chained by
 * `yarn build`). Absent in a fresh checkout until built. Resolved lazily (only
 * when a server is started without an explicit `uiDist`) so importing this
 * module never touches the filesystem — tests that mock `node:fs` and pass
 * their own `uiDist` must not trip the package-root walk at load time.
 */
function defaultUiDist(): string {
  return path.join(packageRoot(), 'dist', 'ui')
}

/** The data API and the app shell are token-gated; static assets are loopback-only (they carry no secrets). */
const API_PATHS = new Set([
  '/',
  '/state',
  '/config-edit',
  '/regenerate',
  '/pick',
])

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

function contentTypeFor(filePath: string): string {
  return CONTENT_TYPES[path.extname(filePath)] ?? 'application/octet-stream'
}

/**
 * Serves a built asset from the app bundle, refusing any path that escapes the
 * bundle directory. Returns false when there is no such file so the caller can
 * fall through to a 404.
 */
function serveAsset(
  res: http.ServerResponse,
  uiDist: string,
  pathname: string,
): boolean {
  const root = path.resolve(uiDist)
  const resolved = path.resolve(root, `.${pathname}`)

  if (
    (resolved !== root && !resolved.startsWith(root + path.sep)) ||
    !fs.existsSync(resolved) ||
    !fs.statSync(resolved).isFile()
  ) {
    return false
  }

  res.writeHead(200, { 'content-type': contentTypeFor(resolved) })
  res.end(fs.readFileSync(resolved))

  return true
}

/** Serves the app shell: the built index.html when present, else the inline fallback page. */
function serveAppShell(
  res: http.ServerResponse,
  uiDist: string,
  token: string,
): void {
  const indexPath = path.join(uiDist, 'index.html')

  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(
    fs.existsSync(indexPath) ? fs.readFileSync(indexPath) : renderHtml(token),
  )
}

/** Constant-time string compare that never throws on length mismatch. */
function safeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left)
  const rightBytes = Buffer.from(right)

  if (leftBytes.length !== rightBytes.length) return false
  return timingSafeEqual(leftBytes, rightBytes)
}

/** The hostname portion of a Host header, with any port and IPv6 brackets normalized. */
function hostname(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null
  // IPv6 literal: [::1]:port -> strip the port after the closing bracket.
  if (hostHeader.startsWith('[')) {
    const end = hostHeader.indexOf(']')

    return end === -1 ? hostHeader : hostHeader.slice(0, end + 1)
  }

  return hostHeader.split(':')[0]
}

/** True when an Origin header names a loopback host. Malformed origins are not loopback. */
function originIsLoopback(origin: string | undefined): boolean {
  if (!origin) return false
  try {
    return LOOPBACK_HOSTS.has(new URL(origin).hostname)
  } catch {
    return false
  }
}

/**
 * Gate for every request. Two independent checks, both required:
 *
 * 1. Host must resolve to loopback. A Host header like `evil.com` means a
 *    remote page used DNS rebinding to point a name it controls at 127.0.0.1;
 *    rejecting non-loopback hostnames closes that hole even though the socket
 *    is already loopback-bound.
 * 2. The per-launch token must match. The browser is opened with it in the
 *    query string; no other page in the browser knows it, so cross-site reads
 *    are refused even when CORS would have allowed the request to be sent.
 */
function authorizeRequest(
  req: RequestLike,
  ctx: { token: string },
): AuthResult {
  const host = hostname(req.headers.host)

  if (!host || !LOOPBACK_HOSTS.has(host)) {
    return { ok: false, status: 403, message: 'Forbidden: non-loopback host' }
  }

  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const token = url.searchParams.get('token')

  if (!token || !safeEqual(token, ctx.token)) {
    return {
      ok: false,
      status: 403,
      message: 'Forbidden: bad or missing token',
    }
  }

  // Mutations get a second gate: the request must originate from the loopback
  // page itself. The token already blocks cross-site writes (no other page
  // knows it), but a present, non-loopback Origin is an unambiguous signal of a
  // cross-site attempt, so reject it outright. Browsers always attach Origin to
  // a POST, so its absence on a mutation is itself suspicious.
  const method = (req.method ?? 'GET').toUpperCase()

  if (method !== 'GET' && method !== 'HEAD') {
    if (!originIsLoopback(req.headers.origin)) {
      return { ok: false, status: 403, message: 'Forbidden: bad origin' }
    }
  }

  return { ok: true }
}

type ConfigEditResponse =
  | { ok: true; state: ResolvedState; warnings: string[] }
  | { ok: false; status: number; message: string }

/** Narrows an untrusted JSON body into a ConfigOp, or null when it is not a valid op. */
/** A record whose values are all strings or null, or null when it is neither. */
function parseSecretBag(value: unknown): Record<string, string | null> | null {
  if (!isRecord(value)) return null
  const out: Record<string, string | null> = {}

  for (const [key, entry] of Object.entries(value)) {
    if (entry !== null && typeof entry !== 'string') return null
    out[key] = entry
  }

  return out
}

/** Narrows an untrusted body into an MCP field patch, keeping only known fields. */
function parseMcpEdit(value: unknown): McpServerEdit | null {
  if (!isRecord(value)) return null
  const changes: McpServerEdit = {}

  for (const field of ['command', 'cwd', 'url'] as const) {
    if (field in value) {
      const entry = value[field]

      if (entry !== null && typeof entry !== 'string') return null
      changes[field] = entry
    }
  }

  if ('args' in value) {
    const { args } = value

    if (args === null) {
      changes.args = null
    } else if (
      Array.isArray(args) &&
      args.every((a) => typeof a === 'string')
    ) {
      changes.args = args
    } else {
      return null
    }
  }

  for (const bag of ['env', 'headers'] as const) {
    if (bag in value) {
      const parsed = parseSecretBag(value[bag])

      if (!parsed) return null
      changes[bag] = parsed
    }
  }

  return changes
}

function parseConfigOp(body: unknown): ConfigOp | null {
  if (!isRecord(body)) return null
  const { kind } = body
  const state =
    body.state === 'enabled' || body.state === 'disabled' ? body.state : null

  const key = typeof body.key === 'string' ? body.key : ''
  const name = typeof body.name === 'string' ? body.name : ''
  const harnessId = typeof body.harnessId === 'string' ? body.harnessId : ''
  const exposure =
    body.exposure === 'global' || body.exposure === 'scoped'
      ? body.exposure
      : null

  const srcPath = typeof body.path === 'string' ? body.path : ''
  const pattern = typeof body.pattern === 'string' ? body.pattern : ''
  const bridges =
    body.harnesses === undefined
      ? undefined
      : Array.isArray(body.harnesses) && body.harnesses.every(isHarnessId)
        ? body.harnesses
        : null
  const server = isRecord(body.server) ? body.server : null
  const enabled = typeof body.enabled === 'boolean' ? body.enabled : null

  switch (kind) {
    case 'skill.set':
      return key && state ? { kind: 'skill.set', key, state } : null
    case 'skill.unset':
      return key ? { kind: 'skill.unset', key } : null
    case 'skillset.set':
      return name && state ? { kind: 'skillset.set', name, state } : null
    case 'harness.set':
      return harnessId && state
        ? { kind: 'harness.set', harnessId, state }
        : null
    case 'harness.unset':
      return harnessId ? { kind: 'harness.unset', harnessId } : null
    case 'source.skill.add':
      return exposure && srcPath
        ? { kind: 'source.skill.add', exposure, path: srcPath }
        : null
    case 'source.skill.remove':
      return exposure && srcPath
        ? { kind: 'source.skill.remove', exposure, path: srcPath }
        : null
    case 'source.instruction.add':
      return pattern && bridges !== null
        ? {
            kind: 'source.instruction.add',
            pattern,
            ...(bridges ? { harnesses: bridges } : {}),
          }
        : null
    case 'source.instruction.remove':
      return pattern && bridges !== null
        ? {
            kind: 'source.instruction.remove',
            pattern,
            ...(bridges ? { harnesses: bridges } : {}),
          }
        : null
    case 'mcp.set':
      return name && server ? { kind: 'mcp.set', name, server } : null
    case 'mcp.edit': {
      const changes = parseMcpEdit(body.changes)

      return name && changes ? { kind: 'mcp.edit', name, changes } : null
    }

    case 'mcp.remove':
      return name ? { kind: 'mcp.remove', name } : null
    case 'mcp.enable':
      return name && enabled !== null
        ? { kind: 'mcp.enable', name, enabled }
        : null
    case 'config.reset':
      return { kind: 'config.reset' }
    default:
      return null
  }
}

/**
 * Applies one ConfigOp through the shared pipeline and returns fresh dashboard
 * state. The pipeline computes the preference-overlap warnings from the pre-edit
 * config and returns them; a stale runtime (regeneration failed) is appended.
 */
function applyConfigOp({
  configPath,
  op,
}: {
  configPath: string
  op: ConfigOp
}): ConfigEditResponse {
  const result = applyConfigEdit({ configPath, op })

  if (!result.ok) {
    return { ok: false, status: result.status, message: result.error }
  }

  // This path never dry-runs, so the result carries the pre-edit conflict
  // warnings; the runtime-stale notice is the dashboard's own wording.
  const warnings = result.dryRun ? [] : [...result.warnings]

  if (!result.dryRun && result.runtimeStale) {
    warnings.push(`Runtime not regenerated: ${result.runtimeError}`)
  }

  return { ok: true, state: resolveState({ configPath }), warnings }
}

/**
 * Notices that explain what a config in the home folder writes, such as Cursor
 * getting no instructions there. The CLI prints them; the dashboard shows them
 * after a regenerate.
 */
const homeNoticeCodes = new Set<DiagnosticCode>([
  'home-instructions-linked',
  'home-instructions-link-mismatch',
  'home-instructions-none',
])

/**
 * Runs a full generate over the current config WITHOUT editing it, then returns
 * fresh dashboard state in the same shape as a config edit. This is the one-click
 * resync for when agentplan.jsonc was edited outside the dashboard: the config is
 * already what the user wants, so there is nothing to write; we only need to
 * rematerialize AGENTS.md, MCP files, bridges, and the lock's skill records from it. A
 * failed generate mirrors the edit path's runtime-stale shape (ok with a warning,
 * never a silent 500) so the error surfaces in the dashboard.
 */
function regenerate({
  configPath,
}: {
  configPath: string
}): ConfigEditResponse {
  const lockRefusal = configEditLockRefusal(configPath)
  if (lockRefusal) return { ok: false, status: 409, message: lockRefusal }

  const warnings: string[] = []
  const generated = generateWorkspace({ configPath })

  if (!generated.ok) {
    warnings.push(`Runtime not regenerated: ${generated.error}`)
  } else {
    // Non-error custom-agent diagnostics (a capability skip drops an agent for
    // one harness without aborting). The CLI prints these; surfacing them here
    // keeps the dashboard at parity instead of silently dropping the agent.
    warnings.push(
      ...generated.notices,
      ...generated.report.diagnostics
        .filter((diagnostic) => homeNoticeCodes.has(diagnostic.code))
        .map((diagnostic) => diagnostic.summary),
      ...generated.report.blockedUpdates,
    )
  }

  return { ok: true, state: resolveState({ configPath }), warnings }
}

/** Reads a request body to a string, capping it so a stray client cannot exhaust memory. */
function readBody(
  req: http.IncomingMessage,
  limitBytes = 64 * 1024,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    // Single-settle guard: destroying the request after the too-large reject can
    // still emit 'error'/'end', so every settle path is gated to fire once.
    let settled = false

    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limitBytes) {
        if (settled) return
        settled = true
        reject(new Error('Request body too large'))
        req.destroy()

        return
      }

      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', (error) => {
      if (settled) return
      settled = true
      reject(error)
    })
  })
}

/**
 * Fallback page served when dist/ui/index.html is absent (unbuilt checkout).
 * This is a non-interactive static stub only. The real dashboard is built by
 * `yarn build:ui` (chained into `yarn build`); the bundle is an output, not a
 * committed artifact.
 */
function renderHtml(_token: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Agentplan</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 14px/1.5 system-ui, sans-serif; margin: 0; padding: 2rem; max-width: 40rem; margin-inline: auto; }
</style>
</head>
<body>
<h1>Agentplan</h1>
<p>The dashboard has not been built yet.</p>
<p>Run <code>yarn build:ui</code> (or <code>yarn build</code> for the full pipeline), then reopen this page.</p>
</body>
</html>`
}

/** Writes a ConfigEditResponse as JSON: { state, warnings } on success, { error } otherwise. */
function respondState(
  res: http.ServerResponse,
  response: ConfigEditResponse,
): void {
  if (!response.ok) {
    res.writeHead(response.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: response.message }))

    return
  }

  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(
    JSON.stringify({ state: response.state, warnings: response.warnings }),
  )
}

/** Reads, validates, applies, and responds to a POST /config-edit request. */
async function handleConfigEdit(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  configPath: string,
): Promise<void> {
  let op: ConfigOp | null = null

  try {
    op = parseConfigOp(JSON.parse(await readBody(req)))
  } catch {
    return respondState(res, {
      ok: false,
      status: 400,
      message: 'Body must be JSON.',
    })
  }

  if (!op) {
    return respondState(res, {
      ok: false,
      status: 400,
      message: 'Invalid config op.',
    })
  }

  const validOp = op

  // The body is already read; only the lock-touching apply is serialized, so a
  // slow client cannot stall the queue while its bytes arrive.
  try {
    respondState(
      res,
      await serializeMutation(() =>
        Promise.resolve(applyConfigOp({ configPath, op: validOp })),
      ),
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)

    respondState(res, { ok: false, status: 500, message })
  }
}

/** Runs a full regenerate over the current config and responds with fresh state. */
async function handleRegenerate(
  res: http.ServerResponse,
  configPath: string,
): Promise<void> {
  try {
    respondState(
      res,
      await serializeMutation(() =>
        Promise.resolve(regenerate({ configPath })),
      ),
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)

    respondState(res, { ok: false, status: 500, message })
  }
}

type PickKind = 'folder' | 'file'

/**
 * The path to record for a directory or file the OS picker returned. Inside the
 * workspace it is the clean workspace-relative path (`docs/AGENTS.md`); outside,
 * it is the absolute path, which reads far better than a chain of `../../..`. The
 * engine resolves both forms (path.resolve against the root), so either is valid.
 */
function workspacePath(root: string, absolutePath: string): string {
  const resolved = path.resolve(absolutePath)
  return isPathInside(root, resolved) ? path.relative(root, resolved) : resolved
}

/**
 * Opens the OS native folder/file dialog and returns the chosen path relative to
 * the workspace, or null when the user cancels or the platform has no picker. A
 * browser folder input deliberately withholds absolute paths, so we ask the OS
 * directly; the server is loopback-only and runs on the user's own machine, so
 * the dialog appears on their screen. macOS only (osascript) for now; elsewhere
 * the manual path field is the fallback. The prompt opens at the home folder so
 * sources outside the workspace are reachable.
 */
function nativePick(root: string, kind: PickKind): Promise<string | null> {
  if (process.platform !== 'darwin') return Promise.resolve(null)
  const verb = kind === 'file' ? 'choose file' : 'choose folder'
  const script = `POSIX path of (${verb} with prompt "Select a ${kind}" default location (path to home folder))`

  return new Promise((resolve) => {
    const child = spawn('osascript', ['-e', script])
    let out = ''
    // Single-settle guard: a child can emit both 'error' and 'close', so gate
    // the resolve to fire exactly once.
    let settled = false

    child.stdout.on('data', (chunk) => {
      out += chunk
    })
    child.on('error', () => {
      if (settled) return
      settled = true
      resolve(null)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true

      const picked = out.trim()

      // A non-zero exit is the user cancelling the dialog.
      resolve(code === 0 && picked ? workspacePath(root, picked) : null)
    })
  })
}

/** Responds to GET /pick?kind=folder|file with the chosen workspace-relative path (or null). */
async function handlePick(
  res: http.ServerResponse,
  configPath: string,
  kind: PickKind,
): Promise<void> {
  const root = path.dirname(path.resolve(configPath))
  const picked = await nativePick(root, kind)

  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ path: picked }))
}

/** Builds the HTTP server. Pure construction: no listening, no side effects, so tests can drive it. */
function createUiServer({
  configPath,
  token,
  uiDist = defaultUiDist(),
}: {
  configPath: string
  token: string
  uiDist?: string
}): http.Server {
  return http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')

    // The data API and app shell require the token (and a loopback Origin for
    // writes). Static assets are loopback-only: they hold no secrets, and their
    // URLs in index.html carry no token.
    if (API_PATHS.has(url.pathname)) {
      const auth = authorizeRequest(req, { token })

      if (!auth.ok) {
        res.writeHead(auth.status, { 'content-type': 'text/plain' })
        res.end(auth.message)

        return
      }
    } else {
      const host = hostname(req.headers.host)

      if (!host || !LOOPBACK_HOSTS.has(host)) {
        res.writeHead(403, { 'content-type': 'text/plain' })
        res.end('Forbidden: non-loopback host')

        return
      }
    }

    if (req.method === 'GET' && url.pathname === '/state') {
      // An invalid agentplan.jsonc makes resolveState throw. Build the body
      // before writing the status line and catch the error into a 500, so a bad
      // config surfaces in the UI as a readable message instead of crashing the
      // server process (which would take the whole dashboard down on load).
      try {
        const body = JSON.stringify(resolveState({ configPath }))

        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(body)
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Failed to resolve config'

        res.writeHead(500, { 'content-type': 'text/plain' })
        res.end(message)
      }

      return
    }

    if (req.method === 'POST' && url.pathname === '/config-edit') {
      void handleConfigEdit(req, res, configPath)

      return
    }

    if (req.method === 'POST' && url.pathname === '/regenerate') {
      void handleRegenerate(res, configPath)

      return
    }

    if (req.method === 'GET' && url.pathname === '/pick') {
      const kind = url.searchParams.get('kind') === 'file' ? 'file' : 'folder'

      void handlePick(res, configPath, kind)

      return
    }

    if (req.method === 'GET' && url.pathname === '/') {
      serveAppShell(res, uiDist, token)

      return
    }

    if (req.method === 'GET' && serveAsset(res, uiDist, url.pathname)) {
      return
    }

    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('Not found')
  })
}

/** Best-effort: open the default browser at url. The URL is printed regardless, so failure is non-fatal. */
function openBrowser(url: string): void {
  const { platform } = process
  const command =
    platform === 'darwin' ? 'open' : platform === 'win32' ? 'cmd' : 'xdg-open'

  const args = platform === 'win32' ? ['/c', 'start', '', url] : [url]

  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true })

    child.on('error', () => {})
    child.unref()
  } catch {
    // The printed URL is the fallback.
  }
}

/**
 * Starts the dashboard: random token, loopback bind on an ephemeral port, open
 * the browser, and shut down after an idle window so a forgotten tab does not
 * leave a config-editing server running forever (ponytail: fixed idle timeout,
 * not activity-weighted; raise idleMs if that proves too eager).
 *
 * The server reads the dashboard files from disk on each request, so a
 * `yarn dev:ui` rebuild of `dist/ui` is picked up on the next page refresh with
 * no restart.
 */
function startUi({
  configPath,
  open = true,
  idleMs = 30 * 60 * 1000,
}: {
  configPath: string
  open?: boolean
  idleMs?: number
}): http.Server {
  const token = randomBytes(24).toString('hex')
  const server = createUiServer({ configPath, token })

  let idleTimer: NodeJS.Timeout | null = null
  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => server.close(), idleMs)
    idleTimer.unref()
  }

  server.on('request', resetIdle)

  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    const port = address && typeof address === 'object' ? address.port : 0
    const url = `http://127.0.0.1:${port}/?token=${token}`

    console.log(`Agentplan UI running at ${url}`)
    console.log('Press Ctrl+C to stop.')
    resetIdle()
    if (open) openBrowser(url)
  })

  return server
}

export {
  authorizeRequest,
  createUiServer,
  renderHtml,
  serializeMutation,
  startUi,
  workspacePath,
  type RequestLike,
}
