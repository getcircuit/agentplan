// The scan-graph: which directories each harness reads its subagents from, and
// how it resolves a same-name collision across them. This is the data that
// proves the "exactly one effective definition per enabled harness" invariant
// AND drives the reader-aware capability-safety rule (fix #2).
//
// Two distinct concerns share one graph:
//
// 1. Single-definition: several harnesses cross-read sibling harness dirs.
//    e.g. a harness that reads sibling dirs along with its own native dir. If
//    we write the same agent into two different dirs that such a harness scans,
//    it could see it twice. The resolution rule that saves us is OWN-DIR
//    PRECEDENCE: a cross-reading harness may document that its own native dir
//    wins a name conflict. So writing each enabled harness's own native dir
//    guarantees that harness's correctly-rendered file is the single effective
//    definition, provided own-dir precedence is in effect. The `ownDirWins`
//    field on each registry surface records this fact; a harness without
//    documented precedence must set it to `false`.
//
// 2. Reader-aware capability safety: writing a file into dir D exposes it to
//    EVERY enabled harness that reads D, not just D's owner. If a harness reads
//    a sibling dir, a restriction-bearing agent written to that sibling dir is
//    ALSO read by the cross-reading harness, which may not be able to express
//    the restriction, so it would run a more-capable agent than declared. The
//    own-dir-precedence dedupe does NOT save us here: the cross-reader's own
//    file is skipped precisely because the cross-reader cannot express the
//    restriction, so nothing in its own dir shadows the sibling copy, and it
//    falls through to reading the sibling's copy. The fix is to refuse to write
//    the restricting agent into ANY dir a capability-incapable enabled harness
//    reads, and to error loudly instead.

import { customAgentsSurfaces } from '../agents/index.ts'
import type {
  HarnessSurfaceRow,
  CustomAgentsSurface,
} from '../agents/contract.ts'
import { traitsCanExpressField } from './trait-bindings.ts'
import type { CustomAgentField } from './trait-bindings.ts'

/**
 * One harness's read set: the surface it owns, every directory it scans for
 * subagents (its own dir plus any sibling dirs it cross-reads), and whether its
 * own dir wins a same-name conflict. `ownDirWins` is true for every harness we
 * support: the documented precedence is always own-dir-first.
 */
type HarnessScan = {
  surfaceId: string
  /** Root-relative dirs this harness reads, in the harness's precedence order. */
  scannedDirs: string[]
  /** True when the harness's own native dir wins a same-name collision. */
  ownDirWins: boolean
}

/**
 * Sibling directories a harness AUTO-LOADS in addition to its own, keyed by
 * surfaceId. This is DERIVED from the registry: each harness declares the OTHER
 * surfaceIds it cross-reads (`crossReadsSurfaceIds`), and this map resolves
 * those ids to their registered `dir`. No harness id or dir literal lives here;
 * the cross-read fact lives on the harness adapter that does the cross-reading
 * (see the cursor surface in agents/cursor.ts), sourced from harness-research.
 *
 * Because both keys (the cross-reading surfaceId) and values (the resolved
 * sibling dirs) come from the registry, renaming a surfaceId or a dir either
 * updates this map automatically or throws from `resolveSurfaceDir`, never going
 * silently quiet (which would disable the capability-safety cross-read check).
 */
function resolveSurfaceDir(surfaceId: string): string {
  const match = customAgentsSurfaces().find(
    ({ surface }) => surface.surfaceId === surfaceId,
  )

  if (!match) {
    throw new Error(
      `scan-graph: no registered customAgents surface with surfaceId "${surfaceId}"`,
    )
  }

  return match.surface.dir
}

function buildCrossReadDirs(): Record<string, string[]> {
  const map: Record<string, string[]> = {}

  for (const { surface } of customAgentsSurfaces()) {
    if (surface.crossReadsSurfaceIds.length === 0) continue
    map[surface.surfaceId] = surface.crossReadsSurfaceIds.map(resolveSurfaceDir)
  }

  return map
}

const CROSS_READ_DIRS: Record<string, string[]> = buildCrossReadDirs()

/** The full scan set for one surface: its own dir first, then any cross-reads. */
function scanForSurface(surface: CustomAgentsSurface): HarnessScan {
  const crossReads = CROSS_READ_DIRS[surface.surfaceId] ?? []

  return {
    surfaceId: surface.surfaceId,
    scannedDirs: [surface.dir, ...crossReads],
    ownDirWins: surface.ownDirWins,
  }
}

/** The scan-graph for every registered customAgents surface. */
function scanGraph(): HarnessScan[] {
  return customAgentsSurfaces().map(({ surface }) => scanForSurface(surface))
}

/**
 * Every enabled surface that READS `dir`: its owner plus every enabled surface
 * whose scan set auto-includes it (a cross-reader). This is the set a file
 * written into `dir` becomes visible to, and the basis of the capability check.
 */
function enabledReadersOfDir(
  dir: string,
  enabledSurfaceIds: Set<string>,
): Array<HarnessSurfaceRow<CustomAgentsSurface>> {
  const readers: Array<HarnessSurfaceRow<CustomAgentsSurface>> = []

  for (const row of customAgentsSurfaces()) {
    const { surface } = row
    if (!enabledSurfaceIds.has(surface.surfaceId)) continue
    if (scanForSurface(surface).scannedDirs.includes(dir)) {
      readers.push(row)
    }
  }

  return readers
}

/**
 * A reader-aware capability conflict: writing `agentName` into `dir` (so its
 * owner can express its restriction) would still expose it to `readerSurfaceId`,
 * a cross-reading enabled harness that CANNOT express `field`, granting more
 * capability than declared. The planner turns this into a hard error.
 */
type ReaderConflict = {
  agentName: string
  dir: string
  field: CustomAgentField
  ownerSurfaceId: string
  readerSurfaceId: string
  readerHarnessId: string
}

/**
 * Checks whether the owner dir for `surface` is safe to write `agentName` into,
 * given the agent's restricting fields. Returns one conflict per (incapable
 * cross-reader, restricting field) pair. Empty means every enabled harness that
 * reads the dir can express every restriction the agent sets, so the write is
 * safe. The owner is guaranteed capable by the caller (it only reaches here for
 * fields the owner can emit); this finds the OTHER readers that cannot.
 */
function readerCapabilityConflicts({
  surface,
  agentName,
  restrictingFields,
  enabledSurfaceIds,
}: {
  surface: CustomAgentsSurface
  agentName: string
  restrictingFields: CustomAgentField[]
  enabledSurfaceIds: Set<string>
}): ReaderConflict[] {
  if (restrictingFields.length === 0) return []

  const conflicts: ReaderConflict[] = []

  for (const { harness: readerHarness, surface: reader } of enabledReadersOfDir(
    surface.dir,
    enabledSurfaceIds,
  )) {
    if (reader.surfaceId === surface.surfaceId) continue
    for (const field of restrictingFields) {
      // The reader-conflict check uses the SAME "can this harness express the
      // restriction" predicate as the render gate, so a reader that expresses
      // readonly via an alternative mechanism (e.g. opencode's permission map)
      // is not falsely flagged as incapable.
      if (!traitsCanExpressField(reader.traits, field)) {
        conflicts.push({
          agentName,
          dir: surface.dir,
          field,
          ownerSurfaceId: surface.surfaceId,
          readerSurfaceId: reader.surfaceId,
          readerHarnessId: readerHarness.id,
        })
      }
    }
  }

  return conflicts
}

/**
 * One conformance problem the planner must never produce: a harness left with
 * no own-dir definition for an agent (so it would only see a foreign-dir copy)
 * or one that loads duplicates without own-dir precedence to dedupe them.
 */
type ConformanceProblem = {
  surfaceId: string
  agentName: string
  reason: string
}

/**
 * Asserts single-definition-per-harness against the scan-graph and what was
 * ACTUALLY written. For every enabled harness and every agent it sees through a
 * cross-read of a foreign dir, the harness must resolve a definition with the
 * CORRECT identity/fields, which holds only when it owns that agent in its OWN
 * dir: own-dir precedence then dedupes the foreign duplicate against the
 * harness's own correctly-rendered file.
 *
 * Two failures are returned:
 *
 *   (a) FOREIGN-ONLY: the harness has no own-dir copy, so the only definition it
 *       sees is the cross-read foreign one, rendered with the FOREIGN harness's
 *       trait bindings (wrong identity/fields for this reader). `ownDirWins` does NOT
 *       save this: precedence resolves a same-name COLLISION, but there is no
 *       own-dir file to take precedence, so the foreign copy wins by default.
 *
 *   (b) DUPLICATED-WITHOUT-PRECEDENCE: the harness owns the agent AND cross-reads
 *       a foreign copy, but lacks own-dir precedence to dedupe the collision, so
 *       it would load the same agent twice.
 *
 * `writesByDir` maps a scanned dir to the set of agent names actually given a
 * generated file there. The generator calls this with the real `scanGraph()`;
 * `graph` is injectable so a test can construct a precedence-less harness and
 * prove the check FAILS (it is a genuine assertion, not a tautology).
 */
function checkSingleDefinition(
  enabledSurfaceIds: Set<string>,
  writesByDir: Map<string, Set<string>>,
  graph: HarnessScan[] = scanGraph(),
): ConformanceProblem[] {
  const problems: ConformanceProblem[] = []

  for (const scan of graph) {
    if (!enabledSurfaceIds.has(scan.surfaceId)) continue
    const ownDir = scan.scannedDirs[0]
    const ownAgents = writesByDir.get(ownDir) ?? new Set<string>()

    for (const dir of scan.scannedDirs.slice(1)) {
      const foreignAgents = writesByDir.get(dir) ?? new Set<string>()

      for (const agentName of foreignAgents) {
        const hasOwnCopy = ownAgents.has(agentName)

        if (!hasOwnCopy) {
          problems.push({
            surfaceId: scan.surfaceId,
            agentName,
            reason: `resolves ${agentName} from a foreign-only cross-read of ${dir} with no own-dir copy, so it would load a definition rendered for another harness`,
          })
          continue
        }

        if (!scan.ownDirWins) {
          problems.push({
            surfaceId: scan.surfaceId,
            agentName,
            reason: `owns ${agentName} but also cross-reads a duplicate in ${dir} with no own-dir precedence to dedupe the collision`,
          })
        }
      }
    }
  }

  return problems
}

export {
  CROSS_READ_DIRS,
  checkSingleDefinition,
  enabledReadersOfDir,
  readerCapabilityConflicts,
  scanForSurface,
  scanGraph,
}
export type { ConformanceProblem, HarnessScan, ReaderConflict }
