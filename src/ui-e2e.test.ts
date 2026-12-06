import type http from 'node:http'
import { vol } from 'memfs'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

// Full-stack e2e: the real UI server, config-edit pipeline, generate, and
// resolveState driven over HTTP against an in-memory filesystem. The browser
// component tests mock `./api`; this is the other half, proving the server side
// round-trips for real without touching the disk.
vi.mock('node:fs', async () => {
  const { fs } = await import('memfs')

  return { default: fs, ...fs }
})

import { createUiServer } from './ui.ts'

const TOKEN = 'a'.repeat(48)
const WORK = '/work'
const CONFIG = `${WORK}/agentplan.jsonc`

const servers: http.Server[] = []

afterEach(() => {
  for (const server of servers.splice(0)) server.close()
})
beforeEach(() => {
  vol.reset()
})

function seedWorkspace(): void {
  // Pretty-printed (2-space) like a real agentplan.jsonc, so in-place edits keep
  // the `"key": "value"` spacing the assertions check.
  const pretty = (value: unknown) => JSON.stringify(value, null, 2)

  vol.fromJSON({
    [`${WORK}/base.json`]: pretty({
      skills: { '*': 'enabled', 'base/**': 'disabled' },
      mcp: { docs: { url: 'https://docs.example.com' } },
      sources: { instructions: ['AGENTS.*.md'] },
    }),
    [`${WORK}/AGENTS.role.md`]: '# role overlay',
    [CONFIG]: pretty({
      extends: 'base.json',
      mcp: {
        knip: {
          command: 'npx',
          args: ['@knip/mcp'],
          env: { KNIP_TOKEN: 'super-secret' },
        },
      },
    }),
  })
}

function start(): Promise<number> {
  // A non-existent uiDist forces the inline app shell; the API needs no bundle.
  const server = createUiServer({
    configPath: CONFIG,
    token: TOKEN,
    uiDist: `${WORK}/__no_bundle__`,
  })

  servers.push(server)

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()

      resolve(address && typeof address === 'object' ? address.port : 0)
    })
  })
}

function getState(port: number): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/state?token=${TOKEN}`)
}

function edit(port: number, op: unknown): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/config-edit?token=${TOKEN}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: `http://127.0.0.1:${port}`,
    },
    body: JSON.stringify(op),
  })
}

test('GET /state resolves the merged config from the in-memory workspace', async () => {
  seedWorkspace()
  const port = await start()

  const res = await getState(port)

  expect(res.status).toBe(200)
  const state = await res.json()

  // Inherited preference rules surface with provenance.
  expect(state.config.preferences).toContainEqual({
    key: 'base/**',
    state: 'disabled',
    provenance: 'inherited',
    kind: 'path-glob',
  })
  // The dashboard reports the current selection before a lock exists.
  const glob = state.config.sources.instructions.find(
    (s: { path: string }) => s.path === 'AGENTS.*.md',
  )

  expect(glob.match).toMatchObject({
    files: ['AGENTS.role.md'],
    covered: false,
    resolution: 'files',
  })
  // MCP non-secret fields are present; the secret value is not.
  const knip = state.config.mcp.find((m: { name: string }) => m.name === 'knip')

  expect(knip.command).toBe('npx')
  expect(knip.envKeys).toEqual(['KNIP_TOKEN'])
  expect(JSON.stringify(state)).not.toContain('super-secret')
})

test('a bulk path-glob disable round-trips through the pipeline to disk and back', async () => {
  seedWorkspace()
  const port = await start()

  const res = await edit(port, {
    kind: 'skill.set',
    key: 'frontend/**',
    state: 'disabled',
  })

  expect(res.status).toBe(200)

  // Written to the in-memory config...
  expect(vol.readFileSync(CONFIG, 'utf8')).toContain(
    '"frontend/**": "disabled"',
  )
  // ...and reflected as a user preference in the freshly resolved state.
  const state = await res.json()

  expect(state.state.config.preferences).toContainEqual({
    key: 'frontend/**',
    state: 'disabled',
    provenance: 'user',
    kind: 'path-glob',
  })
})

test('mcp.edit over HTTP preserves a secret the client never saw', async () => {
  seedWorkspace()
  const port = await start()

  const res = await edit(port, {
    kind: 'mcp.edit',
    name: 'knip',
    changes: { command: 'bunx' },
  })

  expect(res.status).toBe(200)

  const onDisk = vol.readFileSync(CONFIG, 'utf8') as string

  expect(onDisk).toContain('"command": "bunx"')
  expect(onDisk).toContain('"KNIP_TOKEN": "super-secret"')
})

test('config.reset strips every override, keeping extends, back to inherited', async () => {
  seedWorkspace()
  const port = await start()

  // Make a few user overrides first.
  await edit(port, { kind: 'skill.set', key: 'frontend/**', state: 'disabled' })
  await edit(port, {
    kind: 'harness.set',
    harnessId: 'cursor',
    state: 'disabled',
  })

  const res = await edit(port, { kind: 'config.reset' })

  expect(res.status).toBe(200)

  const onDisk = vol.readFileSync(CONFIG, 'utf8') as string

  expect(onDisk).toContain('"extends": "base.json"')
  expect(onDisk).not.toContain('frontend')
  expect(onDisk).not.toContain('cursor')
  expect(onDisk).not.toContain('knip')

  // The resolved state now shows no user-provenance preferences.
  const state = await res.json()
  const userPrefs = state.state.config.preferences.filter(
    (p: { provenance: string }) => p.provenance === 'user',
  )

  expect(userPrefs).toEqual([])
})

test('target.set then target.unset reverts the gate to inherit', async () => {
  seedWorkspace()
  const port = await start()

  await edit(port, {
    kind: 'harness.set',
    harnessId: 'cursor',
    state: 'disabled',
  })
  expect(vol.readFileSync(CONFIG, 'utf8')).toContain('"cursor"')

  const res = await edit(port, { kind: 'harness.unset', harnessId: 'cursor' })

  expect(res.status).toBe(200)
  expect(vol.readFileSync(CONFIG, 'utf8')).not.toContain('"cursor"')
})
