import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'

import { generateWorkspace } from '../src/generate-workspace.ts'
import { cleanWorkspace } from '../src/clean.ts'
import { applyConfigEdit } from '../src/config-pipeline.ts'

let rootDir: string

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-permissions-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { recursive: true, force: true })
})

test.each([0o600, 0o644])(
  'generate, configuration edits, and clean preserve JSONC and TOML permissions %s',
  (mode) => {
    const configPath = path.join(rootDir, 'agentplan.jsonc')
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        sources: { instructions: [] },
        harnesses: { 'claude-code': 'enabled', codex: 'enabled' },
        mcp: { docs: { command: 'node', args: ['docs.js'] } },
      }),
    )
    fs.chmodSync(configPath, mode)
    const jsonPath = path.join(rootDir, '.mcp.json')
    fs.writeFileSync(
      jsonPath,
      JSON.stringify({
        mcpServers: {
          user: { command: 'node', env: { TOKEN: 'test-only-sentinel' } },
        },
      }),
    )
    fs.chmodSync(jsonPath, mode)
    const tomlPath = path.join(rootDir, '.codex/config.toml')
    fs.mkdirSync(path.dirname(tomlPath))
    fs.writeFileSync(
      tomlPath,
      '[mcp_servers.user]\ncommand = "node"\n[mcp_servers.user.env]\nTOKEN = "test-only-sentinel"\n',
    )
    fs.chmodSync(tomlPath, mode)
    const assertPreserved = () => {
      for (const file of [configPath, jsonPath, tomlPath]) {
        expect(fs.statSync(file).mode & 0o777).toBe(mode)
      }
      expect(fs.readFileSync(jsonPath, 'utf8')).toContain('test-only-sentinel')
      expect(fs.readFileSync(tomlPath, 'utf8')).toContain('test-only-sentinel')
    }

    expect(generateWorkspace({ configPath }).ok).toBe(true)
    assertPreserved()
    expect(fs.readFileSync(jsonPath, 'utf8')).toContain('docs.js')
    expect(fs.readFileSync(tomlPath, 'utf8')).toContain('docs.js')

    const edited = applyConfigEdit({
      configPath,
      op: {
        kind: 'mcp.edit',
        name: 'docs',
        changes: { args: ['updated.js'] },
      },
    })
    expect(edited).toMatchObject({ ok: true, runtimeStale: false })
    assertPreserved()
    expect(fs.readFileSync(jsonPath, 'utf8')).toContain('updated.js')
    expect(fs.readFileSync(tomlPath, 'utf8')).toContain('updated.js')

    expect(cleanWorkspace({ configPath }).status).toBe('cleaned')
    assertPreserved()
    expect(fs.readFileSync(jsonPath, 'utf8')).not.toContain('updated.js')
    expect(fs.readFileSync(tomlPath, 'utf8')).not.toContain('updated.js')
  },
)
