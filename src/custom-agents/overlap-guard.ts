// Safety guard: a configured custom-agent SOURCE directory must never overlap a
// harness OUTPUT directory. Sources are read-only; outputs are owned and may be
// rewritten or removed. If the two overlap (same dir, or one nested under the
// other), agentplan would read AND write the same folder and could clobber or
// remove the user's source files. This module makes that configuration a hard
// error before any scan or plan runs, so a deleted source can never be mistaken
// for a stale owned output and removed.

import fs from 'node:fs'
import path from 'node:path'

import { customAgentsSurfaces } from '../agents/index.ts'
import { error as diagError } from '../diagnostics.ts'
import type { Diagnostic } from '../diagnostics.ts'
import { expandHome } from '../paths.ts'
import { resolveSourcePath } from '../skills/skill-helpers.ts'
import type { CustomAgentSources } from './sources.ts'

/** How a source and an output directory overlap, for the diagnostic detail. */
type OverlapRelation =
  | 'source and output are the same directory'
  | 'source contains the output directory'
  | 'output contains the source directory'

/**
 * Both representations of one candidate directory: the lexical absolute path
 * (resolved without touching the filesystem, so a not-yet-created dir still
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
 * collapses to its real location even when the leaf dir does not exist yet.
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

/**
 * Resolves every configured source pattern into candidate directories. A plain
 * (non-glob) pattern resolves to its lexical absolute path even when the dir
 * does not exist yet, so a misconfiguration is caught before the dir is created.
 * A glob pattern resolves to the concrete existing matches the scanner would
 * use, so each real repo dir is validated individually.
 */
function sourceCandidates(
  rootDir: string,
  sources: CustomAgentSources | undefined,
): Array<{ pattern: string; dir: CandidateDir }> {
  const patterns = sources ?? []
  const candidates: Array<{ pattern: string; dir: CandidateDir }> = []

  for (const pattern of patterns) {
    const expanded = expandHome(pattern)

    if (expanded.includes('*')) {
      for (const dir of resolveSourcePath({ rootDir }, pattern)) {
        candidates.push({ pattern, dir: candidateDir(dir) })
      }

      continue
    }

    candidates.push({
      pattern,
      dir: candidateDir(path.resolve(rootDir, expanded)),
    })
  }

  return candidates
}

/**
 * Every registered custom-agent OUTPUT directory, resolved against rootDir.
 * Built from EVERY surface in the registry, regardless of whether its harness is
 * detected or enabled: an overlap is unsafe even for a harness the user has not
 * turned on, because enabling it later would start clobbering the source.
 */
function outputCandidates(rootDir: string): CandidateDir[] {
  return customAgentsSurfaces().map(({ surface }) =>
    candidateDir(path.resolve(rootDir, surface.dir)),
  )
}

/**
 * Flags every overlap between a configured custom-agent source dir and a managed
 * harness output dir. Returns an error diagnostic per distinct (source pattern,
 * output dir, relation) triple. An empty array means the configuration is safe:
 * sources and outputs are disjoint, so the scan/plan can proceed.
 */
function detectSourceOutputOverlaps({
  rootDir,
  sources,
}: {
  rootDir: string
  sources: CustomAgentSources | undefined
}): Diagnostic[] {
  const sources_ = sourceCandidates(rootDir, sources)
  const outputs = outputCandidates(rootDir)
  const diagnostics: Diagnostic[] = []
  const seen = new Set<string>()

  for (const source of sources_) {
    for (const output of outputs) {
      const relation = pairRelation(source.dir, output)

      if (!relation) continue
      const sourceLabel = source.dir.lexical
      const outputLabel = output.lexical
      const dedupeKey = `${overlapKey(sourceLabel)}\0${overlapKey(
        outputLabel,
      )}\0${relation}`

      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      diagnostics.push(
        diagError(
          'custom-agent-source-output-overlap',
          `Custom agent source ${sourceLabel} overlaps managed output directory ${outputLabel}`,
          {
            source: sourceLabel,
            detail:
              `SOURCE and MATERIALIZED directories must be disjoint (${relation}). ` +
              'Point sources.customAgents at a directory outside every harness ' +
              'agents output dir (the default is .agents/agents).',
          },
        ),
      )
    }
  }

  return diagnostics
}

export { detectSourceOutputOverlaps }
export type { OverlapRelation }
