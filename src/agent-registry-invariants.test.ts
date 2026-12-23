import fs from 'node:fs'
import { vol } from 'memfs'
import { beforeEach, expect, test, vi } from 'vitest'

vi.mock('node:fs', async () => {
  const { fs: memfs } = await import('memfs')

  return {
    default: memfs,
    ...memfs,
  }
})

vi.mock('node:os', () => ({
  default: { homedir: () => '/home/agent' },
  homedir: () => '/home/agent',
}))

beforeEach(() => {
  vol.reset()
  fs.mkdirSync('/workspace', { recursive: true })
  // Default fake home carries the opencode marker so detection-defaulted MCP
  // surfaces behave as the historical "opencode default-enabled" tests expect.
  fs.mkdirSync('/home/agent/.config/opencode', { recursive: true })
})

import { generate } from './generate.ts'
import {
  HARNESSES,
  HARNESS_IDS,
  MCP_HARNESS_IDS,
  customAgentsSurfaces,
  instructionSurfaces,
  mcpSurfaces,
  reservedInstructionBasenames,
  settingsSurfaces,
  skillsSurfaces,
  surfaceWritePaths,
} from './agents/index.ts'
import { canonicalizeRootRelativePath } from './paths.ts'
import type { Harness, Surface } from './agents/contract.ts'
import {
  HARNESS_BRIDGES,
  projectHarnessBridges,
  planInstructionFiles,
  resolveHarnesses,
} from './harnesses.ts'
import { renderInstructions, resolveInstructions } from './instructions.ts'
import { list } from './list.ts'
import { materializedOutputs } from './materialized-outputs.ts'
import { OWNED_ENTRY_MCP_TARGET_IDS } from './mcp/owned-entry-targets.ts'
import { validateMcpConfig } from './mcp/validator.ts'
import { doctor } from './doctor.ts'
import {
  createAgentplanWorkspace,
  executeGenerateResult,
} from '#test/utils/agentplan-fixtures.ts'

function generateToFs(configPath: string) {
  const result = generate({ configPath })

  executeGenerateResult(configPath, result)

  return result
}

/**
 * The whole-file MCP ownership entries from a lock's unified `artifacts[]`,
 * normalized to `{ targetId, artifactPath, contentHash }` (targetId == surface
 * id). Whole-file MCP ownership lives under `mcp:<surfaceId>` ids; there is no
 * separate mcp section. Every MCP surface is owned-entries now, so
 * this filter is expected to return an empty array — kept (rather than deleted)
 * as the standing invariant that no surface ever regresses back to a whole-file
 * `mcp:` record.
 */
function mcpLockEntries(lock: {
  artifacts?: Array<{ id?: unknown; path?: unknown; contentHash?: unknown }>
}): Array<{ targetId: string; artifactPath: unknown; contentHash: unknown }> {
  return (lock.artifacts ?? [])
    .filter(
      (entry) => typeof entry.id === 'string' && entry.id.startsWith('mcp:'),
    )
    .map((entry) => ({
      targetId: (entry.id as string).slice('mcp:'.length),
      artifactPath: entry.path,
      contentHash: entry.contentHash,
    }))
}

/**
 * The owned-entry MCP ownership records from a lock's unified `artifacts[]`,
 * normalized to `{ surfaceId, artifactPath, entryNames }`. Every MCP surface
 * claims its server entries under a `mcp-entries:<surfaceId>` id.
 */
function mcpOwnedEntryRecords(lock: {
  artifacts?: Array<{
    id?: unknown
    path?: unknown
    kind?: unknown
    entries?: unknown
  }>
}): Array<{ surfaceId: string; artifactPath: unknown; entryNames: string[] }> {
  return (lock.artifacts ?? [])
    .filter(
      (entry) =>
        typeof entry.id === 'string' &&
        entry.id.startsWith('mcp-entries:') &&
        entry.kind === 'owned-entries',
    )
    .map((entry) => ({
      surfaceId: (entry.id as string).slice('mcp-entries:'.length),
      artifactPath: entry.path,
      entryNames: Object.keys(entry.entries as Record<string, string>).sort(),
    }))
}

test('package registry projects to bridge keys MCP harness ids schema keys and runtime validation', () => {
  // The bridge registry keys by HarnessId for every harness, in registry order.
  expect(Object.keys(HARNESS_BRIDGES)).toEqual(HARNESS_IDS)
  // Every MCP surface is owned-entry: each is registered in the
  // owned-entry surface registry that drives materialization, and none owns a
  // whole file.
  for (const { harness, surface } of mcpSurfaces()) {
    // The declaring adapter is the coarse `harnesses.<harnessId>` gate for every
    // surface it owns; surfaces carry only their independent identity.
    expect(HARNESS_IDS).toContain(harness.id)
    // The surface is driven by the owned-entry planner, not a whole-file builder.
    expect(OWNED_ENTRY_MCP_TARGET_IDS.has(surface.surfaceId)).toBe(true)
  }

  expect(MCP_HARNESS_IDS.every((id) => HARNESS_IDS.includes(id))).toBe(true)

  const harnessPreferences = Object.fromEntries(
    MCP_HARNESS_IDS.map((targetId) => [targetId, 'disabled']),
  )

  // The flat `mcp` map is the server registry; an empty one is valid.
  const validMcp = validateMcpConfig({})

  expect(validMcp.ok).toBe(true)

  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
      harnesses: harnessPreferences,
      mcp: {},
    },
  })

  generateToFs(configPath)

  const schema = JSON.parse(
    fs.readFileSync('/workspace/agentplan.schema.json', 'utf8'),
  )

  // The gate spans every surface an harness owns, so the schema enumerates all
  // harness ids, not just the MCP subset.
  expect(Object.keys(schema.properties.harnesses.properties)).toEqual(
    HARNESS_IDS,
  )
  // mcp is now a bare server map: no nested targets/servers properties.
  expect(schema.properties.mcp.additionalProperties).toBeDefined()
})

test('every surface of a kind projects into that kind consumer view', () => {
  // The generalized single-source invariant: filtering the registry by surface
  // kind yields the consumer projection for that kind, with no parallel list to
  // sync. An harness may own multiple surfaces of one kind; each projects, none
  // is dropped. Replaces the old "no more than one bridge instruction" pin,
  // which exists only because the planner could keep one nullable bridge.
  for (const harness of HARNESSES) {
    const bridges = HARNESS_BRIDGES[harness.id]

    // Each non-canonical instruction surface becomes a bridge row under the
    // harness bridge entry, in registry order.
    const bridgePaths = instructionSurfaces(harness)
      .filter((surface) => surface.path !== 'AGENTS.md')
      .map((surface) => surface.path)

    expect(bridges.instructions.map((bridge) => bridge.path)).toEqual(
      bridgePaths,
    )

    // Every skills surface becomes one bridge row, in declaration order.
    const skillPaths = skillsSurfaces(harness).map((surface) => surface.path)

    expect(bridges.skills.map((bridge) => bridge.path)).toEqual(skillPaths)
  }
})

test('a synthetic adapter projects multiple instruction and skills surfaces without loss', () => {
  const synthetic: Harness = {
    id: 'pi',
    label: 'Synthetic',
    detection: null,
    surfaces: [
      {
        kind: 'instruction',
        surfaceId: 'pi.instructions.one',
        path: 'ONE.md',
        ambient: false,
        homePath: null,
      },
      {
        kind: 'instruction',
        surfaceId: 'pi.instructions.two',
        path: 'TWO.md',
        ambient: false,
        homePath: null,
      },
      {
        kind: 'skills',
        homeOnly: false,
        surfaceId: 'pi.skills.one',
        path: '.pi/skills-one',
        target: '../.agents/skills',
      },
      {
        kind: 'skills',
        homeOnly: false,
        surfaceId: 'pi.skills.two',
        path: '.pi/skills-two',
        target: '../.agents/skills',
      },
    ],
  }

  const harness = projectHarnessBridges([synthetic]).pi

  expect(harness?.instructions).toEqual([
    { ledgerId: 'instructions:pi.instructions.one', path: 'ONE.md' },
    { ledgerId: 'instructions:pi.instructions.two', path: 'TWO.md' },
  ])
  expect(harness?.skills).toEqual([
    {
      homeOnly: false,
      ledgerId: 'skills-bridge:pi.skills.one',
      path: '.pi/skills-one',
      target: '../.agents/skills',
    },
    {
      homeOnly: false,
      ledgerId: 'skills-bridge:pi.skills.two',
      path: '.pi/skills-two',
      target: '../.agents/skills',
    },
  ])
})

test('reserved instruction basenames derive from the registry ambient surfaces', () => {
  // The skill-package guard must cover every ambient instruction file the
  // registry knows about, with no separate hardcoded list. Recompute the set
  // independently here so a new ambient harness that is not picked up fails.
  const expected = [
    ...new Set(
      HARNESSES.flatMap((harness) =>
        instructionSurfaces(harness)
          .filter((surface) => surface.ambient)
          .map((surface) => surface.path.split('/').pop()),
      ),
    ),
  ].sort()

  expect(reservedInstructionBasenames()).toEqual(expected)
  // The three AGENTS-convention basenames are the live coverage today.
  expect(reservedInstructionBasenames()).toEqual([
    'AGENTS.md',
    'CLAUDE.md',
    'GEMINI.md',
  ])
})

test('custom-agent name bindings declare exactly one identity source', () => {
  // Filename-identity harnesses emit no name field. Every frontmatter-identity
  // harness maps the canonical name to the native `name` key. The binding union
  // rules out any third shape; this assertion protects the actual key.
  for (const { surface } of customAgentsSurfaces()) {
    if (surface.traits.name.kind === 'filename') continue
    expect(surface.traits.name).toEqual({ kind: 'field', key: 'name' })
  }
})

test('package MCP metadata stays visible in lock list doctor and secret-safe projections', () => {
  const sentinels = [
    'agentplan-invariant-env-secret',
    'agentplan-invariant-header-secret',
    'agentplan-invariant-disabled-secret',
    // Copilot's vscodeServers family (`.vscode/mcp.json`) is a new MCP output
    // family. A secret in one of its servers must stay out of lock/list/doctor
    // exactly like the mcpServers families, so it gets its own sentinels here.
    'agentplan-invariant-copilot-env-secret',
    'agentplan-invariant-copilot-header-secret',
  ]

  const { configPath } = createAgentplanWorkspace({
    userConfig: {
      $schema: './agentplan.schema.json',
      sources: { instructions: [] },
      // Enable copilot too so the vscodeServers surface materializes and its
      // server secrets pass through the same lock/list/doctor projections.
      harnesses: { 'claude-code': 'enabled', copilot: 'enabled' },
      mcp: {
        localSecret: {
          command: 'node',
          args: ['secret-server.js'],
          env: { TOKEN: 'agentplan-invariant-env-secret' },
        },
        disabledSecret: {
          enabled: false,
          url: 'https://disabled.example.com/agentplan-invariant-disabled-secret',
          headers: {
            Authorization: 'Bearer agentplan-invariant-disabled-secret',
          },
        },
        copilotLocalSecret: {
          command: 'node',
          args: ['copilot-server.js'],
          env: { COPILOT_TOKEN: 'agentplan-invariant-copilot-env-secret' },
        },
        copilotRemoteSecret: {
          url: 'https://copilot.example.com/mcp',
          headers: {
            Authorization: 'Bearer agentplan-invariant-copilot-header-secret',
          },
        },
      },
    },
  })

  generateToFs(configPath)
  const lock = JSON.parse(
    fs.readFileSync('/workspace/agentplan.lock.json', 'utf8'),
  )

  const listResult = list({ configPath })
  const doctorResult = doctor({ configPath })

  expect(lock.harnesses).toBeUndefined()
  expect(
    listResult?.harnesses.find((entry) => entry.id === 'claude-code'),
  ).toMatchObject({ enabled: true, reason: 'config', bridge: 'written' })

  // The vscodeServers artifact was actually written under its `servers` root
  // key, proving the surface materialized and so its secrets really did flow
  // through the projections asserted secret-free below (a surface that never
  // wrote would make the secret-safety claim vacuous).
  const vscodeConfig = JSON.parse(
    fs.readFileSync('/workspace/.vscode/mcp.json', 'utf8'),
  )

  expect(Object.keys(vscodeConfig)).toEqual(['servers'])
  expect(JSON.stringify(vscodeConfig)).not.toContain('mcpServers')

  // The lock ledgers only owned artifacts; unowned surfaces get no entry and
  // their state is recomputed live by list and doctor. No surface writes a
  // whole-file `mcp:` record any longer: claude-code, copilot, and
  // opencode (all materialized here) each own only their server entries, so
  // `mcpLockEntries` (the `mcp:` whole-file filter) is empty.
  expect(mcpLockEntries(lock).map((record) => record.targetId)).toEqual([])
  // Their ownership instead lands under `mcp-entries:<surfaceId>` owned-entry
  // records, each claiming the one server it materialized.
  const ownedEntryRecords = mcpOwnedEntryRecords(lock)
  expect(
    ownedEntryRecords.find((record) => record.surfaceId === 'claude-code'),
  ).toMatchObject({
    artifactPath: '.mcp.json',
    entryNames: ['copilotLocalSecret', 'copilotRemoteSecret', 'localSecret'],
  })
  expect(
    ownedEntryRecords.find((record) => record.surfaceId === 'copilot'),
  ).toMatchObject({
    artifactPath: '.vscode/mcp.json',
    entryNames: ['copilotLocalSecret', 'copilotRemoteSecret', 'localSecret'],
  })
  expect(
    ownedEntryRecords.find((record) => record.surfaceId === 'opencode'),
  ).toMatchObject({
    artifactPath: 'opencode.json',
    // opencode supports disabled entries, so disabledSecret is still claimed
    // as a stub entry rather than omitted (unlike claude-code/copilot above).
    entryNames: [
      'copilotLocalSecret',
      'copilotRemoteSecret',
      'disabledSecret',
      'localSecret',
    ],
  })
  // Every surface materialized here (claude-code, copilot, opencode) is
  // owned-entry, so its server rows surface as materialized owned-entry harnesses
  // in the list projection rather than whole-file target rows.
  expect(listResult?.mcp.materializedHarnesses).toEqual(
    expect.arrayContaining(['claude-code', 'copilot', 'opencode']),
  )

  // No surface writes a whole-file `mcp:` record any longer;
  // claude-code, copilot, and opencode instead carry a per-entry hash for each
  // server they claimed under their `mcp-entries:<surfaceId>` record.
  for (const surfaceId of ['claude-code', 'copilot', 'opencode']) {
    const record = ownedEntryRecords.find((r) => r.surfaceId === surfaceId)
    expect(record?.entryNames.length).toBeGreaterThan(0)
  }
  const rawLock = lock as {
    artifacts: Array<{ id: string; entries?: Record<string, string> }>
  }
  const claudeCodeEntries = rawLock.artifacts.find(
    (entry) => entry.id === 'mcp-entries:claude-code',
  )?.entries
  expect(claudeCodeEntries?.localSecret).toMatch(/^[a-f0-9]{64}$/)
  const copilotEntries = rawLock.artifacts.find(
    (entry) => entry.id === 'mcp-entries:copilot',
  )?.entries
  expect(copilotEntries?.copilotLocalSecret).toMatch(/^[a-f0-9]{64}$/)

  expect(
    doctorResult.diagnostics.filter((d) => d.severity === 'error'),
  ).toEqual([])
  expect(
    doctorResult.diagnostics
      .filter((d) => d.severity === 'warning')
      .filter((d) => d.code !== 'no-instruction-sources'),
  ).toEqual([])

  const projectedText = [
    JSON.stringify(lock),
    JSON.stringify(listResult),
    JSON.stringify(doctorResult),
  ].join('\n')

  for (const sentinel of sentinels) {
    expect(projectedText).not.toContain(sentinel)
  }
})

test('shared home files have a single planned write even when both harnesses are active', () => {
  const rootDir = '/home/agent'
  const contents = renderInstructions(
    resolveInstructions(rootDir, [], []),
    true,
  )
  const { files } = planInstructionFiles({
    rootDir,
    canonicalContent: contents.canonical,
    instructionContentByHarness: contents.byHarness,
    harnesses: resolveHarnesses({}, new Set(['gemini', 'antigravity'])),
  })

  expect(
    files.filter((file) => file.relativePath === '.gemini/GEMINI.md'),
  ).toEqual([
    expect.objectContaining({
      ledgerId: 'instructions-home:gemini',
      active: true,
    }),
  ])
})

test('only home configs reserve home-only skills and MCP paths as outputs', () => {
  const project = materializedOutputs('/workspace').map(
    (output) => output.label,
  )
  const home = materializedOutputs('/home/agent').map((output) => output.label)
  for (const file of [
    '.gemini/config/skills',
    '.gemini/config/mcp_config.json',
  ]) {
    expect(project).not.toContain(file)
    expect(home).toContain(file)
  }
})

test('every materializing surface contributes its write path to both the containment and output-collision guards', () => {
  // Invariant: a surface kind agentplan MATERIALIZES must contribute its
  // write path to BOTH guards — the repo-containment guard (`surfaceWritePaths`)
  // and the source/output-collision guard (`materializedOutputs`) — so a new kind
  // cannot silently escape either. `surfaceWritePaths` is an exhaustive switch, so
  // an unhandled kind fails at COMPILE time there. But `materializedOutputs` scans
  // surfaces with an if/else chain and SILENTLY skips a kind it does not branch on,
  // so only a runtime assertion catches a missed wiring there.
  //
  // The `settings` kind is now declared by five live adapters, so
  // the LIVE-instance assertion below covers the real registry. The SYNTHETIC
  // surface stays too: it proves the guards handle a settings kind whose harness
  // is NOT one of today's five (a future materializing kind copied from this
  // pattern), independent of which adapters happen to declare one. Both fail if a
  // materializing kind is wired into one guard but not the other.
  //
  // Live instances: every real settings surface's artifactPath must appear in
  // BOTH guards.
  const liveOutputLabels = materializedOutputs('/workspace').map(
    (output) => output.label,
  )
  const liveSettings = settingsSurfaces()

  expect(liveSettings.length).toBeGreaterThan(0)

  for (const { surface } of liveSettings) {
    expect(surfaceWritePaths(surface)).toContain(surface.artifactPath)
    expect(liveOutputLabels).toContain(surface.artifactPath)
  }

  const sentinelPath = '.sentinel-harness/settings.json'
  const syntheticSettings: Surface = {
    kind: 'settings',
    surfaceId: 'sentinelSettings',
    artifactPath: sentinelPath,
    format: 'json',
  }

  // Guard 1 (containment): the exhaustive switch classifies the settings write path.
  expect(surfaceWritePaths(syntheticSettings)).toContain(sentinelPath)

  // Guard 2 (output-collision): register a synthetic harness bearing only the
  // settings surface, then assert `materializedOutputs` enumerates its write path.
  // Restored in `finally` so no other test observes the injected harness.
  const syntheticHarness: Harness = {
    id: 'pi',
    label: 'sentinel',
    detection: null,
    surfaces: [syntheticSettings],
  }
  HARNESSES.push(syntheticHarness)
  try {
    const labels = materializedOutputs('/workspace').map(
      (output) => output.label,
    )
    expect(labels).toContain(sentinelPath)
  } finally {
    HARNESSES.pop()
  }
})

test('each MCP surface declares a unique artifact path and surface id', () => {
  const artifactPaths = mcpSurfaces().map(({ surface }) => surface.artifactPath)
  const surfaceIds = mcpSurfaces().map(({ surface }) => surface.surfaceId)

  // Existing-artifact and ownership state is keyed by artifact path, so two
  // surfaces sharing a path would silently collide. Keep paths distinct.
  expect(new Set(artifactPaths).size).toBe(artifactPaths.length)
  // Surface ids key the plan, lock, and materialize; they must be unique.
  expect(new Set(surfaceIds).size).toBe(surfaceIds.length)
})

test('each settings surface declares a unique canonical artifact path and surface id', () => {
  // The settings registry attributes a `to` path by CANONICAL identity
  // (attributeSettingsTarget canonicalizes before lookup) and keys reserved-set
  // resolution by surface id. Two settings surfaces sharing a canonical path would
  // collide in SETTINGS_TARGET_BY_PATH (one silently shadowing the other), and a
  // duplicate surface id would collide in SETTINGS_TARGET_BY_ID. MCP has this
  // invariant tested; pin the settings equivalent here on the real registry.
  const canonicalPaths = settingsSurfaces().map(({ surface }) =>
    canonicalizeRootRelativePath(surface.artifactPath),
  )
  const surfaceIds = settingsSurfaces().map(({ surface }) => surface.surfaceId)

  expect(new Set(canonicalPaths).size).toBe(canonicalPaths.length)
  expect(new Set(surfaceIds).size).toBe(surfaceIds.length)
})

test('no surface surfaceId contains a colon', () => {
  // Custom-agent lock keys parse on colons (`custom-agent:${surfaceId}:${agentName}`),
  // so a colon in any surfaceId would corrupt id parsing. Instruction and skills
  // bridge ledger ids also embed surfaceId (`instructions:${surfaceId}`,
  // `skills-bridge:${surfaceId}`), so a colon there would produce ambiguous ids.
  for (const harness of HARNESSES) {
    for (const surface of harness.surfaces) {
      if (surface.kind === 'mcp' || surface.kind === 'customAgents') {
        expect(surface.surfaceId).not.toContain(':')
      }

      if (surface.kind === 'instruction' || surface.kind === 'skills') {
        expect(surface.surfaceId).not.toContain(':')
      }
    }
  }
})
