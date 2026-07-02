// Safety guard: a configured SOURCE (skills, instructions, or custom-agents)
// must never overlap a MATERIALIZED OUTPUT path — a location agentplan itself
// owns and rewrites or removes. Sources are read-only; outputs are owned. If
// the two overlap (same path, or one nested under the other), agentplan would
// read AND write the same location: it would re-ingest its own generated
// output as if it were user content, break idempotency, and the reconciler
// could clobber or remove the user's real source files. There is no
// "disable materialization for this target" escape hatch, so any overlap is
// unconditionally unsafe. This module makes that configuration a hard error
// before any scan, plan, or materialize step runs.
//
// This is the general form of the check; `custom-agents/overlap-guard.ts`
// originally implemented it only for custom-agent sources vs custom-agent
// output dirs. The relation detection (same/contains/contained, lexical +
// realpath, case-insensitive) is unchanged; only the source and output
// candidate enumeration is now generic over every source family and every
// materialized output the registry declares.

import fs from 'node:fs'
import path from 'node:path'

import type { Diagnostic, DiagnosticCode } from './diagnostics.ts'
import { error as diagError } from './diagnostics.ts'

/** How a source and an output path overlap, for the diagnostic detail. */
type OverlapRelation =
  | 'source and output are the same directory'
  | 'source contains the output directory'
  | 'output contains the source directory'

/**
 * Both representations of one candidate path: the lexical absolute path
 * (resolved without touching the filesystem, so a not-yet-created path still
 * compares) and a physical path (realpath of the deepest existing prefix, so a
 * symlinked ancestor resolves to its real target). A pair overlaps if EITHER
 * representation overlaps; comparing both catches `linked/agents` where
 * `linked -> .claude` as well as a plain lexical nesting.
 */
type CandidateDir = {
  lexical: string
  physical: string
}

/**
 * Resolves the deepest existing prefix of an absolute path through realpath,
 * then re-appends the non-existing tail. A symlinked ancestor therefore
 * collapses to its real location even when the leaf path does not exist yet.
 */
function physicalPath(absolute: string): string {
  let existing = absolute
  const tail: string[] = []

  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing)

    if (parent === existing) return absolute // reached the root; nothing exists
    tail.unshift(path.basename(existing))
    existing = parent
  }

  let real: string

  try {
    real = fs.realpathSync(existing)
  } catch {
    real = existing
  }

  return tail.length > 0 ? path.join(real, ...tail) : real
}

function candidateDir(absolute: string): CandidateDir {
  return { lexical: absolute, physical: physicalPath(absolute) }
}

/**
 * A path key for overlap comparison: forward-slashed, trailing-slash stripped,
 * and lowercased. Case-insensitive comparison is the macOS data-loss-safe
 * choice (the default filesystem is case-insensitive, so `.Claude/Agents` and
 * `.claude/agents` are the same directory). On a case-sensitive filesystem this
 * is conservative: it can only over-report an overlap, never miss a real one,
 * and over-reporting a data-loss risk is the safe direction.
 */
function overlapKey(absolute: string): string {
  const normalized = absolute.split(path.sep).join('/').replace(/\/+$/, '')

  return normalized.toLowerCase()
}

/** True when `parent` strictly contains `child` (child nested under parent). */
function contains(parent: string, child: string): boolean {
  if (parent === child) return false
  return child.startsWith(`${parent}/`)
}

/** The overlap relation between two normalized keys, or null when disjoint. */
function relationBetween(
  sourceKey: string,
  outputKey: string,
): OverlapRelation | null {
  if (sourceKey === outputKey) return 'source and output are the same directory'
  if (contains(sourceKey, outputKey)) {
    return 'source contains the output directory'
  }

  if (contains(outputKey, sourceKey)) {
    return 'output contains the source directory'
  }

  return null
}

/**
 * The overlap relation for a (source, output) pair, considering BOTH the lexical
 * and physical representation of each. The first relation found wins; lexical is
 * checked first so the message names the configured shape when that already
 * overlaps, and the physical (symlink-resolved) comparison catches the rest.
 */
function pairRelation(
  source: CandidateDir,
  output: CandidateDir,
): OverlapRelation | null {
  const sourceKeys = [overlapKey(source.lexical), overlapKey(source.physical)]
  const outputKeys = [overlapKey(output.lexical), overlapKey(output.physical)]

  for (const sourceKey of sourceKeys) {
    for (const outputKey of outputKeys) {
      const relation = relationBetween(sourceKey, outputKey)

      if (relation) return relation
    }
  }

  return null
}

/** One candidate on either side of the overlap check: a resolved path plus the label to name it by in a diagnostic. */
type LabeledCandidate = {
  /** The label a diagnostic names this candidate by (its configured pattern, or its registry-declared relative path). */
  label: string
  dir: CandidateDir
}

/**
 * Flags every overlap between a labeled source candidate and a labeled output
 * candidate. Returns one error diagnostic per distinct (source label, output
 * label, relation) triple, using `code` and the message builder supplied by the
 * caller. An empty array means sources and outputs are disjoint and the
 * scan/plan/materialize may proceed.
 */
function detectOverlaps({
  code,
  sources,
  outputs,
  buildMessage,
}: {
  code: DiagnosticCode
  sources: LabeledCandidate[]
  outputs: LabeledCandidate[]
  buildMessage: (args: {
    sourceLabel: string
    outputLabel: string
    relation: OverlapRelation
  }) => { summary: string; detail: string }
}): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  const seen = new Set<string>()

  for (const source of sources) {
    for (const output of outputs) {
      const relation = pairRelation(source.dir, output.dir)

      if (!relation) continue

      const dedupeKey = `${overlapKey(source.label)}\0${overlapKey(
        output.label,
      )}\0${relation}`

      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)

      const { summary, detail } = buildMessage({
        sourceLabel: source.label,
        outputLabel: output.label,
        relation,
      })

      diagnostics.push(
        diagError(code, summary, { source: source.label, detail }),
      )
    }
  }

  return diagnostics
}

export {
  candidateDir,
  contains,
  detectOverlaps,
  overlapKey,
  pairRelation,
  relationBetween,
}
export type { CandidateDir, LabeledCandidate, OverlapRelation }
