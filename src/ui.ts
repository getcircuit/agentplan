import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { spawn } from 'node:child_process'

import { list, type ListResult } from './list.ts'
import {
  listSkills,
  type ListSkillsResult,
  skillPreferenceConflicts,
} from './skills/index.ts'
import { parseSkillFile } from './skills/skill-helpers.ts'
import { applyConfigEdit } from './config-pipeline.ts'
import { type ConfigOp } from './config-edit.ts'
import { parse } from './vendor/jsonc-parser.mjs'
import { isRecord } from './validation.ts'

/**
 * The browser-facing UI for Agentplan. It is a second frontend over the same
 * engine the CLI drives: GET /state renders the live projections, and POST
 * /config-edit mutates agentplan.jsonc through the shared config pipeline
 * (applyConfigEdit). Because the server reads config and triggers generation,
 * it is bound to loopback only and gated by a per-launch token; see
 * authorizeRequest.
 */

type UiSkill = ListSkillsResult['skills'][number] & {
  description: string | null
  skillsets: string[]
}

type UiSkillsState = Omit<ListSkillsResult, 'skills'> & { skills: UiSkill[] }

/** One agent gate the dashboard can toggle (a harness bridge or AGENTS.md-native agent). */
type UiTarget = { agentId: string; enabled: boolean }

/** One skillset bundle. `state` is the explicit preference, or `inherit` when unset. */
type UiSkillset = { name: string; state: 'disabled' | 'enabled' | 'inherit' }

/** Everything the dashboard renders, derived from existing projections plus the config. */
type UiState = {
  configPath: string
  instruction: ListResult | null
  skills: UiSkillsState | null
  targets: UiTarget[]
  skillsets: UiSkillset[]
}

type RequestLike = {
  method?: string
  url?: string
  headers: http.IncomingHttpHeaders
}

type AuthResult = { ok: true } | { ok: false; status: number; message: string }

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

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

/** Reads a skill's authored description and skillsets from its source SKILL.md, tolerating absence. */
function enrichSkill(
  repoRoot: string,
  skill: ListSkillsResult['skills'][number],
): UiSkill {
  const base: UiSkill = { ...skill, description: null, skillsets: [] }
  if (typeof skill.sourcePath !== 'string') return base
  const skillFile = path.join(repoRoot, skill.sourcePath, 'SKILL.md')
  try {
    const parsed = parseSkillFile(fs.readFileSync(skillFile, 'utf8'))
    return {
      ...base,
      description: parsed.description,
      skillsets: parsed.skillsets,
    }
  } catch {
    return base
  }
}

/** Reads skills, tolerating a missing or unreadable lock the way the CLI's text overview does. */
function readSkillsState(configPath: string): UiSkillsState | null {
  let result: ListSkillsResult | null = null
  try {
    result = listSkills({ configPath })
  } catch {
    return null
  }
  if (!result) return null

  const repoRoot = path.dirname(path.resolve(configPath))
  return {
    ...result,
    skills: result.skills.map((skill) => enrichSkill(repoRoot, skill)),
  }
}

/** Reads the raw skills preference map from the config, tolerating a missing file. */
function readSkillPreferences(configPath: string): Record<string, unknown> {
  const resolved = path.resolve(configPath)
  if (!fs.existsSync(resolved)) return {}
  const config = parse(fs.readFileSync(resolved, 'utf8'))
  if (!isRecord(config) || !isRecord(config.skills)) return {}
  return config.skills
}

/** Every agent gate from the instruction projection: bridges and AGENTS.md-native agents. */
function buildTargets(instruction: ListResult | null): UiTarget[] {
  if (!instruction) return []
  const bridges = Object.entries(instruction.harnesses).map(
    ([agentId, harness]) => ({ agentId, enabled: harness.active }),
  )
  const universal = instruction.universalAgents.map((agent) => ({
    agentId: agent.id,
    enabled: agent.detected,
  }))
  return [...bridges, ...universal]
}

/** Skillset bundles discovered from skill frontmatter, with their explicit preference or inherit. */
function buildSkillsets(
  skills: UiSkill[],
  preferences: Record<string, unknown>,
): UiSkillset[] {
  const names = new Set<string>()
  for (const skill of skills)
    for (const name of skill.skillsets) names.add(name)
  for (const key of Object.keys(preferences)) {
    if (key.startsWith('skillset:')) names.add(key.slice('skillset:'.length))
  }
  return [...names].sort().map((name) => {
    const value = preferences[`skillset:${name}`]
    return {
      name,
      state: value === 'enabled' || value === 'disabled' ? value : 'inherit',
    }
  })
}

/** Composes the dashboard state from the same projections `agentplan list` uses, plus the config. */
function buildUiState({ configPath }: { configPath: string }): UiState {
  const instruction = list({ configPath }) ?? null
  const skills = readSkillsState(configPath)
  const preferences = readSkillPreferences(configPath)
  return {
    configPath: path.resolve(configPath),
    instruction,
    skills,
    targets: buildTargets(instruction),
    skillsets: buildSkillsets(skills?.skills ?? [], preferences),
  }
}

type ConfigEditResponse =
  | { ok: true; state: UiState; warnings: string[] }
  | { ok: false; status: number; message: string }

/** Narrows an untrusted JSON body into a ConfigOp, or null when it is not a valid op. */
function parseConfigOp(body: unknown): ConfigOp | null {
  if (!isRecord(body)) return null
  const { kind } = body
  const state =
    body.state === 'enabled' || body.state === 'disabled' ? body.state : null
  const key = typeof body.key === 'string' ? body.key : ''
  const name = typeof body.name === 'string' ? body.name : ''
  const agentId = typeof body.agentId === 'string' ? body.agentId : ''

  switch (kind) {
    case 'skill.set':
      return key && state ? { kind: 'skill.set', key, state } : null
    case 'skill.unset':
      return key ? { kind: 'skill.unset', key } : null
    case 'skillset.set':
      return name && state ? { kind: 'skillset.set', name, state } : null
    case 'target.set':
      return agentId && state ? { kind: 'target.set', agentId, state } : null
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
  return { ok: true, state: buildUiState({ configPath }), warnings }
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
  h1 { font-size: 1.4rem; margin: 0 0 .25rem; }
  .sub { opacity: .6; margin: 0 0 1rem; }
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
<h1>Agentplan</h1>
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
  if (!state.skills) {
    sub.textContent = state.configPath
    root.innerHTML = '<p class="empty">No skills generated yet. Run <code>agentplan generate</code>, then refresh.</p>'
    return
  }
  const s = state.skills
  const synced = s.status === 'synced'
  sub.innerHTML = esc(state.configPath) + ' &middot; <span class="status ' + (synced ? 'synced' : 'out') + '">' +
    (synced ? 'in sync' : 'out of sync') + '</span> &middot; ' + s.enabled + ' on / ' + s.total + ' total'

  const sections = []

  const targets = state.targets || []
  if (targets.length) {
    const rows = targets.map((t) =>
      row({ kind: 'target.set', agentId: t.agentId, state: t.enabled ? 'disabled' : 'enabled' },
        t.enabled, t.agentId, '', t.enabled ? 'enabled' : 'disabled')
    ).join('')
    sections.push(group('Harnesses', targets.length, rows))
  }

  const skillsets = state.skillsets || []
  if (skillsets.length) {
    const rows = skillsets.map((ss) =>
      row({ kind: 'skillset.set', name: ss.name, state: flip(ss.state) },
        ss.state === 'enabled', ss.name, '', ss.state)
    ).join('')
    sections.push(group('Skillsets', skillsets.length, rows))
  }

  const groups = new Map()
  for (const skill of s.skills) {
    const ns = (typeof skill.source === 'string' ? skill.source.split(':')[0] : '') || 'other'
    if (!groups.has(ns)) groups.set(ns, [])
    groups.get(ns).push(skill)
  }
  for (const [ns, skills] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const rows = skills.map((skill) =>
      row({ kind: 'skill.set', key: skill.source, state: skill.enabled ? 'disabled' : 'enabled' },
        skill.enabled, skill.name, skill.description, skill.materialization)
    ).join('')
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

/** Reads, validates, applies, and responds to a POST /config-edit request. Failures become clean JSON errors. */
async function handleConfigEdit(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  configPath: string,
): Promise<void> {
  const fail = (status: number, message: string) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: message }))
  }

  let op: ConfigOp | null = null
  try {
    op = parseConfigOp(JSON.parse(await readBody(req)))
  } catch {
    return fail(400, 'Body must be JSON.')
  }
  if (!op) {
    return fail(400, 'Invalid config op.')
  }

  try {
    const result = applyConfigOp({ configPath, op })
    if (!result.ok) {
      return fail(result.status, result.message)
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ state: result.state, warnings: result.warnings }))
  } catch (error) {
    fail(500, error instanceof Error ? error.message : String(error))
  }
}

/** Builds the HTTP server. Pure construction: no listening, no side effects, so tests can drive it. */
function createUiServer({
  configPath,
  token,
}: {
  configPath: string
  token: string
}): http.Server {
  return http.createServer((req, res) => {
    const auth = authorizeRequest(req, { token })
    if (!auth.ok) {
      res.writeHead(auth.status, { 'content-type': 'text/plain' })
      res.end(auth.message)
      return
    }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1')

    if (req.method === 'GET' && url.pathname === '/state') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(buildUiState({ configPath })))
      return
    }

    if (req.method === 'POST' && url.pathname === '/config-edit') {
      handleConfigEdit(req, res, configPath)
      return
    }

    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(renderHtml(token))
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

  let idleTimer: ReturnType<typeof setTimeout> | null = null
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
  buildUiState,
  createUiServer,
  renderHtml,
  startUi,
  type UiState,
}
