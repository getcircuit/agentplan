/**
 * The takeover of an agentplan 1.x lock by the first 2.0 `generate`.
 *
 * A 1.x lock (`schemaVersion` 1) records the same kinds of output 2.0 writes,
 * under slightly different ids. This module translates each record to its 2.0
 * form and then replaces its proof with what is on disk now, so generate
 * overwrites every recorded file, link and entry with 2.0 output even when the
 * user edited it after 1.x wrote it. Only generate calls this; every other
 * command keeps treating a 1.x lock as granting no ownership.
 */

import fs from 'node:fs'
import path from 'node:path'

import { hashCanonicalValue } from '../artifacts/canonical-value.ts'
import { parseOwnedArtifacts } from '../artifacts/ledger.ts'
import type { Diagnostic } from '../diagnostics.ts'
import type {
  OwnedArrayArtifact,
  OwnedArtifact,
  OwnedEntryArtifact,
} from '../artifacts/ledger.ts'
import { markerOwnedPackageHash } from '../managed-packages.ts'
import { resolveOwnedEntryStrategy } from '../owned-entry-resolver.ts'
import { resolveSettingsArrayCleanOperation } from '../settings/settings-resolver.ts'
import { hashText, isPlainObject, isRecord } from '../validation.ts'
import { renamedHarnessIds, UPGRADE_GUIDE_POINTER } from './index.ts'

/**
 * The 1.x id prefixes whose next segment is a harness surface id. 2.0 uses the
 * same prefixes, so only the surface id inside them can change.
 */
const surfaceScopedPrefixes = [
  'instructions:',
  'skills-bridge:',
  'custom-agent:',
  'mcp-entries:',
  'settings-entries:',
  'settings-array:',
]

/** What the first generate does with a 1.x lock, without the edited-file list. */
const TAKEOVER_SUMMARY =
  `${UPGRADE_GUIDE_POINTER}. ` +
  'generate takes over every file, link, skill package, MCP entry and settings key the agentplan 1.x lock records and overwrites each with 2.0 output. A recorded file 2.0 no longer generates is deleted. Edited skill packages are the exception: they stay as they are until agentplan skills repair restores them.'

/** True when `document` is an agentplan 1.x lock this module can take over. */
function isLock1x(document: unknown): document is Record<string, unknown> {
  return (
    isRecord(document) &&
    document.schemaVersion === 1 &&
    Array.isArray(document.artifacts)
  )
}

/** The 2.0 spelling of a 1.x surface id: a renamed harness id, or itself. */
function surfaceId2x(surfaceId: string): string {
  return Object.hasOwn(renamedHarnessIds, surfaceId)
    ? renamedHarnessIds[surfaceId]
    : surfaceId
}

/**
 * The 2.0 id and kind of a 1.x record, or null for a record with no 2.0
 * equivalent: a whole-file `mcp:` record, which 1.x itself only migrated away
 * from, or an id this module does not recognize.
 */
function translateIdentity(
  id: string,
  kind: unknown,
): { id: string; kind: unknown } | null {
  if (id.startsWith('native-file:') && kind === 'native-file') {
    return {
      id: `harness-file:${id.slice('native-file:'.length)}`,
      kind: 'harness-file',
    }
  }

  if (id.startsWith('skill:')) return { id, kind }

  const prefix = surfaceScopedPrefixes.find((candidate) =>
    id.startsWith(candidate),
  )

  if (prefix === undefined) return null

  const [surfaceId, ...rest] = id.slice(prefix.length).split(':')

  return {
    id: [`${prefix}${surfaceId2x(surfaceId)}`, ...rest].join(':'),
    kind,
  }
}

/** The file at `absolutePath` when it is a regular file, read as text, or null. */
function readRegularFile(absolutePath: string): string | null {
  try {
    if (!fs.lstatSync(absolutePath).isFile()) return null

    return fs.readFileSync(absolutePath, 'utf8')
  } catch {
    return null
  }
}

/**
 * The record with its owned entries re-proved against the file on disk. An
 * entry missing from the file keeps its 1.x hash, which proves nothing the
 * planners would act on. So does an entry found only at a location 1.x never
 * wrote, such as OpenCode's `mcp.servers.<name>`: the user wrote it.
 */
function reproveOwnedEntries(
  record: OwnedEntryArtifact,
  rootDir: string,
): OwnedEntryArtifact {
  const strategy = resolveOwnedEntryStrategy(record)
  const text = readRegularFile(path.join(rootDir, record.path))
  const doc = strategy && text !== null ? strategy.parse(text) : undefined

  if (!strategy || doc === undefined) return record

  const entries = { ...record.entries }

  for (const name of Object.keys(entries)) {
    if (strategy.entryPlacement?.(doc, name) === 'current') continue

    const value = strategy.extractEntryValue(doc, name)

    if (value !== undefined) entries[name] = strategy.hashCanonicalValue(value)
  }

  return { ...record, entries }
}

/**
 * The record with each whole-value scalar path re-proved against the file on
 * disk. Array paths keep their 1.x element hashes: an element the user edited
 * cannot be told apart from one the user added, so it stays theirs.
 */
function reproveOwnedArrayEntries(
  record: OwnedArrayArtifact,
  rootDir: string,
): OwnedArrayArtifact {
  const strategy = resolveSettingsArrayCleanOperation(record)?.strategy
  const text = readRegularFile(path.join(rootDir, record.path))
  const doc = strategy && text !== null ? strategy.parse(text) : undefined

  if (!strategy || doc === undefined) return record

  const paths = { ...record.paths }

  for (const [pathKey, proof] of Object.entries(paths)) {
    if (proof.kind !== 'scalar') continue

    // The ledger schema accepted only keys that are a JSON array of strings.
    const [topKey, ...nested] = JSON.parse(pathKey) as string[]
    let value: unknown = strategy.extractEntryValue(doc, topKey)

    for (const key of nested) {
      value =
        isPlainObject(value) && Object.hasOwn(value, key)
          ? value[key]
          : undefined
    }

    const isScalar =
      value !== undefined && !Array.isArray(value) && !isPlainObject(value)

    if (isScalar)
      paths[pathKey] = { kind: 'scalar', hashes: [hashCanonicalValue(value)] }
  }

  return { ...record, paths }
}

/**
 * True when a folder between `rootDir` and `relativePath` is a symlink, or
 * cannot be read. A file reached through a symlinked folder is not the file
 * 1.x wrote at that path, so its bytes prove nothing.
 */
function hasSymlinkedAncestor(rootDir: string, relativePath: string): boolean {
  let current = rootDir

  for (const part of relativePath.split('/').slice(0, -1)) {
    current = path.join(current, part)

    try {
      const stats = fs.lstatSync(current, { throwIfNoEntry: false })

      if (stats?.isSymbolicLink()) return true
    } catch {
      return true
    }
  }

  return false
}

/**
 * The record with its proof replaced by what is on disk now, so the planners
 * and the executor accept an overwrite of whatever the user changed. When the
 * path holds nothing, or something other than the record's kind, the 1.x
 * proof is kept and the planners treat it as they would a current lock's.
 * The same holds for a path reached through a symlinked folder.
 */
function reprove(record: OwnedArtifact, rootDir: string): OwnedArtifact {
  if (hasSymlinkedAncestor(rootDir, record.path)) return record

  const absolutePath = path.join(rootDir, record.path)

  if (record.kind === 'file') {
    const content = readRegularFile(absolutePath)

    return content === null
      ? record
      : { ...record, contentHash: hashText(content) }
  }

  if (record.kind === 'harness-file') {
    const content = readRegularFile(absolutePath)

    if (content === null) return record

    return {
      ...record,
      contentHash: hashText(content),
      executable: (fs.statSync(absolutePath).mode & 0o111) !== 0,
    }
  }

  if (record.kind === 'symlink') {
    try {
      return { ...record, linkTarget: fs.readlinkSync(absolutePath) }
    } catch {
      return record
    }
  }

  if (record.kind === 'package') {
    // A copied package proves itself through its marker, which this cannot
    // rewrite; an intact package's marker hash is the proof the planner reads.
    const packageSha256 = markerOwnedPackageHash(absolutePath)

    return packageSha256 === null ? record : { ...record, packageSha256 }
  }

  if (record.kind === 'owned-entries') {
    return reproveOwnedEntries(record, rootDir)
  }

  return reproveOwnedArrayEntries(record, rootDir)
}

/**
 * The records of a 1.x lock, translated to their 2.0 ids and kinds and
 * validated with the 2.0 ledger schema. Records with no 2.0 equivalent are
 * dropped.
 */
function translatedRecords(document: Record<string, unknown>): OwnedArtifact[] {
  const translated = (document.artifacts as unknown[]).flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.id !== 'string') return []

    const identity = translateIdentity(entry.id, entry.kind)

    return identity === null ? [] : [{ ...entry, ...identity }]
  })

  return parseOwnedArtifacts(translated)
}

/**
 * The 2.0 ownership records generate takes over from an agentplan 1.x lock,
 * or null when `document` is not one. Each record is translated to its 2.0
 * id and kind (`claudeCode` becomes `claude-code`, `native-file` becomes
 * `harness-file`), validated with the 2.0 ledger schema, and given a proof
 * read from the files under `rootDir` now. Records with no 2.0 equivalent are
 * dropped.
 */
function takeOverLock1x(
  document: unknown,
  rootDir: string,
): OwnedArtifact[] | null {
  if (!isLock1x(document)) return null

  return translatedRecords(document).map((record) => reprove(record, rootDir))
}

/**
 * The paths a 1.x lock records whose content changed after 1.x wrote them,
 * sorted. These are the hand edits the first generate overwrites. Skill
 * packages are left out because an edited package stays the user's.
 */
function editedPaths1x(
  document: Record<string, unknown>,
  rootDir: string,
): string[] {
  const edited = translatedRecords(document)
    .filter((record) => record.kind !== 'package')
    .filter(
      (record) =>
        JSON.stringify(reprove(record, rootDir)) !== JSON.stringify(record),
    )
    .map((record) => record.path)

  return [...new Set(edited)].sort()
}

/**
 * The `lock-schema-version` detail for a 1.x lock, used by generate and
 * doctor: the pointer to the upgrade guide, what the takeover does, and the
 * recorded files that carry hand edits it will overwrite.
 */
function lock1xTakeoverDetail(
  document: Record<string, unknown>,
  rootDir: string,
): string {
  const edited = editedPaths1x(document, rootDir)

  if (edited.length === 0) return TAKEOVER_SUMMARY

  return `${TAKEOVER_SUMMARY} Edited since 1.x wrote them, so their edits will be overwritten: ${edited.join(', ')}. Move each edit to keep into the sources agentplan generates from before running generate.`
}

/**
 * The generate commands whose run replaces generated output. Before the first
 * generate, a finding with one of these as its fix describes output that run
 * rewrites anyway.
 */
const OUTPUT_FIX_COMMANDS = [
  'agentplan generate',
  'agentplan skills generate',
  'agentplan skills repair ',
]

/** True when `diagnostic`'s fix is a command that rewrites generated output. */
function fixedByGenerate(diagnostic: Diagnostic): boolean {
  const fix = diagnostic.fix
  if (fix?.kind !== 'run') return false

  return OUTPUT_FIX_COMMANDS.some((command) => fix.command.startsWith(command))
}

/**
 * Doctor's findings for a project that still has a 1.x lock: the config
 * errors, notices and the lock warning. Every other warning, such as a stale
 * schema or an agent file agentplan did not write, comes from the old lock,
 * and an error whose fix is a generate command describes output the first
 * generate rewrites. Showing either would only bury the upgrade steps, and
 * `skills repair` refuses a 1.x lock anyway.
 */
function findingsBeforeTakeover(diagnostics: Diagnostic[]): Diagnostic[] {
  return diagnostics.filter((diagnostic) => {
    if (diagnostic.code === 'lock-schema-version') return true
    if (diagnostic.severity === 'warning') return false

    return !fixedByGenerate(diagnostic)
  })
}

export {
  findingsBeforeTakeover,
  isLock1x,
  lock1xTakeoverDetail,
  takeOverLock1x,
}
