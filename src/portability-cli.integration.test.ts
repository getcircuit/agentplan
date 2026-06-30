import childProcess from 'node:child_process'
import realFs from 'node:fs'
import os from 'node:os'
import realPath from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'

// Standalone-bootstrap proof: the tool must run from an arbitrary directory that
// has no `.acme-workspace` and no relation to the Acme repo. We resolve the
// CLI and the shipped neutral default base config relative to this file so the
// proof survives a repo move.
const cliPath = fileURLToPath(new URL('../cli.ts', import.meta.url))
const defaultBasePath = fileURLToPath(
  new URL('../agentplan.default.json', import.meta.url),
)

const tempRoots: string[] = []

afterEach(() => {
  for (const tempRoot of tempRoots.splice(0)) {
    realFs.rmSync(tempRoot, { force: true, recursive: true })
  }
})

function makeStandaloneWorkspace(): string {
  const workspaceRoot = realFs.mkdtempSync(
    realPath.join(os.tmpdir(), 'agentplan-portable-'),
  )

  tempRoots.push(workspaceRoot)

  // A fresh project that has never heard of Acme: just its own config that
  // extends the tool's shipped neutral default, plus one instruction file the
  // default's `AGENTS.*.md` glob picks up.
  realFs.copyFileSync(
    defaultBasePath,
    realPath.join(workspaceRoot, 'agentplan.default.json'),
  )
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify(
      {
        $schema: './agentplan.schema.json',
        extends: './agentplan.default.json',
        targets: {},
      },
      null,
      2,
    )}\n`,
  )
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'AGENTS.base.md'),
    '# Project guide\n\nBe excellent to each other.\n',
  )

  return workspaceRoot
}

function runAgentplan(workspaceRoot: string, args: string[]) {
  return childProcess.spawnSync(process.execPath, [cliPath, ...args], {
    cwd: workspaceRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      NO_COLOR: '1',
      // A fake home with no harness markers keeps detection from reaching the
      // developer's real machine.
      HOME: realPath.join(workspaceRoot, '.fake-home'),
    },
  })
}

test('generate runs from a non-Acme directory with the neutral default base', () => {
  const workspaceRoot = makeStandaloneWorkspace()

  const result = runAgentplan(workspaceRoot, ['generate', '--text'])

  expect(result.status).toBe(0)
  expect(result.stdout).toContain('Generate complete.')
  // The tool resolves its config from the cwd-relative upward walk, with no
  // `.acme-workspace` anywhere in scope.
  expect(`${result.stdout}${result.stderr}`).not.toContain('.acme-workspace')

  // The neutral default's instruction glob produced a real AGENTS.md.
  const agentsPath = realPath.join(workspaceRoot, 'AGENTS.md')

  expect(realFs.existsSync(agentsPath)).toBe(true)
  expect(realFs.readFileSync(agentsPath, 'utf8')).toContain(
    'Be excellent to each other.',
  )

  // A second run is a clean no-op, proving idempotent output in a foreign tree.
  const second = runAgentplan(workspaceRoot, ['generate', '--text'])

  expect(second.status).toBe(0)
  expect(second.stdout).toContain('No changes.')
})

test('standalone bootstrap: a portable config declaring MCP and a custom agent generates, is idempotent, and passes doctor', () => {
  // The headline portability proof: from a fresh non-Acme tree carrying only a
  // portable `agentplan.jsonc` that extends the shipped neutral default, declare
  // BOTH an MCP server AND a custom agent, then prove the tool runs end to end
  // with no `.acme-workspace` assumption, writes the right per-harness
  // artifacts, is idempotent on a second run, and exits doctor 0.
  const workspaceRoot = realFs.mkdtempSync(
    realPath.join(os.tmpdir(), 'agentplan-bootstrap-'),
  )

  tempRoots.push(workspaceRoot)

  realFs.copyFileSync(
    defaultBasePath,
    realPath.join(workspaceRoot, 'agentplan.default.json'),
  )
  // The portable user config gates two harnesses on explicitly, so the proof is
  // independent of what (if anything) is detected on the host: claudeCode gets
  // the mcpServers `.mcp.json` and a `.claude/agents` file; copilot gets the
  // vscodeServers `.vscode/mcp.json` and a `.github/agents` file. Both harness
  // ids exercise a different MCP output family.
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify(
      {
        $schema: './agentplan.schema.json',
        extends: './agentplan.default.json',
        targets: { claudeCode: 'enabled', copilot: 'enabled' },
        // doctor requires a top-level `skills` object on the user config (it does
        // not inherit the requirement from `extends` the way generate does; see
        // the doctor/generate asymmetry noted in the standalone-extraction
        // hardening). A real portable config declares its own preferences map, so
        // an empty one keeps the headline proof passing doctor.
        skills: {},
        mcp: {
          docs: { command: 'node', args: ['scripts/mcp/docs.js'] },
        },
      },
      null,
      2,
    )}\n`,
  )
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'AGENTS.base.md'),
    '# Project guide\n\nBe excellent to each other.\n',
  )
  // The custom agent lives in the implicit, always-on `.agentplan/agents`
  // source: no config (default or user) declares a customAgents source, so this
  // also proves the built-in source is read on a portable, non-Acme tree.
  const agentDir = realPath.join(workspaceRoot, '.agentplan/agents')

  realFs.mkdirSync(agentDir, { recursive: true })
  realFs.writeFileSync(
    realPath.join(agentDir, 'scout.md'),
    '---\nname: scout\ndescription: recon\n---\nYou are scout.\n',
  )

  const fakeHome = realPath.join(workspaceRoot, '.fake-home')

  function run(args: string[]) {
    return childProcess.spawnSync(process.execPath, [cliPath, ...args], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1', HOME: fakeHome },
    })
  }

  const first = run(['generate', '--text'])

  expect(first.status).toBe(0)
  expect(first.stdout).toContain('Generate complete.')
  // No part of the standalone run leaks the Acme workspace assumption.
  expect(`${first.stdout}${first.stderr}`).not.toContain('.acme-workspace')

  // Per-harness MCP artifacts: claudeCode's mcpServers file and copilot's
  // vscodeServers file, each in its own output family.
  const claudeMcp = JSON.parse(
    realFs.readFileSync(realPath.join(workspaceRoot, '.mcp.json'), 'utf8'),
  )

  expect(claudeMcp.mcpServers.docs).toEqual({
    command: 'node',
    args: ['scripts/mcp/docs.js'],
  })
  const vscodeMcp = JSON.parse(
    realFs.readFileSync(
      realPath.join(workspaceRoot, '.vscode/mcp.json'),
      'utf8',
    ),
  )

  expect(Object.keys(vscodeMcp)).toEqual(['servers'])
  expect(vscodeMcp.servers.docs).toEqual({
    type: 'stdio',
    command: 'node',
    args: ['scripts/mcp/docs.js'],
  })

  // Per-harness custom-agent files: claudeCode uses `.claude/agents/<name>.md`,
  // copilot uses `.github/agents/<name>.agent.md`.
  expect(
    realFs.existsSync(realPath.join(workspaceRoot, '.claude/agents/scout.md')),
  ).toBe(true)
  expect(
    realFs.existsSync(
      realPath.join(workspaceRoot, '.github/agents/scout.agent.md'),
    ),
  ).toBe(true)

  // A second run changes nothing on any surface (MCP + custom agents + AGENTS).
  const second = run(['generate', '--text'])

  expect(second.status).toBe(0)
  expect(second.stdout).toContain('No changes.')

  // doctor exits 0: the standalone tree is internally consistent end to end.
  const doctorResult = run(['doctor'])

  expect(doctorResult.status).toBe(0)
})
