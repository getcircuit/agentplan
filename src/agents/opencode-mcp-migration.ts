import { createJsoncOwnedEntryStrategy } from '../artifacts/jsonc-strategy.ts'
import type { OwnedEntryFormatStrategy } from '../artifacts/owned-entry.ts'
import { isRecord } from '../validation.ts'

const previous = createJsoncOwnedEntryStrategy({ containerPath: ['mcp'] })

function isV1Server(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value.type === 'local' ||
      value.type === 'remote' ||
      typeof value.enabled === 'boolean')
  )
}

function previousValue(doc: unknown, name: string): unknown {
  if (name === 'servers') return undefined
  const value = previous.extractEntryValue(doc, name)
  if (name === 'timeout' && !isV1Server(value)) return undefined
  return value
}

/**
 * Moves a V1 entry as part of the same ownership-checked write as its V2 replacement.
 * A name present in both locations cannot be proved by a single entry hash.
 */
function migrateOpencodeMcpEntries(
  current: OwnedEntryFormatStrategy,
): OwnedEntryFormatStrategy {
  return {
    ...current,
    parse(text) {
      const doc = current.parse(text)
      const servers = previous.extractEntryValue(doc, 'servers')
      // The JSONC parser validates container types. This guard covers the
      // object at that path belonging to a V1 server rather than the V2 map.
      return isV1Server(servers) ? undefined : doc
    },
    extractEntryValue(doc, name) {
      const oldValue = previousValue(doc, name)
      const newValue = current.extractEntryValue(doc, name)
      return newValue === undefined ? oldValue : newValue
    },
    entryPlacement(doc, name) {
      if (previousValue(doc, name) === undefined) return 'current'
      return current.extractEntryValue(doc, name) === undefined
        ? 'previous'
        : 'conflict'
    },
    applyEntries(text, upserts, removals) {
      const doc = current.parse(text)
      const oldNames = [...upserts.map(({ name }) => name), ...removals].filter(
        (name) => previousValue(doc, name) !== undefined,
      )
      const withoutPrevious =
        oldNames.length === 0 ? text : previous.applyEntries(text, [], oldNames)
      const currentRemovals = removals.filter(
        (name) => current.extractEntryValue(doc, name) !== undefined,
      )
      return current.applyEntries(withoutPrevious, upserts, currentRemovals)
    },
    residueWithoutEntries(doc, names) {
      const oldNames = names.filter(
        (name) => previousValue(doc, name) !== undefined,
      )
      return current.residueWithoutEntries(
        previous.residueWithoutEntries(doc, oldNames),
        names,
      )
    },
  }
}

export { migrateOpencodeMcpEntries }
