// Plans the `.agents/skills/` runtime as engine artifact operations,
// replacing the earlier deferred-reconcile model: all disk classification
// happens here at plan time, ownership travels as proofs on each operation,
// and the shared executor re-proves them at write time.

import fs from 'node:fs'
import path from 'node:path'

import { error as diagError, warning } from '../diagnostics.ts'
import type { Diagnostic } from '../diagnostics.ts'

import type { OwnedArtifact } from '../artifacts/ledger.ts'
import { isSafeRuntimeName } from '../artifacts/ledger.ts'
import {
  emptyOperations,
  parentRealpathWithinRoot,
} from '../artifacts/materialize.ts'
import type { ArtifactOperations } from '../artifacts/materialize.ts'
import {
  legacyLinkedPackageHash,
  MANAGED_MARKER,
  managedPackageExecutableStateMatches,
  managedPackageFilesHash,
  managedPackageHash,
  markerOwnedPackageHash,
  readManagedPackage,
} from '../managed-packages.ts'
import type { ManagedPackageFile } from '../managed-packages.ts'
import { hashText } from '../validation.ts'
import { generatedProxyShapeMatches } from './runtime-skill-state.ts'

/** A copied or proxied package the current run wants in the runtime. */
type DesiredSkillRuntimeEntry =
  | {
      materialization: 'copied'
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

type SkillRuntimePlan = {
  diagnostics: Diagnostic[]
  operations: ArtifactOperations
  ledger: OwnedArtifact[]
  packageWrites: ManagedPackageWrite[]
  packageRemovals: ManagedPackageRemoval[]
  /**
   * Root-relative directories from the deprecated `.agentplan-owned` marker
   * era. They hold copied files of unknown shape, so they are replaced
   * wholesale by the apply step after re-verifying the marker, not through
   * the file-granular executor. Delete this channel when marker support ends.
   */
  legacyRemovals: string[]
}

type ManagedPackageWrite = {
  rootRelativePath: string
  files: ManagedPackageFile[]
  packageSha256: string
  /** The exact prior package hash required before wholesale replacement. */
  previousPackageSha256?: string
  /** Source used to prove and migrate the marker-era linked package shape. */
  previousLegacyLinkedSourceDir?: string
  /** Old global-skill symlinks accepted only during migration. */
  acceptedLinkTargets?: string[]
  /** A managed proxy can be replaced by a package only with this file proof. */
  previousProxyHash?: string
}

type ManagedPackageRemoval = {
  rootRelativePath: string
  packageSha256: string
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
  previousArtifacts,
}: {
  rootDir: string
  runtimeSkillsRoot: string
  desired: DesiredSkillRuntimeEntry[]
  previousArtifacts: OwnedArtifact[]
}): SkillRuntimePlan {
  const operations = emptyOperations()
  const ledger: OwnedArtifact[] = []
  const legacyRemovals: string[] = []
  const packageWrites: ManagedPackageWrite[] = []
  const packageRemovals: ManagedPackageRemoval[] = []
  const runtimeRootRelative = path.relative(rootDir, runtimeSkillsRoot)

  operations.ensureDirs.push(runtimeRootRelative)

  const ledgerById = new Map(
    previousArtifacts.map((entry) => [entry.id, entry]),
  )

  const desiredNames = new Set(desired.map((entry) => entry.runtimeName))

  // Discover stale runtime artifacts from the unified ledger alone: every
  // `skill:`-prefixed entry the previous run recorded whose runtime name this
  // run no longer wants. Ownership is re-proven from the ledger entry itself.
  for (const previousEntry of previousArtifacts) {
    if (!previousEntry.id.startsWith('skill:')) continue
    const runtimeName = previousEntry.id.slice('skill:'.length)

    // A `skill:` id becomes a filesystem path under the runtime root
    // (`planStaleEntry` joins it and may `fs.rmSync` it). A forged, traversing
    // id (`skill:../../victim`) must never reach that join: skip it entirely so
    // it is neither discovered as stale nor acted on. A legitimate runtime name
    // is always a safe single segment.
    if (!isSafeRuntimeName(runtimeName)) continue

    if (desiredNames.has(runtimeName)) continue
    planStaleEntry({
      ledgerEntry: previousEntry,
      legacyRemovals,
      packageRemovals,
      operations,
      rootDir,
      runtimeName,
      runtimeSkillsRoot,
    })
  }

  const diagnostics: Diagnostic[] = []

  for (const entry of desired) {
    // A skill authored directly in the runtime is already at its configured source.
    if (
      entry.materialization === 'copied' &&
      entry.sourceDir === entry.runtimeDir
    ) {
      continue
    }

    if (
      entry.materialization === 'copied' &&
      pathContainedUnder(entry.runtimeDir, entry.sourceDir)
    ) {
      diagnostics.push(
        warning(
          'skills-runtime-preserved',
          `Cannot update .agents/skills/${entry.runtimeName}: its configured source is inside the runtime entry. Generation and repair must preserve that source.`,
          {
            source: `.agents/skills/${entry.runtimeName}`,
            fix: {
              kind: 'note',
              text: 'Move the source outside .agents/skills, update its configured path, then run agentplan skills generate.',
            },
          },
        ),
      )
      continue
    }

    const previousLength = ledger.length
    const diagnosticCount = diagnostics.length

    planDesiredEntry({
      diagnostics,
      entry,
      ledger,
      ledgerById,
      legacyRemovals,
      packageWrites,
      operations,
      rootDir,
    })

    if (
      ledger.length === previousLength &&
      diagnostics.length === diagnosticCount
    ) {
      const runtimePath = `.agents/skills/${entry.runtimeName}`

      diagnostics.push(
        warning(
          'skills-runtime-preserved',
          `Cannot update ${runtimePath}: Agentplan cannot safely replace its existing files or link. The package may contain local edits, added files (including installed dependencies), or an older runtime format; its contents are preserved. Re-running generate will leave it unchanged.`,
          {
            source: runtimePath,
            fix: {
              kind: 'run',
              command: `agentplan skills repair ${entry.runtimeName}`,
            },
            detail:
              'Repair backs up the entire runtime entry before replacing it from the configured source. Keep intentional edits in the source package.',
          },
        ),
      )
    }
  }

  return {
    diagnostics,
    operations,
    ledger,
    legacyRemovals,
    packageWrites,
    packageRemovals,
  }
}

function planDesiredEntry({
  diagnostics,
  entry,
  ledger,
  ledgerById,
  legacyRemovals,
  packageWrites,
  operations,
  rootDir,
}: {
  diagnostics: Diagnostic[]
  entry: DesiredSkillRuntimeEntry
  ledger: OwnedArtifact[]
  ledgerById: Map<string, OwnedArtifact>
  legacyRemovals: string[]
  packageWrites: ManagedPackageWrite[]
  operations: ArtifactOperations
  rootDir: string
}): void {
  const state = classifyRuntimeDir(entry.runtimeDir)
  const ledgerEntry = ledgerById.get(`skill:${entry.runtimeName}`)
  const packageRelative = path.relative(rootDir, entry.runtimeDir)

  if (entry.materialization === 'copied') {
    let files: ManagedPackageFile[]
    try {
      files = readManagedPackage(entry.sourceDir)
    } catch (error) {
      const sourcePath = path.relative(rootDir, entry.sourceDir)
      diagnostics.push(
        diagError(
          'skills-source-package-unreadable',
          `Cannot read skill source ${sourcePath}: ${error instanceof Error ? error.message : String(error)}`,
          {
            source: sourcePath,
            fix: {
              kind: 'note',
              text: 'Fix the source package (remove unsupported symlinks or special files, or correct read permissions), then run agentplan skills generate.',
            },
          },
        ),
      )
      return
    }
    const packageSha256 = managedPackageFilesHash(files)
    const ownedEntry: OwnedArtifact = {
      id: `skill:${entry.runtimeName}`,
      path: packageRelative,
      kind: 'package',
      packageSha256,
    }

    if (state.type === 'absent') {
      packageWrites.push({
        rootRelativePath: packageRelative,
        files,
        packageSha256,
      })
      ledger.push(ownedEntry)
      return
    }

    if (state.type === 'legacy-dir') {
      const currentSha256 = packageHashIfHealthy(entry.runtimeDir)
      const legacyLinkedSha256 = legacyLinkedPackageHash(
        entry.runtimeDir,
        entry.sourceDir,
      )

      if (legacyLinkedSha256 !== null) {
        packageWrites.push({
          rootRelativePath: packageRelative,
          files,
          packageSha256,
          previousLegacyLinkedSourceDir: entry.sourceDir,
        })
        ledger.push(ownedEntry)
        return
      }

      if (currentSha256 === null) return
      if (currentSha256 === packageSha256) {
        if (!managedPackageExecutableStateMatches(entry.runtimeDir, files)) {
          packageWrites.push({
            rootRelativePath: packageRelative,
            files,
            packageSha256,
            previousPackageSha256: currentSha256,
          })
        }
        ledger.push(ownedEntry)
        return
      }
      if (
        ledgerEntry?.kind === 'package' &&
        ledgerEntry.packageSha256 !== currentSha256
      ) {
        return
      }
      packageWrites.push({
        rootRelativePath: packageRelative,
        files,
        packageSha256,
        previousPackageSha256: currentSha256,
      })
      ledger.push(ownedEntry)
      return
    }

    if (state.type === 'symlink') {
      const accepted = managedLinkTargets({
        current: state,
        entry,
        ledgerEntry,
        runtimeDir: entry.runtimeDir,
      })
      if (!accepted.includes(state.rawTarget)) return
      packageWrites.push({
        rootRelativePath: packageRelative,
        files,
        packageSha256,
        acceptedLinkTargets: accepted,
      })
      ledger.push(ownedEntry)
      return
    }

    if (state.type === 'proxy-dir') {
      const proof = proxyRemovalProof({
        content: state.skillFileContent,
        entry: null,
        ledgerEntry,
      })
      if (proof === null) return
      packageWrites.push({
        rootRelativePath: packageRelative,
        files,
        packageSha256,
        previousProxyHash: proof,
      })
      ledger.push(ownedEntry)
    }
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
    const currentSha256 = packageHashIfHealthy(entry.runtimeDir)

    if (
      currentSha256 === null ||
      (ledgerEntry?.kind === 'package' &&
        ledgerEntry.packageSha256 !== currentSha256)
    ) {
      return
    }

    legacyRemovals.push(packageRelative)
    operations.writes.push({
      rootRelativePath: skillFilePath,
      content: entry.skillFile,
    })
    ledger.push(ownedEntry)
  }
}

/** True when `candidate` is `base` itself or a path nested under it. */
function pathContainedUnder(base: string, candidate: string): boolean {
  const relative = path.relative(base, candidate)

  return (
    relative === '' ||
    (!path.isAbsolute(relative) &&
      relative !== '..' &&
      !relative.startsWith(`..${path.sep}`))
  )
}

function planStaleEntry({
  ledgerEntry,
  legacyRemovals,
  packageRemovals,
  operations,
  rootDir,
  runtimeName,
  runtimeSkillsRoot,
}: {
  ledgerEntry: OwnedArtifact
  legacyRemovals: string[]
  packageRemovals: ManagedPackageRemoval[]
  operations: ArtifactOperations
  rootDir: string
  runtimeName: string
  runtimeSkillsRoot: string
}): void {
  const runtimeDir = path.join(runtimeSkillsRoot, runtimeName)

  // Defensive: `runtimeName` is already validated as a safe segment before this
  // is called, so `runtimeDir` stays under the runtime root. Re-prove it here
  // because everything below derives removals from this directory.
  if (!pathContainedUnder(runtimeSkillsRoot, runtimeDir)) return

  const packageRelative = path.relative(rootDir, runtimeDir)
  const state = classifyRuntimeDir(runtimeDir)

  if (state.type === 'absent' || state.type === 'unmanaged') {
    return
  }

  if (state.type === 'legacy-dir') {
    if (
      ledgerEntry.kind === 'package' &&
      packageHashIfHealthy(runtimeDir) === ledgerEntry.packageSha256
    ) {
      packageRemovals.push({
        rootRelativePath: packageRelative,
        packageSha256: ledgerEntry.packageSha256,
      })
      return
    }
    legacyRemovals.push(packageRelative)

    return
  }

  if (state.type === 'symlink') {
    const accepted = managedLinkTargets({
      current: state,
      entry: null,
      ledgerEntry,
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
 * the ledger-recorded target and, for a desired copied entry, the spelling its
 * source would produce plus the current raw value when it resolves to that
 * managed source directory (the desired-identity shape is the first-run
 * adoption marker for links written before the ledger existed).
 */
function managedLinkTargets({
  current,
  entry,
  ledgerEntry,
  runtimeDir,
}: {
  current: Extract<RuntimeDirState, { type: 'symlink' }>
  entry: DesiredSkillRuntimeEntry | null
  ledgerEntry: OwnedArtifact | undefined
  runtimeDir: string
}): string[] {
  const accepted: string[] = []

  if (ledgerEntry?.kind === 'symlink') {
    accepted.push(ledgerEntry.linkTarget)
  }

  if (entry && entry.materialization === 'copied') {
    const sourceDir = entry.sourceDir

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
 * file cannot be proven managed. Proof sources, in order: the ledger hash, and
 * the generated proxy shape for the desired identity (the shape acts as the
 * first-run adoption marker for proxies written before the ledger existed).
 */
function proxyRemovalProof({
  content,
  entry,
  ledgerEntry,
}: {
  content: string
  entry: DesiredSkillRuntimeEntry | null
  ledgerEntry: OwnedArtifact | undefined
}): string | null {
  const contentHash = hashText(content)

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

    // Belt-and-suspenders: a traversing `skill:` id is already skipped before
    // planning, so `relativePath` should always stay under root. Re-prove it
    // here anyway, because this is the one place that `fs.rmSync`s recursively:
    // a path that resolves outside root is never removed.
    if (!pathContainedUnder(rootDir, absolutePath)) {
      continue
    }

    // The lexical check above closes `../../victim` ids but not a symlinked
    // ANCESTOR (e.g. a pulled branch commits `.agents/skills -> /outside`): a
    // lexically-safe `.agents/skills/victim` then PHYSICALLY resolves outside
    // root, and the recursive rmSync below would delete the outside directory.
    // Walk the existing ancestor chain to its realpath and refuse anything that
    // escapes root. Kept alongside the cheap lexical guard as defense in depth.
    if (!parentRealpathWithinRoot(rootDir, absolutePath)) {
      continue
    }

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
  return packageHashIfHealthy(packageDir) !== null
}

/** Returns the marker-proven package hash, or null for a user-owned tree. */
function packageHashIfHealthy(packageDir: string): string | null {
  return markerOwnedPackageHash(packageDir)
}

/** Applies package writes/removals after re-proving the complete package tree. */
function materializeManagedPackages({
  rootDir,
  writes,
  removals,
}: {
  rootDir: string
  writes: ManagedPackageWrite[]
  removals: ManagedPackageRemoval[]
}): {
  rootRelativePath: string
  operation: 'write' | 'remove'
  result: 'applied' | 'unchanged' | 'declined'
}[] {
  const outcomes: {
    rootRelativePath: string
    operation: 'write' | 'remove'
    result: 'applied' | 'unchanged' | 'declined'
  }[] = []
  const recordOutcome = (
    rootRelativePath: string,
    operation: 'write' | 'remove',
    result: 'applied' | 'unchanged' | 'declined',
  ) => outcomes.push({ rootRelativePath, operation, result })

  for (const removal of removals) {
    const target = path.join(rootDir, removal.rootRelativePath)
    if (
      !pathContainedUnder(rootDir, target) ||
      !parentRealpathWithinRoot(rootDir, target)
    ) {
      recordOutcome(removal.rootRelativePath, 'remove', 'declined')
      continue
    }
    if (!fs.existsSync(target)) {
      recordOutcome(removal.rootRelativePath, 'remove', 'unchanged')
      continue
    }
    if (packageHashIfHealthy(target) !== removal.packageSha256) {
      recordOutcome(removal.rootRelativePath, 'remove', 'declined')
      continue
    }
    fs.rmSync(target, { recursive: true, force: true })
    recordOutcome(removal.rootRelativePath, 'remove', 'applied')
  }

  for (const write of writes) {
    const target = path.join(rootDir, write.rootRelativePath)
    if (
      !pathContainedUnder(rootDir, target) ||
      !parentRealpathWithinRoot(rootDir, target)
    ) {
      recordOutcome(write.rootRelativePath, 'write', 'declined')
      continue
    }
    const state = classifyRuntimeDir(target)
    if (state.type === 'legacy-dir') {
      const legacyLinkedIsProven =
        write.previousLegacyLinkedSourceDir !== undefined &&
        legacyLinkedPackageHash(target, write.previousLegacyLinkedSourceDir) !==
          null
      const packageIsProven =
        write.previousPackageSha256 !== undefined &&
        packageHashIfHealthy(target) === write.previousPackageSha256

      if (!legacyLinkedIsProven && !packageIsProven) {
        recordOutcome(write.rootRelativePath, 'write', 'declined')
        continue
      }
      fs.rmSync(target, { recursive: true, force: true })
    } else if (state.type === 'symlink') {
      if (!write.acceptedLinkTargets?.includes(state.rawTarget)) {
        recordOutcome(write.rootRelativePath, 'write', 'declined')
        continue
      }
      fs.unlinkSync(target)
    } else if (state.type === 'proxy-dir') {
      if (
        write.previousProxyHash === undefined ||
        hashText(state.skillFileContent) !== write.previousProxyHash
      ) {
        recordOutcome(write.rootRelativePath, 'write', 'declined')
        continue
      }
      fs.rmSync(target, { recursive: true, force: true })
    } else if (state.type === 'unmanaged') {
      recordOutcome(write.rootRelativePath, 'write', 'declined')
      continue
    }

    const temp = path.join(
      path.dirname(target),
      `.${path.basename(target)}.agentplan-${process.pid}-${Math.random().toString(16).slice(2)}`,
    )
    try {
      fs.mkdirSync(temp, { recursive: true })
      for (const file of write.files) {
        const destination = path.join(temp, file.relativePath)
        fs.mkdirSync(path.dirname(destination), { recursive: true })
        fs.writeFileSync(destination, file.content)
        // Carry only the source executable bits. Generated package files keep
        // the normal read/write baseline instead of inheriting unrelated source
        // permissions such as group-writable or read-only state.
        fs.chmodSync(destination, file.executable ? 0o755 : 0o644)
      }
      fs.writeFileSync(
        path.join(temp, MANAGED_MARKER),
        `${JSON.stringify({ schemaVersion: 1, packageSha256: write.packageSha256 })}\n`,
      )
      fs.renameSync(temp, target)
      recordOutcome(write.rootRelativePath, 'write', 'applied')
    } catch {
      fs.rmSync(temp, { recursive: true, force: true })
      recordOutcome(write.rootRelativePath, 'write', 'declined')
    }
  }

  return outcomes
}

function emptySkillRuntimePlan(): SkillRuntimePlan {
  return {
    diagnostics: [],
    operations: emptyOperations(),
    ledger: [],
    legacyRemovals: [],
    packageWrites: [],
    packageRemovals: [],
  }
}

export {
  emptySkillRuntimePlan,
  materializeManagedPackages,
  planSkillRuntimeArtifacts,
  removeLegacySkillPackages,
}
export type { DesiredSkillRuntimeEntry, SkillRuntimePlan }
