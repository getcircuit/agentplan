import fs from 'node:fs'
import path from 'node:path'

import { HARNESS_IDS, HARNESSES, harnessLabel } from './agents/index.ts'
import type { HarnessId } from './agents/contract.ts'
import { readLockOwnedArtifacts } from './lock.ts'
import { doctorOwnedEntriesOnDisk } from './artifacts/doctor.ts'
import {
  configLayer,
  loadInheritedConfig,
  normalizeExtends,
} from './declared-config.ts'
import type { ConfigLayer } from './declared-config.ts'
import { listCustomAgents } from './custom-agents/list-custom-agents.ts'
import type { CustomAgentRow } from './custom-agents/list-custom-agents.ts'
import {
  IMPLICIT_CUSTOM_AGENT_SOURCE,
  resolveCustomAgentSourcePaths,
} from './custom-agents/sources.ts'
import { resolveHarnessGate } from './gate.ts'
import type { HarnessPreference } from './gate.ts'
import {
  excludesOutput,
  instructionSourceKey,
  resolveInstructionPath,
  resolveInstructions,
} from './instructions.ts'
import { configEditLockRefusal } from './config-pipeline.ts'
import { projectIssues } from './issues.ts'
import type { ProjectedIssue } from './issues.ts'
import {
  detectInstalledHarnesses,
  inheritedConfigWarnings,
} from './generate.ts'
import { list } from './list.ts'
import type { ListResult } from './list.ts'
import { listSkills } from './skills/list-skills.ts'
import type { ListSkillsResult } from './skills/list-skills.ts'
import {
  classifyPreferenceKey,
  mergeSkillPreferences,
  parseSkillFile,
  pathGlobKeyUnder,
  preferenceKeyIdentity,
  ruleKeyLabel,
  runtimeDirectoryName,
} from './skills/skill-helpers.ts'
import { resolveSourcePath } from './source-glob.ts'
import { isSafeRuntimeName } from './artifacts/ledger.ts'
import type { OwnedEntryArtifact } from './artifacts/ledger.ts'
import {
  normalizedRelativePath,
  resolveUserPath,
  siblingGeneratedPath,
} from './paths.ts'
import type { RuleKind } from './skills/skill-helpers.ts'
import { resolveMcpConfig } from './mcp/config.ts'
import { MCP_OWNED_ENTRIES_LEDGER_PREFIX } from './mcp/ledger-ids.ts'
import { resolveMcpOwnedEntryStrategy } from './mcp/owned-entry-resolver.ts'
import type { McpServer } from './mcp/validator.ts'
import { parse } from './vendor/jsonc-parser.mjs'
import { isRecord } from './validation.ts'

/**
 * Where a declaration comes from. `user` means it is in this workspace's own
 * agentplan.jsonc, so it can be edited or removed; `inherited` means it comes
 * from the `extends` chain, so it can only be suppressed. This generalizes to
 * any extends depth: anything not in the workspace's own file is inherited. The
 * UI gates actions on it.
 */
type Provenance = 'inherited' | 'user'

/**
 * One read-only view of an agentplan workspace, split by the authority of each
 * section so a consumer never mistakes a best-effort signal for the truth:
 *
 * - `config`    what agentplan.jsonc declares (authoritative user intent)
 * - `plan`      what generation would resolve to (skills sync status)
 * - `disk`      the current state of managed artifacts (what is materialized)
 * - `environment` best-effort host detection (which tools look installed)
 *
 * The web UI renders this and never reads config files of its own. It is a
 * tolerant read projection layered over the same declared-config reader and MCP
 * merge that generation uses, so the two never diverge; it is deliberately not
 * the validator (generation must reject a bad config; the UI must display it).
 */
type ResolvedState = {
  config: {
    path: string
    skills: ResolvedSkill[]
    harnesses: ResolvedHarness[]
    skillsets: ResolvedSkillset[]
    mcp: ResolvedMcpServer[]
    sources: { skills: ResolvedSource[]; instructions: ResolvedSource[] }
    /**
     * The merged skill preference rules (`*`, path globs, names, `skillset:`,
     * and exact paths), each with provenance. The UI reads this to
     * show group-rule state and the user's override set, and to drive bulk
     * enable/disable (write a wildcard rule) and reset-to-default (unset a rule).
     */
    preferences: ResolvedPreference[]
    /**
     * The state each group key falls back to with its own rule removed, so the
     * UI can write group rules minimally without re-deriving the cascade.
     */
    groupAmbients: Record<string, 'enabled' | 'disabled'>
  }
  plan: {
    skills: ListSkillsResult | null
  }
  disk: {
    /**
     * The narrow UI-facing view of materialized MCP state: only the drift fact
     * the dashboard renders (which declared servers' artifacts drifted from the
     * plan), never the raw per-surface MCP internals. Null when nothing is
     * generated.
     */
    mcp: ResolvedMcpDisk | null
  }
  environment: {
    /** Every registered harness and whether it looks installed right now. */
    harnesses: ResolvedHarnessDetection[]
  }
  customAgents: ResolvedCustomAgents
  /**
   * Every dashboard issue, projected from the same skills/MCP/custom-agent facts
   * the CLI formats. The UI renders this list directly (severity, entity, and
   * message are all decided here), turning each `anchorKey` into a DOM anchor.
   */
  issues: ProjectedIssue[]
}

/**
 * The narrow UI-facing MCP disk projection. Every MCP surface is owned-entry,
 * so drift is judged per managed entry: a server is drifted when
 * any of its managed entries on disk no longer hashes to the lock's recorded
 * per-entry proof — the user edited it, so it is theirs now, and generate will
 * decline to overwrite it. The dashboard flags those server rows.
 */
type ResolvedMcpDisk = {
  /** Names of declared MCP servers with at least one drifted managed entry. */
  driftedServers: string[]
}

/**
 * The custom-agents surface, projected read-only for the dashboard. `sources`
 * are the declared source roots (inherited and user, like skill sources);
 * `agents` are the resolved canonical agents, each carrying the per-harness fate
 * the engine planner decided. Empty arrays mean nothing is configured or
 * resolved, which the UI shows as its empty state rather than hiding the pane.
 */
type ResolvedCustomAgents = {
  /** Declared custom-agent source roots, inherited first then user. */
  sources: ResolvedSource[]
  /** Resolved canonical agents with their per-harness rows. */
  agents: CustomAgentRow[]
}

/** A registered harness with its display name and live detection. */
type ResolvedHarnessDetection = {
  id: HarnessId
  label: string
  detected: boolean
}

/**
 * A skill plus its authored description and the preference rule that resolved
 * it. `materialization` is the planned mode (copied or proxied) only while the
 * skill's runtime entry is on disk, and undefined otherwise; see
 * {@link materializationOnDisk}.
 */
type ResolvedSkill = ListSkillsResult['skills'][number] & {
  description: string | null
  skillsets: string[]
  /** The matching preference rule, or null when nothing matched (default off). */
  reason: { pattern: string; kind: RuleKind; label: string } | null
  /** Provenance of the winning rule; null when no rule matched (default off). */
  provenance: Provenance | null
  /**
   * The configured skill source root this skill was discovered under (its `path`,
   * literal or glob), or null when no declared root claims it. The UI groups
   * skills by this and lists a root's members instead of re-deriving membership
   * from `sourcePath`.
   */
  sourceRoot: string | null
}

/** A harness gate keyed to its explicit config preference (or inherit when unset). */
type ResolvedHarness = {
  harnessId: string
  /** The human-facing harness label from the registry. */
  label: string
  state: 'disabled' | 'enabled' | 'inherit'
  /** Best-effort: whether the harness looks installed on this machine now. */
  detected: boolean
  provenance: Provenance
  /**
   * The effective enabled verdict the engine's gate computes (resolveHarnessGate:
   * explicit-enabled wins over detection, explicit-disabled loses, otherwise
   * detection decides). The UI reads this instead of re-deriving the gate from
   * `state` and `detected`, then layers a pending optimistic toggle on top of it.
   */
  effectiveEnabled: boolean
}

/** One skillset bundle. `state` is the explicit preference, or `inherit` when unset. */
type ResolvedSkillset = {
  name: string
  state: 'disabled' | 'enabled' | 'inherit'
}

/**
 * One merged skill preference rule. `key` is the raw preference key (`*`,
 * `skills/**`, `team-ask`, `skillset:x`, or an exact skill path). A
 * `file:` pin reads as `enabled`. `provenance` is `user` when the key is in this
 * workspace's own file.
 */
type ResolvedPreference = {
  key: string
  state: 'disabled' | 'enabled'
  provenance: Provenance
  kind: RuleKind
}

/**
 * A declared MCP server, with where it materializes, whether it is yours to
 * edit, and its non-secret connection fields so an editor can pre-fill them.
 *
 * Secret values (env values, header values) are never included; only their
 * KEYS are, so the UI can show that a server reads `GITHUB_TOKEN` without ever
 * carrying its value. This preserves the list/lock/resolveState secret-safety
 * invariant.
 */
type ResolvedMcpServer = {
  name: string
  type: 'local' | 'remote' | null
  enabled: boolean
  provenance: Provenance
  materializedHarnesses: string[]
  /** Local transport, non-secret. */
  command?: string
  args?: string[]
  cwd?: string
  /** Names (never values) of the environment variables a local server reads. */
  envKeys?: string[]
  /** Remote transport, non-secret. */
  url?: string
  /** Names (never values) of the headers a remote server sends. */
  headerKeys?: string[]
  /** Whether a remote server is configured with OAuth. */
  oauth?: boolean
}

/**
 * A skill source root or an instruction pattern, with its provenance and how it
 * resolved. The UI shows every declared source, even one that resolves to
 * nothing, so a typo'd path or a glob matching no files is visible rather than
 * silently dropped.
 */
type ResolvedSource = {
  path: string
  provenance: Provenance
  /** Instruction sources only: dedicated bridge audiences; absent means universal. */
  harnesses?: HarnessId[]
  /** Instruction sources only: stable identity when one path has several audiences. */
  key?: string
  /**
   * Custom-agent sources only: the tool-owned, always-on built-in root
   * (`.agentplan/agents`). It is read regardless of config and cannot be removed,
   * so the UI marks it as implicit rather than as a removable inherited source.
   */
  implicit?: boolean
  /** Skill sources only: `global` links the skill directly, `scoped` prefixes its name with its folder. */
  exposure?: 'global' | 'scoped'
  /**
   * Skill sources only: the path glob key that selects every skill under this
   * root, which the group master writes.
   */
  ruleKey?: string
  /** Skill sources only: whether `path` is a glob, decided once in core so the UI never re-tests it. */
  isGlob?: boolean
  /**
   * Skill sources only: the workspace-relative directories this root resolves to.
   * A literal root resolves to itself (or nothing when missing); a glob resolves
   * to every directory it matches, so the UI can show coverage and drill into the
   * matches. Empty means nothing on disk.
   */
  matched?: string[]
  /**
   * Instruction sources only. `files` are what this pattern contributes to
   * its instruction outputs. `matched` are all files it
   * matches on disk: for a glob it can exceed `files` (the extras were claimed
   * by an earlier source for the same audience), which `covered` flags. A
   * literal's `matched` still names the existing file when it was covered.
   * `resolution` is
   * the single verdict the badge renders, decided in core so the UI never
   * re-derives it from the booleans. `contents` maps each matched file to its
   * text (capped) for read-only display.
   */
  match?: {
    files: string[]
    isGlob: boolean
    covered: boolean
    matched: string[]
    excluded?: string[]
    resolution: InstructionResolution
    contents: Record<string, string>
  }
}

/** The single verdict a declared instruction pattern resolves to, rendered by the UI as one badge. */
type InstructionResolution =
  | 'files'
  | 'covered'
  | 'excluded'
  | 'matches-nothing'
  | 'not-found'

/** Reads a lock `matchedBy` value, the preference key that set a skill's state, into its rule and the rule's cascade kind. */
function parseReason(
  matchedBy: unknown,
): { pattern: string; kind: RuleKind; label: string } | null {
  if (typeof matchedBy !== 'string' || matchedBy === '') return null

  return {
    pattern: matchedBy,
    kind: classifyPreferenceKey(matchedBy),
    label: ruleKeyLabel(matchedBy),
  }
}

/** The user's own agentplan.jsonc (not the merged base+user), so its keys are user-declared. */
function readUserConfig(configPath: string): Record<string, unknown> {
  const resolved = path.resolve(configPath)

  if (!fs.existsSync(resolved)) return {}
  const config = parse(fs.readFileSync(resolved, 'utf8'))

  return isRecord(config) ? config : {}
}

/** Narrows a config section to a record, defaulting to empty. */
function recordAt(
  config: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const value = config[key]

  return isRecord(value) ? value : {}
}

/**
 * The skill's materialization mode as it stands on disk: the planned mode when
 * `.agents/skills/<name>/SKILL.md` exists, otherwise undefined. The skills plan
 * always names a mode, even for a disabled or never-generated skill, so the
 * dashboard reads this instead to tell which skills harnesses can see.
 */
function materializationOnDisk(
  repoRoot: string,
  skill: ListSkillsResult['skills'][number],
): string | undefined {
  if (typeof skill.name !== 'string') return undefined

  const runtimeName = runtimeDirectoryName(skill.name)

  if (!isSafeRuntimeName(runtimeName)) return undefined

  const skillFile = path.join(
    repoRoot,
    '.agents/skills',
    runtimeName,
    'SKILL.md',
  )

  return fs.existsSync(skillFile) ? skill.materialization : undefined
}

/** Resolves one skill: its description, skillsets, the rule that matched, and that rule's provenance. */
function resolveSkill(
  repoRoot: string,
  skill: ListSkillsResult['skills'][number],
  userSkillKeys: Set<string>,
): ResolvedSkill {
  const reason = parseReason(skill.matchedBy)
  const provenance: Provenance | null = reason
    ? userSkillKeys.has(reason.pattern)
      ? 'user'
      : 'inherited'
    : null

  const base: ResolvedSkill = {
    ...skill,
    materialization: materializationOnDisk(repoRoot, skill),
    description: null,
    skillsets: [],
    reason,
    provenance,
    // Tagged after the skill sources resolve (resolveState), since membership
    // needs the resolved root dirs, which this per-skill pass does not have.
    sourceRoot: null,
  }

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

/** Reads the skills inventory, tolerating a missing or unreadable lock. */
function resolveSkillsPlan(configPath: string): ListSkillsResult | null {
  try {
    return listSkills({ configPath })
  } catch {
    return null
  }
}

/**
 * Every registered harness gate, keyed to its explicit user preference and live
 * detection, plus the effective enabled verdict the engine's gate computes.
 * `preferences` is the user's own `harnesses` map (so `state`/`provenance`
 * reflect user intent); `mergedHarnesses` is the inherited-then-user map the
 * gate runs on, so `effectiveEnabled` matches what generation would write and
 * the UI never re-derives the gate.
 */
function resolveHarnessRows(
  detection: ResolvedHarnessDetection[],
  preferences: Record<string, unknown>,
  mergedHarnesses: Record<string, HarnessPreference>,
): ResolvedHarness[] {
  return detection.map(({ id, label, detected }) => {
    const value = preferences[id]

    return {
      harnessId: id,
      label,
      state: value === 'enabled' || value === 'disabled' ? value : 'inherit',
      detected,
      provenance: id in preferences ? 'user' : 'inherited',
      effectiveEnabled:
        resolveHarnessGate(id, mergedHarnesses, detected).value === 'enabled',
    }
  })
}

/**
 * The non-secret connection fields of a server definition, shaped for the
 * editor to pre-fill. Env and header VALUES are deliberately omitted; only
 * their keys are surfaced, so a server's secrets never enter the read state.
 */
function nonSecretDef(def: McpServer | undefined): Partial<ResolvedMcpServer> {
  if (!def) return {}
  if (def.type === 'local') {
    return {
      command: def.command,
      args: def.args,
      cwd: def.cwd,
      envKeys: def.env ? Object.keys(def.env) : undefined,
    }
  }

  if (def.type === 'remote') {
    return {
      url: def.url,
      headerKeys: def.headers ? Object.keys(def.headers) : undefined,
      oauth: def.oauth ? true : undefined,
    }
  }

  return {}
}

/**
 * Declared MCP servers, tagged with provenance and enriched with each merged
 * definition's non-secret fields. The merged config (base+user) is the declared
 * set, so a server shows even before its first generate materializes anything;
 * materialization is joined from the lock when one exists. `definitions` is null
 * only when the config failed to resolve, in which case the function degrades to
 * whatever the lock recorded, without connection details.
 */
function resolveMcpServers(
  instruction: ListResult | null,
  userMcp: Record<string, unknown>,
  definitions: Record<string, McpServer> | null,
): ResolvedMcpServer[] {
  const materializedByName = new Map(
    (instruction?.mcp.servers ?? []).map((server) => [
      server.name,
      server.materializedHarnesses,
    ]),
  )

  const provenanceOf = (name: string): Provenance =>
    name in userMcp ? 'user' : 'inherited'

  if (definitions) {
    return Object.entries(definitions)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, def]) => ({
        name,
        type: def.type ?? null,
        enabled: def.enabled,
        provenance: provenanceOf(name),
        materializedHarnesses: materializedByName.get(name) ?? [],
        ...nonSecretDef(def),
      }))
  }

  return (instruction?.mcp.servers ?? []).map((server) => ({
    name: server.name,
    type: server.type ?? null,
    enabled: server.enabled,
    provenance: provenanceOf(server.name),
    materializedHarnesses: server.materializedHarnesses,
  }))
}

/** A read cap so a large or binary instruction file cannot bloat the projection. */
const MAX_INSTRUCTION_CHARS = 64 * 1024

/**
 * The text of each matched instruction file, for read-only display in the UI.
 * Capped per file; unreadable files are omitted (the UI just shows no body).
 */
function instructionContents(
  repoRoot: string,
  files: string[],
): Record<string, string> {
  const out: Record<string, string> = {}

  for (const file of files) {
    try {
      const text = fs.readFileSync(
        resolveInstructionPath(repoRoot, file),
        'utf8',
      )

      out[file] =
        text.length > MAX_INSTRUCTION_CHARS
          ? `${text.slice(0, MAX_INSTRUCTION_CHARS)}\n\n... (truncated)`
          : text
    } catch {
      continue
    }
  }

  return out
}

/**
 * How a declared instruction pattern resolves. `files` are what it contributes
 * to its outputs (from the same resolution as generate). `matched` are all files it matches
 * on disk: for a glob this can exceed `files` when an earlier pattern already
 * claimed some, which is what `covered` flags. A literal also reports its
 * existing file in `matched` when an earlier source covered it for that audience.
 */
function instructionResolution(match: {
  files: string[]
  isGlob: boolean
  covered: boolean
  excluded: string[]
}): InstructionResolution {
  if (match.files.length > 0) return 'files'
  if (match.covered) return 'covered'
  if (match.excluded.length > 0) return 'excluded'
  return match.isGlob ? 'matches-nothing' : 'not-found'
}

/**
 * Resolves one exposure bucket of declared source roots (inherited first, then
 * user, deduped) into `ResolvedSource` rows. Each row carries provenance (user
 * when this workspace's own file declares the root), the exposure, whether the
 * root is a glob, and the engine's own resolved match dirs (workspace-relative,
 * sorted) so a glob reports the directories it actually matches rather than its
 * literal star path. The single resolution helper shared by skill roots and
 * custom-agent roots, so the two cannot drift. `skip` lets the custom-agent pass
 * suppress a declared root it already rendered as the implicit source.
 */
function resolveSourceBucket({
  inheritedRoots,
  userRoots,
  exposure,
  repoRoot,
  skip,
}: {
  inheritedRoots: string[]
  userRoots: string[]
  exposure: 'global' | 'scoped'
  repoRoot: string
  skip?: (root: string) => boolean
}): ResolvedSource[] {
  const userRootSet = new Set(userRoots)
  const roots = new Set([...inheritedRoots, ...userRoots])
  const sources: ResolvedSource[] = []

  for (const root of roots) {
    if (skip?.(root)) continue
    sources.push({
      path: root,
      provenance: userRootSet.has(root) ? 'user' : 'inherited',
      exposure,
      isGlob: root.includes('*'),
      matched: resolveSourcePath(repoRoot, root)
        .map((dir) => path.relative(repoRoot, dir))
        .sort((left, right) => left.localeCompare(right)),
    })
  }

  return sources
}

/**
 * Every declared source, inherited and user, so the UI can show all of them.
 * Instruction patterns carry the files they matched (empty when they match
 * nothing); skill roots carry whether the directory exists. Order is inherited
 * first, then user, which is also the order they compose AGENTS.md.
 */
function resolveSources(
  user: ConfigLayer,
  inherited: ConfigLayer,
  repoRoot: string,
): { skills: ResolvedSource[]; instructions: ResolvedSource[] } {
  const plan = resolveInstructions(
    repoRoot,
    [...inherited.instructions, ...user.instructions],
    [...inherited.instructionExclusions, ...user.instructionExclusions],
  )
  const userKeys = new Set(user.instructions.map(instructionSourceKey))
  const contents = instructionContents(repoRoot, [
    ...new Set(
      plan.declarations.flatMap(({ matches }) =>
        matches.map((match) => match.path),
      ),
    ),
  ])
  const contributors = new Set(plan.contributors)
  const instructions: ResolvedSource[] = plan.declarations.map(
    ({ source, isGlob, matches }) => {
      const key = instructionSourceKey(source)
      const audience = source.harnesses ?? [null]
      const files = matches
        .filter((match) => contributors.has(match))
        .map((match) => match.path)
      const matched = matches.map((match) => match.path)
      const excluded = matches
        .filter((match) =>
          audience.every((output) => excludesOutput(match, output)),
        )
        .map((match) => match.path)
      const covered = files.length === 0 && matched.length > excluded.length

      return {
        path: source.pattern,
        ...(source.harnesses ? { key, harnesses: source.harnesses } : {}),
        provenance: userKeys.has(key) ? 'user' : 'inherited',
        match: {
          files,
          isGlob,
          covered,
          matched,
          ...(excluded.length > 0 ? { excluded } : {}),
          resolution: instructionResolution({
            files,
            isGlob,
            covered,
            excluded,
          }),
          contents: Object.fromEntries(
            matched
              .filter((file) => Object.hasOwn(contents, file))
              .map((file) => [file, contents[file]]),
          ),
        },
      }
    },
  )

  const skills: ResolvedSource[] = []

  for (const exposure of ['global', 'scoped'] as const) {
    skills.push(
      ...resolveSourceBucket({
        inheritedRoots: inherited.skillSources[exposure],
        userRoots: user.skillSources[exposure],
        exposure,
        repoRoot,
      }).map((source) => ({
        ...source,
        ruleKey: pathGlobKeyUnder(
          normalizedRelativePath(
            path.relative(repoRoot, resolveUserPath(repoRoot, source.path)),
          ),
        ),
      })),
    )
  }

  return { skills, instructions }
}

/**
 * The configured skill source root a skill sits under, or null when none claims
 * it. A skill belongs to a root when its `sourcePath` is one of the root's
 * matched dirs or sits under one. When several roots match (overlapping literal
 * and glob roots), the most specific wins: the one with the longest matched dir.
 * Both `sourcePath` and the matched dirs are workspace-relative, so this is a
 * plain prefix test that stays glob-aware via the resolved dirs.
 */
function sourceRootFor(
  sourcePath: string,
  skillSources: ResolvedSource[],
): string | null {
  let bestRoot: string | null = null
  let bestDirLength = -1

  for (const source of skillSources) {
    for (const dir of source.matched ?? []) {
      const belongs = sourcePath === dir || sourcePath.startsWith(`${dir}/`)

      if (belongs && dir.length > bestDirLength) {
        bestRoot = source.path
        bestDirLength = dir.length
      }
    }
  }

  return bestRoot
}

/**
 * The merged skill preference rules, each tagged with provenance: `user` when
 * the user config declares the key, else `inherited`. A `file:` pin resolves
 * to `enabled`. Keeps the raw key and its classified kind.
 */
function resolvePreferences(
  merged: Record<string, unknown>,
  user: Record<string, unknown>,
): ResolvedPreference[] {
  const out: ResolvedPreference[] = []

  for (const [key, raw] of Object.entries(merged)) {
    const provenance: Provenance = key in user ? 'user' : 'inherited'
    // Anything that is not the literal "disabled" enables the skill: "enabled"
    // and any `file:<path>` pin both mean on.
    const state = raw === 'disabled' ? 'disabled' : 'enabled'

    out.push({ key, state, provenance, kind: classifyPreferenceKey(key) })
  }

  return out.sort((a, b) => a.key.localeCompare(b.key))
}

/**
 * The state each source root's group key falls back to with the user's own
 * rule for that key removed, so the UI can write group rules minimally
 * without re-deriving the cascade. The user rule goes in either `./` spelling;
 * what remains is an inherited rule for the same key (in either spelling),
 * else the merged default `*`, else `'disabled'`. Names, skillsets and exact
 * paths rank above a group key and are member-level, so they are not part of
 * a group's ambient.
 */
function groupAmbients(
  inheritedSkills: Record<string, unknown>,
  userSkills: Record<string, unknown>,
  sources: { skills: Array<Pick<ResolvedSource, 'ruleKey'>> },
): Record<string, 'enabled' | 'disabled'> {
  const ambients: Record<string, 'enabled' | 'disabled'> = {}

  for (const root of sources.skills) {
    if (root.ruleKey === undefined) continue
    const identity = preferenceKeyIdentity(root.ruleKey)
    const userWithoutGroup = Object.fromEntries(
      Object.entries(userSkills).filter(
        ([key]) => preferenceKeyIdentity(key) !== identity,
      ),
    )
    const merged = mergeSkillPreferences(inheritedSkills, userWithoutGroup)
    const fallbackKey =
      Object.keys(merged).find(
        (key) => preferenceKeyIdentity(key) === identity,
      ) ?? ('*' in merged ? '*' : undefined)

    // Anything other than the literal "disabled" enables, as in resolvePreferences.
    ambients[root.ruleKey] =
      fallbackKey !== undefined && merged[fallbackKey] !== 'disabled'
        ? 'enabled'
        : 'disabled'
  }

  return ambients
}

/** Skillset bundles discovered from skill frontmatter, with their explicit preference or inherit. */
function resolveSkillsets(
  skills: ResolvedSkill[],
  preferences: Record<string, unknown>,
): ResolvedSkillset[] {
  const names = new Set<string>()

  for (const skill of skills) {
    for (const name of skill.skillsets) names.add(name)
  }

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

/**
 * Every registered harness with its live detection, in registry order. Neither
 * depends on the lock, so the list is complete before the first generate and
 * beside a lock from another version.
 */
function resolveHarnessDetection(
  detected: Set<HarnessId>,
): ResolvedHarnessDetection[] {
  return HARNESSES.map((harness) => ({
    id: harness.id,
    label: harnessLabel(harness.id),
    detected: detected.has(harness.id),
  }))
}

/**
 * The resolved enabled-harness set, derived exactly as generation derives it
 * (resolveHarnessGate per harness id: explicit-enabled wins over detection,
 * explicit-disabled loses, otherwise detection decides). Merged harnesses are
 * inherited-then-user and `detected` is the live probe, so the custom-agents
 * surface gate here agrees with what generate would compute.
 */
function resolveEnabledHarnesses(
  detected: Set<HarnessId>,
  mergedHarnesses: Record<string, HarnessPreference>,
): Set<HarnessId> {
  return new Set<HarnessId>(
    HARNESS_IDS.filter(
      (harnessId) =>
        resolveHarnessGate(harnessId, mergedHarnesses, detected.has(harnessId))
          .value === 'enabled',
    ),
  )
}

/** Keeps only the `'enabled' | 'disabled'` harness preference values; ignores the rest. */
function harnessPreferenceMap(
  raw: Record<string, unknown>,
): Record<string, HarnessPreference> {
  const out: Record<string, HarnessPreference> = {}

  for (const [key, value] of Object.entries(raw)) {
    if (value === 'enabled' || value === 'disabled') out[key] = value
  }

  return out
}

/**
 * The custom-agent source roots the engine actually reads, so the UI's Sources
 * block matches where agents resolve from. Custom-agent sources are global-only
 * (no scoped exposure). The always-on built-in root (`.agentplan/agents`) leads
 * the list, resolved like any other root and flagged implicit; the declared
 * global roots follow, inherited first then user, via the same
 * `resolveSourceBucket` helper skill roots use. A typo'd or empty root still
 * shows (so a misconfigured source is visible, not dropped), and `matched`
 * carries the workspace-relative dirs each root resolves to. The implicit root is
 * deduped, so declaring it explicitly does not double the row.
 */
function resolveCustomAgentSources(
  user: ConfigLayer,
  inherited: ConfigLayer,
  repoRoot: string,
): ResolvedSource[] {
  const [implicit] = resolveSourceBucket({
    inheritedRoots: [IMPLICIT_CUSTOM_AGENT_SOURCE],
    userRoots: [],
    exposure: 'global',
    repoRoot,
  })

  const rows = [
    { ...implicit, implicit: true },
    ...resolveSourceBucket({
      inheritedRoots: inherited.customAgentSources,
      userRoots: user.customAgentSources,
      exposure: 'global',
      repoRoot,
      // The implicit root is already shown; a config that also declares it must
      // not produce a second row.
      skip: (root) => root === IMPLICIT_CUSTOM_AGENT_SOURCE,
    }),
  ]

  // resolveSourceBucket's `matched` is dir-only (right for skills, whose sources
  // ARE directories), but a custom-agent source can be a file or file glob whose
  // matches are FILES. Recompute `matched` through the same resolver generation
  // reads with, so a `.agents/*.md` source reports its agent files instead of an
  // empty match while generate materializes them.
  return rows.map((row) => ({
    ...row,
    matched: resolveCustomAgentSourcePaths(repoRoot, [row.path])
      .map((file) => path.relative(repoRoot, file))
      .sort((left, right) => left.localeCompare(right)),
  }))
}

/** Composes the authority-tiered read state from the existing projections plus the config. */
function resolveState({ configPath }: { configPath: string }): ResolvedState {
  const instruction = list({ configPath }) ?? null
  const skillsPlan = resolveSkillsPlan(configPath)
  const repoRoot = path.dirname(path.resolve(configPath))

  const userConfig = readUserConfig(configPath)
  const user = configLayer(userConfig)
  const inherited = loadInheritedConfig(repoRoot, userConfig.extends)
  const skillPreferences = recordAt(userConfig, 'skills')
  const harnessPreferences = user.harnesses
  const userMcp = user.mcp
  const userSkillKeys = new Set(Object.keys(skillPreferences))

  // The same merge generation runs (resolveMcpConfig), so the editor sees the
  // exact server set, including inherited ones. Failure leaves servers without
  // their non-secret fields rather than dropping them.
  const mergedMcp = resolveMcpConfig(inherited.mcp, userMcp)
  const mcpDefinitions = mergedMcp.ok ? mergedMcp.value.servers : null

  const sources = resolveSources(user, inherited, repoRoot)

  // The skill source root is joined here, where the resolved root dirs exist:
  // each skill is tagged with the declared root that claims its sourcePath.
  const skills = (skillsPlan?.skills ?? []).map((skill) => {
    const resolved = resolveSkill(repoRoot, skill, userSkillKeys)

    return typeof resolved.sourcePath === 'string'
      ? {
          ...resolved,
          sourceRoot: sourceRootFor(resolved.sourcePath, sources.skills),
        }
      : resolved
  })

  // The preferences generation applies, so a base key a user `*` drops is
  // not shown.
  const preferences = resolvePreferences(
    mergeSkillPreferences(inherited.skills, user.skills),
    user.skills,
  )

  // The custom-agents surface is gated by the same resolved enabled-harness set
  // generation uses (merged harnesses through resolveHarnessGate), so a written /
  // disabled / not-detected verdict here matches what generate would write. The
  // engine projection (listCustomAgents) decides every (agent, surface) cell;
  // this layer only reshapes it and joins the declared source roots.
  const mergedHarnesses = harnessPreferenceMap({
    ...inherited.harnesses,
    ...user.harnesses,
  })

  const detectedHarnesses = detectInstalledHarnesses()
  const harnessDetection = resolveHarnessDetection(detectedHarnesses)
  const enabledHarnesses = resolveEnabledHarnesses(
    detectedHarnesses,
    mergedHarnesses,
  )
  // One lock read feeds both the custom-agents projection and the MCP
  // per-entry drift derivation below.
  const lockArtifacts = readLockOwnedArtifacts(configPath)
  const customAgents = listCustomAgents({
    rootDir: repoRoot,
    sources: user.customAgentSources,
    extends: normalizeExtends(userConfig.extends),
    enabledHarnesses,
    previousArtifacts: lockArtifacts,
  })

  // The declared server set, joined with materialization. Used three ways: the
  // config surface, the drift mapping below, and the issue projection's server
  // membership, so the three never disagree about which server owns an artifact.
  const mcpServers = resolveMcpServers(instruction, userMcp, mcpDefinitions)

  // Per-entry MCP drift, judged exactly the way doctor judges it: each managed
  // entry in the lock's `mcp-entries:` records is extracted from its file by the
  // production strategy resolver and its canonical hash compared to the recorded
  // proof. An entry whose value the user edited is `drifted` — theirs now — and
  // its server name flags the dashboard row. Absent or unreadable entries are
  // doctor's report material (missing is not drift), so only `drifted` flows.
  const driftedServers = [
    ...new Set(
      doctorOwnedEntriesOnDisk(
        lockArtifacts.filter(
          (record): record is OwnedEntryArtifact =>
            record.kind === 'owned-entries' &&
            record.id.startsWith(MCP_OWNED_ENTRIES_LEDGER_PREFIX),
        ),
        repoRoot,
        resolveMcpOwnedEntryStrategy,
      )
        .filter((row) => row.state === 'drifted')
        .map((row) => row.name),
    ),
  ].sort((left, right) => left.localeCompare(right))

  // The structured issue list the UI renders directly, projected here from the
  // same facts the CLI formats. The narrow disk.mcp carries only the drift fact
  // a server row reads; the per-server diagnostics and orphaned/drifted arrays feed
  // the issue list rather than crossing the wire raw.
  const lockMessage = configEditLockRefusal(configPath)
  const issues = projectIssues({
    lockRefusal: lockMessage
      ? {
          file: path.basename(siblingGeneratedPath(configPath, 'lock.json')),
          message: lockMessage,
        }
      : null,
    skillProblems: skillsPlan?.problems ?? [],
    mcp: instruction ? { diagnostics: instruction.mcp.diagnostics } : null,
    servers: mcpServers,
    customAgents: customAgents.resolvedAgents,
    configDiagnostics: inheritedConfigWarnings(configPath),
  })

  return {
    config: {
      path: path.resolve(configPath),
      skills,
      harnesses: resolveHarnessRows(
        harnessDetection,
        harnessPreferences,
        mergedHarnesses,
      ),
      skillsets: resolveSkillsets(skills, skillPreferences),
      mcp: mcpServers,
      sources,
      preferences,
      groupAmbients: groupAmbients(inherited.skills, user.skills, sources),
    },
    plan: { skills: skillsPlan },
    disk: {
      mcp: instruction ? { driftedServers } : null,
    },
    environment: { harnesses: harnessDetection },
    customAgents: {
      sources: resolveCustomAgentSources(user, inherited, repoRoot),
      agents: customAgents.resolvedAgents,
    },
    issues,
  }
}

export {
  resolveState,
  type ResolvedState,
  type ResolvedSkill,
  type ResolvedHarness,
  type ResolvedSkillset,
  type ResolvedMcpServer,
  type ResolvedMcpDisk,
  type ResolvedSource,
  type ResolvedPreference,
  type ResolvedHarnessDetection,
  type ResolvedCustomAgents,
  type Provenance,
}
