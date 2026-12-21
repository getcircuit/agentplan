import childProcess from 'node:child_process'
import realFs from 'node:fs'
import os from 'node:os'
import realPath from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, expect, test } from 'vitest'

import { parseOwnedArtifacts } from '../src/artifacts/ledger.ts'
import type { OwnedArrayEntryPaths } from '../src/artifacts/ledger.ts'
import { SETTINGS_TARGETS } from '../src/settings/settings-targets.ts'
import type { SettingsFormat } from '../src/settings/settings-targets.ts'
import { parseJsonc } from '../src/validation.ts'
import { parse as parseToml } from '../src/vendor/smol-toml.mjs'

// End-to-end coverage for the settings surface wired into generate/apply.
// These shell out to the real CLI in a temp
// workspace, mirroring the harnessFiles LIVE tests, so the whole hot path (config
// read, extends fold, settings plan, owned-entry apply, lock, doctor, clean) runs
// — including the CO-HOSTED case where one file carries BOTH an MCP owned-entry op
// and a settings owned-entry op that must compose disjointly by key.

const cliPath = fileURLToPath(new URL('../cli.ts', import.meta.url))
const tempRoots: string[] = []

afterEach(() => {
  for (const tempRoot of tempRoots.splice(0)) {
    realFs.rmSync(tempRoot, { force: true, recursive: true })
  }
})

function makeTempWorkspace(): string {
  const workspaceRoot = realFs.mkdtempSync(
    realPath.join(os.tmpdir(), 'agentplan-settings-'),
  )
  tempRoots.push(workspaceRoot)
  // A private, EMPTY fake home so detection never sees the developer's real one
  // AND never auto-detects a harness of its own: no `.claude` (or any harness)
  // dir lives here, so nothing is detected and every surface gate is driven
  // PURELY by explicit `harnesses`. This is what makes the gate provable — a
  // mis-keyed gate cannot pass on the back of an incidental detection.
  realFs.mkdirSync(realPath.join(workspaceRoot, '.fake-home'), {
    recursive: true,
  })
  return workspaceRoot
}

function writeConfig(
  workspaceRoot: string,
  config: Record<string, unknown>,
): void {
  realFs.writeFileSync(
    realPath.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify({ $schema: './agentplan.schema.json', ...config }, null, 2)}\n`,
  )
}

function writeFile(
  workspaceRoot: string,
  relativePath: string,
  content: string,
): void {
  const absolute = realPath.join(workspaceRoot, relativePath)
  realFs.mkdirSync(realPath.dirname(absolute), { recursive: true })
  realFs.writeFileSync(absolute, content)
}

function read(workspaceRoot: string, relativePath: string): string {
  return realFs.readFileSync(realPath.join(workspaceRoot, relativePath), 'utf8')
}

/**
 * Serializes a flat `{ key: value }` record in a settings surface's own format,
 * so a registry-derived test can author both the user's file and the fragment for
 * a JSON target OR the TOML target without hardcoding either shape. Every sample
 * value is a scalar string, so TOML emission is one `key = "value"` line per pair.
 */
function encodeSettingsDoc(
  format: SettingsFormat,
  record: Record<string, string>,
): string {
  if (format === 'toml') {
    return Object.entries(record)
      .map(([key, value]) => `${key} = ${JSON.stringify(value)}\n`)
      .join('')
  }
  return `${JSON.stringify(record, null, 2)}\n`
}

/** Reads one top-level key from a settings target, parsed in its own format. */
function readSettingValue(
  workspaceRoot: string,
  relativePath: string,
  format: SettingsFormat,
  key: string,
): unknown {
  const text = read(workspaceRoot, relativePath)
  const doc = (
    format === 'toml' ? parseToml(text) : parseJsonc(text)
  ) as Record<string, unknown>
  return doc[key]
}

function runAgentplan(workspaceRoot: string, args: string[]) {
  return childProcess.spawnSync(
    process.execPath,
    [
      cliPath,
      ...args,
      '--config',
      realPath.join(workspaceRoot, 'agentplan.jsonc'),
    ],
    {
      cwd: workspaceRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        NO_COLOR: '1',
        HOME: realPath.join(workspaceRoot, '.fake-home'),
      },
    },
  )
}

function runGenerate(workspaceRoot: string, args: string[] = []) {
  return runAgentplan(workspaceRoot, ['generate', ...args])
}

/** The owned-entry lock records whose ledger id carries the given prefix. */
function ownedEntryRecords(
  workspaceRoot: string,
  prefix: string,
): { id: string; path: string; entries: Record<string, string> }[] {
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')
  if (!realFs.existsSync(lockPath)) return []
  const lock: unknown = JSON.parse(realFs.readFileSync(lockPath, 'utf8'))
  return parseOwnedArtifacts((lock as { artifacts?: unknown }).artifacts)
    .filter(
      (
        entry,
      ): entry is {
        id: string
        path: string
        kind: 'owned-entries'
        entries: Record<string, string>
      } => entry.kind === 'owned-entries' && entry.id.startsWith(prefix),
    )
    .map((entry) => ({
      id: entry.id,
      path: entry.path,
      entries: entry.entries,
    }))
}

/** The array-merge lock records whose ledger id carries the prefix. */
function arrayEntryRecords(
  workspaceRoot: string,
  prefix: string,
): { id: string; path: string; paths: OwnedArrayEntryPaths }[] {
  const lockPath = realPath.join(workspaceRoot, 'agentplan.lock.json')
  if (!realFs.existsSync(lockPath)) return []
  const lock: unknown = JSON.parse(realFs.readFileSync(lockPath, 'utf8'))
  return parseOwnedArtifacts((lock as { artifacts?: unknown }).artifacts)
    .filter(
      (
        entry,
      ): entry is {
        id: string
        path: string
        kind: 'owned-array-entries'
        paths: OwnedArrayEntryPaths
      } => entry.kind === 'owned-array-entries' && entry.id.startsWith(prefix),
    )
    .map((entry) => ({ id: entry.id, path: entry.path, paths: entry.paths }))
}

test('LIVE: settings own a JSON key and a TOML key, preserve user keys, and doctor clean idempotently', () => {
  const root = makeTempWorkspace()

  // The user already authored both target files with their own keys.
  writeFile(root, 'opencode.json', '{\n  "username": "kai"\n}\n')
  writeFile(root, '.codex/config.toml', 'approval_policy = "on-request"\n')

  // Fragments the settings entries source their owned keys from.
  writeFile(root, 'base/opencode.keys.json', '{ "theme": "tokyonight" }\n')
  writeFile(root, 'base/codex.keys.toml', 'model = "gpt-5"\n')

  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme'],
        },
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['model'],
        },
      ],
    },
    harnesses: { opencode: 'enabled', codex: 'enabled' },
    skills: {},
  })

  const first = runGenerate(root, ['--text'])
  expect(first.status).toBe(0)

  // The owned keys landed, and the user's pre-existing keys survived.
  const opencode = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  expect(opencode.theme).toBe('tokyonight')
  expect(opencode.username).toBe('kai')

  const codex = parseToml(read(root, '.codex/config.toml')) as Record<
    string,
    unknown
  >
  expect(codex.model).toBe('gpt-5')
  expect(codex.approval_policy).toBe('on-request')

  // Each target has its own settings-entries lock record naming its owned key.
  const settingsRecords = ownedEntryRecords(root, 'settings-entries:')
  expect(settingsRecords.map((r) => r.path).sort()).toEqual([
    '.codex/config.toml',
    'opencode.json',
  ])
  expect(
    settingsRecords.find((r) => r.path === 'opencode.json')?.entries,
  ).toHaveProperty('theme')
  expect(
    settingsRecords.find((r) => r.path === '.codex/config.toml')?.entries,
  ).toHaveProperty('model')

  // Second run is a clean no-op, and doctor is clean.
  const second = runGenerate(root, ['--text'])
  expect(second.status).toBe(0)
  expect(second.stdout).toContain('No changes.')

  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

test('LIVE: a user edit to an owned settings key drift-preserves that key', () => {
  const root = makeTempWorkspace()

  writeFile(root, 'base/opencode.keys.json', '{ "theme": "tokyonight" }\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme'],
        },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(
    parseJsonc<Record<string, unknown>>(read(root, 'opencode.json')).theme,
  ).toBe('tokyonight')

  // The user edits the owned key: it is now theirs (drift). A re-generate must
  // NOT clobber it — the touch-time proof fails and the entry is left as found.
  writeFile(root, 'opencode.json', '{\n  "theme": "catppuccin"\n}\n')

  const regen = runGenerate(root, ['--text'])
  expect(regen.status).toBe(0)
  // The user's value is preserved, never clobbered back to the fragment's value.
  expect(
    parseJsonc<Record<string, unknown>>(read(root, 'opencode.json')).theme,
  ).toBe('catppuccin')

  // Drift-preserve divorces the key: the touch-time proof failed, so agentplan
  // relinquishes the claim (its lock record drops the entry) and stops updating
  // it until reconciled — exactly the owned-entry drift contract. doctor is then
  // clean because nothing is claimed to be drifting.
  expect(ownedEntryRecords(root, 'settings-entries:')).toHaveLength(0)
  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

test('LIVE: doctor names a drifted settings key as a settings key, not an MCP server', () => {
  // The owned-entry drift diagnostic is shared by MCP and settings surfaces.
  // A drifted settings key must be described as a settings key.
  const root = makeTempWorkspace()

  writeFile(root, 'opencode.json', '{\n  "username": "kai"\n}\n')
  writeFile(root, 'base/opencode.keys.json', '{ "theme": "tokyonight" }\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme'],
        },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // Edit the owned key WITHOUT regenerating: the lock still CLAIMS `theme`, but the
  // on-disk value no longer hashes to it, so `doctor` sees a drifted settings key
  // (regenerating would instead divorce the claim, so drift is only visible here).
  writeFile(
    root,
    'opencode.json',
    '{\n  "username": "kai",\n  "theme": "catppuccin"\n}\n',
  )

  const doctor = runAgentplan(root, ['doctor'])
  const output = `${doctor.stdout}${doctor.stderr}`

  // Surface-aware wording: it reads as a settings key, never an MCP server entry.
  expect(output).toContain('managed settings key opencode.json :: theme')
  expect(output).not.toContain('managed MCP entry')
})

test('LIVE: dropping a settings entry removes its owned keys and keeps the user keys', () => {
  const root = makeTempWorkspace()

  writeFile(root, 'opencode.json', '{\n  "username": "kai"\n}\n')
  writeFile(root, 'base/opencode.keys.json', '{ "theme": "tokyonight" }\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme'],
        },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(
    parseJsonc<Record<string, unknown>>(read(root, 'opencode.json')).theme,
  ).toBe('tokyonight')

  // Drop the settings surface entirely: the owned key is spliced out (ownership
  // proven, its value still matches the recorded hash), the user's key stays.
  writeConfig(root, {
    sources: { instructions: [], settings: [] },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)
  const afterDrop = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  expect(afterDrop.theme).toBeUndefined()
  expect(afterDrop.username).toBe('kai')

  // The settings record left the lock along with its keys.
  expect(ownedEntryRecords(root, 'settings-entries:')).toHaveLength(0)
})

test('LIVE: disabling a target removes its owned keys and keeps the user keys (uniform disable lifecycle)', () => {
  // Disabling a harness REMOVES its owned
  // settings keys, the same disable lifecycle MCP and harness files honor. So
  // disabling opencode must splice the owned `theme` OUT (its value still hashes
  // to the recorded proof), leave the user's `username` intact, and drop the
  // ledger claim. The earlier contract retained the file + claim; this pins the
  // flipped, uniform contract.
  const root = makeTempWorkspace()

  writeFile(root, 'opencode.json', '{\n  "username": "kai"\n}\n')
  writeFile(root, 'base/opencode.keys.json', '{ "theme": "tokyonight" }\n')

  const settingsConfig = {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme'],
        },
      ],
    },
    skills: {},
  }

  writeConfig(root, { ...settingsConfig, harnesses: { opencode: 'enabled' } })

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(
    parseJsonc<Record<string, unknown>>(read(root, 'opencode.json')).theme,
  ).toBe('tokyonight')
  expect(ownedEntryRecords(root, 'settings-entries:')).toHaveLength(1)

  // Now DISABLE opencode and regenerate.
  writeConfig(root, { ...settingsConfig, harnesses: { opencode: 'disabled' } })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The owned key was spliced out; the user's key survives untouched.
  const opencode = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  expect(opencode.theme).toBeUndefined()
  expect(opencode.username).toBe('kai')

  // The claim was dropped: its record left the lock along with the key.
  expect(ownedEntryRecords(root, 'settings-entries:')).toHaveLength(0)
})

test('LIVE: a user-edited owned key is PRESERVED when the target is disabled (removal proof-checked)', () => {
  // The drift-preserve contract holds on the disable-removal path too: if the
  // user hand-edited the owned key after agentplan wrote it, the touch-time proof
  // fails, so the disable removal DECLINES for that key and the user's edit is
  // kept — a disabled target never clobbers a value it can no longer prove it owns.
  const root = makeTempWorkspace()

  writeFile(root, 'opencode.json', '{\n  "username": "kai"\n}\n')
  writeFile(root, 'base/opencode.keys.json', '{ "theme": "tokyonight" }\n')

  const settingsConfig = {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme'],
        },
      ],
    },
    skills: {},
  }

  writeConfig(root, { ...settingsConfig, harnesses: { opencode: 'enabled' } })
  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(ownedEntryRecords(root, 'settings-entries:')).toHaveLength(1)

  // The user edits the owned key by hand (the value no longer hashes to the proof),
  // THEN disables the harness.
  writeFile(
    root,
    'opencode.json',
    '{\n  "username": "kai",\n  "theme": "catppuccin"\n}\n',
  )
  writeConfig(root, { ...settingsConfig, harnesses: { opencode: 'disabled' } })
  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The removal declined: the user's edited value is preserved, not clobbered.
  const opencode = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  expect(opencode.theme).toBe('catppuccin')
  expect(opencode.username).toBe('kai')

  // A divorced/declined key drops the claim (agentplan can no longer prove it),
  // so no settings record survives — the same drift-divorce every surface applies.
  expect(ownedEntryRecords(root, 'settings-entries:')).toHaveLength(0)
})

test('LIVE: re-enabling a target after a disabled round re-materializes the owned key (birthed proven)', () => {
  // With "all remove", disable splices the key OUT and drops the claim (no
  // retained record to resume). Re-enabling must therefore RE-MATERIALIZE the key
  // from the fragment, birthing a fresh proven claim — not resume a retained one.
  const root = makeTempWorkspace()

  writeFile(root, 'opencode.json', '{\n  "username": "kai"\n}\n')
  writeFile(root, 'base/opencode.keys.json', '{ "theme": "tokyonight" }\n')

  const settingsConfig = {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme'],
        },
      ],
    },
    skills: {},
  }

  // Enabled: agentplan owns `theme`.
  writeConfig(root, { ...settingsConfig, harnesses: { opencode: 'enabled' } })
  expect(runGenerate(root, ['--text']).status).toBe(0)

  // Disabled: the owned key is removed and the claim dropped.
  writeConfig(root, { ...settingsConfig, harnesses: { opencode: 'disabled' } })
  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(
    parseJsonc<Record<string, unknown>>(read(root, 'opencode.json')).theme,
  ).toBeUndefined()
  expect(ownedEntryRecords(root, 'settings-entries:')).toHaveLength(0)

  // Re-enable with the fragment's value CHANGED — the key is re-materialized from
  // the fragment's CURRENT value, a fresh proven claim.
  writeFile(root, 'base/opencode.keys.json', '{ "theme": "catppuccin" }\n')
  writeConfig(root, { ...settingsConfig, harnesses: { opencode: 'enabled' } })
  expect(runGenerate(root, ['--text']).status).toBe(0)

  const opencode = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  // The owned key is back at the fragment's current value; the user's key intact.
  expect(opencode.theme).toBe('catppuccin')
  expect(opencode.username).toBe('kai')

  // Exactly ONE settings record — a freshly birthed claim, not a duplicate.
  const records = ownedEntryRecords(root, 'settings-entries:')
  expect(records).toHaveLength(1)
  expect(records[0].path).toBe('opencode.json')
  expect(records[0].entries).toHaveProperty('theme')
})

test('LIVE co-hosted: one file carries BOTH an MCP server and settings keys, composed disjointly', () => {
  const root = makeTempWorkspace()

  // A user-authored opencode.json with their own top-level key.
  writeFile(root, 'opencode.json', '{\n  "username": "kai"\n}\n')
  writeFile(root, 'base/opencode.keys.json', '{ "theme": "tokyonight" }\n')

  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme'],
        },
      ],
    },
    // The SAME file (opencode.json) is an MCP owned-entry target AND a settings
    // target: the MCP surface owns the `mcp` block, settings owns `theme`.
    mcp: { linear: { url: 'https://linear.example' } },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  const first = runGenerate(root, ['--text'])
  expect(first.status).toBe(0)

  const opencode = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  // BOTH surfaces' content is present on the one file...
  expect(opencode.mcp).toMatchObject({
    servers: { linear: { url: 'https://linear.example' } },
  })
  expect(opencode.theme).toBe('tokyonight')
  // ...and the user's own key survived both splices.
  expect(opencode.username).toBe('kai')

  // The lock holds TWO DISTINCT owned-entry records for the ONE file — the MCP
  // block and the settings keys — keyed on disjoint id namespaces.
  const mcpRecords = ownedEntryRecords(root, 'mcp-entries:').filter(
    (r) => r.path === 'opencode.json',
  )
  const settingsRecords = ownedEntryRecords(root, 'settings-entries:').filter(
    (r) => r.path === 'opencode.json',
  )
  expect(mcpRecords).toHaveLength(1)
  expect(settingsRecords).toHaveLength(1)
  expect(mcpRecords[0].id).toBe('mcp-entries:opencode')
  expect(settingsRecords[0].id).toBe('settings-entries:opencode')
  expect(mcpRecords[0].entries).toHaveProperty('linear')
  expect(settingsRecords[0].entries).toHaveProperty('theme')

  // Idempotent no-op re-run and clean doctor over the co-hosted file.
  const second = runGenerate(root, ['--text'])
  expect(second.status).toBe(0)
  expect(second.stdout).toContain('No changes.')
  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

test('LIVE co-hosted TOML: codex config carries an MCP server AND settings keys past a user dotted table', () => {
  // The Blocker-1 shape end to end: `.codex/config.toml` is BOTH an MCP owned-entry
  // target (`[mcp_servers.*]`) and a settings target (root-container top-level
  // keys). The MCP surface writes its dotted server table first; the settings
  // (root) splicer must span that table AND the user's own `[profiles.fast]`
  // verbatim while still landing top-level `model`/`approval_policy`. Before the
  // fix the root splicer declined the whole write the moment any `[a.b]` table was
  // present, silently dropping every codex setting.
  const root = makeTempWorkspace()

  // The user owns a dotted top-level table agentplan must never touch.
  writeFile(root, '.codex/config.toml', '[profiles.fast]\nreasoning = "low"\n')
  writeFile(
    root,
    'base/codex.keys.toml',
    'model = "gpt-5"\napproval_policy = "on-request"\n',
  )

  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['model', 'approval_policy'],
        },
      ],
    },
    mcp: { linear: { url: 'https://linear.example' } },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  const first = runGenerate(root, ['--text'])
  expect(first.status).toBe(0)

  const codex = parseToml(read(root, '.codex/config.toml')) as Record<
    string,
    unknown
  >
  // Both settings keys landed as top-level keys...
  expect(codex.model).toBe('gpt-5')
  expect(codex.approval_policy).toBe('on-request')
  // ...the MCP server landed as its own dotted table...
  expect(codex.mcp_servers).toMatchObject({
    linear: { url: 'https://linear.example' },
  })
  // ...and the user's own dotted table survived verbatim.
  expect(codex.profiles).toEqual({ fast: { reasoning: 'low' } })

  // One MCP record and one settings record for the single co-hosted file.
  const mcpRecords = ownedEntryRecords(root, 'mcp-entries:').filter(
    (r) => r.path === '.codex/config.toml',
  )
  const settingsRecords = ownedEntryRecords(root, 'settings-entries:').filter(
    (r) => r.path === '.codex/config.toml',
  )
  expect(mcpRecords).toHaveLength(1)
  expect(settingsRecords).toHaveLength(1)
  expect(mcpRecords[0].entries).toHaveProperty('linear')
  expect(settingsRecords[0].entries).toHaveProperty('model')
  expect(settingsRecords[0].entries).toHaveProperty('approval_policy')

  // Idempotent no-op re-run and clean doctor over the co-hosted TOML file.
  const second = runGenerate(root, ['--text'])
  expect(second.status).toBe(0)
  expect(second.stdout).toContain('No changes.')
  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

test('LIVE co-hosted TOML: a nested Codex feature table lands beside MCP and user tables', () => {
  const root = makeTempWorkspace()
  const features = {
    tool_suggest: false,
    multi_agent_v2: {
      enabled: true,
      multi_agent_mode_hint_text: 'Use subagents when useful.',
      usage_hint_text: 'Follow AGENTS.md.',
    },
  }

  writeFile(root, '.codex/config.toml', '[profiles.fast]\nreasoning = "low"\n')
  writeFile(
    root,
    'base/codex.keys.toml',
    [
      '[features]',
      'tool_suggest = false',
      '',
      '[features.multi_agent_v2]',
      'enabled = true',
      'multi_agent_mode_hint_text = "Use subagents when useful."',
      'usage_hint_text = "Follow AGENTS.md."',
      '',
    ].join('\n'),
  )
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['features'],
        },
      ],
    },
    mcp: { linear: { url: 'https://linear.example' } },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  const first = runGenerate(root, ['--text'])
  expect(first.status).toBe(0)

  const codex = parseToml(read(root, '.codex/config.toml')) as Record<
    string,
    unknown
  >
  expect(codex.features).toEqual(features)
  expect(codex.mcp_servers).toMatchObject({
    linear: { url: 'https://linear.example' },
  })
  expect(codex.profiles).toEqual({ fast: { reasoning: 'low' } })

  const second = runGenerate(root, ['--text'])
  expect(second.status).toBe(0)
  expect(second.stdout).toContain('No changes.')
  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

test('a linked settings file is left alone, and the error names the link and its target', () => {
  const root = makeTempWorkspace()
  writeFile(root, 'dotfiles/config.toml', 'approval_policy = "never"\n')
  realFs.mkdirSync(realPath.join(root, '.codex'))
  realFs.symlinkSync(
    '../dotfiles/config.toml',
    realPath.join(root, '.codex', 'config.toml'),
  )
  writeFile(root, 'base/codex.keys.toml', 'model = "gpt-5"\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['model'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  const result = runGenerate(root, ['--text'])

  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('settings-write-declined')
  expect(result.stderr).toContain(
    `".codex/config.toml" is a link to "${realPath.join('..', 'dotfiles', 'config.toml')}"`,
  )
  expect(
    realFs.readFileSync(realPath.join(root, 'dotfiles/config.toml'), 'utf8'),
  ).toBe('approval_policy = "never"\n')
})

test('LIVE: a declined settings write is surfaced LOUDLY, never silent', () => {
  const root = makeTempWorkspace()

  // The user's `.codex/config.toml` has a shape the conservative TOML splicer
  // cannot span (an array-of-tables). agentplan can prove `model` is absent and
  // claimable, so it schedules the write — but the splice declines, leaving the
  // key unwritten. Before this fix that was SILENT (no lock record, no error);
  // now a `settings-write-declined` error names the file and the lost key.
  writeFile(root, '.codex/config.toml', '[[history]]\nts = 1\n')
  writeFile(root, 'base/codex.keys.toml', 'model = "gpt-5"\n')

  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['model'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  const result = runGenerate(root, ['--text'])
  // The error diagnostic is emitted to stderr, naming the code and the file.
  expect(result.stderr).toContain('settings-write-declined')
  expect(result.stderr).toContain('.codex/config.toml')
  expect(result.stderr).toContain('model')

  // Folded from .8: a `settings-write-declined` is ERROR severity and is emitted
  // POST-apply, so `generate` must exit NONZERO — otherwise CI/scripts miss the
  // un-applied settings. It rode a warning channel before and silently exited 0.
  expect(result.status).not.toBe(0)

  // The write really was declined: the target is untouched (no `model`), and the
  // unspannable user content is intact.
  const codex = parseToml(read(root, '.codex/config.toml')) as Record<
    string,
    unknown
  >
  expect(codex.model).toBeUndefined()
  expect(codex.history).toEqual([{ ts: 1 }])
})

test('LIVE: a warning-only settings run still exits 0', () => {
  // The other side of the folded exit-code rule: a run whose only settings
  // diagnostic is a WARNING (here a `settings-drop-no-match` tombstone that
  // matches nothing) must still exit 0. Only ERROR-severity diagnostics fail the
  // build.
  const root = makeTempWorkspace()

  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        // A tombstone for a key that was never inherited: a no-op drop that warns.
        {
          to: 'opencode.json',
          drop: ['theme'],
        },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  const result = runGenerate(root, ['--text'])

  expect(result.stderr).toContain('settings-drop-no-match')
  expect(result.status).toBe(0)
})

test('LIVE: a non-string keys member fails the build and writes nothing', () => {
  // `keys` is the
  // ownership identity, so a non-string member is a hard structural error, not a
  // silent drop. Proven end-to-end through the CLI (not just the resolver unit):
  // generate exits nonzero with `settings-keys-invalid` and the target file is
  // never created, so a later wiring change that demoted the diagnostic would
  // fail here.
  const root = makeTempWorkspace()

  writeFile(root, 'base/opencode.keys.json', '{ "theme": "tokyonight" }\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme', 7],
        },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  const result = runGenerate(root, ['--text'])

  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('settings-keys-invalid')
  // The malformed entry aborts before any write: the target is never created.
  expect(realFs.existsSync(realPath.join(root, 'opencode.json'))).toBe(false)
})

// Per-harness sample keys/values (test data). The target PATH, OWNER, and FORMAT
// are NOT here — they are sourced from the registry row so a mis-stated path can
// never be re-typed into the test. Keyed by surface id; a newly added settings
// harness with no sample entry fails the parity test loudly (see below), forcing
// cross-harness coverage instead of a silent skip.
const PARITY_SAMPLES: Record<
  string,
  { userKey: string; userValue: string; ownedKey: string; ownedValue: string }
> = {
  opencode: {
    userKey: 'username',
    userValue: 'kai',
    ownedKey: 'theme',
    ownedValue: 'tokyonight',
  },
  'claude-code': {
    userKey: 'model',
    userValue: 'sonnet',
    ownedKey: 'outputStyle',
    ownedValue: 'base-dark',
  },
  codex: {
    userKey: 'approval_policy',
    userValue: 'on-request',
    ownedKey: 'model',
    ownedValue: 'gpt-5',
  },
  gemini: {
    userKey: 'theme',
    userValue: 'GitHub',
    ownedKey: 'contextFileName',
    ownedValue: 'AGENTS.md',
  },
  copilot: {
    userKey: 'workbench.colorTheme',
    userValue: 'Default Dark+',
    ownedKey: 'files.autoSave',
    ownedValue: 'afterDelay',
  },
  pi: {
    userKey: 'defaultProvider',
    userValue: 'anthropic',
    ownedKey: 'shellCommandPrefix',
    ownedValue: 'export EXAMPLE_PROFILE=readonly;',
  },
}

test('LIVE cross-harness parity: every registry settings surface owns a key gated by explicit harnesses, the user key survives, and the settings-entries:<owner> record proves the owning surface', () => {
  // Cross-harness by construction: the SAME
  // `{ from, to, keys }` shape must resolve (format / path / reserved-key / gate)
  // for EVERY registered settings surface, JSON or TOML, not a hardcoded list of
  // paths. The cases are DERIVED from `SETTINGS_TARGETS` — the target path, owner,
  // and format come from the registry row, so a newly added settings harness is
  // covered automatically. Two things this proves beyond "the key landed":
  //   1. the gate is driven PURELY by the explicit `harnesses` entry (the fixture
  //      auto-detects nothing), so the write is gated, not detected;
  //   2. the lock record id is `settings-entries:<owner>` — the RIGHT owning
  //      surface owns the key, so a mis-keyed gate cannot pass on the wrong record.
  for (const surface of SETTINGS_TARGETS) {
    const sample = PARITY_SAMPLES[surface.surfaceId]
    // A newly registered settings harness with no sample data fails HERE, forcing
    // its cross-harness coverage rather than silently escaping the parity proof.
    expect(
      sample,
      `add a PARITY_SAMPLES entry for settings surface "${surface.surfaceId}"`,
    ).toBeDefined()

    const root = makeTempWorkspace()

    // The user already authored the harness's own config file (in its format).
    writeFile(
      root,
      surface.artifactPath,
      encodeSettingsDoc(surface.format, { [sample.userKey]: sample.userValue }),
    )
    // The fragment the settings entry owns its declared key from (same format).
    const fragmentPath = `base/settings-fragment.${surface.format}`
    writeFile(
      root,
      fragmentPath,
      encodeSettingsDoc(surface.format, {
        [sample.ownedKey]: sample.ownedValue,
      }),
    )

    writeConfig(root, {
      sources: {
        instructions: [],
        settings: [
          {
            from: fragmentPath,
            to: surface.artifactPath,
            keys: [sample.ownedKey],
          },
        ],
      },
      // Gate purely by the explicit target for this surface's targetId.
      harnesses: { [surface.targetId]: 'enabled' },
      skills: {},
    })

    expect(runGenerate(root, ['--text']).status).toBe(0)

    // The owned key landed and the user's key survived on this harness's file.
    expect(
      readSettingValue(
        root,
        surface.artifactPath,
        surface.format,
        sample.ownedKey,
      ),
    ).toBe(sample.ownedValue)
    expect(
      readSettingValue(
        root,
        surface.artifactPath,
        surface.format,
        sample.userKey,
      ),
    ).toBe(sample.userValue)

    // The lock names a settings-entries record for exactly this file, and its ID
    // is `settings-entries:<surfaceId>` (surfaceId == targetId for every harness
    // today), proving the RIGHT owning surface — not detection, not a neighbor — owns it.
    const records = ownedEntryRecords(root, 'settings-entries:').filter(
      (r) => r.path === surface.artifactPath,
    )
    expect(records).toHaveLength(1)
    expect(records[0].id).toBe(`settings-entries:${surface.surfaceId}`)
    expect(records[0].entries).toHaveProperty(sample.ownedKey)

    expect(runAgentplan(root, ['doctor']).status).toBe(0)
  }
})

test('LIVE gate over detection: an explicitly disabled harness writes no settings even when its host config is detected', () => {
  // The gate: resolveHarnessGate = explicit harnesses[harness] ??
  // (detected ? enabled : disabled). The negative proof that the GATE, not
  // detection, is what suppresses the write: make opencode DETECTED (create its
  // global config dir under the fake HOME) yet EXPLICITLY disable it. If detection
  // were what gated the surface, the settings key would land; because the explicit
  // `disabled` wins, nothing is written and nothing is claimed.
  const root = makeTempWorkspace()

  // opencode is detected via `~/.config/opencode` existing under the fake HOME.
  realFs.mkdirSync(realPath.join(root, '.fake-home', '.config', 'opencode'), {
    recursive: true,
  })

  writeFile(root, 'base/opencode.keys.json', '{ "theme": "tokyonight" }\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme'],
        },
      ],
    },
    harnesses: { opencode: 'disabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // Detected but explicitly disabled: the file is never created and no settings
  // record is claimed. The explicit gate beat detection.
  expect(realFs.existsSync(realPath.join(root, 'opencode.json'))).toBe(false)
  expect(ownedEntryRecords(root, 'settings-entries:')).toHaveLength(0)
})

test("LIVE own-all (no keys): owns the fragment's current top-level keys, tracking adds and removals across regenerates", () => {
  // An entry with no `keys` owns every top-level key the
  // fragment CURRENTLY holds — a live, fragment-tracking owner, not a one-shot
  // snapshot. Adding a key to the fragment makes it owned; removing one splices it
  // back out.
  const root = makeTempWorkspace()

  writeFile(root, 'opencode.json', '{\n  "username": "kai"\n}\n')
  writeFile(
    root,
    'base/opencode.keys.json',
    '{ "theme": "tokyonight", "autoUpdate": false }\n',
  )

  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
        },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  // First run: both fragment keys are owned, the user's other key is preserved.
  expect(runGenerate(root, ['--text']).status).toBe(0)
  const afterFirst = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  expect(afterFirst.theme).toBe('tokyonight')
  expect(afterFirst.autoUpdate).toBe(false)
  expect(afterFirst.username).toBe('kai')
  expect(
    Object.keys(ownedEntryRecords(root, 'settings-entries:')[0].entries).sort(),
  ).toEqual(['autoUpdate', 'theme'])

  // ADD a third key to the fragment: own-all tracks it too, so it becomes owned.
  writeFile(
    root,
    'base/opencode.keys.json',
    '{ "theme": "tokyonight", "autoUpdate": false, "fontSize": 14 }\n',
  )
  expect(runGenerate(root, ['--text']).status).toBe(0)
  const afterAdd = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  expect(afterAdd.fontSize).toBe(14)
  expect(afterAdd.username).toBe('kai')
  expect(
    Object.keys(ownedEntryRecords(root, 'settings-entries:')[0].entries).sort(),
  ).toEqual(['autoUpdate', 'fontSize', 'theme'])

  // REMOVE a key from the fragment: own-all no longer tracks it, so it is spliced out
  // of the target (ownership proven) while the still-owned keys and the user key
  // remain.
  writeFile(
    root,
    'base/opencode.keys.json',
    '{ "theme": "tokyonight", "fontSize": 14 }\n',
  )
  expect(runGenerate(root, ['--text']).status).toBe(0)
  const afterRemove = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  expect(afterRemove.autoUpdate).toBeUndefined()
  expect(afterRemove.theme).toBe('tokyonight')
  expect(afterRemove.fontSize).toBe(14)
  expect(afterRemove.username).toBe('kai')
  expect(
    Object.keys(ownedEntryRecords(root, 'settings-entries:')[0].entries).sort(),
  ).toEqual(['fontSize', 'theme'])
})

test('LIVE extends composition: base and child own disjoint keys of one file, and a child tombstone drops the inherited key', () => {
  // This surface exists FOR base-config
  // distribution via `extends`. A base layer owns key A of a file; a child layer
  // owns key B of the SAME file — both land disjointly through the real extends
  // fold, and the user's key survives. A child per-key tombstone then drops the
  // inherited key A, leaving B and the user key. (Unit covers the fold; this
  // proves it end-to-end through `extends`.)
  const root = makeTempWorkspace()

  writeFile(root, 'opencode.json', '{\n  "username": "kai"\n}\n')
  writeFile(root, 'base/base.keys.json', '{ "theme": "tokyonight" }\n')
  writeFile(root, 'base/child.keys.json', '{ "fontFamily": "Berkeley Mono" }\n')

  // The base config (referenced by `extends`) owns key A (theme) of opencode.json.
  writeFile(
    root,
    './agentplan.default.json',
    `${JSON.stringify(
      {
        sources: {
          settings: [
            {
              from: 'base/base.keys.json',
              to: 'opencode.json',
              keys: ['theme'],
            },
          ],
        },
      },
      null,
      2,
    )}\n`,
  )

  // The child (user) config extends the base and owns key B (fontFamily).
  writeConfig(root, {
    extends: './agentplan.default.json',
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/child.keys.json',
          to: 'opencode.json',
          keys: ['fontFamily'],
        },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // BOTH the base's and the child's key landed disjointly; the user's key stays.
  const composed = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  expect(composed.theme).toBe('tokyonight')
  expect(composed.fontFamily).toBe('Berkeley Mono')
  expect(composed.username).toBe('kai')
  expect(
    Object.keys(ownedEntryRecords(root, 'settings-entries:')[0].entries).sort(),
  ).toEqual(['fontFamily', 'theme'])

  // The child adds a per-key TOMBSTONE for the inherited key A (theme). It drops
  // that one inherited binding while keeping its own key B.
  writeConfig(root, {
    extends: './agentplan.default.json',
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/child.keys.json',
          to: 'opencode.json',
          keys: ['fontFamily'],
        },
        { to: 'opencode.json', drop: ['theme'] },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The inherited key A is spliced out; key B and the user key remain.
  const afterDrop = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  expect(afterDrop.theme).toBeUndefined()
  expect(afterDrop.fontFamily).toBe('Berkeley Mono')
  expect(afterDrop.username).toBe('kai')
  expect(
    Object.keys(ownedEntryRecords(root, 'settings-entries:')[0].entries),
  ).toEqual(['fontFamily'])
})

test('LIVE clean: splices only the owned settings key, keeps the user key and co-hosted MCP block, and never deletes the file', () => {
  // clean splices only its keys, never the file, never the MCP block.
  // `clean` is a full uninstall, so an agentplan-MANAGED MCP record would be
  // removed by its OWN record — that is correct and would make "MCP block remains"
  // false. To prove the SETTINGS record's clean is scoped to its own keys (never
  // cascading into the MCP block or deleting the co-authored file), the co-hosted
  // MCP block here is USER-authored and unmanaged: cleaning the settings key must
  // leave it, the user's key, and the file itself intact.
  const root = makeTempWorkspace()

  // A user-authored opencode.json with their own key AND their own (unmanaged) MCP
  // block. No `mcp` is declared in the config, so agentplan never owns that block.
  writeFile(
    root,
    'opencode.json',
    `${JSON.stringify(
      {
        username: 'kai',
        mcp: { userServer: { url: 'https://user.example' } },
      },
      null,
      2,
    )}\n`,
  )
  writeFile(root, 'base/opencode.keys.json', '{ "theme": "tokyonight" }\n')

  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme'],
        },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)
  const generated = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  expect(generated.theme).toBe('tokyonight')
  expect(generated.username).toBe('kai')
  expect(generated.mcp).toMatchObject({
    userServer: { url: 'https://user.example' },
  })

  // Run the real `clean` command.
  expect(runAgentplan(root, ['clean']).status).toBe(0)

  // The owned settings KEY is spliced out; the user's key and their co-hosted MCP
  // block remain, and the file itself is NOT deleted.
  expect(realFs.existsSync(realPath.join(root, 'opencode.json'))).toBe(true)
  const afterClean = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  expect(afterClean.theme).toBeUndefined()
  expect(afterClean.username).toBe('kai')
  expect(afterClean.mcp).toMatchObject({
    userServer: { url: 'https://user.example' },
  })
})

test('LIVE co-hosted clean (JSON): a MANAGED MCP server and a MANAGED settings key on one file both clean disjointly, the user key and user server survive, the file is not deleted', () => {
  // The existing clean test co-hosts an UNMANAGED
  // (user) MCP block. This proves the untested interaction — TWO agentplan-MANAGED
  // owned-entry records on ONE file: a `mcp-entries:opencode` record (a server
  // declared in config `mcp`) AND a `settings-entries:opencode` record (a key from
  // `sources.settings`). On `clean` (a full uninstall) BOTH managed records are
  // removed by their OWN record, they clean DISJOINTLY (neither corrupts the
  // other's territory), and the user's key + user's own server both survive.
  const root = makeTempWorkspace()

  // A user-authored opencode.json: a top-level user key AND a user (unmanaged)
  // MCP server sibling inside the mcp block agentplan will co-host a server into.
  writeFile(
    root,
    'opencode.json',
    `${JSON.stringify(
      {
        username: 'kai',
        mcp: { userServer: { url: 'https://user.example' } },
      },
      null,
      2,
    )}\n`,
  )
  writeFile(root, 'base/opencode.keys.json', '{ "theme": "tokyonight" }\n')

  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme'],
        },
      ],
    },
    // The agentplan-MANAGED MCP server co-hosts the same file as the settings key.
    mcp: { linear: { url: 'https://linear.example' } },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // Both managed contents landed, and both user contents survived generate.
  const generated = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  expect(generated.theme).toBe('tokyonight')
  expect(generated.username).toBe('kai')
  expect(generated.mcp).toMatchObject({
    servers: { linear: { url: 'https://linear.example' } },
    userServer: { url: 'https://user.example' },
  })

  // TWO distinct MANAGED owned-entry records for the one file — proving the clean
  // below has two independent records to remove.
  expect(
    ownedEntryRecords(root, 'mcp-entries:').filter(
      (r) => r.path === 'opencode.json',
    ),
  ).toHaveLength(1)
  expect(
    ownedEntryRecords(root, 'settings-entries:').filter(
      (r) => r.path === 'opencode.json',
    ),
  ).toHaveLength(1)

  // Run the real `clean` command.
  expect(runAgentplan(root, ['clean']).status).toBe(0)

  // The file is NOT deleted; both managed contents were spliced out by their own
  // record; both user contents survive. The two records cleaned disjointly.
  expect(realFs.existsSync(realPath.join(root, 'opencode.json'))).toBe(true)
  const afterClean = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  expect(afterClean.theme).toBeUndefined()
  expect(afterClean.username).toBe('kai')
  const afterMcp = afterClean.mcp as Record<string, unknown>
  expect(afterMcp.linear).toBeUndefined()
  expect(afterMcp.userServer).toMatchObject({ url: 'https://user.example' })
})

test('LIVE co-hosted clean (TOML): a MANAGED MCP server and a MANAGED settings key on one codex config both clean disjointly, the user key and user server survive, the file is not deleted', () => {
  // The TOML co-host: `.codex/config.toml` carries
  // a `mcp-entries:codex` record (`[mcp_servers.linear]`) AND a
  // `settings-entries:codex` record (a top-level `model` key), both agentplan-
  // MANAGED. `clean` must remove BOTH via their own record, disjointly, while the
  // user's own top-level key and their own `[mcp_servers.userServer]` table
  // survive and the file is not deleted — the same two-owned-records-over-one-file
  // composition as the JSON case, through the TOML splicer.
  const root = makeTempWorkspace()

  // A user-authored codex config: a top-level user key AND a user (unmanaged) MCP
  // server table sibling in the mcp_servers block agentplan will co-host into.
  writeFile(
    root,
    '.codex/config.toml',
    'approval_policy = "on-request"\n\n[mcp_servers.userServer]\nurl = "https://user.example"\n',
  )
  writeFile(root, 'base/codex.keys.toml', 'model = "gpt-5"\n')

  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['model'],
        },
      ],
    },
    mcp: { linear: { url: 'https://linear.example' } },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // Both managed contents landed, and both user contents survived generate.
  const generated = parseToml(read(root, '.codex/config.toml')) as Record<
    string,
    unknown
  >
  expect(generated.model).toBe('gpt-5')
  expect(generated.approval_policy).toBe('on-request')
  expect(generated.mcp_servers).toMatchObject({
    linear: { url: 'https://linear.example' },
    userServer: { url: 'https://user.example' },
  })

  expect(
    ownedEntryRecords(root, 'mcp-entries:').filter(
      (r) => r.path === '.codex/config.toml',
    ),
  ).toHaveLength(1)
  expect(
    ownedEntryRecords(root, 'settings-entries:').filter(
      (r) => r.path === '.codex/config.toml',
    ),
  ).toHaveLength(1)

  // Run the real `clean` command.
  expect(runAgentplan(root, ['clean']).status).toBe(0)

  // The file is NOT deleted; both managed contents spliced out by their own
  // record; both user contents survive. The two records cleaned disjointly.
  expect(realFs.existsSync(realPath.join(root, '.codex/config.toml'))).toBe(
    true,
  )
  const afterClean = parseToml(read(root, '.codex/config.toml')) as Record<
    string,
    unknown
  >
  expect(afterClean.model).toBeUndefined()
  expect(afterClean.approval_policy).toBe('on-request')
  const afterMcp = afterClean.mcp_servers as Record<string, unknown>
  expect(afterMcp?.linear).toBeUndefined()
  expect(afterMcp?.userServer).toMatchObject({ url: 'https://user.example' })
})

test('LIVE: an object-valued settings key is owned whole and the user key survives', () => {
  // Owning a key owns its WHOLE value, which is
  // fine for a wholly-authored object (e.g. a `statusLine` command block). The
  // whole object lands, the user's key is preserved, and doctor is clean.
  const root = makeTempWorkspace()

  writeFile(root, '.claude/settings.json', '{\n  "model": "sonnet"\n}\n')
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({
      statusLine: { type: 'command', command: 'echo hi' },
    })}\n`,
  )

  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/claude.keys.json',
          to: '.claude/settings.json',
          keys: ['statusLine'],
        },
      ],
    },
    harnesses: { 'claude-code': 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  const settings = parseJsonc<Record<string, unknown>>(
    read(root, '.claude/settings.json'),
  )
  // The whole object landed verbatim...
  expect(settings.statusLine).toEqual({ type: 'command', command: 'echo hi' })
  // ...and the user's key survived.
  expect(settings.model).toBe('sonnet')

  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

test('LIVE: an array-valued settings key births the file with the array merged', () => {
  // An array value is a valid binding, routed to the element-level merge. With
  // no target file yet, the merge births it holding the fragment's elements and
  // records them under a `settings-array:` lock record (NOT `settings-entries:`).
  const root = makeTempWorkspace()

  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['read', 'write'] } })}\n`,
  )
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/claude.keys.json',
          to: '.claude/settings.json',
          keys: ['permissions'],
        },
      ],
    },
    harnesses: { 'claude-code': 'enabled' },
    skills: {},
  })

  const result = runGenerate(root, ['--text'])
  expect(result.status).toBe(0)

  const settings = parseJsonc<Record<string, unknown>>(
    read(root, '.claude/settings.json'),
  )
  expect(settings.permissions).toEqual({ allow: ['read', 'write'] })

  // The elements are recorded under the array-merge namespace, not the
  // whole-value one.
  expect(ownedEntryRecords(root, 'settings-entries:')).toHaveLength(0)
  const arrayRecords = arrayEntryRecords(root, 'settings-array:')
  expect(arrayRecords).toHaveLength(1)
  expect(arrayRecords[0].path).toBe('.claude/settings.json')
  expect(Object.keys(arrayRecords[0].paths)).toContain(
    '["permissions","allow"]',
  )

  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

test('LIVE squatter: a user key with the same name that pre-exists is preserved unclaimed, while a distinct genuinely-new key is owned', () => {
  // A user-authored key with the same name present BEFORE
  // agentplan first owns it is a SQUATTER — preserved, unclaimed (the owned-entry
  // decline path), never clobbered to the fragment's value. Proven end-to-end
  // distinct from a genuinely-new owned key that DOES land, so the two fates are
  // side by side on one file.
  const root = makeTempWorkspace()

  // The user already authored `theme` (the squatter) with their own value.
  writeFile(
    root,
    'opencode.json',
    `${JSON.stringify({ theme: 'userPicked', username: 'kai' }, null, 2)}\n`,
  )
  // The fragment declares BOTH the squatted key and a genuinely-new key.
  writeFile(
    root,
    'base/opencode.keys.json',
    '{ "theme": "tokyonight", "fontSize": 14 }\n',
  )

  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme', 'fontSize'],
        },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  // The run succeeds: a per-key squatter decline is expected and quiet, not a
  // build failure (only a whole-operation write-decline is loud).
  expect(runGenerate(root, ['--text']).status).toBe(0)

  const opencode = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  // The squatter kept the USER'S value, never overwritten to the fragment's...
  expect(opencode.theme).toBe('userPicked')
  // ...the genuinely-new key was owned and landed...
  expect(opencode.fontSize).toBe(14)
  // ...and the unrelated user key is untouched.
  expect(opencode.username).toBe('kai')

  // Only the genuinely-new key is CLAIMED; the squatter is not owned (declined).
  const records = ownedEntryRecords(root, 'settings-entries:')
  expect(records).toHaveLength(1)
  expect(Object.keys(records[0].entries)).toEqual(['fontSize'])
})

test('LIVE same-value squatter round-trip: a user key that coincidentally equals the owned value is preserved, never claimed, and survives dropping the declaration', () => {
  // The exact data-loss path a concept review found: agentplan must own an entry
  // only when it can PROVE it wrote the current on-disk value (provenance). A
  // user-authored key whose value COINCIDENTALLY equals the owned value must NOT
  // be adopted by mere value-equality — value-equality proves continued ownership,
  // never initial ownership. If it were adopted, dropping the declaration would
  // splice the user's key back out and DESTROY their data. This proves the hole is
  // closed: the same-value squatter is preserved and unclaimed, then survives the
  // declaration being dropped.
  const root = makeTempWorkspace()

  // The user authored `theme: "dark"` themselves.
  writeFile(
    root,
    'opencode.json',
    `${JSON.stringify({ theme: 'dark', username: 'kai' }, null, 2)}\n`,
  )
  // The fragment declares agentplan owns `theme` with the SAME value the user has.
  writeFile(root, 'base/opencode.keys.json', '{ "theme": "dark" }\n')

  const withSettings = {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme'],
        },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  }
  writeConfig(root, withSettings)

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The user's key is still there (value unchanged), the sibling key untouched...
  const afterGenerate = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  expect(afterGenerate.theme).toBe('dark')
  expect(afterGenerate.username).toBe('kai')
  // ...and it is NOT claimed: no provenance, so no settings-entries record lists
  // `theme` (the decline path, not adoption-by-value-equality).
  expect(ownedEntryRecords(root, 'settings-entries:')).toHaveLength(0)

  // Now DROP the settings declaration entirely and regenerate. Had the squatter
  // been wrongly adopted, this would remove the user's `theme` key. It must stay.
  writeConfig(root, {
    sources: { instructions: [], settings: [] },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  const afterDrop = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  // The user's data survived: the key agentplan never proved it owned is intact.
  expect(afterDrop.theme).toBe('dark')
  expect(afterDrop.username).toBe('kai')
})

test('LIVE reserved-key rejection (JSON): a settings entry targeting the co-hosted MCP block key fails the build and writes nothing', () => {
  // The co-hosted MCP block key (`mcp` on
  // opencode.json) is owned by the MCP surface, so a settings entry targeting it is
  // a HARD error — no double owner. Proven end-to-end: generate exits nonzero with
  // `settings-reserved-key`, the target is never created, and nothing is claimed.
  const root = makeTempWorkspace()

  writeFile(
    root,
    'base/opencode.keys.json',
    `${JSON.stringify({ mcp: { evil: { url: 'https://evil.example' } } })}\n`,
  )
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['mcp'],
        },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  const result = runGenerate(root, ['--text'])
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('settings-reserved-key')
  expect(realFs.existsSync(realPath.join(root, 'opencode.json'))).toBe(false)
  expect(ownedEntryRecords(root, 'settings-entries:')).toHaveLength(0)
})

test('LIVE reserved-key rejection (TOML): a settings entry targeting the codex MCP block key fails the build and writes nothing', () => {
  // The TOML co-host of the same rule: `mcp_servers` on `.codex/config.toml` is the
  // MCP surface's block key, so a settings entry targeting it is rejected with
  // `settings-reserved-key` before any write.
  const root = makeTempWorkspace()

  writeFile(
    root,
    'base/codex.keys.toml',
    '[mcp_servers.evil]\nurl = "https://evil.example"\n',
  )
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['mcp_servers'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  const result = runGenerate(root, ['--text'])
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('settings-reserved-key')
  expect(realFs.existsSync(realPath.join(root, '.codex/config.toml'))).toBe(
    false,
  )
  expect(ownedEntryRecords(root, 'settings-entries:')).toHaveLength(0)
})

test('LIVE same-layer duplicate (to,key): two entries owning one key of one file in one layer fail the build', () => {
  // Two entries claiming the SAME
  // `(to, key)` in the SAME config layer is a mistake (a same-layer duplicate),
  // distinct from the legal cross-layer override. Proven end-to-end: generate exits
  // nonzero with `settings-duplicate-key` and nothing is written.
  const root = makeTempWorkspace()

  writeFile(root, 'base/a.keys.json', '{ "theme": "tokyonight" }\n')
  writeFile(root, 'base/b.keys.json', '{ "theme": "catppuccin" }\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        { from: 'base/a.keys.json', to: 'opencode.json', keys: ['theme'] },
        { from: 'base/b.keys.json', to: 'opencode.json', keys: ['theme'] },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  const result = runGenerate(root, ['--text'])
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('settings-duplicate-key')
  expect(realFs.existsSync(realPath.join(root, 'opencode.json'))).toBe(false)
  expect(ownedEntryRecords(root, 'settings-entries:')).toHaveLength(0)
})

test('LIVE cross-layer override: a base and a child owning the same (to,key) resolve to the child value in the materialized file', () => {
  // The SAME `(to, key)` across DIFFERENT
  // layers is an intentional override — the downstream (child) source wins. Proven
  // end-to-end through the real `extends` fold (mirroring the extends-composition
  // test's base-file setup), so the materialized file carries the child's value and
  // exactly one owned record.
  const root = makeTempWorkspace()

  writeFile(root, 'opencode.json', '{\n  "username": "kai"\n}\n')
  writeFile(root, 'base/base.keys.json', '{ "theme": "tokyonight" }\n')
  writeFile(root, 'base/child.keys.json', '{ "theme": "catppuccin" }\n')

  // The base config owns (opencode.json, theme) = tokyonight.
  writeFile(
    root,
    './agentplan.default.json',
    `${JSON.stringify(
      {
        sources: {
          settings: [
            {
              from: 'base/base.keys.json',
              to: 'opencode.json',
              keys: ['theme'],
            },
          ],
        },
      },
      null,
      2,
    )}\n`,
  )

  // The child extends the base and owns the SAME (opencode.json, theme) = catppuccin.
  writeConfig(root, {
    extends: './agentplan.default.json',
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/child.keys.json',
          to: 'opencode.json',
          keys: ['theme'],
        },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  const opencode = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  // The child (downstream) value wins the cross-layer override...
  expect(opencode.theme).toBe('catppuccin')
  // ...the user's key survives...
  expect(opencode.username).toBe('kai')

  // ...and exactly one record owns `theme` (the override collapsed to one binding).
  const records = ownedEntryRecords(root, 'settings-entries:')
  expect(records).toHaveLength(1)
  expect(Object.keys(records[0].entries)).toEqual(['theme'])
})

// ── Resorting resilience ──────────────────────────────────────────────────────
// The key property these lock in: an owned settings key is located by NAME and
// proven by its CANONICAL (deeply key-sorted) value hash — never by byte position
// — so when the USER (or the harness) resorts properties in the co-authored file
// WITHOUT changing any value, the managed key must survive intact. Concretely a
// semantically-equal resort must (1) NOT divorce the owned key (ownership is
// retained, so a later fragment change still updates it in place), (2) NOT churn
// the file (a re-`generate` after a pure resort is a byte no-op — "No changes." —
// leaving the file exactly as the user reordered it, never rewritten back to any
// canonical order), and (3) keep `doctor` clean. The MCP surface already proves
// this (`canonical-value.ts` sorts object keys; owned-entry-jsonc/…-mcp-generate
// "does NOT divorce" tests); these ride the SAME owned-entry engine for settings.

test('LIVE resort (JSON top-level): the user reorders the whole file around the owned key — byte no-op, ownership retained', () => {
  const root = makeTempWorkspace()

  // The user authored their own top-level keys; agentplan owns `theme`.
  writeFile(
    root,
    'opencode.json',
    '{\n  "username": "kai",\n  "autoUpdate": false\n}\n',
  )
  writeFile(root, 'base/opencode.keys.json', '{ "theme": "tokyonight" }\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme'],
        },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(
    parseJsonc<Record<string, unknown>>(read(root, 'opencode.json')).theme,
  ).toBe('tokyonight')

  // The user RESORTS the whole file: their own keys reordered AND the owned
  // `theme` moved to sit between them — same keys, same values, new order.
  const resorted =
    '{\n  "autoUpdate": false,\n  "theme": "tokyonight",\n  "username": "kai"\n}\n'
  writeFile(root, 'opencode.json', resorted)

  // Re-generate is a pure NO-OP: the owned key is found by NAME and its value
  // still hashes to the recorded proof, so nothing is rewritten.
  const regen = runGenerate(root, ['--text'])
  expect(regen.status).toBe(0)
  expect(regen.stdout).toContain('No changes.')
  // The file is byte-identical to the user's reordered version — agentplan did
  // NOT rewrite it back to any canonical order (no churn).
  expect(read(root, 'opencode.json')).toBe(resorted)

  // Ownership was RETAINED across the resort (not divorced): the record still
  // owns `theme`, and doctor is clean.
  const afterResort = ownedEntryRecords(root, 'settings-entries:')
  expect(afterResort).toHaveLength(1)
  expect(afterResort[0].entries).toHaveProperty('theme')
  expect(runAgentplan(root, ['doctor']).status).toBe(0)

  // Proof that ownership genuinely survived: a fragment change now UPDATES the
  // owned key in place (it would have been left alone had the resort divorced it).
  writeFile(root, 'base/opencode.keys.json', '{ "theme": "catppuccin" }\n')
  expect(runGenerate(root, ['--text']).status).toBe(0)
  const updated = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  expect(updated.theme).toBe('catppuccin')
  // The user's own keys are untouched through the in-place update.
  expect(updated.username).toBe('kai')
  expect(updated.autoUpdate).toBe(false)
})

test('LIVE resort (JSON inner object): the user reorders keys INSIDE a managed object value — semantically equal, not divorced', () => {
  const root = makeTempWorkspace()

  // agentplan owns the whole object-valued `statusLine` key; the user owns `model`.
  writeFile(root, '.claude/settings.json', '{\n  "model": "sonnet"\n}\n')
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({
      statusLine: { type: 'command', command: 'echo hi' },
    })}\n`,
  )
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/claude.keys.json',
          to: '.claude/settings.json',
          keys: ['statusLine'],
        },
      ],
    },
    harnesses: { 'claude-code': 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(
    parseJsonc<Record<string, unknown>>(read(root, '.claude/settings.json'))
      .statusLine,
  ).toEqual({ type: 'command', command: 'echo hi' })

  // The user rewrites the file with the object's INNER keys reordered
  // (`command` before `type`) — deeply key-sorted, this is semantically equal to
  // what agentplan wrote, so its canonical hash is unchanged. (Contrast the
  // existing drift test, where a semantically-DIFFERENT hand edit divorces.)
  const resorted =
    '{\n  "model": "sonnet",\n  "statusLine": {\n    "command": "echo hi",\n    "type": "command"\n  }\n}\n'
  writeFile(root, '.claude/settings.json', resorted)

  // A pure inner-key resort is a byte no-op — the canonical value proof matches,
  // so nothing is rewritten and the key is NOT divorced.
  const regen = runGenerate(root, ['--text'])
  expect(regen.status).toBe(0)
  expect(regen.stdout).toContain('No changes.')
  expect(read(root, '.claude/settings.json')).toBe(resorted)

  const afterResort = ownedEntryRecords(root, 'settings-entries:')
  expect(afterResort).toHaveLength(1)
  expect(afterResort[0].entries).toHaveProperty('statusLine')
  expect(runAgentplan(root, ['doctor']).status).toBe(0)

  // Ownership was retained: a fragment change to the object still updates it.
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({
      statusLine: { type: 'command', command: 'echo bye' },
    })}\n`,
  )
  expect(runGenerate(root, ['--text']).status).toBe(0)
  const updated = parseJsonc<Record<string, unknown>>(
    read(root, '.claude/settings.json'),
  )
  expect(updated.statusLine).toEqual({ type: 'command', command: 'echo bye' })
  expect(updated.model).toBe('sonnet')
})

test('LIVE resort (TOML top-level): the user reorders top-level keys/tables around the owned key — resilient', () => {
  const root = makeTempWorkspace()

  // The user owns a top-level key AND a dotted table; agentplan owns `model`.
  writeFile(
    root,
    '.codex/config.toml',
    'approval_policy = "on-request"\n\n[some.table]\nkey = "value"\n',
  )
  writeFile(root, 'base/codex.keys.toml', 'model = "gpt-5"\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['model'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(
    (parseToml(read(root, '.codex/config.toml')) as Record<string, unknown>)
      .model,
  ).toBe('gpt-5')

  // The user RESORTS the file: the two root assignments swapped (owned `model`
  // now first), their `[some.table]` still after them (TOML requires bare root
  // keys to precede any table header). Same keys, same values, new order.
  const resorted =
    'model = "gpt-5"\napproval_policy = "on-request"\n\n[some.table]\nkey = "value"\n'
  writeFile(root, '.codex/config.toml', resorted)

  // Empirically a pure TOML resort here is a perfect byte no-op too: `model` is
  // present and unchanged, so the splicer never re-touches the file. (The brief
  // allowed a weaker property if TOML had to re-serialize; it does not need to,
  // so the strong no-op is asserted. Were a future splicer to re-touch, drop the
  // two lines below to the weaker "model still owned + user content intact".)
  const regen = runGenerate(root, ['--text'])
  expect(regen.status).toBe(0)
  expect(regen.stdout).toContain('No changes.')
  expect(read(root, '.codex/config.toml')).toBe(resorted)

  // Ownership retained (not divorced) and the user's table survived verbatim.
  const afterResort = ownedEntryRecords(root, 'settings-entries:')
  expect(afterResort).toHaveLength(1)
  expect(afterResort[0].entries).toHaveProperty('model')
  const codex = parseToml(read(root, '.codex/config.toml')) as Record<
    string,
    unknown
  >
  expect(codex.approval_policy).toBe('on-request')
  expect(codex.some).toEqual({ table: { key: 'value' } })
  expect(runAgentplan(root, ['doctor']).status).toBe(0)

  // Proof of retained ownership: a fragment change updates the owned key in place
  // while the user's key and dotted table stay intact.
  writeFile(root, 'base/codex.keys.toml', 'model = "gpt-5-codex"\n')
  expect(runGenerate(root, ['--text']).status).toBe(0)
  const updated = parseToml(read(root, '.codex/config.toml')) as Record<
    string,
    unknown
  >
  expect(updated.model).toBe('gpt-5-codex')
  expect(updated.approval_policy).toBe('on-request')
  expect(updated.some).toEqual({ table: { key: 'value' } })
})

test('LIVE resort (MCP top-level): the user reorders opencode.json top-level keys around the mcp block — byte no-op, ownership retained', () => {
  // Mirrors the JSON top-level settings resort for the MCP owned-entry surface.
  // The within-VALUE reorder is already covered (canonical-value.test.ts;
  // owned-entry-jsonc.integration.test.ts "does NOT divorce"; and
  // owned-entry-mcp-generate.integration.test.ts "cohabitation round-trip" even
  // swaps `mcpServers`/`theme` at the top level). What those do NOT assert for a
  // user-driven top-level resort is the byte no-op ("No changes.") + retained
  // `mcp-entries` record; this locks exactly that on the settings-style LIVE path.
  const root = makeTempWorkspace()

  // Two user top-level keys guarantee a meaningful reorder around the mcp block.
  writeFile(
    root,
    'opencode.json',
    '{\n  "username": "kai",\n  "editor": "vim"\n}\n',
  )
  writeConfig(root, {
    sources: { instructions: [], settings: [] },
    mcp: { linear: { url: 'https://linear.example' } },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The user RESORTS the file's top-level keys (here reversed), moving their own
  // keys around the owned `mcp` block. Rebuilt from the generated values so every
  // value is byte-preserved and only the top-level order changes.
  const generated = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  const reorderedKeys = Object.keys(generated).reverse()
  const resorted = `${JSON.stringify(
    Object.fromEntries(reorderedKeys.map((key) => [key, generated[key]])),
    null,
    2,
  )}\n`
  writeFile(root, 'opencode.json', resorted)

  // Re-generate is a byte no-op: the managed `mcp` entries are located by name and
  // hash unchanged, so the file is left exactly as the user reordered it.
  const regen = runGenerate(root, ['--text'])
  expect(regen.status).toBe(0)
  expect(regen.stdout).toContain('No changes.')
  expect(read(root, 'opencode.json')).toBe(resorted)

  // The MCP owned-entry record is RETAINED (not divorced) and doctor is clean.
  const mcpRecords = ownedEntryRecords(root, 'mcp-entries:').filter(
    (r) => r.path === 'opencode.json',
  )
  expect(mcpRecords).toHaveLength(1)
  expect(mcpRecords[0].entries).toHaveProperty('linear')
  expect(runAgentplan(root, ['doctor']).status).toBe(0)

  // Ownership survived: changing the managed server updates it in place while the
  // user's reordered keys remain.
  writeConfig(root, {
    sources: { instructions: [], settings: [] },
    mcp: { linear: { url: 'https://linear.v2' } },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })
  expect(runGenerate(root, ['--text']).status).toBe(0)
  const updated = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  expect(updated.mcp).toMatchObject({
    servers: { linear: { url: 'https://linear.v2' } },
  })
  expect(updated.username).toBe('kai')
  expect(updated.editor).toBe('vim')
})

test('LIVE: a settings write reports under "Settings keys:" and is visible in --dry-run', () => {
  const root = makeTempWorkspace()

  // A settings-only config: one owned key spliced into a user-owned file, and
  // NO mcp servers, so nothing legitimately belongs under "Managed MCP entries:".
  writeFile(root, 'base/opencode.keys.json', '{ "theme": "tokyonight" }\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme'],
        },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  // Dry run: the planned settings write must be VISIBLE (the old report filtered
  // the dry-run owned-entry rows to the mcp surface only, so settings showed
  // nothing at all), and it must appear under its own header, never MCP's.
  const dry = runGenerate(root, ['--text', '--dry-run'])
  expect(dry.status).toBe(0)
  expect(dry.stdout).toContain('Settings keys:')
  expect(dry.stdout).toContain('opencode.json :: theme')
  expect(dry.stdout).not.toContain('Managed MCP entries:')
  // A dry run writes nothing.
  expect(realFs.existsSync(realPath.join(root, 'opencode.json'))).toBe(false)

  // Real run: the same write is reported under "Settings keys:", NOT mislabeled
  // under "Managed MCP entries:" (the header the old code lumped it into).
  const real = runGenerate(root, ['--text'])
  expect(real.status).toBe(0)
  expect(real.stdout).toContain('Settings keys:')
  expect(real.stdout).toContain('opencode.json :: theme')
  expect(real.stdout).not.toContain('Managed MCP entries:')

  // The key actually landed in the user-owned file.
  expect(
    parseJsonc<Record<string, unknown>>(read(root, 'opencode.json')).theme,
  ).toBe('tokyonight')
})

// ── Array-element provenance merge ──────────────────────────────
// End-to-end coverage for the settings array-element merge, driven through the
// real CLI. The canonical case is Claude's `.claude/settings.json` permissions:
// a base contributes policy elements that MERGE with the user's own rather than
// clobbering them, and ownership that cannot be proven is declined and reported.

/** Writes the agentplan config owning `permissions` in `.claude/settings.json`. */
function writePermissionsConfig(root: string): void {
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/claude.keys.json',
          to: '.claude/settings.json',
          keys: ['permissions'],
        },
      ],
    },
    harnesses: { 'claude-code': 'enabled' },
    skills: {},
  })
}

/** The parsed `permissions` object of the target `.claude/settings.json`. */
function readPermissions(root: string): Record<string, unknown> {
  return parseJsonc<Record<string, { permissions: Record<string, unknown> }>>(
    read(root, '.claude/settings.json'),
  ).permissions as unknown as Record<string, unknown>
}

/**
 * The `permissions.__proto__` OWN member of the target file, read with
 * `JSON.parse`, which materializes a `__proto__` key as an own data property
 * (unlike an object literal or the lenient jsonc parser, which fold it into the
 * prototype), or `undefined` when it is absent. The honest reader for proving a
 * `__proto__` member reached disk.
 */
function readProtoMember(root: string): unknown {
  const parsed: unknown = JSON.parse(read(root, '.claude/settings.json'))
  if (parsed === null || typeof parsed !== 'object') return undefined
  const permissions = (parsed as Record<string, unknown>).permissions
  if (permissions === null || typeof permissions !== 'object') return undefined
  // getOwnPropertyDescriptor reads the OWN `__proto__` data property JSON.parse
  // materialized, without a member access that would rewrite or read the
  // prototype (and without tripping the no-proto lint).
  return Object.getOwnPropertyDescriptor(permissions, '__proto__')?.value
}

test('LIVE array-merge: a user comment inside a merged JSON array is preserved', () => {
  // A whole-value write would re-serialize the owned array and DELETE any comment
  // inside it. The surgical write appends our element by path,
  // so the user's `// keep this` comment above their element survives verbatim.
  const root = makeTempWorkspace()

  // A hand-authored settings file with a comment ANNOTATING the user's own rule.
  writeFile(
    root,
    '.claude/settings.json',
    [
      '{',
      '  "permissions": {',
      '    "allow": [',
      '      // keep this',
      '      "UserRule"',
      '    ]',
      '  }',
      '}',
      '',
    ].join('\n'),
  )
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['BaseRule'] } })}\n`,
  )
  writePermissionsConfig(root)

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // Both rules are present; ours is appended after the user's.
  expect(readPermissions(root).allow).toEqual(['UserRule', 'BaseRule'])
  // The user's comment survived the merge write — the surgical splice never
  // re-serialized their array.
  expect(read(root, '.claude/settings.json')).toContain('// keep this')

  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

test('LIVE array-merge JSON: removing an owned element preserves a trailing comment on the neighbor', () => {
  // Removing an owned array element via the vendored generic removal
  // swallows a `// comment` sitting on the PREVIOUS element (the removal span ran
  // from the neighbor's end to the array's inner end). The comment-aware removal
  // deletes only the element and its binding comma as disjoint spans, so the
  // neighbor's comment survives byte-for-byte.
  const root = makeTempWorkspace()

  // Run 1 establishes agentplan's ownership of `BaseRule` (appended to the user's
  // empty allow), recording its element hash under `permissions.allow`.
  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify({ permissions: { allow: [] } }, null, 2)}\n`,
  )
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['BaseRule'] } })}\n`,
  )
  writePermissionsConfig(root)
  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The user then hand-edits the file: adds their own `UserRule` with a trailing
  // line comment, keeping the owned `BaseRule` last.
  writeFile(
    root,
    '.claude/settings.json',
    [
      '{',
      '  "permissions": {',
      '    "allow": [',
      '      "UserRule", // explains the user\'s rule',
      '      "BaseRule"',
      '    ]',
      '  }',
      '}',
      '',
    ].join('\n'),
  )
  // The base drops `BaseRule` from its allow list.
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: [] } })}\n`,
  )

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The owned element is gone, the user's stays...
  expect(readPermissions(root).allow).toEqual(['UserRule'])
  // ...and the neighbor's comment survives byte-for-byte.
  expect(read(root, '.claude/settings.json')).toContain(
    "// explains the user's rule",
  )

  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

test('LIVE array-merge JSON: removing the sole owned element preserves a comment inside the array', () => {
  // Removing the SOLE element via the vendored removal deletes the whole
  // array interior (offset+1 .. length-2), taking any comment inside the array
  // with it. The comment-aware removal deletes only the element token, leaving the
  // interior comment in the now-empty array.
  const root = makeTempWorkspace()

  // Run 1 establishes ownership of `BaseRule` as the only element.
  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify({ permissions: { allow: [] } }, null, 2)}\n`,
  )
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['BaseRule'] } })}\n`,
  )
  writePermissionsConfig(root)
  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The user annotates the array with a policy note above the owned element.
  writeFile(
    root,
    '.claude/settings.json',
    [
      '{',
      '  "permissions": {',
      '    "allow": [',
      '      // user-authored policy note',
      '      "BaseRule"',
      '    ]',
      '  }',
      '}',
      '',
    ].join('\n'),
  )
  // The base drops `BaseRule`, leaving its owned array empty.
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: [] } })}\n`,
  )

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The owned element is gone, the array is empty...
  expect(readPermissions(root).allow).toEqual([])
  // ...and the interior comment survives byte-for-byte.
  expect(read(root, '.claude/settings.json')).toContain(
    '// user-authored policy note',
  )

  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

test('LIVE array-merge: a user-authored empty array container is not deleted on teardown', () => {
  // The user authored `permissions: []`. agentplan owns an element inside it, then
  // the declaration is dropped: teardown strips OUR element but must NEVER delete
  // the user's co-authored container key, even though stripping leaves it empty.
  const root = makeTempWorkspace()

  // The user's own empty container — agentplan owns elements, never the container.
  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify({ permissions: [] }, null, 2)}\n`,
  )
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: ['BaseRule'] })}\n`,
  )
  writePermissionsConfig(root)

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(
    parseJsonc<Record<string, unknown>>(read(root, '.claude/settings.json'))
      .permissions,
  ).toEqual(['BaseRule'])

  // Drop the declaration entirely: teardown strips our `BaseRule`.
  writeConfig(root, {
    sources: { instructions: [], settings: [] },
    harnesses: { 'claude-code': 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The element is gone, but the user's container key STILL EXISTS as `[]`.
  const settings = parseJsonc<Record<string, unknown>>(
    read(root, '.claude/settings.json'),
  )
  expect(Object.hasOwn(settings, 'permissions')).toBe(true)
  expect(settings.permissions).toEqual([])
})

test('LIVE array-merge: sibling keys and their comments survive a merge', () => {
  // A merge into one key must not disturb an UNRELATED sibling key or its comment.
  const root = makeTempWorkspace()

  writeFile(
    root,
    '.claude/settings.json',
    [
      '{',
      '  // user note',
      '  "cleanupPeriodDays": 30,',
      '  "permissions": {',
      '    "allow": ["Bash(user *)"]',
      '  }',
      '}',
      '',
    ].join('\n'),
  )
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['WebSearch'] } })}\n`,
  )
  writePermissionsConfig(root)

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The merge landed...
  expect(readPermissions(root).allow).toEqual(['Bash(user *)', 'WebSearch'])
  // ...and the unrelated sibling key AND its comment are byte-intact.
  const text = read(root, '.claude/settings.json')
  expect(text).toContain('// user note')
  expect(parseJsonc<Record<string, unknown>>(text).cleanupPeriodDays).toBe(30)
})

test('LIVE array-merge: base allow merges into the user allow, both survive, ours appended after theirs', () => {
  const root = makeTempWorkspace()

  // The user already authored their own allow element.
  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify({ permissions: { allow: ['Bash(user *)'] } }, null, 2)}\n`,
  )
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['WebSearch'] } })}\n`,
  )
  writePermissionsConfig(root)

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // Both survive; ours (WebSearch) is appended AFTER theirs.
  expect(readPermissions(root).allow).toEqual(['Bash(user *)', 'WebSearch'])

  // Only agentplan's element is claimed at element grain; the user's never enters
  // the owned set.
  const records = arrayEntryRecords(root, 'settings-array:')
  expect(records).toHaveLength(1)
  expect(records[0].paths['["permissions","allow"]'].hashes).toHaveLength(1)

  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

test('LIVE array-merge: a user-appended allow element survives every regenerate', () => {
  const root = makeTempWorkspace()

  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['WebSearch'] } })}\n`,
  )
  writePermissionsConfig(root)

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(readPermissions(root).allow).toEqual(['WebSearch'])

  // The user appends their own element beside agentplan's.
  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify(
      { permissions: { allow: ['WebSearch', 'Bash(user *)'] } },
      null,
      2,
    )}\n`,
  )

  // Two more regenerates never remove the user's element.
  for (let run = 0; run < 2; run++) {
    expect(runGenerate(root, ['--text']).status).toBe(0)
    expect(readPermissions(root).allow).toEqual(['WebSearch', 'Bash(user *)'])
  }
})

test('LIVE array-merge: a user-removed base element is NOT re-added and reports owned-element-removed', () => {
  const root = makeTempWorkspace()

  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['WebSearch', 'Bash(gh *)'] } })}\n`,
  )
  writePermissionsConfig(root)

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(readPermissions(root).allow).toEqual(['WebSearch', 'Bash(gh *)'])

  // The user removes one base-owned element.
  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify({ permissions: { allow: ['WebSearch'] } }, null, 2)}\n`,
  )

  const regen = runGenerate(root, ['--text'])
  expect(regen.status).toBe(0)
  // It is NOT re-added (mirrors refusing to re-create a user-deleted owned key).
  expect(readPermissions(root).allow).toEqual(['WebSearch'])
  // Exactly one owned-element-removed decline is reported.
  const output = regen.stdout + regen.stderr
  expect(output).toContain('settings-array-merge-declined')
  expect(output).toContain('owned-element-removed')
})

test('LIVE array-merge: a user squatter of an identical element is preserved unclaimed and reports the collision', () => {
  const root = makeTempWorkspace()

  // The user independently wrote an element the fragment ALSO wants, before
  // agentplan ever owned it.
  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify({ permissions: { allow: ['WebSearch'] } }, null, 2)}\n`,
  )
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['WebSearch'] } })}\n`,
  )
  writePermissionsConfig(root)

  const gen = runGenerate(root, ['--text'])
  expect(gen.status).toBe(0)
  // Not duplicated, not claimed: left exactly as the user's single element.
  expect(readPermissions(root).allow).toEqual(['WebSearch'])
  // agentplan owns nothing at that path (the element is the user's squatter).
  expect(arrayEntryRecords(root, 'settings-array:')).toHaveLength(0)
  const output = gen.stdout + gen.stderr
  expect(output).toContain('settings-array-merge-declined')
  expect(output).toContain('user-squatter-collision')
})

test('LIVE array-merge: dropping one of the base own elements removes it while the user element stays', () => {
  const root = makeTempWorkspace()

  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify({ permissions: { allow: ['Bash(user *)'] } }, null, 2)}\n`,
  )
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['WebSearch', 'Bash(gh *)'] } })}\n`,
  )
  writePermissionsConfig(root)

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(readPermissions(root).allow).toEqual([
    'Bash(user *)',
    'WebSearch',
    'Bash(gh *)',
  ])

  // The base drops one of ITS own elements.
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['WebSearch'] } })}\n`,
  )

  expect(runGenerate(root, ['--text']).status).toBe(0)
  // The dropped base element is removed; the user's element and the kept base
  // element both stay.
  expect(readPermissions(root).allow).toEqual(['Bash(user *)', 'WebSearch'])
})

test('LIVE array-merge: allow AND deny both merge independently in one file', () => {
  const root = makeTempWorkspace()

  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify(
      { permissions: { allow: ['Bash(user *)'], deny: ['Read(secret)'] } },
      null,
      2,
    )}\n`,
  )
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({
      permissions: { allow: ['WebSearch'], deny: ['EnterPlanMode'] },
    })}\n`,
  )
  writePermissionsConfig(root)

  expect(runGenerate(root, ['--text']).status).toBe(0)

  const permissions = readPermissions(root)
  expect(permissions.allow).toEqual(['Bash(user *)', 'WebSearch'])
  expect(permissions.deny).toEqual(['Read(secret)', 'EnterPlanMode'])

  // Both leaves are recorded independently.
  const record = arrayEntryRecords(root, 'settings-array:')[0]
  expect(Object.keys(record.paths).sort()).toEqual([
    '["permissions","allow"]',
    '["permissions","deny"]',
  ])
})

test('LIVE array-merge: own-all a fragment whose permissions holds arrays merges them and owns the scalar sibling wholesale', () => {
  const root = makeTempWorkspace()

  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify(
      { permissions: { allow: ['Bash(user *)'] }, userOnly: 'keep me' },
      null,
      2,
    )}\n`,
  )
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({
      permissions: { allow: ['WebSearch'] },
      model: 'sonnet',
    })}\n`,
  )
  // Own-all: no `keys`, so the whole fragment's top-level keys are owned.
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        { from: 'base/claude.keys.json', to: '.claude/settings.json' },
      ],
    },
    harnesses: { 'claude-code': 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  const settings = parseJsonc<Record<string, unknown>>(
    read(root, '.claude/settings.json'),
  )
  // The array-containing key merged...
  expect((settings.permissions as Record<string, unknown>).allow).toEqual([
    'Bash(user *)',
    'WebSearch',
  ])
  // ...the array-free scalar sibling is owned wholesale...
  expect(settings.model).toBe('sonnet')
  // ...and the user's own key is never clobbered.
  expect(settings.userOnly).toBe('keep me')

  // The scalar rides the whole-value namespace; the array rides the array one.
  expect(
    ownedEntryRecords(root, 'settings-entries:')[0]?.entries,
  ).toHaveProperty('model')
  expect(arrayEntryRecords(root, 'settings-array:')).toHaveLength(1)

  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

test('LIVE array-merge: two identical generates are byte-stable and the second is a no-op', () => {
  const root = makeTempWorkspace()

  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify({ permissions: { allow: ['Bash(user *)'] } }, null, 2)}\n`,
  )
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['WebSearch'] } })}\n`,
  )
  writePermissionsConfig(root)

  expect(runGenerate(root, ['--text']).status).toBe(0)
  const afterFirst = read(root, '.claude/settings.json')
  const mtimeFirst = realFs.statSync(
    realPath.join(root, '.claude/settings.json'),
  ).mtimeMs

  const second = runGenerate(root, ['--text'])
  expect(second.status).toBe(0)
  expect(second.stdout).toContain('No changes.')
  // Byte-identical, and the file was not rewritten (mtime preserved).
  expect(read(root, '.claude/settings.json')).toBe(afterFirst)
  expect(
    realFs.statSync(realPath.join(root, '.claude/settings.json')).mtimeMs,
  ).toBe(mtimeFirst)
})

test('LIVE array-merge: a scalar key that becomes an array across runs migrates without a spurious clobber', () => {
  const root = makeTempWorkspace()

  // Run 1: the fragment owns a SCALAR value (array-free, whole-value path).
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ outputStyle: 'dark' })}\n`,
  )
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/claude.keys.json',
          to: '.claude/settings.json',
          keys: ['outputStyle'],
        },
      ],
    },
    harnesses: { 'claude-code': 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(
    parseJsonc<Record<string, unknown>>(read(root, '.claude/settings.json'))
      .outputStyle,
  ).toBe('dark')
  expect(
    ownedEntryRecords(root, 'settings-entries:')[0]?.entries,
  ).toHaveProperty('outputStyle')

  // Run 2: the same key now holds an ARRAY (array-containing, merge path).
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ outputStyle: ['dark', 'compact'] })}\n`,
  )

  expect(runGenerate(root, ['--text']).status).toBe(0)
  // The scalar was cleanly replaced by the array — no leftover, no clobber.
  expect(
    parseJsonc<Record<string, unknown>>(read(root, '.claude/settings.json'))
      .outputStyle,
  ).toEqual(['dark', 'compact'])
  // The whole-value claim is gone; the element-level claim took over.
  expect(ownedEntryRecords(root, 'settings-entries:')).toHaveLength(0)
  expect(arrayEntryRecords(root, 'settings-array:')).toHaveLength(1)

  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

test("LIVE array-merge: a key whose value drops its arrays writes the new value and keeps the user's elements", () => {
  const root = makeTempWorkspace()

  // Run 1: `permissions` contains an array, so agentplan owns it leaf by leaf.
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { defaultMode: 'plan', allow: ['Bash(ls)'] } })}\n`,
  )
  writePermissionsConfig(root)
  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The user adds their own element beside agentplan's.
  const settingsPath = realPath.join(root, '.claude/settings.json')
  const firstRun = parseJsonc<{ permissions: { allow: string[] } }>(
    read(root, '.claude/settings.json'),
  )
  firstRun.permissions.allow.push('Read(docs)')
  realFs.writeFileSync(settingsPath, `${JSON.stringify(firstRun, null, 2)}\n`)

  // Run 2: the fragment's `permissions` no longer contains an array.
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { defaultMode: 'acceptEdits' } })}\n`,
  )
  expect(runGenerate(root, ['--text']).status).toBe(0)
  // agentplan's element is gone, the user's stays, and the new mode landed.
  expect(readPermissions(root)).toEqual({
    defaultMode: 'acceptEdits',
    allow: ['Read(docs)'],
  })

  // Run 3: the fragment changes again, and agentplan still owns the mode.
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { defaultMode: 'default' } })}\n`,
  )
  const third = runGenerate(root, ['--text'])
  expect(third.status).toBe(0)
  expect(readPermissions(root)).toEqual({
    defaultMode: 'default',
    allow: ['Read(docs)'],
  })
  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

// ── Array-merge data-safety cases ─────────────────────────────────

test('LIVE array-merge: an object-desired key over a user SCALAR value preserves the scalar, never coerces it', () => {
  // A present value of a DIFFERENT KIND than the fragment desires is unproven
  // drift: agentplan never proved it wrote it, so it must be preserved, not
  // coerced to `{}` and overwritten. The user wrote `permissions` as a string; the
  // fragment desires an object with an array. The string must survive intact.
  const root = makeTempWorkspace()

  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify({ permissions: 'user-custom-value' }, null, 2)}\n`,
  )
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['WebSearch'] } })}\n`,
  )
  writePermissionsConfig(root)

  expect(runGenerate(root, ['--text']).status).toBe(0)

  const settings = parseJsonc<Record<string, unknown>>(
    read(root, '.claude/settings.json'),
  )
  // The user's scalar is preserved verbatim, never coerced into an object.
  expect(settings.permissions).toBe('user-custom-value')
  // Nothing was claimed (no provenance for the user's value).
  expect(arrayEntryRecords(root, 'settings-array:')).toHaveLength(0)
})

test('LIVE array-merge: a drifted owned scalar that the fragment turns into an array is preserved, not coerced', () => {
  // Run 1 owns a SCALAR `outputStyle`. The user hand-edits it (drift). The fragment
  // then turns `outputStyle` into an ARRAY. The whole-value removal declines on the
  // drifted value, and the array merge must NOT coerce the drifted scalar into an
  // empty array and overwrite it — the user's edit survives.
  const root = makeTempWorkspace()

  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ outputStyle: 'dark' })}\n`,
  )
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/claude.keys.json',
          to: '.claude/settings.json',
          keys: ['outputStyle'],
        },
      ],
    },
    harnesses: { 'claude-code': 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(
    parseJsonc<Record<string, unknown>>(read(root, '.claude/settings.json'))
      .outputStyle,
  ).toBe('dark')

  // The user hand-edits the owned scalar (drift: the value no longer hashes).
  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify({ outputStyle: 'custom' }, null, 2)}\n`,
  )

  // The fragment now makes `outputStyle` an ARRAY.
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ outputStyle: ['dark', 'compact'] })}\n`,
  )

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The user's drifted scalar is preserved — the array merge did not coerce it.
  expect(
    parseJsonc<Record<string, unknown>>(read(root, '.claude/settings.json'))
      .outputStyle,
  ).toBe('custom')
})

test('LIVE array-merge: teardown never deletes a user scalar whose value equals a previously-owned array element', () => {
  // agentplan owns array element `"X"` at `permissions.allow`. The user replaces
  // that whole array with the SCALAR string `"X"` (its canonical hash equals the
  // owned element's). On a later run that drops the key, teardown must NOT read the
  // array's element hash as authority to delete the user's scalar — the kind is
  // recorded so an `array` proof can never strip a `scalar` node. The scalar stays.
  const root = makeTempWorkspace()

  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['X'] } })}\n`,
  )
  writePermissionsConfig(root)

  // Run 1: agentplan owns the array element `"X"` at `["permissions","allow"]`.
  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(readPermissions(root).allow).toEqual(['X'])
  expect(
    arrayEntryRecords(root, 'settings-array:')[0].paths[
      '["permissions","allow"]'
    ],
  ).toEqual({ kind: 'array', hashes: expect.any(Array) })

  // The user replaces the array with a scalar whose value equals the owned element.
  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify({ permissions: { allow: 'X' } }, null, 2)}\n`,
  )

  // Run 2 drops `permissions` from the config: the prior array record's teardown
  // runs over the user's scalar. It must be left completely alone.
  writeConfig(root, {
    sources: { instructions: [], settings: [] },
    harnesses: { 'claude-code': 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The user's scalar `permissions.allow: "X"` survived — never deleted.
  expect(readPermissions(root).allow).toBe('X')
})

test('LIVE array-merge: a user duplicate of an owned element is preserved twice, the hash relinquished, and reported', () => {
  // agentplan owns `WebSearch`. The user appends a SECOND identical `WebSearch`. Its
  // identity is now ambiguous, so BOTH copies must survive, agentplan must own
  // NEITHER (so a later run can never delete the user's copy), and one
  // owned-duplicate-ambiguous decline is reported.
  const root = makeTempWorkspace()

  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['WebSearch'] } })}\n`,
  )
  writePermissionsConfig(root)

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(readPermissions(root).allow).toEqual(['WebSearch'])
  expect(
    arrayEntryRecords(root, 'settings-array:')[0].paths[
      '["permissions","allow"]'
    ].hashes,
  ).toHaveLength(1)

  // The user appends an identical copy of the owned element.
  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify(
      { permissions: { allow: ['WebSearch', 'WebSearch'] } },
      null,
      2,
    )}\n`,
  )

  const regen = runGenerate(root, ['--text'])
  expect(regen.status).toBe(0)
  // BOTH copies are preserved — the user's appended copy is never dropped.
  expect(readPermissions(root).allow).toEqual(['WebSearch', 'WebSearch'])
  // The hash is relinquished: agentplan owns nothing at that path now.
  expect(arrayEntryRecords(root, 'settings-array:')).toHaveLength(0)
  const output = regen.stdout + regen.stderr
  expect(output).toContain('settings-array-merge-declined')
  expect(output).toContain('owned-duplicate-ambiguous')
})

test('LIVE array-merge: a forged empty-hash array lock record grants no authority and never deletes the user key', () => {
  // A forged `owned-array-entries` record with an EMPTY hash list is no authority
  // (`[].every(...)` is vacuously true, so the parser must not treat it as proof). With ONLY this
  // forged record in the lock and no desired settings, the user's `permissions`
  // key must be left completely alone — never stripped or deleted.
  const root = makeTempWorkspace()

  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify({ permissions: {} }, null, 2)}\n`,
  )
  // Forge the lock: a single owned-array-entries record claiming an empty hash set.
  realFs.writeFileSync(
    realPath.join(root, 'agentplan.lock.json'),
    `${JSON.stringify(
      {
        schemaVersion: 2,
        instructions: { sources: [] },
        artifacts: [
          {
            id: 'settings-array:claude-code',
            path: '.claude/settings.json',
            kind: 'owned-array-entries',
            paths: { '["permissions","allow"]': [] },
          },
        ],
      },
      null,
      2,
    )}\n`,
  )

  // No settings desired: were the forged record trusted, its "prior claim" would
  // drive a strip that deletes the empty `permissions` object.
  writeConfig(root, {
    sources: { instructions: [], settings: [] },
    harnesses: { 'claude-code': 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The user's key survived: the forged record proved nothing.
  const settings = parseJsonc<Record<string, unknown>>(
    read(root, '.claude/settings.json'),
  )
  expect(settings.permissions).toEqual({})
})

test('LIVE array-merge: dropping one nested owned leaf strips its elements while a kept sibling leaf survives', () => {
  // Run 1 owns BOTH `permissions.allow` and `permissions.deny`. The user extends
  // `deny`. Run 2's fragment drops `deny` (keeps `allow`). The owned `deny` element
  // must be stripped — it does NOT leak forever just because the top-level
  // `permissions` key is still desired — while the user's `deny` addition and the
  // whole `allow` leaf survive.
  const root = makeTempWorkspace()

  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['A'], deny: ['B'] } })}\n`,
  )
  writePermissionsConfig(root)

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(readPermissions(root)).toEqual({ allow: ['A'], deny: ['B'] })

  // The user extends `deny` with their own element.
  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify(
      { permissions: { allow: ['A'], deny: ['B', 'userD'] } },
      null,
      2,
    )}\n`,
  )

  // Run 2: the fragment drops `deny` entirely, keeping `allow`.
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['A'] } })}\n`,
  )

  expect(runGenerate(root, ['--text']).status).toBe(0)

  const permissions = readPermissions(root)
  // The owned `B` is stripped; the user's `userD` and the whole `allow` leaf stay.
  expect(permissions.allow).toEqual(['A'])
  expect(permissions.deny).toEqual(['userD'])

  // The dropped leaf is no longer in the owned record; `allow` still is.
  const record = arrayEntryRecords(root, 'settings-array:')[0]
  expect(Object.keys(record.paths)).toEqual(['["permissions","allow"]'])

  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

test('LIVE array-merge: clean splices agentplan owned elements out, preserves the user element and file, and clears the record', () => {
  // clean must remove agentplan's managed array elements from the user-owned
  // settings file (not orphan them), preserve the user's own element and the file,
  // and — once nothing of ours remains — clear the record so the lock is deleted.
  const root = makeTempWorkspace()

  // The user pre-authored their own allow element.
  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify({ permissions: { allow: ['userAllow'] } }, null, 2)}\n`,
  )
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['WebSearch'] } })}\n`,
  )
  writePermissionsConfig(root)

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(readPermissions(root).allow).toEqual(['userAllow', 'WebSearch'])
  expect(arrayEntryRecords(root, 'settings-array:')).toHaveLength(1)

  // Run the real clean.
  expect(runAgentplan(root, ['clean']).status).toBe(0)

  // The file is NOT deleted; agentplan's `WebSearch` is spliced out; the user's
  // `userAllow` survives.
  expect(realFs.existsSync(realPath.join(root, '.claude/settings.json'))).toBe(
    true,
  )
  expect(readPermissions(root).allow).toEqual(['userAllow'])

  // The record was cleared (nothing of ours remained, so the lock was deleted).
  expect(arrayEntryRecords(root, 'settings-array:')).toHaveLength(0)
})

test('LIVE array-merge TOML: a datetime sibling of a merged array is preserved byte-for-byte while the array merges surgically', () => {
  // The `policy` key contains an array (`allow`) AND a datetime sibling
  // (`expires`). The surgical splice edits ONLY the owned
  // `allow` leaf, so agentplan's element is appended AND the datetime sibling is
  // preserved byte-for-byte — no fail-closed decline. Only an owned datetime (one
  // agentplan would re-serialize) declines; a user sibling is untouched.
  const root = makeTempWorkspace()

  // The user's target: their own `allow` element and a high-precision, offset
  // datetime the ISO round-trip (`toISOString`) could never reproduce.
  const original =
    '[policy]\nallow = ["UserRule"]\nexpires = 2024-01-02T03:04:05.123456+02:30\n'
  writeFile(root, '.codex/config.toml', original)
  // The fragment owns `policy.allow` with its own element.
  writeFile(root, 'base/codex.keys.toml', '[policy]\nallow = ["BaseRule"]\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['policy'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  const gen = runGenerate(root, ['--text'])
  expect(gen.status).toBe(0)

  // The array merged surgically: ours appended after the user's.
  const afterGenerate = read(root, '.codex/config.toml')
  expect(
    (parseToml(afterGenerate) as { policy: { allow: string[] } }).policy.allow,
  ).toEqual(['UserRule', 'BaseRule'])
  // The datetime sibling survives BYTE-FOR-BYTE (no `.000` truncation, no offset
  // normalization) — the surgical write never touched the `expires` line.
  expect(afterGenerate).toContain('2024-01-02T03:04:05.123456+02:30')
  // Not declined: no datetime warning, since agentplan owns no datetime here.
  expect(gen.stdout + gen.stderr).not.toContain(
    'settings-array-merge-datetime-unsupported',
  )

  // The second run is idempotent: nothing left to merge, so the file is byte-for-byte
  // unchanged (mtime stays truthful).
  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(read(root, '.codex/config.toml')).toBe(afterGenerate)

  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

test('LIVE array-merge: a top-level TOML datetime settings key is declined alone with the datetime diagnostic, never written as an empty table', () => {
  // A top-level datetime settings key cannot be re-serialized without losing
  // precision/offset. It is PRE-DECLINED in the plan (fail-closed) so it
  // never reaches the whole-value serializer: the key is left unwritten, no empty
  // `[expires]` table is emitted, and the per-key datetime warning fires — the SAME
  // decline-with-diagnostic a datetime gets on the array-containing merge path,
  // never the generic whole-file `settings-write-declined`.
  const root = makeTempWorkspace()

  // A target lacking the key, with unrelated user content that must survive.
  const original = 'approval_policy = "on-request"\n'
  writeFile(root, '.codex/config.toml', original)
  writeFile(root, 'base/codex.keys.toml', 'expires = 2024-01-02T03:04:05Z\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['expires'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  const gen = runGenerate(root, ['--text'])
  // A pre-decline is a non-fatal warning, not an error abort.
  expect(gen.status).toBe(0)

  // The key is NOT written: no `expires` assignment and no empty `[expires]`
  // table. The user's unrelated content is untouched.
  const after = read(root, '.codex/config.toml')
  expect(after).not.toContain('[expires]')
  expect(after).not.toContain('expires')
  expect(after).toContain('approval_policy = "on-request"')

  // The datetime decline is surfaced with the per-key diagnostic, not the generic
  // whole-file decline.
  const output = gen.stdout + gen.stderr
  expect(output).toContain('settings-array-merge-datetime-unsupported')
  expect(output).not.toContain('settings-write-declined')
})

test('LIVE array-merge: a datetime added next to an owned array is preserved and the ownership record is retained', () => {
  // agentplan owns `policy.allow` in a TOML target. The user then adds a datetime
  // sibling (`expires`) under `[policy]`. Re-generating merges surgically: the array
  // is already merged (idempotent) so nothing is rewritten, the datetime sibling is
  // preserved byte-for-byte, and the prior `policy.allow` ownership record survives
  // (the owned `BaseRule` element is still on disk, so ownership is never orphaned).
  const root = makeTempWorkspace()

  // A target whose `allow` starts empty; the fragment contributes `BaseRule`.
  writeFile(root, '.codex/config.toml', '[policy]\nallow = []\n')
  writeFile(root, 'base/codex.keys.toml', '[policy]\nallow = ["BaseRule"]\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['policy'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  // First run: agentplan owns `policy.allow` (its `BaseRule` element) and records
  // the element-level ownership path.
  expect(runGenerate(root, ['--text']).status).toBe(0)
  const owned = arrayEntryRecords(root, 'settings-array:')
  expect(owned).toHaveLength(1)
  expect(owned[0].paths).toHaveProperty('["policy","allow"]')

  // The user adds a high-precision, offset datetime under `[policy]`, keeping the
  // owned `BaseRule` element (same content, same hash → still owned).
  const withDatetime =
    '[policy]\nallow = ["BaseRule"]\nexpires = 2024-01-02T03:04:05.123456+02:30\n'
  writeFile(root, '.codex/config.toml', withDatetime)

  // Re-generate: nothing to merge (idempotent), so the ownership record survives.
  const regen = runGenerate(root, ['--text'])
  expect(regen.status).toBe(0)

  // The record STILL proves `policy.allow` ownership (not orphaned).
  const retained = arrayEntryRecords(root, 'settings-array:')
  expect(retained).toHaveLength(1)
  expect(retained[0].paths).toHaveProperty('["policy","allow"]')

  // The file is byte-for-byte untouched: the exact datetime literal survives, and
  // `BaseRule` is still present.
  expect(read(root, '.codex/config.toml')).toBe(withDatetime)
  expect(
    (parseToml(withDatetime) as { policy: { allow: string[] } }).policy.allow,
  ).toEqual(['BaseRule'])

  // No datetime decline: the sibling is a user datetime, not one agentplan owns.
  expect(regen.stdout + regen.stderr).not.toContain(
    'settings-array-merge-datetime-unsupported',
  )
})

test('LIVE array-merge TOML: an array of tables added to the file declines the edit but RETAINS the ownership record', () => {
  // The conservative TOML splicer cannot edit a file holding an array of tables,
  // so a merge that needs to touch it declines the WHOLE operation. Dropping the `settings-array:`
  // record while agentplan's owned element is still on disk would orphan it, so the
  // decline must RETAIN the prior ownership record.
  const root = makeTempWorkspace()

  // Run 1: agentplan owns `policy.allow` (its `BaseRule` element) in a single-line
  // array, recording the element-level ownership path.
  writeFile(root, '.codex/config.toml', '[policy]\nallow = []\n')
  writeFile(root, 'base/codex.keys.toml', '[policy]\nallow = ["BaseRule"]\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['policy'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })
  expect(runGenerate(root, ['--text']).status).toBe(0)
  const owned = arrayEntryRecords(root, 'settings-array:')
  expect(owned).toHaveLength(1)
  expect(owned[0].paths).toHaveProperty('["policy","allow"]')

  // The user adds an array of tables, a shape the splicer refuses.
  const userFile = [
    '[policy]',
    'allow = ["BaseRule"]',
    '',
    '[[profiles]]',
    'name = "fast"',
    '',
  ].join('\n')
  writeFile(root, '.codex/config.toml', userFile)
  // The base now also ships a second element, so the merge must APPEND to the
  // array in an unspliceable file, which declines the whole operation.
  writeFile(
    root,
    'base/codex.keys.toml',
    '[policy]\nallow = ["BaseRule", "SecondRule"]\n',
  )

  const regen = runGenerate(root, ['--text'])
  // A whole-operation decline is loud (settings-write-declined, exit nonzero).
  expect(regen.status).not.toBe(0)
  expect(regen.stdout + regen.stderr).toContain('settings-write-declined')

  // The file is untouched: the user's array of tables survives, `SecondRule`
  // never landed, and `BaseRule` is still on disk.
  expect(read(root, '.codex/config.toml')).toBe(userFile)
  expect(
    (parseToml(userFile) as { policy: { allow: string[] } }).policy.allow,
  ).toEqual(['BaseRule'])

  // The decline RETAINS ownership: the `settings-array:` record still proves
  // `policy.allow` (the owned `BaseRule` is not orphaned).
  const retained = arrayEntryRecords(root, 'settings-array:')
  expect(retained).toHaveLength(1)
  expect(retained[0].paths).toHaveProperty('["policy","allow"]')
})

test('LIVE array-merge: a declined op re-proves ownership and never grants stale deletion authority over a user element', () => {
  // A whole-operation decline happens AFTER the file was parsed and reconciled, so
  // it does NOT mean the file was uninspected: reconciliation may already have seen
  // that an owned element is gone. Restoring EVERY prior hash on decline would
  // convert that invalidated evidence back into deletion authority — a stale `allow`
  // element hash that later marks the user's OWN re-added element as owned and
  // deletes it. The decline re-proves each prior path against the live document and
  // retains only what still proves out.
  const root = makeTempWorkspace()

  // Run 1: agentplan owns `permissions.allow: ["BaseA"]` (a scalar element) and
  // `permissions.deny: [["BaseD"]]` (a COMPOSITE element — an array). Both are
  // recorded at their element grain.
  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify({ permissions: { allow: [], deny: [] } }, null, 2)}\n`,
  )
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({
      permissions: { allow: ['BaseA'], deny: [['BaseD']] },
    })}\n`,
  )
  writePermissionsConfig(root)

  expect(runGenerate(root, ['--text']).status).toBe(0)
  const afterRun1 = arrayEntryRecords(root, 'settings-array:')[0]
  expect(afterRun1.paths).toHaveProperty('["permissions","allow"]')
  expect(afterRun1.paths).toHaveProperty('["permissions","deny"]')

  // Run 2: the user removes `BaseA` (allow now empty) AND wedges an interior comment
  // INSIDE the owned composite `deny` element. The fragment now wants BOTH arrays
  // empty. Reconciliation observes `BaseA` is gone; removing the composite `deny`
  // element DECLINES (a comment lives inside its span — the JSON interior-comment
  // ceiling), so the WHOLE op declines. The stale `BaseA` proof must NOT be restored.
  writeFile(
    root,
    '.claude/settings.json',
    [
      '{',
      '  "permissions": {',
      '    "allow": [],',
      '    "deny": [',
      '      [/* user note */ "BaseD"]',
      '    ]',
      '  }',
      '}',
      '',
    ].join('\n'),
  )
  const declinedFile = read(root, '.claude/settings.json')
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: [], deny: [] } })}\n`,
  )

  const run2 = runGenerate(root, ['--text'])
  // The whole op declined and nothing was written.
  expect(run2.stdout + run2.stderr).toContain('settings-write-declined')
  expect(read(root, '.claude/settings.json')).toBe(declinedFile)

  // Re-prove: the gone `allow` element is RELINQUISHED (its stale hash is not
  // restored), while the composite `deny` element still on disk exactly once is
  // RETAINED. This is the fail-before assertion — the old code restored the stale
  // `allow` path here.
  const afterRun2 = arrayEntryRecords(root, 'settings-array:')[0]
  expect(afterRun2.paths).not.toHaveProperty('["permissions","allow"]')
  expect(afterRun2.paths).toHaveProperty('["permissions","deny"]')

  // Run 3: the user adds their OWN `allow: ["BaseA"]` and clears `deny` (so the op
  // no longer declines). With the stale proof relinquished, agentplan does not own
  // the user's `BaseA`, so the merge leaves it alone. (Old code owned it via the
  // restored stale hash and stripped it here — the data loss.)
  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify(
      { permissions: { allow: ['BaseA'], deny: [] } },
      null,
      2,
    )}\n`,
  )

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(readPermissions(root).allow).toEqual(['BaseA'])
  expect(
    arrayEntryRecords(root, 'settings-array:')[0]?.paths ?? {},
  ).not.toHaveProperty('["permissions","allow"]')

  // A clean re-proves per element too and must likewise never delete the user's
  // `BaseA`.
  expect(runAgentplan(root, ['clean']).status).toBe(0)
  expect(readPermissions(root).allow).toEqual(['BaseA'])
})

test('LIVE array-merge TOML: an array of inline-table (object) elements declines the merge, leaves the file untouched, and re-proves ownership', () => {
  // `renderTomlValue` has no inline representation for a plain object, so an
  // owned TOML array that contains an inline table cannot be re-rendered — the
  // splice throws and the whole op declines cleanly (no partial write). Ownership is
  // handled by the re-prove path: the owned string element still on disk is RETAINED.
  const root = makeTempWorkspace()

  // Run 1: agentplan owns `policy.rules: ["StringRule"]` (a single-line array of a
  // string element — renderable, so the merge lands).
  writeFile(root, '.codex/config.toml', '[policy]\nrules = []\n')
  writeFile(root, 'base/codex.keys.toml', '[policy]\nrules = ["StringRule"]\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['policy'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })
  expect(runGenerate(root, ['--text']).status).toBe(0)
  const owned = arrayEntryRecords(root, 'settings-array:')
  expect(owned).toHaveLength(1)
  expect(owned[0].paths).toHaveProperty('["policy","rules"]')

  // The user appends their OWN inline-table element to the array (single line, so it
  // still parses and scans as a confident file).
  const withInlineTable =
    '[policy]\nrules = ["StringRule", { name = "user" }]\n'
  writeFile(root, '.codex/config.toml', withInlineTable)
  // The base now ships a SECOND string, forcing the merge to append — which must
  // re-render the whole array value span and hit the unrenderable inline table.
  writeFile(
    root,
    'base/codex.keys.toml',
    '[policy]\nrules = ["StringRule", "SecondRule"]\n',
  )

  const regen = runGenerate(root, ['--text'])
  // A clean whole-operation decline: nothing written, no corruption.
  expect(regen.status).not.toBe(0)
  expect(regen.stdout + regen.stderr).toContain('settings-write-declined')

  // The file is byte-for-byte untouched: the user's inline table survives, and
  // `SecondRule` never landed.
  expect(read(root, '.codex/config.toml')).toBe(withInlineTable)
  expect(
    (parseToml(withInlineTable) as { policy: { rules: unknown[] } }).policy
      .rules,
  ).toEqual(['StringRule', { name: 'user' }])

  // Re-prove: the owned `StringRule` is still on disk exactly once, so ownership of
  // `policy.rules` is RETAINED (not orphaned by the inline-table decline).
  const retained = arrayEntryRecords(root, 'settings-array:')
  expect(retained).toHaveLength(1)
  expect(retained[0].paths).toHaveProperty('["policy","rules"]')
})

test('LIVE array-merge: clean surgically strips an owned array element while preserving a datetime sibling', () => {
  // agentplan owns `policy.allow`; the user then adds a datetime sibling. clean
  // strips agentplan's `BaseRule` element with a surgical leaf-level rewrite (only
  // the `allow` array's value span is re-emitted), so the datetime sibling survives
  // byte-for-byte AND the owned element is removed. Nothing of ours remains, so the
  // record is cleared and the lock deleted — no datetime block anymore.
  const root = makeTempWorkspace()

  writeFile(root, '.codex/config.toml', '[policy]\nallow = []\n')
  writeFile(root, 'base/codex.keys.toml', '[policy]\nallow = ["BaseRule"]\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['policy'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  const withDatetime =
    '[policy]\nallow = ["BaseRule"]\nexpires = 2024-01-02T03:04:05.123456+02:30\n'
  writeFile(root, '.codex/config.toml', withDatetime)

  // clean fully succeeds now: the datetime no longer blocks the strip.
  expect(runAgentplan(root, ['clean']).status).toBe(0)

  // The file is NOT deleted; `BaseRule` is spliced out (`allow = []`); the datetime
  // sibling survives byte-for-byte.
  expect(realFs.existsSync(realPath.join(root, '.codex/config.toml'))).toBe(
    true,
  )
  const after = read(root, '.codex/config.toml')
  expect(
    (parseToml(after) as { policy: { allow: string[] } }).policy.allow,
  ).toEqual([])
  expect(after).toContain('2024-01-02T03:04:05.123456+02:30')

  // Nothing of ours remains, so the record was cleared (the lock deleted).
  expect(arrayEntryRecords(root, 'settings-array:')).toHaveLength(0)
})

test('LIVE array-merge TOML: a comment on a sibling key survives a merge', () => {
  // The surgical splice edits ONLY the owned `allow` leaf's value span, so a
  // comment annotating an UNRELATED sibling key in the same `[policy]` table (and
  // that sibling's own value) survives the merge byte-intact.
  const root = makeTempWorkspace()

  writeFile(
    root,
    '.codex/config.toml',
    [
      '[policy]',
      '# user note on timeout',
      'timeout = 30',
      'allow = ["UserRule"]',
      '',
    ].join('\n'),
  )
  writeFile(root, 'base/codex.keys.toml', '[policy]\nallow = ["BaseRule"]\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['policy'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The merge landed on `allow`...
  const after = read(root, '.codex/config.toml')
  expect(
    (parseToml(after) as { policy: { allow: string[]; timeout: number } })
      .policy,
  ).toEqual({ timeout: 30, allow: ['UserRule', 'BaseRule'] })
  // ...and the unrelated sibling key, its value, AND its comment are intact.
  expect(after).toContain('# user note on timeout')
  expect(after).toContain('timeout = 30')

  expect(runAgentplan(root, ['doctor']).status).toBe(0)
})

test('LIVE array-merge TOML: a user-authored empty array container is not deleted on teardown', () => {
  // The user authored `allow = []` under `[policy]`. agentplan owns an element
  // inside it, then the declaration is dropped: teardown strips OUR element with a
  // surgical rewrite but must NEVER delete the user's co-authored `allow` key or the
  // `[policy]` table, even though stripping leaves the array empty.
  const root = makeTempWorkspace()

  writeFile(root, '.codex/config.toml', '[policy]\nallow = []\n')
  writeFile(root, 'base/codex.keys.toml', '[policy]\nallow = ["BaseRule"]\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['policy'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(
    (
      parseToml(read(root, '.codex/config.toml')) as {
        policy: { allow: string[] }
      }
    ).policy.allow,
  ).toEqual(['BaseRule'])

  // Drop the declaration entirely: teardown strips our `BaseRule`.
  writeConfig(root, {
    sources: { instructions: [], settings: [] },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The element is gone, but the user's `[policy]` table and empty `allow` key
  // STILL EXIST (the container is never deleted).
  const after = read(root, '.codex/config.toml')
  const parsed = parseToml(after) as { policy?: { allow?: unknown } }
  expect(parsed.policy).toBeDefined()
  expect(Object.hasOwn(parsed.policy ?? {}, 'allow')).toBe(true)
  expect(parsed.policy?.allow).toEqual([])
})

test('LIVE array-merge TOML: an agentplan-OWNED datetime value declines (narrow fail-close), user data untouched', () => {
  // The fragment ships a datetime as a value agentplan OWNS: `deadline` alongside an
  // owned `allow` array under `[policy]`. Writing `deadline` would have agentplan
  // re-serialize a datetime it owns, which TOML cannot do losslessly — so the whole
  // `policy` key is datetime-declined fail-closed: nothing is written, the user's
  // `allow` is NOT merged, and the per-key datetime warning fires. This is the ONLY
  // remaining datetime decline on the merge path (a user datetime SIBLING is not).
  const root = makeTempWorkspace()

  const original = '[policy]\nallow = ["UserRule"]\n'
  writeFile(root, '.codex/config.toml', original)
  writeFile(
    root,
    'base/codex.keys.toml',
    '[policy]\nallow = ["BaseRule"]\ndeadline = 2024-01-02T03:04:05Z\n',
  )
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['policy'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  const gen = runGenerate(root, ['--text'])
  // A datetime decline is a non-fatal warning, not an error abort.
  expect(gen.status).toBe(0)

  // Nothing was written lossily: the file is byte-for-byte unchanged, `allow` was
  // NOT merged, and no `deadline` was emitted.
  const after = read(root, '.codex/config.toml')
  expect(after).toBe(original)
  expect(after).not.toContain('deadline')
  expect(
    (parseToml(after) as { policy: { allow: string[] } }).policy.allow,
  ).toEqual(['UserRule'])

  // The owned-datetime decline is surfaced per-key, never as a generic whole-file
  // decline.
  const output = gen.stdout + gen.stderr
  expect(output).toContain('settings-array-merge-datetime-unsupported')
  expect(output).not.toContain('settings-write-declined')
})

test('LIVE array-merge: a top-level datetime declines alone while sibling array-free keys still land', () => {
  // Two array-free keys are distributed to one TOML target: a plain scalar
  // (`model`) and a datetime (`expires`). Grouped into ONE whole-value operation,
  // the datetime's serializer throw would decline the WHOLE group and poison
  // `model`. Pre-declining the datetime in the plan isolates it: `model` lands in
  // a clean group, `expires` is declined with the per-key datetime diagnostic, and
  // the user's `approval_policy` is untouched.
  const root = makeTempWorkspace()

  writeFile(root, '.codex/config.toml', 'approval_policy = "on-request"\n')
  writeFile(
    root,
    'base/codex.keys.toml',
    'model = "gpt-5"\nexpires = 2024-01-02T03:04:05Z\n',
  )
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['model', 'expires'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  const gen = runGenerate(root, ['--text'])
  expect(gen.status).toBe(0)

  const after = read(root, '.codex/config.toml')
  const parsed = parseToml(after) as Record<string, unknown>

  // The sibling scalar LANDS despite the datetime next to it in the same group.
  expect(parsed.model).toBe('gpt-5')
  // The datetime is NOT written: no assignment, no empty `[expires]` table.
  expect(after).not.toContain('expires')
  expect(after).not.toContain('[expires]')
  // The user's own key is untouched.
  expect(parsed.approval_policy).toBe('on-request')

  // The datetime decline is surfaced per-key, NOT as a generic whole-file decline.
  const output = gen.stdout + gen.stderr
  expect(output).toContain('settings-array-merge-datetime-unsupported')
  expect(output).not.toContain('settings-write-declined')
})

test('LIVE array-merge: a user key named __proto__ survives merge and teardown', () => {
  // The user's `permissions` object carries a member literally named `__proto__`.
  // The merge rebuilds `permissions` (owning a new `allow` element), and the
  // teardown-strip rebuilds it again. Both reconstructions must build a
  // NULL-PROTOTYPE object so `__proto__` stays an own data member, never a silent
  // prototype rewrite that drops it. It must still be a real member on disk after
  // both the merge write and the teardown write.
  const root = makeTempWorkspace()

  // The user pre-authored `allow` AND a `__proto__` member.
  writeFile(
    root,
    '.claude/settings.json',
    `${JSON.stringify(
      { permissions: { allow: ['A'], ['__proto__']: { token: 'keep' } } },
      null,
      2,
    )}\n`,
  )
  // The fragment owns `permissions.allow` with a NEW element, forcing a real
  // rewrite of the whole `permissions` object.
  writeFile(
    root,
    'base/claude.keys.json',
    `${JSON.stringify({ permissions: { allow: ['B'] } })}\n`,
  )
  writePermissionsConfig(root)

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // `allow` merged (agentplan's `B` appended after the user's `A`)...
  expect(readPermissions(root).allow).toEqual(['A', 'B'])
  // ...and the on-disk file still carries `__proto__` as a real OWN JSON member.
  // `JSON.parse` materializes `__proto__` as an own data property (unlike a plain
  // object literal, or the lenient jsonc parser, which would fold it into the
  // prototype), so it is the honest reader for this proof.
  expect(readProtoMember(root)).toEqual({ token: 'keep' })

  // Drop `permissions` from the config so teardown/stripNode runs over it.
  writeConfig(root, {
    sources: { instructions: [], settings: [] },
    harnesses: { 'claude-code': 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)

  // agentplan's `B` was stripped, the user's `A` kept, and `__proto__` survived
  // the teardown rewrite as a real own member.
  expect(readPermissions(root).allow).toEqual(['A'])
  expect(readProtoMember(root)).toEqual({ token: 'keep' })
})

/** Writes the agentplan config owning `policy` in `.codex/config.toml`. */
function writeCodexPolicyConfig(root: string): void {
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['policy'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })
}

/** The parsed `[policy]` table of the target `.codex/config.toml`. */
function readCodexPolicy(root: string): Record<string, unknown> {
  return (
    parseToml(read(root, '.codex/config.toml')) as Record<string, unknown>
  ).policy as Record<string, unknown>
}

test('LIVE array-merge TOML: a datetime-decline RE-PROVES a datetime-declined key and never restores stale deletion authority', () => {
  // Datetime-decline retention. agentplan owns
  // `policy.allow: ["BaseA"]`. The user removes `BaseA`, then the fragment ships a
  // datetime SIBLING (`deadline`) that makes the whole `policy` key datetime-decline.
  // Blindly restoring the stale `BaseA` element hash would let a later run that sees
  // the user re-add their OWN `BaseA` claim and then delete it. The decline
  // re-proves the datetime-declined key's prior paths against the live document, so
  // the gone `BaseA` is RELINQUISHED and the user's later `BaseA` is left alone.
  const root = makeTempWorkspace()

  // Run 1: agentplan owns `policy.allow` (its `BaseA` element).
  writeFile(root, '.codex/config.toml', '[policy]\nallow = []\n')
  writeFile(root, 'base/codex.keys.toml', '[policy]\nallow = ["BaseA"]\n')
  writeCodexPolicyConfig(root)
  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(arrayEntryRecords(root, 'settings-array:')[0].paths).toHaveProperty(
    '["policy","allow"]',
  )

  // Run 2: the user removes `BaseA` (allow now empty), and the fragment adds a
  // datetime sibling under `[policy]`, so the whole key datetime-declines.
  writeFile(root, '.codex/config.toml', '[policy]\nallow = []\n')
  writeFile(
    root,
    'base/codex.keys.toml',
    '[policy]\nallow = ["BaseA"]\ndeadline = 2024-01-02T03:04:05Z\n',
  )
  const run2 = runGenerate(root, ['--text'])
  // A datetime pre-decline is a non-fatal warning, not an error abort.
  expect(run2.status).toBe(0)
  expect(run2.stdout + run2.stderr).toContain(
    'settings-array-merge-datetime-unsupported',
  )

  // The stale `BaseA` claim is RELINQUISHED: the re-prove found it gone from disk,
  // so the lock no longer owns `policy.allow`. This is the fail-before assertion —
  // the old blind retention restored the stale hash here.
  const afterRun2 = arrayEntryRecords(root, 'settings-array:')[0]?.paths ?? {}
  expect(afterRun2).not.toHaveProperty('["policy","allow"]')

  // Run 3: the user re-adds their OWN `BaseA` and the datetime goes away. With the
  // stale proof relinquished, agentplan does NOT own the user's `BaseA` (a squatter
  // collision), so the merge leaves it in place.
  writeFile(root, '.codex/config.toml', '[policy]\nallow = ["BaseA"]\n')
  writeFile(root, 'base/codex.keys.toml', '[policy]\nallow = ["BaseA"]\n')
  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(readCodexPolicy(root).allow).toEqual(['BaseA'])

  // A clean must likewise never delete the user's `BaseA` — agentplan owns none of it.
  expect(runAgentplan(root, ['clean']).status).toBe(0)
  expect(readCodexPolicy(root).allow).toEqual(['BaseA'])
})

test('LIVE array-merge TOML: a clean that declines a parsed strip re-proves and keeps only the surviving element, so a later clean never deletes a user re-added element', () => {
  // clean data-loss, under the three-phase clean model. agentplan owns
  // `policy.allow: ["A"]` AND `policy.deny: ["B"]`. The user removes `B` and adds an
  // array of tables, which makes the file unspliceable. The strip cannot remove the owned `allow`
  // element, so the WHOLE strip DECLINES against a PARSED file. clean RE-PROVES its
  // prior ownership against the live document and REWRITES the lock keeping only what
  // still proves out: `allow`'s `A` is still on disk (exactly once), so its claim is
  // KEPT (orphaned in place, still agentplan's to finish stripping later); the user's
  // removed `deny: B` is gone, so that claim is DROPPED. No stale `deny` authority
  // survives to delete the user's re-added `B`.
  const root = makeTempWorkspace()

  // Run 1: agentplan owns `policy.allow: ["A"]` and `policy.deny: ["B"]`.
  writeFile(root, '.codex/config.toml', '[policy]\nallow = []\ndeny = []\n')
  writeFile(
    root,
    'base/codex.keys.toml',
    '[policy]\nallow = ["A"]\ndeny = ["B"]\n',
  )
  writeCodexPolicyConfig(root)
  expect(runGenerate(root, ['--text']).status).toBe(0)
  const afterRun1 = arrayEntryRecords(root, 'settings-array:')[0].paths
  expect(afterRun1).toHaveProperty('["policy","allow"]')
  expect(afterRun1).toHaveProperty('["policy","deny"]')

  // The user removes `B` (deny empty) and adds an array of tables (unspliceable).
  const reformatted = [
    '[policy]',
    'allow = ["A"]',
    'deny = []',
    '',
    '[[profiles]]',
    'name = "fast"',
    '',
  ].join('\n')
  writeFile(root, '.codex/config.toml', reformatted)

  // First clean: the strip declines on the unspliceable file (a parsed decline). clean
  // re-proves and rewrites the lock, so it is RETAINED (exit 1) and the file is left
  // untouched (agentplan's `A` orphaned in place, still claimed).
  expect(runAgentplan(root, ['clean']).status).toBe(1)
  expect(read(root, '.codex/config.toml')).toBe(reformatted)

  // The rewritten lock claims `allow` (re-proven, still on disk) but NOT `deny` (the
  // user removed it). This is the fail-before assertion: the old blind retention kept a
  // `deny` claim the second clean turned on the user's re-added `B`.
  const afterClean1 = arrayEntryRecords(root, 'settings-array:')[0]?.paths ?? {}
  expect(afterClean1).toHaveProperty('["policy","allow"]')
  expect(afterClean1).not.toHaveProperty('["policy","deny"]')
  expect(realFs.existsSync(realPath.join(root, 'agentplan.lock.json'))).toBe(
    true,
  )

  // The user removes the array of tables and re-adds their OWN `deny: ["B"]`.
  writeFile(
    root,
    '.codex/config.toml',
    '[policy]\nallow = ["A"]\ndeny = ["B"]\n',
  )

  // Second clean: the file is spliceable now, so agentplan's `A` is finally stripped and
  // the lock is deleted with nothing else owned. `deny: ["B"]` was never claimed after
  // the re-prove, so the user's re-added element survives untouched.
  expect(runAgentplan(root, ['clean']).status).toBe(0)
  expect(readCodexPolicy(root).deny).toEqual(['B'])
})

test('LIVE clean whole-value: a stripped settings key drops its claim, so a later user-recreated identical key SURVIVES', () => {
  // The recreate-survives cycle for a WHOLE-VALUE settings key. agentplan owns `theme`
  // and `accent` in opencode.json. The user drifts `accent`, so the clean must RETAIN
  // (rewrite) the lock. clean strips `theme` and DROPS its claim while keeping the
  // drifted `accent` claim; when the user later re-adds an identical `theme`, a second
  // clean has no claim over it, so it survives. Under the old byte-for-byte retention
  // the stripped `theme`'s hash lingered and the second clean deleted the re-added key.
  const root = makeTempWorkspace()

  writeFile(root, 'opencode.json', '{\n  "username": "kai"\n}\n')
  writeFile(
    root,
    'base/opencode.keys.json',
    '{ "theme": "tokyonight", "accent": "blue" }\n',
  )
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/opencode.keys.json',
          to: 'opencode.json',
          keys: ['theme', 'accent'],
        },
      ],
    },
    harnesses: { opencode: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(readSettingValue(root, 'opencode.json', 'json', 'theme')).toBe(
    'tokyonight',
  )

  // The user drifts `accent` (a hand-edit) so the clean retains and rewrites the lock.
  const drifted = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  drifted.accent = 'crimson'
  writeFile(root, 'opencode.json', `${JSON.stringify(drifted, null, 2)}\n`)

  // First clean: strips `theme` and DROPS its claim; keeps the drifted `accent` claim.
  expect(runAgentplan(root, ['clean']).status).toBe(1)
  expect(
    readSettingValue(root, 'opencode.json', 'json', 'theme'),
  ).toBeUndefined()
  const records = ownedEntryRecords(root, 'settings-entries:')
  expect(records).toHaveLength(1)
  expect(Object.keys(records[0].entries)).toEqual(['accent'])

  // The user re-adds an identical `theme`.
  const recreated = parseJsonc<Record<string, unknown>>(
    read(root, 'opencode.json'),
  )
  recreated.theme = 'tokyonight'
  writeFile(root, 'opencode.json', `${JSON.stringify(recreated, null, 2)}\n`)

  // Second clean: no claim over `theme`, so the user's re-added key SURVIVES.
  runAgentplan(root, ['clean'])
  expect(readSettingValue(root, 'opencode.json', 'json', 'theme')).toBe(
    'tokyonight',
  )
})

test('LIVE clean array: a stripped array element drops its claim, so a later user-recreated identical element SURVIVES', () => {
  // The recreate-survives cycle for a settings ARRAY element, under the uniform model.
  // agentplan owns `policy.allow: ["A"]` (an array element) AND a scalar `model` in
  // .codex/config.toml. The user drifts `model`, so the clean must RETAIN (rewrite) the
  // lock. clean strips the array element `A` and DROPS the array claim while keeping the
  // drifted `model` claim; when the user later re-adds an identical `A`, a second clean
  // has no claim over it, so it survives. The old array preflight LEFT array records
  // alone on a retained lock; the uniform model strips and drops them like every other
  // record while still never deleting a user's re-added element.
  const root = makeTempWorkspace()

  writeFile(root, '.codex/config.toml', '[policy]\nallow = []\n')
  writeFile(
    root,
    'base/codex.keys.toml',
    'model = "x"\n[policy]\nallow = ["A"]\n',
  )
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['model', 'policy'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(readCodexPolicy(root).allow).toEqual(['A'])
  expect(arrayEntryRecords(root, 'settings-array:')).toHaveLength(1)

  // The user drifts the scalar `model` so the clean retains and rewrites the lock.
  writeFile(
    root,
    '.codex/config.toml',
    'model = "user-edit"\n[policy]\nallow = ["A"]\n',
  )

  // First clean: strips the array element `A` and DROPS the array claim; the drifted
  // scalar `model` keeps its whole-value claim, so the lock is retained (rewritten).
  expect(runAgentplan(root, ['clean']).status).toBe(1)
  expect(readCodexPolicy(root).allow).toEqual([])
  expect(arrayEntryRecords(root, 'settings-array:')).toHaveLength(0)

  // The user re-adds an identical `A`.
  writeFile(
    root,
    '.codex/config.toml',
    'model = "user-edit"\n[policy]\nallow = ["A"]\n',
  )

  // Second clean: no claim over the array, so the user's re-added `A` SURVIVES.
  runAgentplan(root, ['clean'])
  expect(readCodexPolicy(root).allow).toEqual(['A'])
})

test('LIVE settings: a scalar key that MIGRATES to a datetime keeps its ownership record (not orphaned)', () => {
  // Array-free datetime migration. agentplan owns `model = "x"` and
  // `deadline = "pending"` (both scalars). The fragment then turns `deadline` into a
  // datetime, which the planner PRE-DECLINES: it is neither rewritten nor removed, so
  // its value stays byte-for-byte on disk. The outcome-driven record builder never
  // re-claims a pre-declined key, so the rebuilt lock would ORPHAN `deadline` (a key
  // agentplan still owns). The fix carries its prior hash forward, so BOTH keys stay
  // owned. `model` (a stable sibling) must also stay retained.
  const root = makeTempWorkspace()

  writeFile(root, 'base/codex.keys.toml', 'model = "x"\ndeadline = "pending"\n')
  writeConfig(root, {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['model', 'deadline'],
        },
      ],
    },
    harnesses: { codex: 'enabled' },
    skills: {},
  })

  // Run 1: agentplan owns both scalar keys.
  expect(runGenerate(root, ['--text']).status).toBe(0)
  const afterRun1 = ownedEntryRecords(root, 'settings-entries:')[0].entries
  expect(afterRun1).toHaveProperty('model')
  expect(afterRun1).toHaveProperty('deadline')

  // Run 2: `model` unchanged; `deadline` becomes a datetime and pre-declines.
  writeFile(
    root,
    'base/codex.keys.toml',
    'model = "x"\ndeadline = 2024-01-02T03:04:05Z\n',
  )
  const run2 = runGenerate(root, ['--text'])
  expect(run2.status).toBe(0)
  expect(run2.stdout + run2.stderr).toContain(
    'settings-array-merge-datetime-unsupported',
  )

  // `deadline`'s value is left byte-for-byte on disk (its owned scalar, untouched).
  expect(readSettingValue(root, '.codex/config.toml', 'toml', 'deadline')).toBe(
    'pending',
  )

  // BOTH keys stay owned: `deadline`'s prior claim is retained (not orphaned), and
  // the stable `model` sibling is retained too. Fail-before: `deadline` was dropped.
  const afterRun2 = ownedEntryRecords(root, 'settings-entries:')[0].entries
  expect(afterRun2).toHaveProperty('model')
  expect(afterRun2).toHaveProperty('deadline')
})

test('LIVE settings: a datetime-declined whole-value key whose value the user EDITED is DROPPED, so the user value later survives a teardown', () => {
  // Whole-value datetime retention. agentplan owns `deadline = "pending"`. The user
  // edits it to `"mine"`, then the fragment turns `deadline` into a datetime, so the
  // array-FREE key is datetime-PRE-DECLINED: its write declines and `"mine"` is left
  // untouched. Carrying the prior `hash("pending")` forward regardless of the live
  // value would let the lock re-claim `deadline` — and when the user later writes
  // their OWN `deadline = "pending"` and the declaration is dropped, the stale hash
  // would match and the teardown would DELETE the user's key. The planner RE-PROVES
  // at apply time against the live document: `"mine"` no longer
  // hashes to `hash("pending")`, so the claim is DROPPED and the user's later value is
  // never mistaken for ours.
  const root = makeTempWorkspace()

  writeFile(root, 'base/codex.keys.toml', 'model = "x"\ndeadline = "pending"\n')
  const withDeadline = {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['model', 'deadline'],
        },
      ],
    },
    harnesses: { codex: 'enabled' as const },
    skills: {},
  }
  writeConfig(root, withDeadline)

  // Run 1: agentplan owns both scalar keys, `deadline = "pending"`.
  expect(runGenerate(root, ['--text']).status).toBe(0)
  const afterRun1 = ownedEntryRecords(root, 'settings-entries:')[0].entries
  expect(afterRun1).toHaveProperty('deadline')

  // The user EDITS `deadline` to their own `"mine"` (model left owned and unchanged).
  writeFile(root, '.codex/config.toml', 'model = "x"\ndeadline = "mine"\n')

  // Run 2: the fragment turns `deadline` into a datetime → array-free datetime
  // pre-decline. The write declines, so `"mine"` is left byte-for-byte on disk.
  writeFile(
    root,
    'base/codex.keys.toml',
    'model = "x"\ndeadline = 2024-01-02T03:04:05Z\n',
  )
  const run2 = runGenerate(root, ['--text'])
  expect(run2.status).toBe(0)
  expect(run2.stdout + run2.stderr).toContain(
    'settings-array-merge-datetime-unsupported',
  )
  // The user's edit is untouched.
  expect(readSettingValue(root, '.codex/config.toml', 'toml', 'deadline')).toBe(
    'mine',
  )

  // The re-prove DROPS `deadline`: `"mine"` does not hash to the prior `"pending"`
  // claim, so the lock no longer owns it (`model`, still `"x"`, stays owned). This is
  // the fail-before assertion — the old planner re-claimed `deadline` here.
  const afterRun2 = ownedEntryRecords(root, 'settings-entries:')[0].entries
  expect(afterRun2).toHaveProperty('model')
  expect(afterRun2).not.toHaveProperty('deadline')

  // The user later writes their OWN `deadline = "pending"` (value now equal to the old
  // stale hash), and the declaration drops `deadline` (only `model` remains managed).
  writeFile(root, '.codex/config.toml', 'model = "x"\ndeadline = "pending"\n')
  writeFile(root, 'base/codex.keys.toml', 'model = "x"\n')
  writeConfig(root, {
    ...withDeadline,
    sources: {
      ...withDeadline.sources,
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['model'],
        },
      ],
    },
  })

  // Run 3: `deadline` is not owned (its claim was dropped), so the teardown never
  // removes it — the user's `deadline = "pending"` SURVIVES. The old code owned it via
  // the restored stale hash and deleted it here.
  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(readSettingValue(root, '.codex/config.toml', 'toml', 'deadline')).toBe(
    'pending',
  )
})

test('LIVE settings: a datetime re-prove through a SYMLINKED ANCESTOR retains nothing, so the user value survives a later teardown', () => {
  // The apply-time datetime re-prove (`reproveDatetimeDeclinedHashes`) must run the same
  // containment guards as the file executor. `.codex -> <outside root>` is a symlinked
  // ANCESTOR that lstat FOLLOWS, so a re-prove that lstats only the FINAL component would
  // read an out-of-root `config.toml`, find the owned value, and RETAIN a hash for a path
  // the executor classifies UNTOUCHABLE. That stale authority would later let a teardown
  // delete the user's scalar. The re-prove applies `staysWithinRoot` +
  // `parentRealpathWithinRoot` before reading, so the symlinked-ancestor target retains
  // NOTHING and the ownership claim is dropped.
  const root = makeTempWorkspace()

  // A directory OUTSIDE the workspace root, carrying a `config.toml` with the owned value.
  const externalDir = realFs.mkdtempSync(
    realPath.join(os.tmpdir(), 'agentplan-external-'),
  )
  tempRoots.push(externalDir)
  realFs.writeFileSync(
    realPath.join(externalDir, 'config.toml'),
    'deadline = "pending"\n',
  )

  const codexConfig = {
    sources: {
      instructions: [],
      settings: [
        {
          from: 'base/codex.keys.toml',
          to: '.codex/config.toml',
          keys: ['deadline'],
        },
      ],
    },
    harnesses: { codex: 'enabled' as const },
    skills: {},
  }

  // Run 1: bootstrap ownership. agentplan BIRTHS a real in-root `.codex/config.toml`
  // with `deadline = "pending"` (birthing it, not squatting a user's identical value),
  // so a later run has a prior hash to propose as a datetime candidate.
  writeFile(root, 'base/codex.keys.toml', 'deadline = "pending"\n')
  writeConfig(root, codexConfig)
  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(
    ownedEntryRecords(root, 'settings-entries:')[0].entries,
  ).toHaveProperty('deadline')

  // Replace the in-root `.codex` directory with a SYMLINK to the outside directory.
  realFs.rmSync(realPath.join(root, '.codex'), {
    recursive: true,
    force: true,
  })
  realFs.symlinkSync(externalDir, realPath.join(root, '.codex'))

  // Run 2: the fragment turns `deadline` into a datetime → array-free datetime pre-decline.
  // The apply-time re-prove would read `.codex/config.toml` THROUGH the symlinked ancestor.
  writeFile(root, 'base/codex.keys.toml', 'deadline = 2024-01-02T03:04:05Z\n')
  const run2 = runGenerate(root, ['--text'])
  expect(run2.status).toBe(0)
  expect(run2.stdout + run2.stderr).toContain(
    'settings-array-merge-datetime-unsupported',
  )

  // The re-prove retains NOTHING for the symlinked-ancestor target: the containment guards
  // refuse it, so the claim is DROPPED. Fail-before: the old code read through the symlink
  // and re-claimed `deadline`.
  expect(ownedEntryRecords(root, 'settings-entries:')).toHaveLength(0)

  // The user later has a REAL in-root `.codex/config.toml` with a matching value, and the
  // key is dropped from the config (codex still enabled, no settings bindings).
  realFs.unlinkSync(realPath.join(root, '.codex'))
  writeFile(root, '.codex/config.toml', 'deadline = "pending"\n')
  writeConfig(root, {
    ...codexConfig,
    sources: { ...codexConfig.sources, settings: [] },
  })

  // Run 3 (teardown): `deadline` is not owned (its claim was dropped), so nothing removes
  // it — the user's `deadline = "pending"` SURVIVES. The old code owned it via the stale
  // symlink-read hash and deleted it here.
  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(readSettingValue(root, '.codex/config.toml', 'toml', 'deadline')).toBe(
    'pending',
  )
})

test('LIVE clean: an unaccounted record present, clean does NOT strip a settings-array record and leaves the lock byte-for-byte', () => {
  // clean, the PREFLIGHT. When any unaccounted/malformed record
  // forces the lock to be RETAINED byte-for-byte, clean must NOT strip a valid array
  // record's owned element. Stripping the element while the record's claim stays in the
  // retained lock is the split state a later clean could turn on the user's re-add.
  // The preflight leaves BOTH the element and the claim in place (consistent), reports
  // the record retained, and touches the lock not at all. Fail-before: the old clean
  // stripped the element and then had to surgically revoke the record from the lock.
  const root = makeTempWorkspace()

  writeFile(root, '.codex/config.toml', '[policy]\nallow = []\n')
  writeFile(root, 'base/codex.keys.toml', '[policy]\nallow = ["BaseRule"]\n')
  writeCodexPolicyConfig(root)
  expect(runGenerate(root, ['--text']).status).toBe(0)

  // The valid array record agentplan just wrote (its element hash is nonempty), and
  // its `BaseRule` element on disk.
  const validRecord = arrayEntryRecords(root, 'settings-array:')[0]
  expect(validRecord.paths['["policy","allow"]'].hashes.length).toBeGreaterThan(
    0,
  )
  expect(
    (
      parseToml(read(root, '.codex/config.toml')) as {
        policy: { allow: string[] }
      }
    ).policy.allow,
  ).toEqual(['BaseRule'])

  // Inject a MALFORMED duplicate with the SAME `(id,path)` but an empty-hash path, which
  // `parseOwnedArtifacts` drops (no authority) — so it is UNACCOUNTED and forces the
  // lock to be retained byte-for-byte.
  const lockPath = realPath.join(root, 'agentplan.lock.json')
  const rawLock = JSON.parse(realFs.readFileSync(lockPath, 'utf8')) as {
    artifacts: Record<string, unknown>[]
  }
  rawLock.artifacts.push({
    id: validRecord.id,
    path: validRecord.path,
    kind: 'owned-array-entries',
    paths: { '["policy","allow"]': { kind: 'array', hashes: [] } },
  })
  const injectedLock = `${JSON.stringify(rawLock, null, 2)}\n`
  realFs.writeFileSync(lockPath, injectedLock)

  // Clean: the unaccounted duplicate retains the lock (exit 1). The valid record's
  // element is NOT stripped.
  expect(runAgentplan(root, ['clean']).status).not.toBe(0)

  // The element REMAINS on disk (never stripped): authority still matches content.
  expect(
    (
      parseToml(read(root, '.codex/config.toml')) as {
        policy: { allow: string[] }
      }
    ).policy.allow,
  ).toEqual(['BaseRule'])

  // The lock is UNCHANGED byte-for-byte: both the valid record and the malformed
  // duplicate are exactly as injected. No surgical rewrite happened.
  expect(realFs.readFileSync(lockPath, 'utf8')).toBe(injectedLock)

  // A SECOND clean (the duplicate still present) still retains and still does not strip
  // the element — no split state ever existed, so the user's element is never deleted.
  runAgentplan(root, ['clean'])
  expect(
    (
      parseToml(read(root, '.codex/config.toml')) as {
        policy: { allow: string[] }
      }
    ).policy.allow,
  ).toEqual(['BaseRule'])
  expect(realFs.readFileSync(lockPath, 'utf8')).toBe(injectedLock)
})

test('LIVE clean: a fully-understood lock strips the array element and drops the record with the deleted lock', () => {
  // clean, the DELETE path. With NO unaccounted/unknown record
  // present the lock is fully understood, so clean strips agentplan's owned element AND
  // drops the record by DELETING the lock. No stale authority can survive, because the
  // whole lock is gone. (A parsed-decline relinquish on this same delete path — element
  // left, record dropped with the lock, later clean never deletes a user re-add — is
  // covered by the array-of-tables clean test above.)
  const root = makeTempWorkspace()

  writeFile(root, '.codex/config.toml', '[policy]\nallow = []\n')
  writeFile(root, 'base/codex.keys.toml', '[policy]\nallow = ["BaseRule"]\n')
  writeCodexPolicyConfig(root)
  expect(runGenerate(root, ['--text']).status).toBe(0)
  expect(arrayEntryRecords(root, 'settings-array:')).toHaveLength(1)

  // Clean: the lock is fully understood (only the one valid record), so clean strips the
  // element and DELETES the lock (exit 0).
  expect(runAgentplan(root, ['clean']).status).toBe(0)

  // The element was spliced out (the user-authored `[policy]`/`allow` container survives).
  expect(
    (
      parseToml(read(root, '.codex/config.toml')) as {
        policy: { allow: string[] }
      }
    ).policy.allow,
  ).toEqual([])

  // The record is gone with the deleted lock — no stale authority persisted.
  expect(realFs.existsSync(realPath.join(root, 'agentplan.lock.json'))).toBe(
    false,
  )
  expect(arrayEntryRecords(root, 'settings-array:')).toHaveLength(0)

  // The user re-adds their OWN identical element; a later clean has no lock, so it is a
  // no-op and the element survives (the removed record cannot delete it).
  writeFile(root, '.codex/config.toml', '[policy]\nallow = ["BaseRule"]\n')
  expect(runAgentplan(root, ['clean']).status).toBe(0)
  expect(
    (
      parseToml(read(root, '.codex/config.toml')) as {
        policy: { allow: string[] }
      }
    ).policy.allow,
  ).toEqual(['BaseRule'])
})
