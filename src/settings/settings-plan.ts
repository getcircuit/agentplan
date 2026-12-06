// The settings planner: the analogue of
// `buildOwnedEntryMcpPlan`. It turns the fold-resolved effective `(to, key)`
// bindings (`resolveSettings`) plus the prior lock into ONE grouped
// `OwnedEntryOperation` per target file, whose managed entries are the owned
// top-level keys. The operation rides the shipped owned-entry apply path
// unchanged; only the container differs — a settings surface owns the document
// ROOT (`containerPath: []`), not one block key.
//
// Two rules the fold left to the planner:
//
//   - Gate: a binding whose target's owning harness is disabled in `harnesses`
//     emits a REMOVAL for each previously-owned key (and upserts none), so a
//     disabled harness's owned keys are spliced out and its claim dropped — the
//     same disable lifecycle MCP and harness files honor. The executor proof-checks
//     each removal, so a user-edited or drifted owned key declines removal and is
//     preserved, and the file's other keys are never touched. This MATCHES the MCP
//     planner's disabled path: the disable lifecycle is uniform across every
//     surface (all surfaces remove what they own on disable).
//   - Canonical collision: `resolveSettings` keys ownership on the EXACT declared
//     `to`, so two spellings of one file (`opencode.json` and `./opencode.json`)
//     survive the fold as separate bindings even though they name one physical
//     file. That is an ambiguous ownership identity the planner rejects as a hard
//     error (`settings-target-collision`), mirroring `harness-file-expanded-collision`.
//
// The prior per-key hashes come from the unified lock's `settings-entries:<id>`
// records — a DISTINCT id namespace from the MCP surface's `mcp-entries:<id>`, so
// on a co-hosted file (`.codex/config.toml`, `opencode.json`,
// `.gemini/settings.json`) the two surfaces read and write disjoint records for
// one path and never collide.

import fs from 'node:fs'
import path from 'node:path'

import type { HarnessId } from '../agents/contract.ts'
import type {
  OwnedArrayArtifact,
  OwnedArrayEntryPaths,
  OwnedArtifact,
  OwnedEntryArtifact,
  OwnedEntryHashes,
} from '../artifacts/ledger.ts'
import { serializeOwnedEntryRecord } from '../artifacts/ledger.ts'
import {
  parentRealpathWithinRoot,
  staysWithinRoot,
} from '../artifacts/materialize.ts'
import type {
  OwnedEntryDesire,
  OwnedEntryFormatStrategy,
  OwnedEntryOperation,
} from '../artifacts/owned-entry.ts'
import type { Diagnostic } from '../diagnostics.ts'
import { error as diagError } from '../diagnostics.ts'
import { isPlainObject } from '../validation.ts'
import {
  containsDate,
  priorTopLevelKeys,
  settingsArrayMergeDatetimeDiagnostic,
} from './settings-merge.ts'
import type { SettingsMergeOperation } from './settings-merge.ts'
import type { ResolvedSetting } from './settings-resolve.ts'
import {
  createSettingsStrategy,
  settingsArrayLedgerId,
  settingsOwnedEntriesLedgerId,
  SETTINGS_ARRAY_LEDGER_PREFIX,
  SETTINGS_OWNED_ENTRIES_LEDGER_PREFIX,
} from './settings-owned-entry.ts'
import {
  attributeSettingsTarget,
  SETTINGS_TARGET_BY_ID,
} from './settings-targets.ts'
import type { SettingsTarget } from './settings-targets.ts'

/**
 * True when a value CONTAINS an array anywhere: it is an array, or an object with
 * an array at any depth. Such a key is co-authored WITHIN its value, so it routes
 * to the array-element merge instead of the whole-value owned-entry
 * path. An array-FREE value (a scalar or an object with no array inside) stays on
 * the whole-value path unchanged.
 */
function containsArray(value: unknown): boolean {
  if (Array.isArray(value)) return true
  // isPlainObject, not a bare `typeof === 'object'`: a `Date`/`TomlDate` is an
  // atomic scalar, never descended into. It has no array inside, so it stays on
  // the whole-value path with every other scalar.
  if (isPlainObject(value)) {
    return Object.values(value).some(containsArray)
  }
  return false
}

/**
 * The settings surface's contribution to a generate run: one grouped owned-entry
 * operation per target file that has work (upserts and/or removals) and every
 * diagnostic the planner raised. A disabled target rides the same operations
 * channel as every other surface — its owned keys become removals — so nothing is
 * threaded past it. `diagnostics` is fatal on an error member — the caller aborts
 * before apply, exactly as the harnessFiles surface does.
 */
type SettingsPlan = {
  operations: OwnedEntryOperation[]
  /**
   * The array-containing owned keys, routed to the element-level array merge.
   * One grouped op per target file with array work or a prior
   * `settings-array:<id>` claim to strip. Empty when no owned key contains an
   * array anywhere and nothing was previously owned at element grain.
   */
  mergeOperations: SettingsMergeOperation[]
  /**
   * The prior whole-value `settings-entries:<id>` hashes to RE-PROVE for keys the
   * planner datetime-PRE-DECLINED. A pre-declined datetime key is
   * neither upserted nor removed — its value is left byte-for-byte on disk — so the
   * outcome-driven record builder (`buildOwnedEntryLedgerRecord`) never re-claims
   * it, and the rebuilt lock would ORPHAN a key agentplan still owns. Each retention
   * carries CANDIDATE prior hashes; the RETAIN decision is made at APPLY time by
   * `retainDatetimeDeclinedEntryHashes`, which parses the live target and keeps a
   * candidate ONLY when the current on-disk value still hashes to it. The planner has
   * no live document, so it can only propose candidates — it must never blindly
   * restore a hash the user may have since edited away. One entry per surface that
   * pre-declined at least one previously-owned key; empty in the common case.
   */
  datetimeRetentions: SettingsEntriesRetention[]
  diagnostics: Diagnostic[]
}

/**
 * The datetime-pre-declined keys' CANDIDATE prior whole-value hashes for one settings
 * surface: the surface's `settings-entries:<id>` ledger id, its
 * target path, the `strategy` that parses/hashes that format, and the `key -> prior
 * hash` candidates. The apply-time re-prove reads the live file with `strategy` and
 * retains a candidate only when the current value still hashes to it.
 */
type SettingsEntriesRetention = {
  ledgerId: string
  path: string
  strategy: OwnedEntryFormatStrategy
  candidateHashes: OwnedEntryHashes
}

/**
 * RE-PROVES a surface's datetime-declined candidate hashes against the LIVE target at
 * apply time. Reads the file at `rootDir/path`, parses it with the
 * surface strategy, and retains a candidate `key -> prior hash` ONLY when the current
 * on-disk value at that key still hashes to the prior hash. It applies the SAME
 * containment guards the file executor runs before any read (`staysWithinRoot` +
 * `parentRealpathWithinRoot`), so a target reachable only through a symlinked ancestor
 * that redirects outside the root retains NOTHING — the executor would refuse to touch
 * it, so its live value cannot prove agentplan's ownership. A missing, unreadable, or
 * unparseable file — or a squatter (symlink/dir) at the path — likewise retains
 * NOTHING, so a broken target never grants stale ownership. This is the fix for the datetime
 * whole-value data-loss: the planner cannot see the live value, so a key whose value
 * the user edited after the datetime decline (e.g. `deadline` changed from `"pending"`
 * to `"mine"`) is dropped here rather than blindly re-claimed, and a later user-written
 * value equal to the stale prior hash is never mistaken for ours and deleted.
 */
function reproveDatetimeDeclinedHashes(
  retention: SettingsEntriesRetention,
  rootDir: string,
): OwnedEntryHashes {
  const absolutePath = path.join(rootDir, retention.path)

  // Containment, EXACTLY as the file executor applies before any read or edit
  // (`executeFileSteps` in owned-entry.ts, using the same two helpers): a path that
  // escapes the root, or one reachable only through a symlinked ANCESTOR that
  // redirects OUTSIDE the root (e.g. `.codex -> ~/.codex`), is UNTOUCHABLE. The
  // final-component lstat below does NOT catch a symlinked ancestor — lstat on
  // `.codex/config.toml` follows `.codex` and stats the outside file — so without
  // these guards the re-prove would read an out-of-root file and RETAIN a hash for a
  // path the executor classifies untouchable. That stale authority later lets a
  // teardown delete the user's scalar. Retain NOTHING for such a
  // target.
  if (
    !staysWithinRoot(rootDir, retention.path) ||
    !parentRealpathWithinRoot(rootDir, absolutePath)
  ) {
    return {}
  }

  // lstat, never following a symlink or reading a directory: a squatter at the
  // path is the user's and cannot prove agentplan's ownership. Only a regular file
  // is inspectable, matching the owned-entry executor's discipline.
  let stats: fs.Stats
  try {
    stats = fs.lstatSync(absolutePath)
  } catch {
    return {}
  }
  if (!stats.isFile()) return {}

  // A read or parse failure grants NO proof (retain nothing) rather than throwing:
  // an unreadable or unparseable target must never resurrect stale ownership.
  let doc: unknown
  try {
    doc = retention.strategy.parse(fs.readFileSync(absolutePath, 'utf8'))
  } catch {
    return {}
  }
  if (doc === undefined) return {}

  const retained: OwnedEntryHashes = {}
  for (const [key, priorHash] of Object.entries(retention.candidateHashes)) {
    // Extracting and hashing the live value must never throw the whole re-prove: a
    // value the user edited to an unrepresentable shape (e.g. a TOML datetime, which
    // the serializer refuses) simply fails to prove out and is skipped, not fatal.
    try {
      const current = retention.strategy.extractEntryValue(doc, key)
      if (current === undefined) continue
      if (retention.strategy.hashCanonicalValue(current) === priorHash) {
        retained[key] = priorHash
      }
    } catch {
      continue
    }
  }
  return retained
}

/**
 * Carries the datetime-pre-declined keys' prior whole-value hashes forward into the
 * settings records of `ledger`, IN PLACE, after RE-PROVING each
 * candidate against the live target (`reproveDatetimeDeclinedHashes`). For each
 * retention it re-proves against disk, then — for the candidates that still hash out —
 * finds the surface's already-built `settings-entries:<id>` record and re-serializes
 * it with those hashes merged in (a key the outcome builder claimed keeps its fresh
 * hash; a re-proven datetime-declined key regains its prior hash), or appends a record
 * carrying only the re-proven hashes when the surface built none (its only owned keys
 * were datetime-declined). Matches by ledger id AND path, and retention ids always
 * carry the `settings-entries:` prefix, so MCP (`mcp-entries:`) and custom-agent
 * records are never matched and stay byte-identical — the fix is settings-local and
 * never touches the shared owned-entry ledger path.
 */
function retainDatetimeDeclinedEntryHashes(
  ledger: OwnedArtifact[],
  retentions: SettingsEntriesRetention[],
  rootDir: string,
): void {
  for (const retention of retentions) {
    const reproven = reproveDatetimeDeclinedHashes(retention, rootDir)
    if (Object.keys(reproven).length === 0) continue

    const index = ledger.findIndex(
      (record): record is OwnedEntryArtifact =>
        record.kind === 'owned-entries' &&
        record.id === retention.ledgerId &&
        record.path === retention.path,
    )

    const existing = index >= 0 ? ledger[index] : undefined
    const priorEntries =
      existing && existing.kind === 'owned-entries' ? existing.entries : {}

    const merged = serializeOwnedEntryRecord({
      id: retention.ledgerId,
      path: retention.path,
      entries: { ...priorEntries, ...reproven },
    })

    if (index >= 0) ledger[index] = merged
    else ledger.push(merged)
  }
}

/**
 * One target file's accumulated ownership as the planner groups the effective
 * bindings: the owned `key -> value` pairs and the DISTINCT declared `to`
 * spellings that produced them (>1 spelling for one canonical file is the
 * collision the planner rejects).
 */
type SurfaceGroup = {
  surface: SettingsTarget
  keyValues: Map<string, unknown>
  declaredTos: Set<string>
}

/**
 * The prior `settings-entries:<surfaceId>` record for each settings surface,
 * read from the unified lock's owned artifacts. Keyed by surface id; a surface
 * with no prior record is absent. Matched by BOTH the ledger id and the record's
 * path against the registered surface, so a record whose path was tampered to
 * point elsewhere does not resolve here — the same guard the MCP previous-hash
 * reader applies. Only the record's `entries` hash map is read downstream (for
 * removal derivation and the touch-time proofs), for enabled and disabled targets
 * alike.
 */
function priorRecordsBySurface(
  previousArtifacts: OwnedArtifact[],
): Map<string, OwnedEntryArtifact> {
  const bySurface = new Map<string, OwnedEntryArtifact>()

  for (const artifact of previousArtifacts) {
    if (artifact.kind !== 'owned-entries') continue
    const record: OwnedEntryArtifact = artifact
    if (!record.id.startsWith(SETTINGS_OWNED_ENTRIES_LEDGER_PREFIX)) continue

    const surfaceId = record.id.slice(
      SETTINGS_OWNED_ENTRIES_LEDGER_PREFIX.length,
    )
    const surface = SETTINGS_TARGET_BY_ID.get(surfaceId)
    if (!surface || surface.artifactPath !== record.path) continue

    // A malformed lock could carry two records for one surface; the first is a
    // fine representative (both claim the same path), matching every other lock
    // reader's first-wins dedupe.
    if (!bySurface.has(surfaceId)) bySurface.set(surfaceId, record)
  }

  return bySurface
}

/**
 * The prior `settings-array:<surfaceId>` record for each settings surface, read
 * from the unified lock's owned artifacts. Same id-and-path guard as
 * {@link priorRecordsBySurface}: a record whose path was tampered to point
 * elsewhere does not resolve. Only the record's `paths` element-hash map is read
 * downstream — for the merge's per-element touch proof and for stripping a
 * no-longer-desired key's owned elements.
 */
function priorArrayRecordsBySurface(
  previousArtifacts: OwnedArtifact[],
): Map<string, OwnedArrayArtifact> {
  const bySurface = new Map<string, OwnedArrayArtifact>()

  for (const artifact of previousArtifacts) {
    if (artifact.kind !== 'owned-array-entries') continue
    if (!artifact.id.startsWith(SETTINGS_ARRAY_LEDGER_PREFIX)) continue

    const surfaceId = artifact.id.slice(SETTINGS_ARRAY_LEDGER_PREFIX.length)
    const surface = SETTINGS_TARGET_BY_ID.get(surfaceId)
    if (!surface || surface.artifactPath !== artifact.path) continue

    if (!bySurface.has(surfaceId)) bySurface.set(surfaceId, artifact)
  }

  return bySurface
}

/**
 * Groups the effective `(to, key)` bindings by their target surface, recording
 * each owned key's value and the distinct declared `to` spellings that reached
 * it. A binding whose `to` does not attribute to a known settings file is skipped
 * — `resolveSettings` already rejected it (a rejected `to` never enters
 * `effective`), so this is a defensive re-narrow, not a second error site.
 */
function groupBySurface(
  effective: ResolvedSetting[],
): Map<string, SurfaceGroup> {
  const groups = new Map<string, SurfaceGroup>()

  for (const binding of effective) {
    const attribution = attributeSettingsTarget(binding.to)
    if ('rejected' in attribution) continue

    const surface = SETTINGS_TARGET_BY_ID.get(attribution.surfaceId)
    if (!surface) continue

    let group = groups.get(surface.surfaceId)
    if (group === undefined) {
      group = {
        surface,
        keyValues: new Map<string, unknown>(),
        declaredTos: new Set<string>(),
      }
      groups.set(surface.surfaceId, group)
    }

    group.keyValues.set(binding.key, binding.value)
    group.declaredTos.add(binding.to)
  }

  return groups
}

/**
 * The declared-spelling collision diagnostic for one target file: two distinct
 * `to` spellings that canonicalize to the same settings file. Mirrors
 * `harness-file-expanded-collision` — an ambiguous ownership the user must resolve
 * by settling on one spelling.
 */
function targetCollisionDiagnostic(
  surface: SettingsTarget,
  declaredTos: Set<string>,
): Diagnostic {
  const spellings = [...declaredTos].map((to) => `"${to}"`).join(', ')
  return diagError(
    'settings-target-collision',
    `settings entries use two spellings of one target file (${spellings})`,
    {
      source: surface.artifactPath,
      detail:
        `Entries ${spellings} all point at ${surface.artifactPath}, so which one ` +
        'owns the file is ambiguous. Settings ownership is keyed on the declared ' +
        '"to", so two spellings of one file cannot be merged safely. Settle on a ' +
        'single spelling for this target.',
    },
  )
}

/**
 * Builds one target file's owned-entry operation, or `null` when there is nothing
 * to do (no keys desired and no prior claim). The surface upserts each owned key
 * (sorted for a deterministic, diff-clean operation) and removes every
 * previously-claimed key no longer owned — so a key removed from config while the
 * target is enabled is spliced out. A DISABLED target reaches here with an empty
 * `keyValues`, so every previously-owned key becomes a removal (the executor
 * proof-checks each, so a user-edited key is preserved) — the uniform disable
 * lifecycle.
 */
function buildSurfaceOperation(
  surface: SettingsTarget,
  keyValues: Map<string, unknown>,
  previousHashes: OwnedEntryHashes,
  datetimeDeclinedKeys: ReadonlySet<string>,
): OwnedEntryOperation | null {
  const upserts = [...keyValues.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([name, value]) => ({ name, value }))
  const upsertNames = new Set(upserts.map((entry) => entry.name))

  // A pre-declined datetime key is neither upserted nor REMOVED: turning it into a
  // removal would splice out (delete) a prior on-disk value agentplan still owns,
  // which the fail-closed decline must never do. Leave it untouched on disk. (Its
  // whole-value record hash is not re-recorded here — the shared outcome-driven
  // record builder claims only applied/unchanged entries — but the value is never
  // deleted, satisfying "do not delete a prior claim".)
  const removals = Object.keys(previousHashes)
    .filter((name) => !upsertNames.has(name) && !datetimeDeclinedKeys.has(name))
    .sort()

  if (upserts.length === 0 && removals.length === 0) return null

  const desiredEntries: OwnedEntryDesire[] = [
    ...upserts.map((entry) => ({
      name: entry.name,
      removed: false as const,
      value: entry.value,
    })),
    ...removals.map((name) => ({ name, removed: true as const })),
  ]

  return {
    ledgerId: settingsOwnedEntriesLedgerId(surface.surfaceId),
    rootRelativePath: surface.artifactPath,
    desiredEntries,
    previousHashes,
    strategy: createSettingsStrategy(surface.format),
  }
}

/**
 * Builds one target file's array-element merge operation, or `null`
 * when there is nothing to do (no array-containing key desired and no prior
 * `settings-array` claim to strip). The desired keys are sorted for a
 * deterministic op; `previousArrays` carries the prior per-element hashes for the
 * touch proof and for stripping owned elements out of a key that is no longer
 * desired (a config drop, or a disabled target, which reaches here with an empty
 * `arrayValues` and every prior element stripped).
 */
function buildMergeOperation(
  surface: SettingsTarget,
  arrayValues: Map<string, unknown>,
  previousArrays: OwnedArrayEntryPaths,
): SettingsMergeOperation | null {
  const desired = [...arrayValues.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, value]) => ({ key, value }))

  if (desired.length === 0 && Object.keys(previousArrays).length === 0) {
    return null
  }

  return {
    ledgerId: settingsArrayLedgerId(surface.surfaceId),
    surfaceId: surface.surfaceId,
    rootRelativePath: surface.artifactPath,
    strategy: createSettingsStrategy(surface.format),
    desired,
    previousArrays,
  }
}

/**
 * Plans the settings surface for one generate run. Groups the effective bindings
 * by target file, rejects a two-spelling collision, and builds one grouped
 * owned-entry operation per file that has upserts and/or removals — including a
 * file with only a prior claim and no current bindings (its owned keys are spliced
 * out). `enabledHarnesses` is the resolved harness gate (the same set every surface
 * honors).
 *
 * A target whose owning harness is DISABLED removes every key it previously owned:
 * it upserts nothing, so its prior claim becomes an all-removal operation and the
 * claim is dropped — the same disable lifecycle MCP and harness files honor.
 * The executor proof-checks each removal, so a
 * user-edited owned key declines removal and is preserved, and the file's other
 * keys are never touched.
 */
function buildSettingsPlan({
  effective,
  enabledHarnesses,
  previousArtifacts,
}: {
  effective: ResolvedSetting[]
  enabledHarnesses: Set<HarnessId>
  previousArtifacts: OwnedArtifact[]
}): SettingsPlan {
  const diagnostics: Diagnostic[] = []
  const operations: OwnedEntryOperation[] = []
  const mergeOperations: SettingsMergeOperation[] = []
  const datetimeRetentions: SettingsEntriesRetention[] = []

  const groups = groupBySurface(effective)
  const priorRecords = priorRecordsBySurface(previousArtifacts)
  const priorArrayRecords = priorArrayRecordsBySurface(previousArtifacts)

  // Every surface with current bindings OR a prior claim (whole-value or
  // element-level) is visited: an enabled prior-only surface removes keys a
  // now-empty config dropped; a disabled surface removes every key it previously
  // owned. Sorted for a deterministic order.
  const surfaceIds = new Set<string>([
    ...groups.keys(),
    ...priorRecords.keys(),
    ...priorArrayRecords.keys(),
  ])

  for (const surfaceId of [...surfaceIds].sort()) {
    const group = groups.get(surfaceId)
    const surface = group?.surface ?? SETTINGS_TARGET_BY_ID.get(surfaceId)
    if (!surface) continue

    const priorRecord = priorRecords.get(surfaceId)
    const priorArrayRecord = priorArrayRecords.get(surfaceId)
    const enabled = enabledHarnesses.has(surface.targetId)

    // A two-spelling collision aborts THIS file (a fatal diagnostic; the caller
    // stops before apply). It only matters while ENABLED: a disabled target
    // upserts nothing, so there is no ambiguous ownership identity to resolve — it
    // only removes its prior keys, whichever spelling declared them.
    if (enabled && group && group.declaredTos.size > 1) {
      diagnostics.push(targetCollisionDiagnostic(surface, group.declaredTos))
      continue
    }

    // Enabled: own the declared keys. Disabled: own nothing, so every previously-
    // owned key (whole-value AND element-level) is spliced out — the uniform
    // disable lifecycle. Both executors proof-check at apply, so a user edit is
    // preserved either way.
    const keyValues = enabled
      ? (group?.keyValues ?? new Map<string, unknown>())
      : new Map<string, unknown>()

    // Split the owned keys: a value that contains an array anywhere routes to
    // the element-level array merge, and so does a key the prior array record
    // still names. Every other key rides the whole-value owned-entry path.
    // A key owned element by element keeps that ownership after its value drops
    // its arrays: the merge strips agentplan's old leaves, writes the new ones,
    // and leaves the user's elements in place. Handing it to the whole-value
    // path instead would find a value it never wrote and decline it forever.
    // A key moving from whole-value to array-containing falls out of the
    // whole-value upserts, so that path removes it and the merge adopts it.
    const elementOwnedKeys = new Set(
      priorTopLevelKeys(priorArrayRecord?.paths ?? {}),
    )
    const arrayFree = new Map<string, unknown>()
    const arrayContaining = new Map<string, unknown>()
    const datetimeDeclinedKeys = new Set<string>()
    for (const [key, value] of keyValues) {
      if (containsArray(value) || elementOwnedKeys.has(key)) {
        arrayContaining.set(key, value)
      } else if (containsDate(value)) {
        // Fail-closed: an array-FREE key whose value contains a TOML
        // datetime cannot be re-serialized without losing precision/offset. Left
        // in the grouped whole-value operation, the serializer throw declines the
        // WHOLE group and poisons unrelated array-free siblings (e.g. `model`
        // beside `expires`). Pre-decline it HERE — exclude it from the group and
        // surface the per-key datetime warning — so the siblings form a clean
        // group that lands normally. This is the SAME decline-with-diagnostic a
        // datetime gets on the array-containing merge path, consistently.
        datetimeDeclinedKeys.add(key)
        diagnostics.push(
          settingsArrayMergeDatetimeDiagnostic(surface.artifactPath, key),
        )
      } else {
        arrayFree.set(key, value)
      }
    }

    const operation = buildSurfaceOperation(
      surface,
      arrayFree,
      priorRecord?.entries ?? {},
      datetimeDeclinedKeys,
    )
    if (operation) operations.push(operation)

    // Propose the prior claim as a CANDIDATE for any datetime-pre-declined key
    // agentplan PREVIOUSLY owned. The key is neither upserted nor
    // removed, so its value stays byte-for-byte on disk and the outcome-driven record
    // builder never re-claims it; without a retention the rebuilt lock would orphan a
    // key agentplan still owns. But the planner has no live document, so it CANNOT
    // decide whether the prior hash still holds — it only proposes candidates, and the
    // apply-time re-prove (`retainDatetimeDeclinedEntryHashes`) keeps a candidate only
    // when the current on-disk value still hashes to it. A brand-new datetime key (no
    // prior hash) has nothing to propose and is skipped, so a first-run datetime is
    // never falsely claimed.
    const candidateDatetimeHashes: OwnedEntryHashes = {}
    for (const key of datetimeDeclinedKeys) {
      const priorHash = priorRecord?.entries[key]
      if (priorHash !== undefined) candidateDatetimeHashes[key] = priorHash
    }
    if (Object.keys(candidateDatetimeHashes).length > 0) {
      datetimeRetentions.push({
        ledgerId: settingsOwnedEntriesLedgerId(surface.surfaceId),
        path: surface.artifactPath,
        strategy: createSettingsStrategy(surface.format),
        candidateHashes: candidateDatetimeHashes,
      })
    }

    const mergeOperation = buildMergeOperation(
      surface,
      arrayContaining,
      priorArrayRecord?.paths ?? {},
    )
    if (mergeOperation) mergeOperations.push(mergeOperation)
  }

  return { operations, mergeOperations, datetimeRetentions, diagnostics }
}

export { buildSettingsPlan, retainDatetimeDeclinedEntryHashes }
export type { SettingsEntriesRetention, SettingsPlan }
