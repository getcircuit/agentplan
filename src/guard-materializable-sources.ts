// Wires the generic source↔output overlap engine (source-output-guard.ts) to
// agentplan's actual config surface: every source family a user can declare
// (`sources.skills.global`, `sources.skills.scoped`, `sources.customAgents`,
// `sources.instructions`, `sources.harnessFiles`, `sources.settings`) checked against
// every materialized output path (materialized-outputs.ts) plus the dynamic
// harness-file and settings destinations declared per-config. This is the ONE
// place that decides what counts as a "declared source" for the safety check;
// every other caller that needs the check (the full generate pipeline, doctor)
// calls this single function so the two can never diverge on coverage.
//
// Only user-declared config sources are checked here. The skills SOURCE cache,
// internal generated paths, configPath, packageRoot, and ledger artifact paths
// are never sources — they are not something a user points agentplan's reader
// at, so they are out of scope for this guard by construction (this module
// never reads them).

import path from 'node:path'

import {
  configLayer,
  loadInheritedConfig,
  mergeLayers,
} from './declared-config.ts'
import { customAgentSourceGuardTargets } from './custom-agents/sources.ts'
import type { Diagnostic } from './diagnostics.ts'
import { resolveInstructionPath } from './instructions.ts'
import { materializedOutputs } from './materialized-outputs.ts'
import { resolveUserPath } from './paths.ts'
import { compilePathMatcher, isGlobPattern } from './source-glob.ts'
import { runtimeSkillsRoot } from './skills/index.ts'
import { resolveSourcePath } from './skills/skill-helpers.ts'
import { candidateDir, detectOverlaps } from './source-output-guard.ts'
import type { LabeledCandidate } from './source-output-guard.ts'
import { resolveEffectiveHarnessFiles } from './harness-files-outputs.ts'

/**
 * True when `candidate` is the universal skills root `.agents/skills` or a path
 * nested under it. That root is the one materializable path that is a legitimate
 * source (every per-harness bridge symlinks INTO it), so a source there is
 * exempt from the overlap guard. The check is deliberately LEXICAL: a real
 * bridge source like `.claude/skills` has a different lexical path and is NOT
 * exempted, even though it physically resolves into `.agents/skills` once
 * materialized — that is exactly the dangerous config the guard must still
 * reject. Comparing physically here would wrongly exempt the bridges too.
 */
function isWithinUniversalSkillsRoot(candidate: string, root: string): boolean {
  if (candidate === root) return true
  const relative = path.relative(root, candidate)

  return (
    relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  )
}

/** The four declared-source families, matched to the config keys they read. */
type SourceFamily =
  | 'skills.global'
  | 'skills.scoped'
  | 'customAgents'
  | 'instructions'

/**
 * Resolves one directory-shaped source pattern (a skills or custom-agent
 * source root) into labeled candidates. A glob pattern resolves to its
 * concrete existing matches, exactly as the scanner would use them, so each
 * real repo dir is validated individually. A plain pattern resolves to its
 * lexical absolute path even when the dir does not exist yet, so a
 * misconfiguration is caught before the dir is ever created — mirrors the
 * resolution `custom-agents/overlap-guard.ts` originally used.
 */
function directorySourceCandidates(
  rootDir: string,
  family: SourceFamily,
  pattern: string,
): LabeledCandidate[] {
  if (pattern.includes('*')) {
    return resolveSourcePath({ rootDir }, pattern).map((dir) => ({
      label: `${family}: ${dir}`,
      dir: candidateDir(dir),
    }))
  }

  return [
    {
      label: `${family}: ${pattern}`,
      dir: candidateDir(resolveUserPath(rootDir, pattern)),
    },
  ]
}

/**
 * Labeled candidates for one file-shaped source (an instruction or a harness
 * file). A literal source is its own path. A glob also adds every managed
 * output it would match, including outputs that do not exist yet, so a pattern
 * like `*.md` cannot read a generated `AGENTS.md`. Without those future
 * candidates, one generation can create an output that feeds itself on the
 * next.
 */
function fileSourceCandidates(
  rootDir: string,
  label: string,
  sourcePath: string,
  outputRelativePaths: string[],
): LabeledCandidate[] {
  const candidates = [{ label, dir: candidateDir(sourcePath) }]

  if (!isGlobPattern(sourcePath)) return candidates

  const matchesOutput = compilePathMatcher(sourcePath)

  for (const outputPath of outputRelativePaths) {
    const outputAbsolute = resolveUserPath(rootDir, outputPath)
    if (!matchesOutput(outputAbsolute)) continue
    candidates.push({ label, dir: candidateDir(outputAbsolute) })
  }

  return candidates
}

/**
 * Every declared source across all four families, resolved through the exact
 * path resolution each surface generator uses, as candidates for the overlap
 * check. Base (`extends`, one level deep) and user config sources
 * are both included, mirroring how each surface generator merges them.
 */
function declaredSourceCandidates(
  rootDir: string,
  userConfig: unknown,
  outputRelativePaths: string[],
): LabeledCandidate[] {
  // The declared sources are the user config's own `sources` merged with those
  // it inherits via `extends` (one level, same as the surface generators). The
  // earlier version read only `loadInheritedConfig(rootDir, undefined)` — the
  // empty base layer — so a source declared directly in the user config (the
  // normal case, e.g. `sources.skills.global`) was never checked and the guard
  // silently passed. Read the same merged config the generate pipeline does.
  const extendsValue =
    typeof userConfig === 'object' && userConfig !== null
      ? (userConfig as Record<string, unknown>).extends
      : undefined
  const merged = mergeLayers(
    loadInheritedConfig(rootDir, extendsValue),
    configLayer(userConfig ?? {}),
  )

  return [
    ...merged.skillSources.global.flatMap((pattern) =>
      directorySourceCandidates(rootDir, 'skills.global', pattern),
    ),
    ...merged.skillSources.scoped.flatMap((pattern) =>
      directorySourceCandidates(rootDir, 'skills.scoped', pattern),
    ),
    // Custom-agent sources resolve through the SAME resolver agent resolution
    // uses (customAgentSourceGuardTargets): resolved source dirs, resolved agent
    // FILES, managed outputs the pattern would read (present or future), and a
    // literal fallback. Guarding the resolved/would-read paths (not the pattern
    // string) is what catches a glob that lands INTO a managed output — including
    // one not yet materialized — while staying matched to what generation reads.
    ...merged.customAgentSources.flatMap((pattern) =>
      customAgentSourceGuardTargets(
        rootDir,
        [pattern],
        outputRelativePaths,
      ).map((target) => ({
        label: `customAgents: ${pattern}`,
        dir: candidateDir(target),
      })),
    ),
    ...merged.instructions.flatMap((source) =>
      fileSourceCandidates(
        rootDir,
        `instructions: ${source.pattern}`,
        resolveInstructionPath(rootDir, source.pattern),
        outputRelativePaths,
      ),
    ),
  ]
}

/**
 * The harnessFiles surface's contribution to the overlap check: each
 * fold-resolved `from` is a SOURCE (agentplan reads it) and each declared `to`
 * is a dynamic OUTPUT candidate (agentplan writes it). Sources are returned as
 * resolved paths; the caller expands them into candidates once every output is
 * known, so a glob `from` is matched against all of them. Routing both through the shared engine rejects a
 * `from`==`to`, a `from` that reads an agentplan-generated file, and any other
 * source overlapping a native destination — before any native source is read.
 *
 * The `to` outputs are DYNAMIC: unlike the registry's static materialized
 * outputs they are declared per-config, so they are enumerated here from the
 * effective entry list rather than from `materializedOutputs`. The fold's own
 * diagnostics (entry-shape, duplicate-`to`) are discarded here; the surface
 * builder surfaces them once, so the guard reads only the resolved pairs.
 */
function harnessFileGuardCandidates(
  rootDir: string,
  userConfig: unknown,
): {
  sources: Array<{ label: string; sourcePath: string }>
  outputs: LabeledCandidate[]
} {
  const { effective } = resolveEffectiveHarnessFiles(rootDir, userConfig)

  return {
    sources: effective.map((entry) => ({
      label: `sources.harnessFiles: ${entry.from}`,
      sourcePath: resolveUserPath(rootDir, entry.from),
    })),
    outputs: effective.map((entry) => ({
      label: `sources.harnessFiles output: ${entry.to}`,
      dir: candidateDir(resolveUserPath(rootDir, entry.to)),
    })),
  }
}

/**
 * The settings surface's contribution to the overlap check:
 * each declared `sources.settings` `from` fragment is a SOURCE candidate
 * (agentplan reads it) and each declared `to` config file is a dynamic OUTPUT
 * candidate (agentplan writes keys into it). Routing both through the shared
 * engine rejects `from == to` — a settings fragment that IS its own target,
 * which would let a user's drifted owned key become the desired fragment value
 * and be re-adopted by the executor's semantic self-heal — plus any other source
 * overlapping a settings destination, BEFORE any fragment is read.
 *
 * Read straight off the DECLARED entries (base…self merged, one-level `extends`),
 * never through `resolveSettings`, so no fragment is opened to enumerate them —
 * the guard runs strictly before the surface reads anything. `keys`/shape/fold
 * diagnostics are the surface's to raise; the guard reads only the `from`/`to`
 * paths. A tombstone entry (no `from`) contributes only its `to` output.
 */
function settingsGuardCandidates(
  rootDir: string,
  userConfig: unknown,
): { sources: LabeledCandidate[]; outputs: LabeledCandidate[] } {
  const extendsValue =
    typeof userConfig === 'object' && userConfig !== null
      ? (userConfig as { extends?: unknown }).extends
      : undefined
  const merged = mergeLayers(
    loadInheritedConfig(rootDir, extendsValue),
    configLayer(userConfig ?? {}),
  )

  const sources: LabeledCandidate[] = []
  const outputs: LabeledCandidate[] = []

  for (const entry of merged.settings) {
    outputs.push({
      label: `sources.settings output: ${entry.to}`,
      dir: candidateDir(resolveUserPath(rootDir, entry.to)),
    })

    if (typeof entry.from === 'string') {
      sources.push({
        label: `sources.settings: ${entry.from}`,
        dir: candidateDir(resolveUserPath(rootDir, entry.from)),
      })
    }
  }

  return { sources, outputs }
}

/**
 * Runs the source↔output overlap guard for one workspace root: every declared
 * source (skills, custom agents, instructions, harness files, settings fragments
 * — base and user, one-level `extends` resolved) against every materialized
 * output path in the registry plus every declared native and settings
 * destination.
 * Returns one error diagnostic per overlapping pair; an empty array means the
 * configuration is safe and generation may proceed. MUST run before any scan,
 * plan, or materialize step, in both the generate pipeline and doctor, so a
 * dangerous config is rejected before agentplan reads (and could later write)
 * the same location.
 */
function guardMaterializableSources(
  rootDir: string,
  userConfig: unknown,
): Diagnostic[] {
  const resolvedRoot = path.resolve(rootDir)
  const universalSkillsRoot = runtimeSkillsRoot(resolvedRoot)

  // Drop any source that IS the universal skills root `.agents/skills` (or nested
  // under it) before the overlap check — it is the one materializable path that
  // is a legitimate source. This is also what keeps generate/doctor idempotent:
  // once the per-harness skills bridges are materialized, they symlink INTO
  // `.agents/skills`, so a `.agents/skills` source would otherwise PHYSICALLY
  // collide with every bridge output on the second run. The exemption is lexical
  // (see isWithinUniversalSkillsRoot), so a bridge source like `.claude/skills`
  // is still rejected.
  const native = harnessFileGuardCandidates(resolvedRoot, userConfig)
  const settings = settingsGuardCandidates(resolvedRoot, userConfig)
  const outputs = [
    ...materializedOutputs(resolvedRoot),
    ...native.outputs,
    ...settings.outputs,
  ]
  const outputRelativePaths = outputs.map((output) =>
    path.relative(resolvedRoot, output.dir.lexical),
  )

  const sources = [
    ...declaredSourceCandidates(resolvedRoot, userConfig, outputRelativePaths),
    ...native.sources.flatMap((source) =>
      fileSourceCandidates(
        resolvedRoot,
        source.label,
        source.sourcePath,
        outputRelativePaths,
      ),
    ),
    ...settings.sources,
  ].filter(
    (source) =>
      !isWithinUniversalSkillsRoot(source.dir.lexical, universalSkillsRoot),
  )

  return detectOverlaps({
    code: 'source-output-overlap',
    sources,
    outputs,
    buildMessage: ({ sourceLabel, outputLabel, relation }) => ({
      summary: `Configured source ${sourceLabel} overlaps a materialized output: ${outputLabel}`,
      detail:
        `A source must not be a directory agentplan materializes (${relation}). ` +
        'agentplan reads sources and OWNS (writes and removes) materialized ' +
        'outputs; pointing a source at one means it would read and write the ' +
        'same location, breaking idempotency and risking data loss. Point the ' +
        'source at your own content, outside every managed output path.',
    }),
  })
}

export { guardMaterializableSources }
