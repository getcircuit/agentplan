import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { skillPreferenceConflicts } from './skills/index.ts'
import { applyConfigEdit } from './config-pipeline.ts'
import { generateWorkspace } from './generate-workspace.ts'
import { type ConfigOp, type McpServerEdit } from './config-edit.ts'
import { resolveState, type ResolvedState } from './resolve-state.ts'
import { isRecord } from './validation.ts'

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

type AuthResult = { ok: true } | { ok: false; status: number; message: string }

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/** The committed Svelte app bundle, built by `npm run build:ui`. Absent in a fresh checkout until built. */
const DEFAULT_UI_DIST = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'ui-dist',
)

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
    const args = value.args
    if (args === null) changes.args = null
    else if (Array.isArray(args) && args.every((a) => typeof a === 'string')) {
      changes.args = args
    } else return null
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
  const agentId = typeof body.agentId === 'string' ? body.agentId : ''
  const exposure =
    body.exposure === 'global' || body.exposure === 'scoped'
      ? body.exposure
      : null
  const srcPath = typeof body.path === 'string' ? body.path : ''
  const pattern = typeof body.pattern === 'string' ? body.pattern : ''
  const server = isRecord(body.server) ? body.server : null
  const enabled = typeof body.enabled === 'boolean' ? body.enabled : null

  switch (kind) {
    case 'skill.set':
      return key && state ? { kind: 'skill.set', key, state } : null
    case 'skill.unset':
      return key ? { kind: 'skill.unset', key } : null
    case 'skillset.set':
      return name && state ? { kind: 'skillset.set', name, state } : null
    case 'target.set':
      return agentId && state ? { kind: 'target.set', agentId, state } : null
    case 'target.unset':
      return agentId ? { kind: 'target.unset', agentId } : null
    case 'source.skill.add':
      return exposure && srcPath
        ? { kind: 'source.skill.add', exposure, path: srcPath }
        : null
    case 'source.skill.remove':
      return exposure && srcPath
        ? { kind: 'source.skill.remove', exposure, path: srcPath }
        : null
    case 'source.instruction.add':
      return pattern ? { kind: 'source.instruction.add', pattern } : null
    case 'source.instruction.remove':
      return pattern ? { kind: 'source.instruction.remove', pattern } : null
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

/** Conflict warnings for the ops that set a skill preference; empty for the rest. */
function configEditWarnings(configPath: string, op: ConfigOp): string[] {
  if (op.kind !== 'skill.set' && op.kind !== 'skillset.set') return []
  const resolved = path.resolve(configPath)
  if (!fs.existsSync(resolved)) return []
  const key = op.kind === 'skill.set' ? op.key : `skillset:${op.name}`
  return skillPreferenceConflicts({
    configText: fs.readFileSync(resolved, 'utf8'),
    key,
    state: op.state,
  })
}

/**
 * Applies one ConfigOp through the shared pipeline and returns fresh dashboard
 * state. Preference-overlap warnings come from the pre-edit config; a stale
 * runtime (regeneration failed) is surfaced too.
 */
function applyConfigOp({
  configPath,
  op,
}: {
  configPath: string
  op: ConfigOp
}): ConfigEditResponse {
  const warnings = configEditWarnings(configPath, op)
  const result = applyConfigEdit({ configPath, op })
  if (!result.ok) {
    return { ok: false, status: result.status, message: result.error }
  }
  if (!result.dryRun && result.runtimeStale) {
    warnings.push(`Runtime not regenerated: ${result.runtimeError}`)
  }
  return { ok: true, state: resolveState({ configPath }), warnings }
}

/**
 * Runs a full generate over the current config WITHOUT editing it, then returns
 * fresh dashboard state in the same shape as a config edit. This is the one-click
 * resync for when agentplan.jsonc was edited outside the dashboard: the config is
 * already what the user wants, so there is nothing to write; we only need to
 * rematerialize AGENTS.md, MCP files, bridges, and the skills lock from it. A
 * failed generate mirrors the edit path's runtime-stale shape (ok with a warning,
 * never a silent 500) so the error surfaces in the dashboard.
 */
function regenerate({ configPath }: { configPath: string }): ConfigEditResponse {
  const warnings: string[] = []
  const generated = generateWorkspace({ configPath })
  if (!generated.ok) {
    warnings.push(`Runtime not regenerated: ${generated.error}`)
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
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limitBytes) {
        reject(new Error('Request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/**
 * The single self-contained page. The token is injected so the page's fetch to
 * /state carries it; it is a hex string, so embedding it in a script literal is
 * not an injection vector.
 */
function renderHtml(token: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Agentplan</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 14px/1.5 system-ui, sans-serif; margin: 0; padding: 2rem; max-width: 60rem; margin-inline: auto; }
  body.busy { cursor: progress; }
  h1 { font-size: 1.4rem; margin: 0; }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 1rem; }
  button { font: inherit; font-weight: 600; padding: .35rem .9rem; border-radius: 7px; border: 1px solid color-mix(in srgb, currentColor 25%, transparent); background: color-mix(in srgb, currentColor 8%, transparent); color: inherit; cursor: pointer; }
  button:hover { background: color-mix(in srgb, currentColor 14%, transparent); }
  .sub { opacity: .6; margin: .25rem 0 1rem; }
  .status { display: inline-block; padding: .15rem .55rem; border-radius: 999px; font-weight: 600; font-size: .8rem; }
  .status.synced { background: color-mix(in srgb, green 18%, transparent); color: green; }
  .status.out { background: color-mix(in srgb, orange 22%, transparent); color: #b35; }
  .warn { background: color-mix(in srgb, orange 14%, transparent); border: 1px solid color-mix(in srgb, orange 35%, transparent); border-radius: 6px; padding: .5rem .75rem; margin: 0 0 1rem; font-size: .85rem; white-space: pre-wrap; }
  .group { margin-top: 1.5rem; }
  .group > h2 { font-size: .8rem; text-transform: uppercase; letter-spacing: .05em; opacity: .55; margin: 0 0 .5rem; }
  .skill { display: grid; grid-template-columns: auto 1fr auto; gap: .5rem 1rem; align-items: baseline; padding: .5rem .5rem; margin: 0 -.5rem; border-top: 1px solid color-mix(in srgb, currentColor 12%, transparent); border-radius: 6px; cursor: pointer; }
  .skill:hover { background: color-mix(in srgb, currentColor 6%, transparent); }
  .skill .name { font-weight: 600; }
  .skill .desc { opacity: .65; font-size: .85rem; }
  .pill { font-size: .7rem; padding: .05rem .4rem; border-radius: 4px; opacity: .7; border: 1px solid color-mix(in srgb, currentColor 25%, transparent); }
  .on { color: green; } .off { opacity: .4; }
  .empty { opacity: .6; padding: 2rem 0; }
</style>
</head>
<body>
<div class="head"><h1>Agentplan</h1></div>
<p class="sub" id="sub">Loading…</p>
<div class="warn" id="warn" hidden></div>
<div id="root"></div>
<script>
const TOKEN = ${JSON.stringify(token)}
const qs = '?token=' + encodeURIComponent(TOKEN)
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))
let busy = false

function showWarnings(warnings) {
  const banner = document.getElementById('warn')
  if (!warnings || warnings.length === 0) { banner.hidden = true; return }
  banner.hidden = false
  banner.textContent = warnings.join('\\n')
}

async function load() {
  const res = await fetch('/state' + qs)
  render(await res.json())
}

async function applyOp(op) {
  if (busy) return
  busy = true
  document.body.classList.add('busy')
  try {
    const res = await fetch('/config-edit' + qs, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(op),
    })
    const data = await res.json()
    if (!res.ok) { showWarnings(['Error: ' + (data.error || res.status)]); return }
    showWarnings(data.warnings)
    render(data.state)
  } catch (err) {
    showWarnings(['Request failed: ' + err])
  } finally {
    busy = false
    document.body.classList.remove('busy')
  }
}

function row(op, on, name, desc, pill) {
  return '<div class="skill" data-op="' + esc(JSON.stringify(op)) + '">' +
    '<span class="' + (on ? 'on' : 'off') + '">' + (on ? '●' : '○') + '</span>' +
    '<span><span class="name">' + esc(name) + '</span>' +
      (desc ? '<div class="desc">' + esc(desc) + '</div>' : '') + '</span>' +
    '<span class="pill">' + esc(pill || '') + '</span>' +
  '</div>'
}

function group(title, count, rowsHtml) {
  return '<div class="group"><h2>' + esc(title) + ' (' + count + ')</h2>' + rowsHtml + '</div>'
}

function flip(state) { return state === 'enabled' ? 'disabled' : 'enabled' }

function render(state) {
  const sub = document.getElementById('sub')
  const root = document.getElementById('root')
  const plan = state.plan.skills
  if (!plan) {
    sub.textContent = state.config.path
    root.innerHTML = '<p class="empty">No skills generated yet. Run <code>agentplan generate</code>, then refresh.</p>'
    return
  }
  const synced = plan.status === 'synced'
  sub.innerHTML = esc(state.config.path) + ' &middot; <span class="status ' + (synced ? 'synced' : 'out') + '">' +
    (synced ? 'in sync' : 'out of sync') + '</span> &middot; ' + plan.enabled + ' on / ' + plan.total + ' total'

  const sections = []

  // A target is "on" when explicitly enabled, or detected-and-not-disabled.
  const targetOn = (t) => t.state === 'enabled' || (t.state === 'inherit' && t.active)
  const targets = state.config.targets || []
  if (targets.length) {
    const rows = targets.map((t) =>
      row({ kind: 'target.set', agentId: t.agentId, state: targetOn(t) ? 'disabled' : 'enabled' },
        targetOn(t), t.agentId, '', t.state === 'inherit' ? (t.active ? 'detected' : 'off') : t.state)
    ).join('')
    sections.push(group('Harnesses', targets.length, rows))
  }

  const skillsets = state.config.skillsets || []
  if (skillsets.length) {
    const rows = skillsets.map((ss) =>
      row({ kind: 'skillset.set', name: ss.name, state: flip(ss.state) },
        ss.state === 'enabled', ss.name, '', ss.state)
    ).join('')
    sections.push(group('Skillsets', skillsets.length, rows))
  }

  const groups = new Map()
  for (const skill of state.config.skills) {
    const ns = (typeof skill.source === 'string' ? skill.source.split(':')[0] : '') || 'other'
    if (!groups.has(ns)) groups.set(ns, [])
    groups.get(ns).push(skill)
  }
  for (const [ns, skills] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const rows = skills.map((skill) => {
      const why = skill.reason ? 'via ' + skill.reason.pattern : 'default'
      const desc = (skill.description ? skill.description + ' ' : '') + '· ' + why
      return row({ kind: 'skill.set', key: skill.source, state: skill.enabled ? 'disabled' : 'enabled' },
        skill.enabled, skill.name, desc, skill.materialization)
    }).join('')
    sections.push(group(ns, skills.length, rows))
  }

  root.innerHTML = sections.join('') || '<p class="empty">No skills resolved.</p>'
}

document.getElementById('root').addEventListener('click', (event) => {
  const el = event.target.closest('[data-op]')
  if (!el) return
  applyOp(JSON.parse(el.dataset.op))
})

load().catch((err) => { document.getElementById('sub').textContent = 'Failed to load: ' + err })
</script>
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

  try {
    respondState(res, applyConfigOp({ configPath, op }))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    respondState(res, { ok: false, status: 500, message })
  }
}

/** Runs a full regenerate over the current config and responds with fresh state. */
function handleRegenerate(res: http.ServerResponse, configPath: string): void {
  try {
    respondState(res, regenerate({ configPath }))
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
  const relative = path.relative(root, resolved)
  return relative.startsWith('..') ? resolved : relative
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
    child.stdout.on('data', (chunk) => {
      out += chunk
    })
    child.on('error', () => resolve(null))
    child.on('close', (code) => {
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
  uiDist = DEFAULT_UI_DIST,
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
        const message = error instanceof Error ? error.message : 'Failed to resolve config'
        res.writeHead(500, { 'content-type': 'text/plain' })
        res.end(message)
      }
      return
    }

    if (req.method === 'POST' && url.pathname === '/config-edit') {
      handleConfigEdit(req, res, configPath)
      return
    }

    if (req.method === 'POST' && url.pathname === '/regenerate') {
      handleRegenerate(res, configPath)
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
  const platform = process.platform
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
  startUi,
  workspacePath,
  type RequestLike,
}
