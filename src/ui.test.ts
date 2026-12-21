import type http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'

import {
  authorizeRequest,
  createUiServer,
  renderHtml,
  serializeMutation,
  workspacePath,
} from './ui.ts'
import type { RequestLike } from './ui.ts'
import { generateWorkspace } from './generate-workspace.ts'

const TOKEN = 'a'.repeat(48)

function request(overrides: { url?: string; host?: string }): RequestLike {
  return {
    method: 'GET',
    url: overrides.url ?? `/?token=${TOKEN}`,
    headers: { host: overrides.host ?? '127.0.0.1:4317' },
  }
}

test('authorize accepts a loopback host with the correct token', () => {
  for (const host of ['127.0.0.1:4317', 'localhost:4317', '[::1]:4317']) {
    expect(authorizeRequest(request({ host }), { token: TOKEN }).ok).toBe(true)
  }
})

test('authorize rejects a non-loopback host even with the correct token', () => {
  const result = authorizeRequest(request({ host: 'evil.example.com:4317' }), {
    token: TOKEN,
  })

  expect(result).toEqual({
    ok: false,
    status: 403,
    message: 'Forbidden: non-loopback host',
  })
})

test('authorize rejects a missing token', () => {
  const result = authorizeRequest(request({ url: '/state' }), { token: TOKEN })

  expect(result.ok).toBe(false)
})

test('authorize rejects a wrong token without leaking via length', () => {
  for (const bad of ['b'.repeat(48), 'short', `${TOKEN}x`]) {
    const result = authorizeRequest(request({ url: `/state?token=${bad}` }), {
      token: TOKEN,
    })

    expect(result.ok).toBe(false)
  }
})

function postRequest(overrides: {
  origin?: string | undefined
  host?: string
}): RequestLike {
  const headers: Record<string, string> = {
    host: overrides.host ?? '127.0.0.1:4317',
  }

  if (overrides.origin !== undefined) headers.origin = overrides.origin
  return { method: 'POST', url: `/skill?token=${TOKEN}`, headers }
}

test('authorize accepts a POST from a loopback origin', () => {
  const result = authorizeRequest(
    postRequest({ origin: 'http://127.0.0.1:4317' }),
    { token: TOKEN },
  )

  expect(result.ok).toBe(true)
})

test('authorize rejects a POST with a cross-site or missing origin', () => {
  for (const origin of [undefined, 'https://evil.example.com', 'not-a-url']) {
    const result = authorizeRequest(postRequest({ origin }), { token: TOKEN })

    expect(result).toEqual({
      ok: false,
      status: 403,
      message: 'Forbidden: bad origin',
    })
  }
})

test('renderHtml returns a non-interactive stub when the dashboard is not built', () => {
  const html = renderHtml(TOKEN)

  expect(html).toContain('<title>Agentplan</title>')
  expect(html).toContain('yarn build:ui')
  expect(html).not.toContain('fetch(')
  expect(html).not.toContain('applyOp')
  expect(html).not.toContain(TOKEN)
})

test('serializeMutation runs queued work strictly sequentially', async () => {
  // Two mutations enqueued before either yields. Each appends its own start and
  // end markers around an await, the classic point a non-serialized handler
  // would interleave at. Strict serialization means the second cannot start
  // until the first has fully ended.
  const order: string[] = []
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

  const work = (id: string) => async () => {
    order.push(`${id}:start`)
    await tick()
    order.push(`${id}:end`)

    return id
  }

  const first = serializeMutation(work('A'))
  const second = serializeMutation(work('B'))

  expect(await Promise.all([first, second])).toEqual(['A', 'B'])
  // No interleaving: A fully finishes before B begins.
  expect(order).toEqual(['A:start', 'A:end', 'B:start', 'B:end'])
})

test('serializeMutation keeps the queue alive after a rejected link', async () => {
  // A thrown handler must not wedge the tail: the next mutation still runs, and
  // the rejection surfaces to its own caller rather than to the next one.
  const ran: string[] = []

  const boom = serializeMutation(() => Promise.reject(new Error('boom')))
  const after = serializeMutation(() => {
    ran.push('after')

    return Promise.resolve('ok')
  })

  await expect(boom).rejects.toThrow('boom')
  expect(await after).toBe('ok')
  expect(ran).toEqual(['after'])
})

const servers: http.Server[] = []

afterEach(() => {
  for (const server of servers.splice(0)) server.close()
})

function listen(server: http.Server): Promise<number> {
  servers.push(server)

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()

      resolve(address && typeof address === 'object' ? address.port : 0)
    })
  })
}

test('the server refuses /state without a token and serves it with one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.writeFileSync(configPath, '{}')
  const port = await listen(createUiServer({ configPath, token: TOKEN }))

  const denied = await fetch(`http://127.0.0.1:${port}/state`)

  expect(denied.status).toBe(403)

  const allowed = await fetch(`http://127.0.0.1:${port}/state?token=${TOKEN}`)

  expect(allowed.status).toBe(200)
  const body = await allowed.json()

  expect(body.config.path).toBe(path.resolve(configPath))
})

test('an invalid config yields a 500 from /state, never a server crash', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-'))
  const configPath = path.join(dir, 'agentplan.jsonc')
  // Start from a valid config and generate it, so a lock exists: list (which
  // resolveState calls) only reaches the MCP validation once a prior generate
  // has run. This mirrors the real crash, where the file was hand-edited to an
  // invalid state after a good generate.
  const valid =
    '{ "mcp": { "svelte": { "command": "npx" } }, "harnesses": { "opencode": "enabled" } }'

  fs.writeFileSync(configPath, valid)
  generateWorkspace({ configPath })
  // Poison it: `type` is rejected by the MCP validator (inferred from
  // command/url), so resolveState now throws. The server must surface that as a
  // 500 and stay up, not crash the process.
  fs.writeFileSync(
    configPath,
    '{ "mcp": { "svelte": { "type": "local", "command": "npx" } }, "harnesses": { "opencode": "enabled" } }',
  )
  const port = await listen(createUiServer({ configPath, token: TOKEN }))

  const res = await fetch(`http://127.0.0.1:${port}/state?token=${TOKEN}`)

  expect(res.status).toBe(500)
  expect(await res.text()).toContain('type is inferred')

  // Still alive: a second request returns a response rather than a dead socket.
  const again = await fetch(`http://127.0.0.1:${port}/state?token=${TOKEN}`)

  expect(again.status).toBe(500)
})

test('the server serves the dashboard page at / with a token', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.writeFileSync(configPath, '{}')
  const port = await listen(createUiServer({ configPath, token: TOKEN }))

  const res = await fetch(`http://127.0.0.1:${port}/?token=${TOKEN}`)

  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toContain('text/html')
  expect(await res.text()).toContain('<title>Agentplan</title>')
})

function postConfigEdit(
  port: number,
  op: unknown,
  origin = `http://127.0.0.1:${port}`,
): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/config-edit?token=${TOKEN}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(op),
  })
}

test('POST /config-edit applies a skill op and returns fresh state', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.writeFileSync(configPath, '{\n  "skills": {\n    "*": "enabled"\n  }\n}\n')
  const port = await listen(createUiServer({ configPath, token: TOKEN }))

  const res = await postConfigEdit(port, {
    kind: 'skill.set',
    key: 'frontend/demo',
    state: 'disabled',
  })

  expect(res.status).toBe(200)
  const body = await res.json()

  expect(body.state.config.path).toBe(path.resolve(configPath))
  expect(fs.readFileSync(configPath, 'utf8')).toContain(
    '"frontend/demo": "disabled"',
  )
})

test('POST /config-edit applies a harness op', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.writeFileSync(configPath, '{\n  "skills": {}\n}\n')
  const port = await listen(createUiServer({ configPath, token: TOKEN }))

  const res = await postConfigEdit(port, {
    kind: 'harness.set',
    harnessId: 'cursor',
    state: 'disabled',
  })

  expect(res.status).toBe(200)
  expect(fs.readFileSync(configPath, 'utf8')).toMatch(
    /"harnesses":\s*\{[\s\S]*"cursor":\s*"disabled"/,
  )
})

test('two concurrent /config-edit requests both land without a lost update', async () => {
  // Each edit is a read-modify-write of the same config and lock. Fired
  // concurrently and serialized, the second reads the first's committed result,
  // so both keys survive. A lost update (interleaved read-modify-write) would
  // drop whichever edit read the stale config and wrote last.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.writeFileSync(configPath, '{\n  "skills": {\n    "*": "enabled"\n  }\n}\n')
  const port = await listen(createUiServer({ configPath, token: TOKEN }))

  const [first, second] = await Promise.all([
    postConfigEdit(port, {
      kind: 'skill.set',
      key: 'frontend/alpha',
      state: 'disabled',
    }),
    postConfigEdit(port, {
      kind: 'skill.set',
      key: 'frontend/beta',
      state: 'disabled',
    }),
  ])

  expect(first.status).toBe(200)
  expect(second.status).toBe(200)

  const onDisk = fs.readFileSync(configPath, 'utf8')

  expect(onDisk).toContain('"frontend/alpha": "disabled"')
  expect(onDisk).toContain('"frontend/beta": "disabled"')
})

test('serves a built app bundle and its assets when present', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.writeFileSync(configPath, '{}')
  const uiDist = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-dist-'))

  fs.writeFileSync(
    path.join(uiDist, 'index.html'),
    '<!doctype html><title>Built app</title>',
  )
  fs.mkdirSync(path.join(uiDist, 'assets'))
  fs.writeFileSync(path.join(uiDist, 'assets', 'app.js'), 'console.log(1)')
  const port = await listen(
    createUiServer({ configPath, token: TOKEN, uiDist }),
  )

  const shell = await fetch(`http://127.0.0.1:${port}/?token=${TOKEN}`)

  expect(shell.status).toBe(200)
  expect(await shell.text()).toContain('Built app')

  // Assets load without a token (loopback-only), with a sensible content type.
  const asset = await fetch(`http://127.0.0.1:${port}/assets/app.js`)

  expect(asset.status).toBe(200)
  expect(asset.headers.get('content-type')).toContain('javascript')

  const missing = await fetch(`http://127.0.0.1:${port}/assets/nope.js`)

  expect(missing.status).toBe(404)
})

test('POST /config-edit adds an MCP server', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.writeFileSync(configPath, '{\n  "mcp": {}\n}\n')
  const port = await listen(createUiServer({ configPath, token: TOKEN }))

  const res = await postConfigEdit(port, {
    kind: 'mcp.set',
    name: 'github',
    server: { url: 'https://api.example.com' },
  })

  expect(res.status).toBe(200)
  expect(fs.readFileSync(configPath, 'utf8')).toContain('"github"')
})

test('POST /config-edit mcp.edit preserves a secret it never received', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    '{\n  "mcp": {\n    "knip": {\n      "command": "npx",\n      "env": { "KNIP_TOKEN": "super-secret" }\n    }\n  }\n}\n',
  )
  const port = await listen(createUiServer({ configPath, token: TOKEN }))

  const res = await postConfigEdit(port, {
    kind: 'mcp.edit',
    name: 'knip',
    changes: { command: 'bunx' },
  })

  expect(res.status).toBe(200)
  const onDisk = fs.readFileSync(configPath, 'utf8')

  expect(onDisk).toContain('"command": "bunx"')
  expect(onDisk).toContain('"KNIP_TOKEN": "super-secret"')
})

test('POST /config-edit rejects an unknown op', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.writeFileSync(configPath, '{\n  "skills": {}\n}\n')
  const port = await listen(createUiServer({ configPath, token: TOKEN }))

  const res = await postConfigEdit(port, { kind: 'nope', key: 'x' })

  expect(res.status).toBe(400)
})

test('POST /config-edit from a cross-site origin is refused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.writeFileSync(configPath, '{\n  "skills": {}\n}\n')
  const port = await listen(createUiServer({ configPath, token: TOKEN }))

  const res = await postConfigEdit(
    port,
    { kind: 'skill.set', key: 'frontend/demo', state: 'disabled' },
    'https://evil.example.com',
  )

  expect(res.status).toBe(403)
})

function postRegenerate(
  port: number,
  origin: string | undefined = `http://127.0.0.1:${port}`,
): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }

  if (origin !== undefined) headers.origin = origin
  return fetch(`http://127.0.0.1:${port}/regenerate?token=${TOKEN}`, {
    method: 'POST',
    headers,
    body: '{}',
  })
}

test('POST /regenerate resyncs the lock from the current config without editing it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-'))
  const configPath = path.join(dir, 'agentplan.jsonc')
  const original = '{\n  "skills": {}\n}\n'

  fs.writeFileSync(configPath, original)
  const port = await listen(createUiServer({ configPath, token: TOKEN }))

  const res = await postRegenerate(port)

  expect(res.status).toBe(200)
  const body = await res.json()

  expect(body.state.config.path).toBe(path.resolve(configPath))
  expect(Array.isArray(body.warnings)).toBe(true)
  // It is a generate, not an edit: the config text is byte-for-byte unchanged.
  expect(fs.readFileSync(configPath, 'utf8')).toBe(original)
  // A full generate writes the lock, so the resync actually happened on disk.
  expect(fs.existsSync(path.join(dir, 'agentplan.lock.json'))).toBe(true)
})

test('POST /regenerate carries a custom-agent capability-skip warning to the dashboard', async () => {
  // Junie cannot express the readonly restriction, so a readonly agent is dropped
  // for Junie with a non-error warning. The CLI prints it; the regenerate channel
  // must relay it in `warnings` so the dashboard surfaces it too (CLI/UI parity).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-skip-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({
      sources: {
        instructions: [],
        customAgents: ['.agents/agents'],
      },
      harnesses: { junie: 'enabled' },
      skills: {},
    }),
  )
  const agentFile = path.join(dir, '.agents/agents/scout.md')

  fs.mkdirSync(path.dirname(agentFile), { recursive: true })
  fs.writeFileSync(
    agentFile,
    '---\nname: scout\ndescription: recon\nreadonly: true\n---\nBody for scout.\n',
  )
  const port = await listen(createUiServer({ configPath, token: TOKEN }))

  const res = await postRegenerate(port)

  expect(res.status).toBe(200)
  const body = (await res.json()) as { warnings: string[] }
  const { warnings } = body

  expect(
    warnings.some((w) => w.includes('scout') && w.includes('readonly')),
  ).toBe(true)
})

test('POST /regenerate names an instruction file it could not update, as the CLI does', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-blocked-'))
  const configPath = path.join(dir, 'agentplan.jsonc')
  fs.writeFileSync(path.join(dir, 'base.md'), '# Source\n')
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      sources: { instructions: ['base.md'] },
      harnesses: { 'claude-code': 'enabled' },
    }),
  )
  const port = await listen(createUiServer({ configPath, token: TOKEN }))
  expect((await postRegenerate(port)).status).toBe(200)
  const claudePath = path.join(dir, 'CLAUDE.md')
  fs.writeFileSync(
    claudePath,
    `${fs.readFileSync(claudePath, 'utf8')}\nUser notes\n`,
  )
  fs.writeFileSync(path.join(dir, 'base.md'), '# Updated source\n')

  const res = await postRegenerate(port)

  expect(res.status).toBe(200)
  const { warnings } = (await res.json()) as { warnings: string[] }
  expect(warnings.some((warning) => warning.includes('CLAUDE.md'))).toBe(true)
})

test('POST /regenerate is gated like a mutation: token and loopback origin required', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.writeFileSync(configPath, '{\n  "skills": {}\n}\n')
  const port = await listen(createUiServer({ configPath, token: TOKEN }))

  // No token at all.
  const noToken = await fetch(`http://127.0.0.1:${port}/regenerate`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: `http://127.0.0.1:${port}`,
    },
    body: '{}',
  })

  expect(noToken.status).toBe(403)

  // Token present but a cross-site origin. (The missing-origin case is covered by
  // the authorizeRequest unit tests above; the fetch client always sets an origin
  // over the wire, so it cannot be exercised here.)
  const crossSite = await postRegenerate(port, 'https://evil.example.com')

  expect(crossSite.status).toBe(403)
})

// The OS picker hands back an absolute path. Inside the workspace we record a
// clean relative path; outside we keep the absolute path (a `..` chain reads
// worse), and a trailing slash from the picker is normalized away.
test('workspacePath keeps in-workspace picks relative and out-of-workspace picks absolute', () => {
  const root = '/Users/me/Projects/demo'

  expect(workspacePath(root, '/Users/me/Projects/demo/skills/skills')).toBe(
    'skills/skills',
  )
  expect(workspacePath(root, '/Users/me/Projects/skills/')).toBe(
    '/Users/me/Projects/skills',
  )
  expect(workspacePath(root, '/Users/me/.agents/AGENTS.md')).toBe(
    '/Users/me/.agents/AGENTS.md',
  )
})

// The route opens a GUI dialog, so it cannot be driven headlessly; what we can
// assert without blocking is that it is token-gated like every other API path
// (auth runs before the handler, so no dialog is ever opened for a bad token).
test('GET /pick is token-gated', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-'))
  const configPath = path.join(dir, 'agentplan.jsonc')

  fs.writeFileSync(configPath, '{}')
  const port = await listen(createUiServer({ configPath, token: TOKEN }))

  const denied = await fetch(`http://127.0.0.1:${port}/pick?kind=folder`)

  expect(denied.status).toBe(403)
})

test('POST /regenerate for a home config tells the dashboard which agent gets no instructions', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-home-'))
  const configPath = path.join(home, 'agentplan.jsonc')

  vi.stubEnv('HOME', home)
  fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      sources: { instructions: ['rules.md'] },
      harnesses: { cursor: 'enabled' },
    }),
  )

  try {
    const port = await listen(createUiServer({ configPath, token: TOKEN }))
    const body = (await (await postRegenerate(port)).json()) as {
      state: { config: { atHome: boolean } }
      warnings: string[]
    }

    expect(body.state.config.atHome).toBe(true)
    expect(body.warnings).toContain(
      'Cursor has no user-level instruction file on disk, so this config writes no instructions for it.',
    )
  } finally {
    vi.unstubAllEnvs()
  }
})

test('POST /config-edit refuses a scoped source for an agent whose project file is an AGENTS.md', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-ui-scope-'))
  const configPath = path.join(dir, 'agentplan.jsonc')
  const original = '{\n  "skills": {}\n}\n'

  fs.writeFileSync(configPath, original)
  const port = await listen(createUiServer({ configPath, token: TOKEN }))

  const res = await postConfigEdit(port, {
    kind: 'source.instruction.add',
    pattern: 'rules.md',
    harnesses: ['copilot'],
  })

  expect(res.status).toBe(400)
  expect(fs.readFileSync(configPath, 'utf8')).toBe(original)
})
