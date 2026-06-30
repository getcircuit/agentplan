// Plans the `.agents/skills/` runtime as engine artifact operations,
// replacing the earlier deferred-reconcile model: all disk classification
// happens here at plan time, ownership travels as proofs on each operation,
// and the shared executor re-proves them at write time.

import fs from 'node:fs'
import path from 'node:path'

import type { OwnedArtifact } from '../artifacts/ledger.ts'
import { emptyOperations } from '../artifacts/materialize.ts'
import type { ArtifactOperations } from '../artifacts/materialize.ts'
import { MANAGED_MARKER, managedPackageHash } from '../managed-packages.ts'
import type { ManagedRuntimeMarker } from '../managed-packages.ts'
import { hashText } from '../validation.ts'
import { generatedProxyShapeMatches } from './runtime-skill-state.ts'

/** A linked or proxied package the current run wants in the runtime. */
type DesiredSkillRuntimeEntry =
  | {
      materialization: 'linked'
      runtimeName: string
      runtimeDir: string
      sourceDir: string
    }
  | {
      materialization: 'proxied'
      runtimeName: string
      runtimeDir: string
      proxyName: string
      proxyNamespace: string
      proxySourcePath: string
      skillFile: string
    }

/** A package identity reconstructed from the previous lock's skill entries. */
type PreviousSkillRuntimeIdentity =
  | { kind: 'link'; sourceDir: string }
  | {
      kind: 'proxy'
      name: string
      namespace: string
      sourcePath: string
      skillFile?: string
    }

type PreviousSkillRuntimeEntry = {
  runtimeName: string
  identity: PreviousSkillRuntimeIdentity
}

type SkillRuntimePlan = {
  operations: ArtifactOperations
  ledger: OwnedArtifact[]
  /**
   * Root-relative directories from the deprecated `.agentplan-owned` marker
   * era. They hold copied files of unknown shape, so they are replaced
   * wholesale by the apply step after re-verifying the marker, not through
   * the file-granular executor. Delete this channel when marker support ends.
   */
  legacyRemovals: string[]
}

/** What is on disk right now at one runtime path. */
type RuntimeDirState =
  | { type: 'absent' }
  | { type: 'symlink'; rawTarget: string; resolvedTarget: string }
  | { type: 'legacy-dir' }
  | { type: 'proxy-dir'; skillFileContent: string }
  | { type: 'unmanaged' }

function planSkillRuntimeArtifacts({
  rootDir,
  runtimeSkillsRoot,
  desired,
  previous,
  previousArtifacts,
}: {
  rootDir: string
  runtimeSkillsRoot: string
  desired: DesiredSkillRuntimeEntry[]
  previous: PreviousSkillRuntimeEntry[]
  previousArtifacts: OwnedArtifact[]
}): SkillRuntimePlan {
  const operations = emptyOperations()
  const ledger: OwnedArtifact[] = []
  const legacyRemovals: string[] = []
  const runtimeRootRelative = path.relative(rootDir, runtimeSkillsRoot)

  operations.ensureDirs.push(runtimeRootRelative)

  const previousByName = new Map(
    previous.map((entry) => [entry.runtimeName, entry]),
  )

  const ledgerById = new Map(
    previousArtifacts.map((entry) => [entry.id, entry]),
  )

  const desiredNames = new Set(desired.map((entry) => entry.runtimeName))

  for (const previousEntry of previous) {
    if (desiredNames.has(previousEntry.runtimeName)) continue
    planStaleEntry({
      entry: previousEntry,
      ledgerById,
      legacyRemovals,
      operations,
      rootDir,
      runtimeSkillsRoot,
    })
  }

  for (const entry of desired) {
    planDesiredEntry({
      entry,
      ledger,
      ledgerById,
      legacyRemovals,
      operations,
      previous: previousByName.get(entry.runtimeName),
      rootDir,
    })
  }

  return { operations, ledger, legacyRemovals }
}

function planDesiredEntry({
  entry,
  ledger,
  ledgerById,
  legacyRemovals,
  operations,
  previous,
  rootDir,
}: {
  entry: DesiredSkillRuntimeEntry
  ledger: OwnedArtifact[]
  ledgerById: Map<string, OwnedArtifact>
  legacyRemovals: string[]
  operations: ArtifactOperations
  previous: PreviousSkillRuntimeEntry | undefined
  rootDir: string
}): void {
  const state = classifyRuntimeDir(entry.runtimeDir)
  const ledgerEntry = ledgerById.get(`skill:${entry.runtimeName}`)
  const packageRelative = path.relative(rootDir, entry.runtimeDir)

  if (entry.materialization === 'linked') {
    const linkTarget = path.relative(
      path.dirname(entry.runtimeDir),
      entry.sourceDir,
    )

    const ownedEntry: OwnedArtifact = {
      id: `skill:${entry.runtimeName}`,
      path: packageRelative,
      kind: 'symlink',
      linkTarget,
    }

    if (state.type === 'symlink') {
      if (state.rawTarget === linkTarget) {
        ledger.push(ownedEntry)

        return
      }

      const accepted = managedLinkTargets({
        current: state,
        entry,
        ledgerEntry,
        previous,
        runtimeDir: entry.runtimeDir,
      })

      if (!accepted.includes(state.rawTarget)) {
        // A symlink the user pointed somewhere else stays theirs.
        return
      }

      operations.linkWrites.push({
        rootRelativePath: packageRelative,
        target: linkTarget,
        acceptedTargets: accepted,
      })
      ledger.push(ownedEntry)

      return
    }

    if (state.type === 'absent') {
      operations.linkWrites.push({
        rootRelativePath: packageRelative,
        target: linkTarget,
        acceptedTargets: [],
      })
      ledger.push(ownedEntry)

      return
    }

    if (state.type === 'legacy-dir') {
      legacyRemovals.push(packageRelative)
      operations.linkWrites.push({
        rootRelativePath: packageRelative,
        target: linkTarget,
        acceptedTargets: [],
      })
      ledger.push(ownedEntry)

      return
    }

    if (state.type === 'proxy-dir') {
      const proof = proxyRemovalProof({
        content: state.skillFileContent,
        entry,
        ledgerEntry,
        previous,
      })

      if (proof === null) return
      // Replacing a managed proxy with a link: remove the generated file (the
      // executor runs removals before link writes), then create the link.
      operations.removals.push({
        rootRelativePath: path.posix.join(packageRelative, 'SKILL.md'),
        previousContentHash: proof,
        prune: true,
        pruneWithin: path.relative(rootDir, path.dirname(entry.runtimeDir)),
      })
      operations.linkWrites.push({
        rootRelativePath: packageRelative,
        target: linkTarget,
        acceptedTargets: [],
      })
      ledger.push(ownedEntry)

      return
    }

    // An unmanaged directory or file with the package's name is the user's.
    return
  }

  const skillFilePath = path.posix.join(packageRelative, 'SKILL.md')
  const ownedEntry: OwnedArtifact = {
    id: `skill:${entry.runtimeName}`,
    path: skillFilePath,
    kind: 'file',
    contentHash: hashText(entry.skillFile),
  }

  if (state.type === 'absent') {
    operations.writes.push({
      rootRelativePath: skillFilePath,
      content: entry.skillFile,
    })
    ledger.push(ownedEntry)

    return
  }

  if (state.type === 'proxy-dir') {
    if (state.skillFileContent === entry.skillFile) {
      ledger.push(ownedEntry)

      return
    }

    const proof = proxyRemovalProof({
      content: state.skillFileContent,
      entry,
      ledgerEntry,
      previous,
    })

    if (proof === null) {
      // The generated file was edited into something Agentplan cannot prove
      // it owns; it is the user's now.
      return
    }

    operations.writes.push({
      rootRelativePath: skillFilePath,
      content: entry.skillFile,
      previousContentHash: proof,
    })
    ledger.push(ownedEntry)

    return
  }

  if (state.type === 'symlink') {
    const accepted = managedLinkTargets({
      current: state,
      entry,
      ledgerEntry,
      previous,
      runtimeDir: entry.runtimeDir,
    })

    if (!accepted.includes(state.rawTarget)) {
      return
    }

    // Replacing a managed link with a proxy: the executor runs link removals
    // before file writes.
    operations.linkRemovals.push({
      rootRelativePath: packageRelative,
      acceptedTargets: accepted,
    })
    operations.writes.push({
      rootRelativePath: skillFilePath,
      content: entry.skillFile,
    })
    ledger.push(ownedEntry)

    return
  }

  if (state.type === 'legacy-dir') {
    legacyRemovals.push(packageRelative)
    operations.writes.push({
      rootRelativePath: skillFilePath,
      content: entry.skillFile,
    })
    ledger.push(ownedEntry)
  }
}

function planStaleEntry({
  entry,
  ledgerById,
  legacyRemovals,
  operations,
  rootDir,
  runtimeSkillsRoot,
}: {
  entry: PreviousSkillRuntimeEntry
  ledgerById: Map<string, OwnedArtifact>
  legacyRemovals: string[]
  operations: ArtifactOperations
  rootDir: string
  runtimeSkillsRoot: string
}): void {
  const runtimeDir = path.join(runtimeSkillsRoot, entry.runtimeName)
  const packageRelative = path.relative(rootDir, runtimeDir)
  const state = classifyRuntimeDir(runtimeDir)
  const ledgerEntry = ledgerById.get(`skill:${entry.runtimeName}`)

  if (state.type === 'absent' || state.type === 'unmanaged') {
    return
  }

  if (state.type === 'legacy-dir') {
    legacyRemovals.push(packageRelative)

    return
  }

  if (state.type === 'symlink') {
    const accepted = managedLinkTargets({
      current: state,
      entry: null,
      ledgerEntry,
      previous: entry,
      runtimeDir,
    })

    if (!accepted.includes(state.rawTarget)) return
    operations.linkRemovals.push({
      rootRelativePath: packageRelative,
      acceptedTargets: accepted,
    })

    return
  }

  const proof = proxyRemovalProof({
    content: state.skillFileContent,
    entry: null,
    ledgerEntry,
    previous: entry,
  })

  if (proof === null) return
  operations.removals.push({
    rootRelativePath: path.posix.join(packageRelative, 'SKILL.md'),
    previousContentHash: proof,
    prune: true,
    pruneWithin: path.relative(rootDir, runtimeSkillsRoot),
  })
}

/**
 * The raw link targets that prove a symlink at this package path is managed:
 * the ledger-recorded target, the spelling the previous run's source would
 * have produced, and the current raw value when it resolves to a known
 * managed source directory (links written before the ledger existed may use
 * an equivalent spelling of the same destination).
 */
function managedLinkTargets({
  current,
  entry,
  ledgerEntry,
  previous,
  runtimeDir,
}: {
  current: Extract<RuntimeDirState, { type: 'symlink' }>
  entry: DesiredSkillRuntimeEntry | null
  ledgerEntry: OwnedArtifact | undefined
  previous: PreviousSkillRuntimeEntry | undefined
  runtimeDir: string
}): string[] {
  const accepted: string[] = []

  if (ledgerEntry?.kind === 'symlink') {
    accepted.push(ledgerEntry.linkTarget)
  }

  const sourceDirs: string[] = []

  if (entry && entry.materialization === 'linked') {
    sourceDirs.push(entry.sourceDir)
  }

  if (previous?.identity.kind === 'link') {
    sourceDirs.push(previous.identity.sourceDir)
  }

  for (const sourceDir of sourceDirs) {
    accepted.push(path.relative(path.dirname(runtimeDir), sourceDir))
    // Adopt an equivalent spelling that resolves to the managed source.
    if (current.resolvedTarget === path.resolve(sourceDir)) {
      accepted.push(current.rawTarget)
    }
  }

  return [...new Set(accepted)]
}

/**
 * The hash proof for removing or replacing a proxy SKILL.md, or null when the
 * file cannot be proven managed. Proof sources, in order: content identical
 * to what the previous run generated, the ledger hash, and the generated
 * proxy shape for the desired or previous identity (the shape acts as the
 * adoption marker for proxies written before the ledger existed).
 */
function proxyRemovalProof({
  content,
  entry,
  ledgerEntry,
  previous,
}: {
  content: string
  entry: DesiredSkillRuntimeEntry | null
  ledgerEntry: OwnedArtifact | undefined
  previous: PreviousSkillRuntimeEntry | undefined
}): string | null {
  const contentHash = hashText(content)

  if (
    previous?.identity.kind === 'proxy' &&
    previous.identity.skillFile === content
  ) {
    return contentHash
  }

  if (ledgerEntry?.kind === 'file' && ledgerEntry.contentHash === contentHash) {
    return contentHash
  }

  if (
    entry &&
    entry.materialization === 'proxied' &&
    generatedProxyShapeMatches({
      content,
      expectedName: entry.proxyName,
      expectedNamespace: entry.proxyNamespace,
      expectedSourcePath: entry.proxySourcePath,
    })
  ) {
    return contentHash
  }

  if (
    previous?.identity.kind === 'proxy' &&
    generatedProxyShapeMatches({
      content,
      expectedName: previous.identity.name,
      expectedNamespace: previous.identity.namespace,
      expectedSourcePath: previous.identity.sourcePath,
    })
  ) {
    return contentHash
  }

  return null
}

/**
 * Classifies what currently occupies a runtime package path. A proxy
 * directory must contain exactly the generated SKILL.md: a directory the
 * user added files to is unmanaged, mirroring the previous reconcile model.
 */
function classifyRuntimeDir(runtimeDir: string): RuntimeDirState {
  let stats

  try {
    stats = fs.lstatSync(runtimeDir)
  } catch {
    return { type: 'absent' }
  }

  if (stats.isSymbolicLink()) {
    const rawTarget = fs.readlinkSync(runtimeDir)

    return {
      type: 'symlink',
      rawTarget,
      resolvedTarget: path.resolve(path.dirname(runtimeDir), rawTarget),
    }
  }

  if (!stats.isDirectory()) {
    return { type: 'unmanaged' }
  }

  if (fs.existsSync(path.join(runtimeDir, MANAGED_MARKER))) {
    return { type: 'legacy-dir' }
  }

  try {
    const entries = fs.readdirSync(runtimeDir)

    if (entries.length === 1 && entries[0] === 'SKILL.md') {
      return {
        type: 'proxy-dir',
        skillFileContent: fs.readFileSync(
          path.join(runtimeDir, 'SKILL.md'),
          'utf8',
        ),
      }
    }
  } catch {
    return { type: 'unmanaged' }
  }

  return { type: 'unmanaged' }
}

/**
 * Removes deprecated `.agentplan-owned` marker packages, but only the ones
 * Agentplan can still prove it generated. Ownership is re-proven at removal
 * time the same way list/status proves it (`legacyMarkerIsHealthy` in
 * list-skills.ts): the marker's recorded `packageSha256` must equal the hash
 * recomputed over the directory's current non-marker content. A user file
 * dropped into a legacy package changes that hash, so the proof fails and the
 * directory is preserved (and a warning is emitted) rather than recursively
 * deleted. A directory that lost its marker since planning is also left alone.
 * Returns the root-relative paths actually removed so reports can surface
 * legacy cleanup alongside the file-granular outcomes.
 */
function removeLegacySkillPackages(
  rootDir: string,
  legacyRemovals: string[],
): string[] {
  const removed: string[] = []

  for (const relativePath of legacyRemovals) {
    const absolutePath = path.join(rootDir, relativePath)

    if (!legacyPackageOwnershipProven(absolutePath)) {
      if (fs.existsSync(path.join(absolutePath, MANAGED_MARKER))) {
        process.stderr.write(
          `agentplan: preserving legacy skill package ${relativePath} ` +
            'because its contents no longer match what Agentplan generated ' +
            '(a user-added or edited file is present); remove it manually if ' +
            'Agentplan should own it.\n',
        )
      }

      continue
    }

    fs.rmSync(absolutePath, { force: true, recursive: true })
    removed.push(relativePath)
  }

  return removed
}

/**
 * True when a legacy `.agentplan-owned` package still matches the content hash
 * recorded in its marker, so removing it cannot destroy user-added content.
 * Mirrors `legacyMarkerIsHealthy` in list-skills.ts. Best-effort: a missing,
 * malformed, or unreadable marker proves nothing and returns false.
 */
function legacyPackageOwnershipProven(packageDir: string): boolean {
  const markerPath = path.join(packageDir, MANAGED_MARKER)

  if (!fs.existsSync(markerPath)) return false
  try {
    const marker: unknown = JSON.parse(fs.readFileSync(markerPath, 'utf8'))

    if (!isManagedRuntimeMarker(marker)) return false
    return (
      marker.schemaVersion === 1 &&
      marker.packageSha256 === managedPackageHash(packageDir)
    )
  } catch {
    return false
  }
}

/** Narrows parsed marker JSON to the marker record shape before reading it. */
function isManagedRuntimeMarker(value: unknown): value is ManagedRuntimeMarker {
  return typeof value === 'object' && value !== null
}

function emptySkillRuntimePlan(): SkillRuntimePlan {
  return { operations: emptyOperations(), ledger: [], legacyRemovals: [] }
}

export {
  emptySkillRuntimePlan,
  planSkillRuntimeArtifacts,
  removeLegacySkillPackages,
}
export type {
  DesiredSkillRuntimeEntry,
  PreviousSkillRuntimeEntry,
  PreviousSkillRuntimeIdentity,
  SkillRuntimePlan,
}
