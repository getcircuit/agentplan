// Planner for the nativeFiles surface (design-05, "Expansion and mapping",
// "Order of operations", "Harness attribution"). It turns the effective (fold-
// resolved) source→destination list into a validated, apply-ready plan: the
// whole-file writes to materialize, the desired ledger records proving them, the
// removals for records the new set no longer covers, and every diagnostic raised
// along the way.
//
// This is the CONFIG→PLAN step only. It reads source files from disk (to hash
// them and read their exec bit) but writes nothing, touches no lock, and does not
// wire into apply.ts/generate.ts — that integration is .5b, which consumes the
// shape this module returns. The prior lock's native-file records arrive as a
// parameter (`priorRecords`) so the planner stays pure and testable.
//
// Fatal-config-error signal: a user config error becomes an ERROR-severity
// diagnostic in the returned plan; the planner never throws for one. The offending
// write is omitted from `writes`/`desired`, so a caller that inspects the plan
// cannot materialize a rejected pair. .5b decides to abort by calling
// `hasErrors(plan.diagnostics)`, exactly as generateWorkspace already aborts on
// the source↔output overlap guard. The planner throws ONLY for a programmer error
// (an unexpanded match that escaped its own source prefix), never for user input.

import fs from 'node:fs'
import path from 'node:path'

import { CANONICAL_AGENTS_FILENAME } from './agents/contract.ts'
import type { AgentId } from './agents/contract.ts'
import { defaultConfigFileNames } from './cli/context.ts'
import { isContainedRelativePath } from './artifacts/ledger.ts'
import type { ArtifactRemoval, ArtifactWrite } from './artifacts/materialize.ts'
import type { NativeFileArtifact } from './artifacts/native-file-ledger.ts'
import { error as diagError, warning as diagWarning } from './diagnostics.ts'
import type { Diagnostic } from './diagnostics.ts'
import type { ResolvedNativeFile } from './native-files-resolve.ts'
import { readNativeSource, resolveNativeSourceFiles } from './native-source.ts'
import { attributeNativeTarget } from './native-target.ts'
import { isOwnedEntrySurfacePath } from './owned-entry-paths.ts'
import { isGlobPattern } from './source-glob.ts'
import {
  isCaseInsensitiveFilesystem,
  isUnderDir,
  normalizedRelativePath,
  resolveUserPath,
} from './paths.ts'
import { hashText } from './validation.ts'

/**
 * The native-file plan: everything .5b needs to apply the surface and rebuild its
 * ledger section. `writes` and `desired` are 1:1 by path (each surviving expanded
 * pair contributes one of each); `removals` covers every prior record the new
 * desired set no longer holds. `diagnostics` carries all errors and warnings; a
 * caller MUST treat an error-severity diagnostic as fatal (abort before applying),
 * per the surface's fail-loud culture.
 */
type NativeFilePlan = {
  writes: ArtifactWrite[]
  desired: NativeFileArtifact[]
  removals: ArtifactRemoval[]
  diagnostics: Diagnostic[]
}

/** How a `from` pattern is expanded, decided by its shape. */
type SourceKind = 'literal' | 'glob' | 'folder'

/** One concrete source file mapped to its concrete destination. */
type ExpandedPair = { from: string; to: string; absSource: string }

/**
 * Reserved agentplan-output basenames at the repo root: a native `to` may never
 * target one of these, because agentplan writes them itself outside this surface.
 * The source config (`agentplan.jsonc`/`agentplan.json`) plus its sibling lock and
 * schema (`agentplan.lock.json` / `agentplan.schema.json`, by `siblingGeneratedPath`
 * convention) and the canonical generated `AGENTS.md` are all agentplan's own
 * files (design-05 forbids the config itself as a `to`). This overlaps attribution's
 * `not-a-harness-dir` rejection, but a dedicated check gives a message that names
 * the collision precisely instead of the generic "not a harness dir".
 */
const RESERVED_OUTPUT_FILES = new Set<string>([
  CANONICAL_AGENTS_FILENAME,
  ...defaultConfigFileNames,
  'agentplan.lock.json',
  'agentplan.schema.json',
  '.gitignore',
])

/** The managed skills runtime root; every path under it is a reserved output. */
const RESERVED_OUTPUT_ROOT = '.agents/skills'

/**
 * Plans the nativeFiles surface from the fold-resolved entry list.
 *
 * @param rootDir absolute workspace/config root; `from` patterns and matched
 *   files resolve against it.
 * @param effective the source→destination pairs `resolveNativeFiles` (.4)
 *   produced; every `to` here is the EXACT declared string (a file or a `dir/`),
 *   unexpanded.
 * @param priorRecords the prior lock's `native-file` records. The caller (.5b)
 *   supplies them so the planner stays pure. Used to wire `previousContentHash`
 *   onto writes and to derive removals for paths the new set drops.
 * @param enabledTargets the resolved harness gate (the same set every other
 *   surface gates on). A `to` whose attributed owner is NOT in this set is
 *   not-desired: it never enters `writes`/`desired`, and any prior record for it
 *   falls through to Phase E's orphan removal — exactly as every other
 *   whole-file surface a disabled harness skips (design-05, the gate design-05
 *   deferred, now implemented). When every owner is enabled (the normal case)
 *   the gate excludes nothing and the plan is byte-identical to an ungated run.
 */
function planNativeFiles({
  rootDir,
  effective,
  priorRecords,
  enabledTargets,
}: {
  rootDir: string
  effective: ResolvedNativeFile[]
  priorRecords: NativeFileArtifact[]
  enabledTargets: Set<AgentId>
}): NativeFilePlan {
  const diagnostics: Diagnostic[] = []

  // Phase A — classify each `from` and expand it to concrete source→dest pairs.
  const expandedPairs = expandEntries(rootDir, effective, diagnostics)

  // Phase B — validate AND gate each expanded `to`. `validateTarget` rejects an
  // illegal target (uncontained / reserved / unattributed) with an error
  // diagnostic and returns null; a legal target resolves to its owning harness.
  // A legal target whose owner is DISABLED in `targets` is then SILENTLY
  // excluded — not-desired, not an error — so it never reaches collision
  // detection, the source read, or the desired/writes set. Attribution is
  // computed once here and the enabled check reuses it. Only enabled survivors
  // continue as `desiredPairs`.
  const desiredPairs: ExpandedPair[] = []
  for (const pair of expandedPairs) {
    const attribution = validateTarget(pair, diagnostics)
    if (attribution == null) continue
    if (!enabledTargets.has(attribution.owner)) continue
    desiredPairs.push(pair)
  }

  // Phase C — a duplicate expanded `to` across the desired set is a hard error,
  // no matter which entries/layers produced it. The fold (.4) already resolved
  // exact-declared-`to` overrides; this catches two DIFFERENT declared entries
  // whose EXPANSIONS collide (design-05's partial-directory shadowing). A
  // disabled-owner target is already gone, so it never manufactures a collision
  // against a file that is not actually written. On a case-insensitive
  // filesystem, targets that differ only in case are the SAME file, so collide
  // too — probe the root's case sensitivity once to decide.
  const collidingTargets = detectCollisions(
    desiredPairs,
    diagnostics,
    isCaseInsensitiveFilesystem(rootDir),
  )

  // Phase D — for every survivor not caught in a collision, read + hash the
  // source and read its exec bit. A binary source is rejected here (per matched
  // file), naming the entry, without crashing the run.
  const writes: ArtifactWrite[] = []
  const desired: NativeFileArtifact[] = []
  const priorHashByPath = new Map(
    priorRecords.map((record) => [record.path, record.contentHash]),
  )

  for (const pair of desiredPairs) {
    if (collidingTargets.has(pair.to)) continue

    let content: string
    try {
      content = readNativeSource(pair.absSource)
    } catch (readError) {
      diagnostics.push(
        diagError(
          'native-file-source-binary',
          `sources.files source "${pair.from}" is not valid UTF-8 and cannot be materialized`,
          {
            source: pair.from,
            detail: `${describeError(readError)} A native source must be UTF-8 text; binary sources (images, fonts, compiled blobs) are unsupported in v1.`,
          },
        ),
      )
      continue
    }

    const contentHash = hashText(content)
    const executable = (fs.statSync(pair.absSource).mode & 0o111) !== 0

    writes.push({
      rootRelativePath: pair.to,
      content,
      executable,
      previousContentHash: priorHashByPath.get(pair.to),
    })
    desired.push({
      id: `native-file:${pair.to}`,
      path: pair.to,
      kind: 'native-file',
      contentHash,
      executable,
    })
  }

  // Phase E — a prior record whose path is not in the surviving desired set is
  // orphaned: plan its removal. Shared harness dirs are never pruned (`prune:
  // false`), so removing the last native file never deletes the harness home.
  //
  // Owned-entry guard (design-04/06): a prior record whose PATH is an owned-entry
  // surface (opencode.json / .gemini/settings.json / .codex/config.toml /
  // .claude/settings.json / .vscode/settings.json) is NEVER scheduled for removal,
  // whatever its id. agentplan never legitimately writes a native-file record at
  // such a path (native-target rejects it as `owned-entry`), so this only ever
  // fires on a forged/corrupt/migrated lock — the same never-whole-file-delete
  // invariant clean and the MCP orphan-cleanup enforce against the same shared
  // path set. Excluded from `removals`, the record is then RETAINED by
  // deriveNativeFileLedger (a prior path with no desired write and no removal
  // outcome), so the stale claim keeps guarding the user's co-authored file until
  // a real migration removes it. Each preserved claim raises a warning, mirroring
  // the MCP path's `mcp-owned-entry-stale-claim`.
  const desiredPaths = new Set(desired.map((record) => record.path))
  const removals: ArtifactRemoval[] = []

  for (const record of priorRecords) {
    if (desiredPaths.has(record.path)) continue

    if (isOwnedEntrySurfacePath(record.path)) {
      diagnostics.push(
        diagWarning(
          'native-file-owned-entry-stale-claim',
          `Ignoring stale whole-file lock claim over ${record.path}`,
          {
            source: record.path,
            detail:
              `The lock carried a native-file record (id "${record.id}") for a file agentplan owns per entry or per key, never as a whole file. ` +
              'The file is preserved untouched; the claim is retained so it keeps guarding the file until a migration removes it.',
          },
        ),
      )
      continue
    }

    removals.push({
      rootRelativePath: record.path,
      previousContentHash: record.contentHash,
      prune: false,
    })
  }

  return { writes, desired, removals, diagnostics }
}

/**
 * Classifies and expands every effective entry into concrete source→destination
 * pairs, emitting entry-level diagnostics (missing/dir literal, empty match,
 * glob-into-file, unreadable source) as it goes.
 */
function expandEntries(
  rootDir: string,
  effective: ResolvedNativeFile[],
  diagnostics: Diagnostic[],
): ExpandedPair[] {
  const pairs: ExpandedPair[] = []

  for (const { from, to } of effective) {
    const kind = classifyFrom(from)
    const toIsDir = to.endsWith('/')
    const toDir = normalizeTarget(to)

    if (kind === 'literal') {
      const outcome = expandLiteral({ rootDir, from, toIsDir, toDir })
      if ('diagnostic' in outcome) {
        diagnostics.push(outcome.diagnostic)
      } else {
        pairs.push(outcome.pair)
      }
      continue
    }

    // A glob or folder is N sources; a single-file `to` cannot receive them.
    if (!toIsDir) {
      diagnostics.push(
        diagError(
          'native-file-dir-to-file',
          `sources.files maps a multi-file source "${from}" to a single file "${to}"`,
          {
            source: from,
            detail:
              'A glob or folder source can match many files, which cannot share one filename. Use a directory target (a trailing "/") so each match keeps its own name.',
          },
        ),
      )
      continue
    }

    let matches: string[]
    try {
      matches = resolveNativeSourceFiles(rootDir, from)
    } catch (walkError) {
      diagnostics.push(
        diagError(
          'native-file-source-unreadable',
          `sources.files source "${from}" could not be resolved`,
          { source: from, detail: describeError(walkError) },
        ),
      )
      continue
    }

    // A glob/folder matching nothing is a warning, not an error: a valid pattern
    // that currently matches nothing (e.g. before its source dir is populated) is
    // legitimate and simply materializes nothing.
    if (matches.length === 0) {
      diagnostics.push(
        diagWarning(
          'native-file-source-empty-match',
          `sources.files source "${from}" matched no files`,
          {
            source: from,
            detail:
              'The pattern is valid but currently matches nothing, so this entry materializes no files. This is expected before the source directory is populated.',
          },
        ),
      )
      continue
    }

    const prefix = fixedPrefix(from)
    for (const match of matches) {
      const matchPosix = normalizedRelativePath(match)
      // Every match sits under the fixed prefix by construction (the walk starts
      // there). If one does not, a source-matcher invariant broke — a programmer
      // error, so throw rather than emit a user diagnostic.
      const relative = relativeToPrefix(prefix, matchPosix)
      pairs.push({
        from,
        to: joinTarget(toDir, relative),
        absSource: path.resolve(rootDir, match),
      })
    }
  }

  return pairs
}

/**
 * Expands a literal `from`. A literal is resolved directly on disk (not through
 * `resolveNativeSourceFiles`, which is glob-only and would crash on a pattern with
 * no wildcard segment): a missing path and a directory are the two config errors
 * the design calls out, and a real file maps 1:1 (file `to`) or to
 * `to/<basename>` (dir `to`). Returns either the resolved pair or the diagnostic
 * the caller should emit, so it stays a pure classifier with no side effects.
 */
function expandLiteral(input: {
  rootDir: string
  from: string
  toIsDir: boolean
  toDir: string
}): { pair: ExpandedPair } | { diagnostic: Diagnostic } {
  const { rootDir, from, toIsDir, toDir } = input
  const absSource = resolveUserPath(rootDir, from)

  let stats: fs.Stats
  try {
    stats = fs.statSync(absSource)
  } catch {
    return {
      diagnostic: diagError(
        'native-file-source-missing',
        `sources.files source "${from}" does not exist`,
        {
          source: from,
          detail:
            'A literal source names one specific file; a missing file is a config error. Check the path, or use a glob if a currently-absent match is intended (a glob that matches nothing only warns).',
        },
      ),
    }
  }

  if (stats.isDirectory()) {
    return {
      diagnostic: diagError(
        'native-file-source-is-dir',
        `sources.files source "${from}" is a directory, but is written as a literal file`,
        {
          source: from,
          detail: `A directory source must be spelled explicitly. Add a trailing slash ("${from}/") to copy it recursively, or use a glob.`,
        },
      ),
    }
  }

  const destination = toIsDir
    ? joinTarget(toDir, path.posix.basename(normalizedRelativePath(from)))
    : toDir
  return { pair: { from, to: destination, absSource } }
}

/**
 * Validates one expanded `to`: it must stay inside the repo root, must not target
 * a reserved agentplan output, and must attribute to a known harness directory.
 * Returns the resolved attribution (its owning harness plus cross-readers) when
 * the pair is a legal target; pushes a diagnostic and returns null otherwise.
 * The caller reads `owner` off the returned attribution to apply the enabled-
 * harness gate, so attribution is computed exactly once. Containment runs FIRST
 * because `attributeNativeTarget` assumes an already-contained, root-relative
 * path.
 */
function validateTarget(
  pair: ExpandedPair,
  diagnostics: Diagnostic[],
): { owner: AgentId; readers: AgentId[] } | null {
  const { to, from } = pair

  if (!isContainedRelativePath(to)) {
    diagnostics.push(
      diagError(
        'native-file-target-uncontained',
        `sources.files destination "${to}" escapes the repository root`,
        {
          source: from,
          detail:
            'A destination must be a root-relative path that stays inside the workspace. Absolute paths and ".." escapes are rejected.',
        },
      ),
    )
    return null
  }

  if (isReservedOutput(to)) {
    diagnostics.push(
      diagError(
        'native-file-target-reserved',
        `sources.files destination "${to}" is a reserved agentplan output`,
        {
          source: from,
          detail:
            'AGENTS.md, the lock (agentplan.lock.json), the schema (agentplan.schema.json), .gitignore, and anything under .agents/skills are written by agentplan itself and cannot be targeted by a native file.',
        },
      ),
    )
    return null
  }

  const attribution = attributeNativeTarget(to)
  if ('rejected' in attribution) {
    diagnostics.push(
      diagError(
        'native-file-target-rejected',
        `sources.files destination "${to}" is not an allowed harness target (${attribution.rejected})`,
        { source: from, detail: describeRejection(attribution.rejected) },
      ),
    )
    return null
  }

  return attribution
}

/**
 * Finds every expanded `to` that collides with another across all valid pairs,
 * emitting one hard-error diagnostic per colliding group. The returned set holds
 * the EXACT `to` strings to drop, so the caller drops ALL writes in a colliding
 * group (no arbitrary winner).
 *
 * Two targets collide when they resolve to the same file. On a case-sensitive
 * filesystem that is exact-string equality (`.claude/Theme.md` and
 * `.claude/theme.md` are legitimately distinct files). On a case-INSENSITIVE
 * filesystem (macOS/Windows default) they are the SAME file, so the grouping key
 * is case-folded — otherwise two writes would be emitted for one file and one
 * would silently win or decline, a partial materialization. The `caseInsensitive`
 * flag is the caller's one-time probe of the workspace root.
 */
function detectCollisions(
  pairs: ExpandedPair[],
  diagnostics: Diagnostic[],
  caseInsensitive: boolean,
): Set<string> {
  const keyOf = (to: string): string =>
    caseInsensitive ? to.toLowerCase() : to

  const byKey = new Map<string, ExpandedPair[]>()
  for (const pair of pairs) {
    const key = keyOf(pair.to)
    const group = byKey.get(key) ?? []
    group.push(pair)
    byKey.set(key, group)
  }

  const colliding = new Set<string>()
  for (const group of byKey.values()) {
    if (group.length < 2) continue

    for (const pair of group) colliding.add(pair.to)

    const targets = [...new Set(group.map((pair) => pair.to))]
    const sources = group.map((pair) => `"${pair.from}"`).join(', ')
    const targetLabel =
      targets.length > 1
        ? `destinations ${targets.map((to) => `"${to}"`).join(', ')} differ only in case and resolve to one file on this filesystem`
        : `destination "${targets[0]}" is produced by more than one entry`
    diagnostics.push(
      diagError(
        'native-file-expanded-collision',
        `sources.files ${targetLabel}`,
        {
          source: targets[0],
          detail: `Sources ${sources} all expand to the same destination. Declared-destination overrides are resolved before expansion, so an expansion collision is a genuine conflict — repoint or drop one of the sources. To shadow a single file inside an inherited directory mapping, drop the whole directory declaration and redeclare the subset you want.`,
        },
      ),
    )
  }

  return colliding
}

/** Classifies a `from` pattern by shape (a folder trumps a bare glob check). */
function classifyFrom(from: string): SourceKind {
  if (from.endsWith('/')) return 'folder'
  if (isGlobPattern(from)) return 'glob'
  return 'literal'
}

/**
 * The fixed (non-wildcard) prefix a glob/folder mirrors its matches against, at
 * SEGMENT granularity (design-05): the complete literal path segments before the
 * FIRST segment that contains a wildcard.
 *
 * The `from` is FIRST canonicalized into the exact path-space the matcher's
 * returned matches live in (`normalizeTarget`: forward slashes, collapsed `.`/`//`,
 * no leading `./`, no trailing `/`), THEN the prefix is computed on that canonical
 * string. This is load-bearing: `resolveNativeSourceFiles` returns matches as
 * `path.relative(rootDir, …)` (e.g. `src/a.md`), so a raw `./src`-rooted glob
 * would yield prefix `./src` and fail to strip off `src/a.md`. Canonicalizing both
 * sides keeps `relativeToPrefix` a real invariant that never throws on matcher
 * output.
 *
 * There is no folder special case: a wildcard-free folder like `shared/.cursor`
 * (trailing slash) canonicalizes to `shared/.cursor` with no wildcard segment, so
 * ALL its segments are literal and the prefix is the whole path (the folder
 * itself); a wildcard-bearing folder whose leading segment is `packs` plus a star
 * canonicalizes to that same `packs`-star segment, whose first segment has a
 * wildcard, so the prefix is empty (mirror from the root). Both fall out of the
 * single segment rule. Mirroring against this prefix preserves each match's
 * subtree instead of flattening, so two same-named files in different source dirs
 * land distinctly.
 *
 * ponytail: assumes a workspace-relative `from` (the design's rule: `from`
 * resolves against the config root). A `~`/absolute glob root is not spelled in
 * the carryable Shared set and is out of scope here.
 */
function fixedPrefix(from: string): string {
  const literalSegments: string[] = []
  for (const segment of normalizeTarget(from).split('/')) {
    if (segment.includes('*')) break
    literalSegments.push(segment)
  }
  return literalSegments.join('/')
}

/**
 * A matched source path relative to the fixed prefix, by string strip (never
 * `path.relative`, whose empty-`from` resolves against cwd). Every match is under
 * the prefix by construction; a match that is not signals a broken source-matcher
 * invariant, so this throws a programmer error rather than guessing.
 *
 * @throws if `matchPosix` is not the prefix or nested under it.
 */
function relativeToPrefix(prefix: string, matchPosix: string): string {
  if (prefix === '') return matchPosix
  if (matchPosix === prefix) return path.posix.basename(matchPosix)
  if (matchPosix.startsWith(`${prefix}/`)) {
    return matchPosix.slice(prefix.length + 1)
  }
  throw new Error(
    `native-files-plan: matched source "${matchPosix}" is not under its pattern prefix "${prefix}"`,
  )
}

/**
 * Canonicalizes a declared `to` into a clean root-relative POSIX path: forward
 * slashes, collapsed `.`/`//`, no leading `./`, no trailing `/`. This is the form
 * every expanded destination, ledger record, and prior-record comparison shares.
 */
function normalizeTarget(to: string): string {
  const posix = path.posix.normalize(normalizedRelativePath(to))
  const withoutLeadingDot = posix.startsWith('./') ? posix.slice(2) : posix
  return withoutLeadingDot.endsWith('/') && withoutLeadingDot !== '/'
    ? withoutLeadingDot.slice(0, -1)
    : withoutLeadingDot
}

/** Joins a normalized directory target and a relative subpath into one destination. */
function joinTarget(toDir: string, relative: string): string {
  return normalizeTarget(path.posix.join(toDir, relative))
}

/** Whether a normalized `to` targets a reserved agentplan output. */
function isReservedOutput(to: string): boolean {
  return RESERVED_OUTPUT_FILES.has(to) || isUnderDir(to, RESERVED_OUTPUT_ROOT)
}

/** Human-readable reason text for each attribution rejection. */
function describeRejection(reason: string): string {
  switch (reason) {
    case 'owned-entry':
      return 'This path is an entry-owned MCP config file (design-04). Its agentplan-managed content travels via the MCP surface, never a whole-file native copy.'
    case 'cross-read-agent-dir':
      return 'This path is inside a custom-agent directory that other harnesses also auto-read (.claude/agents, .codex/agents). A verbatim native copy cannot be proven valid for those readers, so it is excluded in v1.'
    default:
      return 'sources.files targets known harness directories only. This path is under no registered harness home.'
  }
}

/** A short, safe message for a caught error of unknown type. */
function describeError(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

export { planNativeFiles }
export type { NativeFilePlan }
