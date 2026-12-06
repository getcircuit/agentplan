import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import type { SettingsEntry } from '../declared-config.ts'
import * as v from '../vendor/valibot.mjs'
import { resolveSettings, settingsEntriesSchema } from './settings-resolve.ts'
import { SETTINGS_TARGETS } from './settings-targets.ts'

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-settings-resolve-'),
  )
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

/** Writes a fragment file (creating parents). */
function writeFragment(relativePath: string, content: string): void {
  const absolute = path.join(rootDir, relativePath)
  fs.mkdirSync(path.dirname(absolute), { recursive: true })
  fs.writeFileSync(absolute, content)
}

function resolve(entries: SettingsEntry[]) {
  return resolveSettings(entries, rootDir)
}

function codes(diagnostics: Array<{ code: string }>): string[] {
  return diagnostics.map((d) => d.code)
}

test('an entry with no keys owns every top-level key in the fragment', () => {
  writeFragment(
    'base/claude.json',
    JSON.stringify({ outputStyle: 'dark', statusLine: { type: 'command' } }),
  )

  const { effective, diagnostics } = resolve([
    { to: '.claude/settings.json', from: 'base/claude.json', layer: 'self' },
  ])

  expect(diagnostics).toEqual([])
  expect(effective).toEqual([
    {
      to: '.claude/settings.json',
      key: 'outputStyle',
      value: 'dark',
      format: 'json',
      from: 'base/claude.json',
    },
    {
      to: '.claude/settings.json',
      key: 'statusLine',
      value: { type: 'command' },
      format: 'json',
      from: 'base/claude.json',
    },
  ])
})

test('the editor schema rejects an empty keys list, as the resolver does', () => {
  const entry = { from: 'base/claude.json', to: '.claude/settings.json' }

  expect(
    v.safeParse(settingsEntriesSchema, [{ ...entry, keys: [] }]).success,
  ).toBe(false)
  expect(
    v.safeParse(settingsEntriesSchema, [{ ...entry, keys: ['outputStyle'] }])
      .success,
  ).toBe(true)
})

test('an empty keys list is an error', () => {
  writeFragment('base/claude.json', JSON.stringify({ outputStyle: 'dark' }))

  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/claude.json',
      keys: [],
      layer: 'self',
    },
  ])

  expect(effective).toEqual([])
  expect(codes(diagnostics)).toEqual(['settings-keys-required'])
})

test('an explicit keys list narrows ownership to that subset of the fragment', () => {
  writeFragment(
    'base/claude.json',
    JSON.stringify({ outputStyle: 'dark', statusLine: { type: 'command' } }),
  )

  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/claude.json',
      keys: ['outputStyle'],
      layer: 'self',
    },
  ])

  // statusLine is present in the fragment but not owned: the list narrows.
  expect(diagnostics).toEqual([])
  expect(effective).toEqual([
    {
      to: '.claude/settings.json',
      key: 'outputStyle',
      value: 'dark',
      format: 'json',
      from: 'base/claude.json',
    },
  ])
})

test('a reserved key (the co-hosted MCP block key) is a hard error', () => {
  // opencode.json is also the opencode MCP owned-entry file, so `mcp` is reserved.
  writeFragment(
    'base/opencode.json',
    JSON.stringify({ theme: 'dark', mcp: { some: 'server' } }),
  )

  const { effective, diagnostics } = resolve([
    {
      to: 'opencode.json',
      from: 'base/opencode.json',
      keys: ['theme', 'mcp'],
      layer: 'self',
    },
  ])

  // theme still lands; only mcp is rejected.
  expect(effective).toEqual([
    {
      to: 'opencode.json',
      key: 'theme',
      value: 'dark',
      format: 'json',
      from: 'base/opencode.json',
    },
  ])
  expect(codes(diagnostics)).toEqual(['settings-reserved-key'])
})

test('a tombstone targeting a reserved key is hard-rejected, not accepted as a drop', () => {
  // A reserved key (the co-hosted MCP block) is a HARD
  // rejection regardless of operation — dropping it is never legal, even though a
  // drop writes nothing. The reserved-key check must run before the tombstone
  // path, or a reserved-key drop is silently accepted as a no-op
  // (settings-drop-no-match) instead of rejected.
  writeFragment('base/opencode.json', JSON.stringify({ theme: 'tokyonight' }))

  const { effective, diagnostics } = resolve([
    // A base binds a normal key so we can also prove a NON-reserved tombstone
    // still cancels its inherited binding after the reserved one is rejected.
    {
      to: 'opencode.json',
      from: 'base/opencode.json',
      keys: ['theme'],
      layer: 'base',
    },
    // The reserved-key tombstone is rejected outright...
    { to: 'opencode.json', drop: ['mcp'], layer: 'self' },
    // ...while the normal tombstone still cancels its binding.
    { to: 'opencode.json', drop: ['theme'], layer: 'self' },
  ])

  expect(codes(diagnostics)).toEqual(['settings-reserved-key'])
  expect(effective).toEqual([])
})

test('a non-string keys member is a structural error, not a silent drop', () => {
  // `keys` is the OWNERSHIP IDENTITY: a non-string member is malformed config, not
  // a key, so the whole entry is rejected loud rather than the member vanishing
  // via a coercion. A valid string member alongside it does not rescue the entry.
  writeFragment('base/claude.json', JSON.stringify({ outputStyle: 'dark' }))

  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/claude.json',
      keys: ['outputStyle', 7],
      layer: 'self',
    },
  ])

  expect(effective).toEqual([])
  expect(codes(diagnostics)).toEqual(['settings-keys-invalid'])
})

test('an all-string keys list still binds after the member validation', () => {
  // The counterpart to the non-string rejection: a well-formed list still binds.
  writeFragment(
    'base/claude.json',
    JSON.stringify({ outputStyle: 'dark', statusLine: { type: 'command' } }),
  )

  const listResult = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/claude.json',
      keys: ['outputStyle'],
      layer: 'self',
    },
  ])
  expect(listResult.diagnostics).toEqual([])
  expect(listResult.effective.map((setting) => setting.key)).toEqual([
    'outputStyle',
  ])
})

test('a "to" that is not a settings file is an error', () => {
  writeFragment('base/x.json', JSON.stringify({ foo: 1 }))

  const { effective, diagnostics } = resolve([
    {
      to: 'random/file.json',
      from: 'base/x.json',
      keys: ['foo'],
      layer: 'self',
    },
  ])

  expect(effective).toEqual([])
  expect(codes(diagnostics)).toEqual(['settings-target-rejected'])
  for (const target of SETTINGS_TARGETS) {
    expect(diagnostics[0]?.detail).toContain(target.artifactPath)
  }
})

test('an array-valued key binds (routed to the array merge, not rejected)', () => {
  writeFragment(
    'base/claude.json',
    JSON.stringify({ permissions: ['a', 'b'], outputStyle: 'dark' }),
  )

  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/claude.json',
      keys: ['permissions', 'outputStyle'],
      layer: 'self',
    },
  ])

  // Both the array-valued key and the scalar sibling bind: the resolver no longer
  // inspects a value's shape. The planner routes the array-containing key to the
  // element-level merge and the scalar to the whole-value owned-entry path.
  expect(effective).toEqual([
    {
      to: '.claude/settings.json',
      key: 'permissions',
      value: ['a', 'b'],
      format: 'json',
      from: 'base/claude.json',
    },
    {
      to: '.claude/settings.json',
      key: 'outputStyle',
      value: 'dark',
      format: 'json',
      from: 'base/claude.json',
    },
  ])
  expect(diagnostics).toEqual([])
})

test('a whole-object key is owned', () => {
  writeFragment(
    'base/claude.json',
    JSON.stringify({ statusLine: { type: 'command', command: 'echo hi' } }),
  )

  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/claude.json',
      keys: ['statusLine'],
      layer: 'self',
    },
  ])

  expect(diagnostics).toEqual([])
  expect(effective).toEqual([
    {
      to: '.claude/settings.json',
      key: 'statusLine',
      value: { type: 'command', command: 'echo hi' },
      format: 'json',
      from: 'base/claude.json',
    },
  ])
})

test('a missing fragment is an error', () => {
  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/nope.json',
      keys: ['outputStyle'],
      layer: 'self',
    },
  ])

  expect(effective).toEqual([])
  expect(codes(diagnostics)).toEqual(['settings-source-missing'])
})

test('a declared key absent from the fragment is an error', () => {
  writeFragment('base/claude.json', JSON.stringify({ outputStyle: 'dark' }))

  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/claude.json',
      keys: ['statusLine'],
      layer: 'self',
    },
  ])

  expect(effective).toEqual([])
  expect(codes(diagnostics)).toEqual(['settings-key-missing'])
})

test('base and child own disjoint keys of one file: both are effective', () => {
  writeFragment('base/claude.json', JSON.stringify({ outputStyle: 'dark' }))
  writeFragment('self/claude.json', JSON.stringify({ statusLine: 'bar' }))

  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/claude.json',
      keys: ['outputStyle'],
      layer: 'base',
    },
    {
      to: '.claude/settings.json',
      from: 'self/claude.json',
      keys: ['statusLine'],
      layer: 'self',
    },
  ])

  expect(diagnostics).toEqual([])
  expect(effective).toEqual([
    {
      to: '.claude/settings.json',
      key: 'outputStyle',
      value: 'dark',
      format: 'json',
      from: 'base/claude.json',
    },
    {
      to: '.claude/settings.json',
      key: 'statusLine',
      value: 'bar',
      format: 'json',
      from: 'self/claude.json',
    },
  ])
})

test('a same-layer duplicate (to, key) is a config error', () => {
  writeFragment('base/a.json', JSON.stringify({ outputStyle: 'a' }))
  writeFragment('base/b.json', JSON.stringify({ outputStyle: 'b' }))

  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/a.json',
      keys: ['outputStyle'],
      layer: 'self',
    },
    {
      to: '.claude/settings.json',
      from: 'base/b.json',
      keys: ['outputStyle'],
      layer: 'self',
    },
  ])

  // The first binding stands; the duplicate is reported.
  expect(effective).toEqual([
    {
      to: '.claude/settings.json',
      key: 'outputStyle',
      value: 'a',
      format: 'json',
      from: 'base/a.json',
    },
  ])
  expect(codes(diagnostics)).toEqual(['settings-duplicate-key'])
})

test('a cross-layer duplicate (to, key) is a legal override: the downstream source wins', () => {
  writeFragment('base/claude.json', JSON.stringify({ outputStyle: 'base' }))
  writeFragment('self/claude.json', JSON.stringify({ outputStyle: 'self' }))

  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/claude.json',
      keys: ['outputStyle'],
      layer: 'base',
    },
    {
      to: '.claude/settings.json',
      from: 'self/claude.json',
      keys: ['outputStyle'],
      layer: 'self',
    },
  ])

  expect(diagnostics).toEqual([])
  expect(effective).toEqual([
    {
      to: '.claude/settings.json',
      key: 'outputStyle',
      value: 'self',
      format: 'json',
      from: 'self/claude.json',
    },
  ])
})

test('a per-key tombstone drops one inherited key and keeps its sibling', () => {
  writeFragment(
    'base/claude.json',
    JSON.stringify({ outputStyle: 'dark', statusLine: 'bar' }),
  )

  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/claude.json',
      keys: ['outputStyle', 'statusLine'],
      layer: 'base',
    },
    {
      to: '.claude/settings.json',
      drop: ['statusLine'],
      layer: 'self',
    },
  ])

  expect(diagnostics).toEqual([])
  expect(effective).toEqual([
    {
      to: '.claude/settings.json',
      key: 'outputStyle',
      value: 'dark',
      format: 'json',
      from: 'base/claude.json',
    },
  ])
})

test('a tombstone spelled differently cancels an inherited binding (canonical fold identity)', () => {
  // The (to, key) fold identity is canonical, so
  // `./opencode.json` and `opencode.json` are ONE identity. A tombstone spelled
  // one way must cancel a binding declared the other way — before the fix it
  // missed and warned `settings-drop-no-match` while the binding survived.
  writeFragment('base/opencode.json', JSON.stringify({ theme: 'tokyonight' }))

  const { effective, diagnostics } = resolve([
    {
      to: 'opencode.json',
      from: 'base/opencode.json',
      keys: ['theme'],
      layer: 'base',
    },
    { to: './opencode.json', drop: ['theme'], layer: 'self' },
  ])

  // The differently-spelled tombstone matched and dropped the inherited binding.
  expect(diagnostics).toEqual([])
  expect(effective).toEqual([])
})

test('two materializing entries spelling one file differently for one key is a hard error', () => {
  // The canonical identity also makes two spellings of one key in ONE layer a
  // same-layer duplicate (a hard error), never a silent double-own.
  writeFragment('base/a.json', JSON.stringify({ theme: 'a' }))
  writeFragment('base/b.json', JSON.stringify({ theme: 'b' }))

  const { effective, diagnostics } = resolve([
    {
      to: 'opencode.json',
      from: 'base/a.json',
      keys: ['theme'],
      layer: 'self',
    },
    {
      to: './opencode.json',
      from: 'base/b.json',
      keys: ['theme'],
      layer: 'self',
    },
  ])

  expect(codes(diagnostics)).toEqual(['settings-duplicate-key'])
  // The first binding stands; its RAW declared spelling is preserved so the
  // planner can still reason about the declared form.
  expect(effective).toEqual([
    {
      to: 'opencode.json',
      key: 'theme',
      value: 'a',
      format: 'json',
      from: 'base/a.json',
    },
  ])
})

test('a drop followed by a later re-declare re-materializes the key (fold order)', () => {
  writeFragment('base/claude.json', JSON.stringify({ outputStyle: 'base' }))
  writeFragment('self/claude.json', JSON.stringify({ outputStyle: 'self' }))

  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/claude.json',
      keys: ['outputStyle'],
      layer: 'base',
    },
    {
      to: '.claude/settings.json',
      drop: ['outputStyle'],
      layer: 'middle',
    },
    {
      to: '.claude/settings.json',
      from: 'self/claude.json',
      keys: ['outputStyle'],
      layer: 'self',
    },
  ])

  expect(diagnostics).toEqual([])
  expect(effective).toEqual([
    {
      to: '.claude/settings.json',
      key: 'outputStyle',
      value: 'self',
      format: 'json',
      from: 'self/claude.json',
    },
  ])
})

test('a tombstone matching no live binding warns and does nothing', () => {
  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      drop: ['statusLine'],
      layer: 'self',
    },
  ])

  expect(effective).toEqual([])
  expect(codes(diagnostics)).toEqual(['settings-drop-no-match'])
})

test('an empty drop list is an error: a tombstone must name the keys to drop', () => {
  const { effective, diagnostics } = resolve([
    { to: '.claude/settings.json', drop: [], layer: 'self' },
  ])

  expect(effective).toEqual([])
  expect(codes(diagnostics)).toEqual(['settings-keys-required'])
})

test('a non-string drop member is a structural error, not a silent drop', () => {
  // `drop` is the identity of the keys to suppress: a non-string member is
  // malformed config, so the whole tombstone is rejected loud, never coerced.
  const { effective, diagnostics } = resolve([
    { to: '.claude/settings.json', drop: ['statusLine', 7], layer: 'self' },
  ])

  expect(effective).toEqual([])
  expect(codes(diagnostics)).toEqual(['settings-keys-invalid'])
})

test('an entry with both keys and drop is a structural error', () => {
  // `keys` narrows OWNING (materialize-only); `drop` names a tombstone's targets.
  // Carrying both is a config error, not a second way to name the dropped keys.
  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      keys: ['statusLine'],
      drop: ['statusLine'],
      layer: 'self',
    },
  ])

  expect(effective).toEqual([])
  expect(codes(diagnostics)).toEqual(['settings-entry-shape'])
})

test('an entry with both from and drop is a structural error', () => {
  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/claude.json',
      drop: ['outputStyle'],
      layer: 'self',
    },
  ])

  expect(effective).toEqual([])
  expect(codes(diagnostics)).toEqual(['settings-entry-shape'])
})

test('a non-array keys (a number) is rejected loud and binds nothing', () => {
  // `keys` reaches the resolver RAW, so a malformed non-array value can no longer
  // be silently erased into a live own-all: it is a hard structural error.
  writeFragment('base/claude.json', JSON.stringify({ outputStyle: 'dark' }))

  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/claude.json',
      keys: 3,
      layer: 'self',
    },
  ])

  expect(effective).toEqual([])
  expect(codes(diagnostics)).toEqual(['settings-keys-invalid'])
})

test('the removed "*" keys wildcard is a dedicated migration error, binding nothing', () => {
  // The wildcard was removed this branch. A config still carrying `keys: "*"` must
  // get an unambiguous migration error (omit `keys` to own the whole fragment),
  // never a silent own-all.
  writeFragment('base/claude.json', JSON.stringify({ outputStyle: 'dark' }))

  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/claude.json',
      keys: '*',
      layer: 'self',
    },
  ])

  expect(effective).toEqual([])
  expect(codes(diagnostics)).toEqual(['settings-keys-invalid'])
  // The message names the migration path so the user knows exactly how to fix it.
  expect(diagnostics[0].detail).toContain(
    'omit "keys" to own the whole fragment',
  )
})

test('an entry carrying both keys and drop is a shape error (masked-erase case now caught)', () => {
  // With `keys` preserved RAW, a `{ to, keys, drop }` entry can no longer have its
  // `keys` silently erased into a valid tombstone: the keys-and-drop coexist error
  // fires. `keys: true` also proves the coexist check runs BEFORE per-list shape
  // validation.
  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      keys: true,
      drop: ['theme'],
      layer: 'self',
    },
  ])

  expect(effective).toEqual([])
  expect(codes(diagnostics)).toEqual(['settings-entry-shape'])
})

test('an entry with from and a non-array drop is a from+drop shape error (the more informative one)', () => {
  // `{ from, to, drop: true }`: both the from+drop coexist error and the drop-not-
  // an-array error could apply. The from+drop coexist error is checked first and is
  // the more informative, so that is the deterministic outcome.
  writeFragment('base/claude.json', JSON.stringify({ outputStyle: 'dark' }))

  const { effective, diagnostics } = resolve([
    {
      to: '.claude/settings.json',
      from: 'base/claude.json',
      drop: true,
      layer: 'self',
    },
  ])

  expect(effective).toEqual([])
  expect(codes(diagnostics)).toEqual(['settings-entry-shape'])
})

test('a tombstone whose drop is a non-array (a bare true) is rejected loud', () => {
  // A lone `{ to, drop: true }` has no `from`, so it reaches the tombstone path and
  // is rejected as a malformed drop (not an array), never coerced into a live
  // own-all or a no-op.
  const { effective, diagnostics } = resolve([
    { to: '.claude/settings.json', drop: true, layer: 'self' },
  ])

  expect(effective).toEqual([])
  expect(codes(diagnostics)).toEqual(['settings-keys-invalid'])
})

test('a TOML target carries format: "toml" and reads the fragment as TOML', () => {
  writeFragment(
    'base/codex.toml',
    'model = "gpt-5"\napproval_policy = "on-request"\n',
  )

  const { effective, diagnostics } = resolve([
    {
      to: '.codex/config.toml',
      from: 'base/codex.toml',
      keys: ['model', 'approval_policy'],
      layer: 'self',
    },
  ])

  expect(diagnostics).toEqual([])
  expect(effective).toEqual([
    {
      to: '.codex/config.toml',
      key: 'model',
      value: 'gpt-5',
      format: 'toml',
      from: 'base/codex.toml',
    },
    {
      to: '.codex/config.toml',
      key: 'approval_policy',
      value: 'on-request',
      format: 'toml',
      from: 'base/codex.toml',
    },
  ])
})

test('one fragment used by a TOML target and a JSON target is parsed in EACH format, never cross-fed', () => {
  // A fragment that is valid TOML but INVALID JSON. If the parse cache were keyed
  // by path alone, whichever target ran first (here the TOML one) would poison
  // the cache and hand its parse to the other target — so the JSON target would
  // wrongly succeed on a TOML parse. Keyed by (path, format), the JSON target
  // re-parses in its own format and correctly reports the fragment unreadable.
  writeFragment('base/shared.conf', 'model = "gpt-5"\n')

  const { effective, diagnostics } = resolve([
    // TOML target first — the order that poisons a path-only cache.
    {
      to: '.codex/config.toml',
      from: 'base/shared.conf',
      keys: ['model'],
      layer: 'self',
    },
    {
      to: 'opencode.json',
      from: 'base/shared.conf',
      keys: ['model'],
      layer: 'self',
    },
  ])

  // The TOML target parsed and bound its key.
  expect(effective).toEqual([
    {
      to: '.codex/config.toml',
      key: 'model',
      value: 'gpt-5',
      format: 'toml',
      from: 'base/shared.conf',
    },
  ])
  // The JSON target got its OWN (failing) JSON parse, not the TOML one.
  expect(codes(diagnostics)).toEqual(['settings-source-unreadable'])
})

test('a leading ~ in fragment string values expands to the home directory', () => {
  writeFragment(
    'base/claude.json',
    JSON.stringify({
      env: { KUBECONFIG: '~/.kube/readonly-config', PLAIN: 'readonly' },
      statusLine: { type: 'command', command: '~/bin/statusline.sh' },
      outputStyle: 'dark',
    }),
  )

  const { effective, diagnostics } = resolve([
    { to: '.claude/settings.json', from: 'base/claude.json', layer: 'self' },
  ])

  expect(diagnostics).toEqual([])
  const byKey = Object.fromEntries(effective.map((s) => [s.key, s.value]))
  expect(byKey.env).toEqual({
    KUBECONFIG: path.join(os.homedir(), '.kube/readonly-config'),
    PLAIN: 'readonly',
  })
  expect(byKey.statusLine).toEqual({
    type: 'command',
    command: path.join(os.homedir(), 'bin/statusline.sh'),
  })
  expect(byKey.outputStyle).toBe('dark')
})

test('a ~ that is not a leading path prefix passes through untouched', () => {
  writeFragment(
    'base/claude.json',
    JSON.stringify({ env: { PATTERN: 'a~b', SUFFIX: 'value/~' } }),
  )

  const { effective } = resolve([
    { to: '.claude/settings.json', from: 'base/claude.json', layer: 'self' },
  ])

  expect(effective[0]?.value).toEqual({ PATTERN: 'a~b', SUFFIX: 'value/~' })
})
