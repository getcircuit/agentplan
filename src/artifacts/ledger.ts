import path from 'node:path'

import { isRecord } from '../validation.ts'

/**
 * One artifact ownership record read back from `agentplan.lock.json`. This is
 * the only part of the lock that carries authority: an artifact may be
 * updated or removed when its on-disk state matches the recorded proof.
 * Records without a proof are reporting leftovers and prove nothing.
 *
 * The field names mirror the lock file's current on-disk shape; `targetId`
 * identifies which surface owns the artifact.
 */
type ArtifactLedgerRecord = {
  targetId: string
  artifactPath: string
  contentHash?: string
}

/**
 * One entry in the unified `artifacts` lock section. Files prove ownership by
 * content hash; symlinks prove it by the exact link target Agentplan created
 * them with (a hash cannot describe a link). Anything on disk that fails its
 * proof belongs to the user.
 */
type OwnedArtifact =
  | { id: string; path: string; kind: 'file'; contentHash: string }
  | { id: string; path: string; kind: 'symlink'; linkTarget: string }

/**
 * True when the path is relative and stays inside the directory it is joined
 * with: not absolute, and not escaping upward after normalization. Ledger
 * paths arrive from disk (possibly via a pulled branch) and are later joined
 * and written or unlinked, so escapes are dropped at parse time.
 */
function isContainedRelativePath(value: string): boolean {
  if (path.isAbsolute(value)) return false
  const normalized = path.normalize(value)
  return normalized !== '..' && !normalized.startsWith(`..${path.sep}`)
}

/**
 * True when a value is a safe single runtime directory segment: a non-empty
 * name with no path separators and not `.`/`..`. A runtime name is derived from
 * a `skill:`-prefixed ledger id and later joined to the runtime root to build a
 * filesystem path that may be removed, so anything that could escape the root
 * (a separator, an `..` component, an absolute path) must never reach that join.
 * Skill names are `[a-z0-9][a-z0-9-]*`, so a legitimate runtime name always
 * clears this; a forged, traversing id does not.
 */
function isSafeRuntimeName(value: string): boolean {
  if (value === '' || value === '.' || value === '..') return false
  if (value.includes('/') || value.includes('\\')) return false
  // A single, non-traversing segment normalizes back to itself.
  return path.normalize(value) === value
}

/**
 * Parses the lock's unified artifacts section structurally. Entries missing
 * their proof field, malformed entries, and entries whose path escapes the
 * root are dropped: they carry no authority.
 */
function parseOwnedArtifacts(value: unknown): OwnedArtifact[] {
  if (!Array.isArray(value)) return []
  const entries: OwnedArtifact[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const record = entry
    if (typeof record.id !== 'string') continue
    if (typeof record.path !== 'string') continue
    if (!isContainedRelativePath(record.path)) continue
    if (record.kind === 'file' && typeof record.contentHash === 'string') {
      entries.push({
        id: record.id,
        path: record.path,
        kind: 'file',
        contentHash: record.contentHash,
      })
    } else if (
      record.kind === 'symlink' &&
      typeof record.linkTarget === 'string'
    ) {
      entries.push({
        id: record.id,
        path: record.path,
        kind: 'symlink',
        linkTarget: record.linkTarget,
      })
    }
  }
  return entries
}

export { isContainedRelativePath, isSafeRuntimeName, parseOwnedArtifacts }
export type { ArtifactLedgerRecord, OwnedArtifact }
