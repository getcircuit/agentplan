import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { GENERATED_HEADER } from './instructions.ts'
import {
  HARNESSES,
  harnessLabel,
  harnessNeedsBridge,
  instructionSurfaces,
  skillsSurfaces,
} from './agents/index.ts'
import type { Harness, HarnessDetection, HarnessId } from './agents/contract.ts'
import { emptyOperations } from './artifacts/materialize.ts'
import type { ArtifactOperations } from './artifacts/materialize.ts'
import type { OwnedArtifact } from './artifacts/ledger.ts'
import { CANONICAL_INSTRUCTIONS_ID } from './artifacts/instruction-ledger.ts'
import type { InstructionOwnership } from './artifacts/instruction-ledger.ts'
import { notice, warning as diagWarning } from './diagnostics.ts'
import type { Diagnostic } from './diagnostics.ts'
import { resolveHarnessGate } from './gate.ts'
import type { GateSource, HarnessPreference } from './gate.ts'
import { hashText } from './validation.ts'
import { isCaseInsensitiveFilesystem, isHomeFolder } from './paths.ts'
import { reservedPathKey } from './owned-entry-paths.ts'

// The user's home directory is fixed for the process lifetime, so resolve it
// once instead of per detection probe (detection runs across every harness, and
// across several commands per run).
const HOME_DIR = os.homedir()

/**
 * Whether an harness's tool appears installed, based on its declared global config
 * paths under the user's home directory. This is the only host-filesystem probe
 * in the harness layer; the HARNESSES registry stays a pure declaration.
 */
function isHarnessInstalled(detection: HarnessDetection | null): boolean {
  if (!detection) return false
  return detection.globalConfigPaths.some((relativePath) =>
    fs.existsSync(path.join(HOME_DIR, relativePath)),
  )
}

/**
 * A detected harness whose primary hardcoded config location no longer exists on
 * disk, meaning the adapter's assumption about where the vendor keeps its config
 * looks stale (the vendor likely renamed or moved it). See
 * {@link detectStaleHarnessConfigPaths}.
 */
type StaleHarnessConfigPath = {
  harnessId: HarnessId
  label: string
  /** The home-relative config path the adapter treats as primary, now absent. */
  expectedPath: string
  /** The home-relative config paths that DID exist and triggered detection. */
  presentPaths: string[]
}

/**
 * Flags detected harnesses whose PRIMARY hardcoded config location has gone
 * absent. Detection fires when ANY declared `globalConfigPaths` entry exists, so
 * a harness can register as installed through a secondary signal while the first
 * (primary) path the adapter assumes is the config home has been moved or
 * renamed by the vendor. That mismatch is the staleness signal: the adapter's
 * hardcoded external path no longer matches reality.
 *
 * Deliberately conservative. It only reports a harness that is BOTH detected AND
 * missing its first declared path while at least one other declared path is
 * present, so a harness detected purely through its (present) primary path never
 * fires, and an undetected harness (nothing on disk) never fires. Today only
 * Claude Code declares more than one path (`.claude`, `.claude.json`), so this
 * is the sole harness that can go stale; single-path harnesses are detected
 * exactly when their expected path exists and so are never flagged.
 */
function detectStaleHarnessConfigPaths(
  detectedHarnesses: Set<HarnessId>,
): StaleHarnessConfigPath[] {
  const stale: StaleHarnessConfigPath[] = []

  for (const harness of HARNESSES) {
    if (!harness.detection || !detectedHarnesses.has(harness.id)) continue

    const [expectedPath, ...secondaryPaths] =
      harness.detection.globalConfigPaths

    // A single-path harness is detected exactly when its expected path exists,
    // so it can never be "detected but expected-path-absent". Skip it: probing
    // would only ever confirm the path is present.
    if (expectedPath === undefined || secondaryPaths.length === 0) continue

    if (fs.existsSync(path.join(HOME_DIR, expectedPath))) continue

    const presentPaths = harness.detection.globalConfigPaths.filter(
      (relative) => fs.existsSync(path.join(HOME_DIR, relative)),
    )

    stale.push({
      harnessId: harness.id,
      label: harness.label,
      expectedPath,
      presentPaths,
    })
  }

  return stale
}

/**
 * Known harness surfaces. Each harness has a fixed convention for where
 * it reads instructions and skills. The canonical surface is always `AGENTS.md`
 * and `.agents/skills/`; harness entries here describe the bridges needed for
 * tools that read from different paths.
 */

/** One managed instruction bridge an harness owns. */
type HarnessInstructionBridge = {
  /** Ledger id embedding this bridge's independent surface id. */
  ledgerId: string
  /** File path for the instruction bridge, relative to repo root. */
  path: string
}

/** One managed skills-symlink bridge an harness owns. */
type HarnessSkillsBridge = {
  /** Ledger id embedding this bridge's independent surface id. */
  ledgerId: string
  /** Symlink path for the skills bridge, relative to repo root. */
  path: string
  /** Symlink target, relative to the symlink's parent directory. */
  target: string
}

/**
 * Every bridge surface an harness owns, as rows. An harness may declare several
 * instruction bridges; planning consumes the rows directly rather than a single
 * nullable field, so a second bridge is materialized instead of silently
 * dropped.
 */
type HarnessBridges = {
  instructions: HarnessInstructionBridge[]
  /**
   * The instruction files a config in the home folder writes instead, with
   * paths relative to the home folder.
   */
  homeInstructions: HarnessInstructionBridge[]
  skills: HarnessSkillsBridge[]
  /** How to detect this harness is installed on the system. */
  detect: () => boolean
}

/**
 * The ledger id for an instruction bridge surface. Derived from the surface's
 * own `surfaceId`, decoupled from the adapter id so one adapter can own several
 * instruction bridges.
 */
function instructionLedgerId(surfaceId: string): string {
  return `instructions:${surfaceId}`
}

/**
 * The ledger id for the home instruction file of a surface, kept apart from
 * its project file so a home config never claims a project record.
 */
function homeInstructionLedgerId(surfaceId: string): string {
  return `instructions-home:${surfaceId}`
}

/**
 * The ledger id for a skills bridge surface. Derived from the surface's own
 * `surfaceId`, decoupled from the adapter id. */
function skillsLedgerId(surfaceId: string): string {
  return `skills-bridge:${surfaceId}`
}

/**
 * Registry of supported harness surfaces, bridge paths, and auto-detection
 * rules. Keyed by HarnessId for every harness that owns a bridge surface (an
 * instruction bridge or a skills bridge); the same key the root `harnesses` gate
 * and the MCP planner use.
 */
function projectHarnessBridges(
  harnesses: readonly Harness[],
): Record<string, HarnessBridges> {
  return Object.fromEntries(
    harnesses.flatMap((harness) => {
      const homeInstructions = instructionSurfaces(harness).flatMap((surface) =>
        surface.homePath === null
          ? []
          : [
              {
                ledgerId: homeInstructionLedgerId(surface.surfaceId),
                path: surface.homePath,
              },
            ],
      )

      if (!harnessNeedsBridge(harness) && homeInstructions.length === 0) {
        return []
      }

      const skills = skillsSurfaces(harness)
      const bridgeInstructionSurfaces = instructionSurfaces(harness).filter(
        (surface) => surface.path !== 'AGENTS.md',
      )

      return [
        [
          harness.id,
          {
            instructions: bridgeInstructionSurfaces.map((surface) => ({
              ledgerId: instructionLedgerId(surface.surfaceId),
              path: surface.path,
            })),
            homeInstructions,
            skills: skills.map((surface) => ({
              ledgerId: skillsLedgerId(surface.surfaceId),
              path: surface.path,
              target: surface.target,
            })),
            detect: () => isHarnessInstalled(harness.detection),
          },
        ],
      ]
    }),
  )
}

const HARNESS_BRIDGES: Record<string, HarnessBridges> =
  projectHarnessBridges(HARNESSES)

/**
 * Whether a harness is active and why: `config` when a root `harnesses` entry
 * sets it, otherwise `detected` or `undetected` from host detection.
 */
type HarnessResolution = {
  active: boolean
  reason: 'config' | 'detected' | 'undetected'
}

/** The {@link HarnessResolution} reason for a gate source. */
function gateReason(source: GateSource): HarnessResolution['reason'] {
  if (source === 'explicit') return 'config'
  if (source === 'detected') return 'detected'

  return 'undetected'
}

/**
 * Resolves which harness bridges are active from the unified root `harnesses`
 * gate and the detected-harness set. A bridge has no intrinsic precondition, so
 * it is active exactly when its harness's gate is enabled. An explicit `harnesses` entry reports reason "config"; a
 * harness following detection reports "detected" or "undetected".
 */
function resolveHarnesses(
  harnesses: Record<string, HarnessPreference>,
  detectedHarnesses: Set<HarnessId>,
): Record<string, HarnessResolution> {
  const result: Record<string, HarnessResolution> = {}

  for (const harness of HARNESSES) {
    const gate = resolveHarnessGate(
      harness.id,
      harnesses,
      detectedHarnesses.has(harness.id),
    )

    result[harness.id] = {
      active: gate.value === 'enabled',
      reason: gateReason(gate.source),
    }
  }

  return result
}

/**
 * Reports whether something other than a regular file occupies a path, such as
 * a symlink or a directory, without following a link. Agentplan cannot prove
 * ownership of these, so it never writes over or removes them.
 */
function isNonRegularEntry(absolutePath: string): boolean {
  try {
    return !fs.lstatSync(absolutePath).isFile()
  } catch {
    return false
  }
}

/**
 * Plans the harness surface artifacts (instruction bridges and skills bridge
 * symlinks) as engine operations plus the ledger entries proving ownership of
 * what this run will create. All disk reads happen here at plan time; the
 * executor re-proves ownership at write time.
 *
 * Ownership rules, mirroring the MCP planner:
 * - A ledger entry is the authority. Content matching it may be rewritten;
 *   content that drifted from it is preserved with a warning.
 * - Exact desired bytes are adopted with or without a ledger entry, so a run
 *   that stopped before its lock write recovers on the next one. The executor
 *   verifies that match.
 * - Without a ledger entry, an instruction file that starts with the generated
 *   header is Agentplan's only when there is no lock at all, so a checkout
 *   without its lock keeps updating; the write records the hash. Once a lock
 *   exists, only its records prove ownership, because a header-marked file it
 *   does not record may hold the user's edits.
 * - Without a ledger entry, a bridge file is the user's and is left alone. If
 *   it starts with the generated header it is reported as preserved, since it
 *   looks like Agentplan's output; otherwise it is left alone silently.
 *   AGENTS.md is the main output, so an unprovable AGENTS.md is reported as
 *   blocked instead.
 * - A symlink already pointing at the desired target is adopted; one pointing
 *   at its recorded target is retargeted; anything else is the user's.
 */
function planHarnessArtifacts({
  rootDir,
  canonicalContent,
  dryRun,
  instructionContentByHarness,
  harnesses,
  previousArtifacts,
  trustsGeneratedHeader,
}: {
  rootDir: string
  canonicalContent: string
  dryRun: boolean
  instructionContentByHarness: Record<HarnessId, string>
  harnesses: Record<string, HarnessResolution>
  previousArtifacts: OwnedArtifact[]
  /**
   * Whether an unrecorded instruction file with the generated header may be
   * adopted. True only when there is no lock file, because once a lock exists
   * only its records prove ownership.
   */
  trustsGeneratedHeader: boolean
}): {
  operations: ArtifactOperations
  ledger: OwnedArtifact[]
  diagnostics: Diagnostic[]
  instructionOwnership: InstructionOwnership
} {
  const operations = emptyOperations()
  const ledger: OwnedArtifact[] = []
  const diagnostics: Diagnostic[] = []
  const instructionOwnership: InstructionOwnership = { prior: [], desired: [] }
  const previousById = new Map(
    previousArtifacts.map((entry) => [entry.id, entry]),
  )
  const instructionFiles = planInstructionFiles({
    rootDir,
    canonicalContent,
    instructionContentByHarness,
    harnesses,
  })

  diagnostics.push(...instructionFiles.diagnostics)

  for (const file of instructionFiles.files) {
    planInstructionCopy({
      active: file.active,
      dryRun,
      agentsContent: file.content,
      ownership: instructionOwnership,
      ledgerId: file.ledgerId,
      operations,
      previous:
        previousById.get(file.ledgerId) ??
        (file.bridge
          ? harnessFileClaim(previousArtifacts, file.bridge)
          : undefined),
      trustsGeneratedHeader,
      relativePath: file.relativePath,
      rootDir,
      diagnostics,
    })
  }

  for (const [name, resolution] of Object.entries(harnesses)) {
    for (const bridge of HARNESS_BRIDGES[name]?.skills ?? []) {
      planSkillsBridge({
        active: resolution.active,
        ledger,
        ledgerId: bridge.ledgerId,
        operations,
        previous: previousById.get(bridge.ledgerId),
        relativePath: bridge.path,
        rootDir,
        target: bridge.target,
        diagnostics,
      })
    }
  }

  return { operations, ledger, diagnostics, instructionOwnership }
}

/**
 * One instruction file a config plans: whether it should exist and the text it
 * holds. `bridge` is set for a home config's own home files, which may take
 * over a copy an old `sources.harnessFiles` entry made there.
 */
type InstructionFileTarget = {
  ledgerId: string
  relativePath: string
  active: boolean
  content: string
  bridge: HarnessInstructionBridge | null
}

/**
 * Which instruction files a config keeps and what each holds: AGENTS.md and
 * every agent's instruction files, active or not, so inactive ones are removed.
 * Generate writes from this and doctor checks the lock against it, so both
 * agree on the text of a file that a home link reads.
 *
 * A config in the home folder writes each agent's home instruction file. No
 * agent reads a shared home AGENTS.md, so the project files are inactive there,
 * unless a home link reads them ({@link homeLinkedFilePlan}).
 */
function planInstructionFiles({
  rootDir,
  canonicalContent,
  instructionContentByHarness,
  harnesses,
}: {
  rootDir: string
  canonicalContent: string
  instructionContentByHarness: Record<HarnessId, string>
  harnesses: Record<string, HarnessResolution>
}): { files: InstructionFileTarget[]; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = []
  const atHome = isHomeFolder(rootDir)
  const caseInsensitive = atHome && isCaseInsensitiveFilesystem(rootDir)
  const homeReadersByTarget = atHome
    ? homeLinkReaders(rootDir, harnesses, caseInsensitive)
    : new Map<string, HomeLinkReader[]>()
  // Whether to keep a file and its text. `owner` is the agent the file
  // belongs to when that agent is active here, or null.
  const linkedFile = (
    relativePath: string,
    owner: HarnessId | null,
    ownerContent: string,
  ): { active: boolean; content: string } => {
    const readers = atHome
      ? (homeReadersByTarget.get(
          fileKey(
            realPathOfFile(path.join(rootDir, relativePath)),
            caseInsensitive,
          ),
        ) ?? [])
      : []
    const plan = homeLinkedFilePlan({
      relativePath,
      owner,
      readers,
      contentFor: (harnessId) => instructionContentByHarness[harnessId],
      sharedContent: canonicalContent,
    })

    diagnostics.push(...plan.diagnostics)

    return {
      active: owner !== null || readers.length > 0,
      content: plan.content ?? ownerContent,
    }
  }
  const agentsFile = atHome
    ? linkedFile('AGENTS.md', null, canonicalContent)
    : { active: true, content: canonicalContent }
  const files: InstructionFileTarget[] = [
    {
      ledgerId: CANONICAL_INSTRUCTIONS_ID,
      relativePath: 'AGENTS.md',
      ...agentsFile,
      bridge: null,
    },
  ]

  for (const [name, resolution] of Object.entries(harnesses)) {
    const surface = HARNESS_BRIDGES[name]

    if (atHome && resolution.active && !surface?.homeInstructions.length) {
      diagnostics.push(homeInstructionsNoneNotice(name))
    }

    if (!surface) continue

    const homeBridges = new Set(surface.homeInstructions)

    for (const bridge of [...surface.instructions, ...homeBridges]) {
      // Home files belong to a home config, the others to a project config.
      const belongsHere = atHome === homeBridges.has(bridge)
      const owner =
        resolution.active && belongsHere ? (name as HarnessId) : null
      // Another agent's link may keep the file even when its own agent is
      // disabled or the file belongs to a project config.
      const file = linkedFile(
        bridge.path,
        owner,
        instructionContentByHarness[name as HarnessId],
      )

      files.push({
        ledgerId: bridge.ledgerId,
        relativePath: bridge.path,
        ...file,
        bridge: atHome && homeBridges.has(bridge) ? bridge : null,
      })
    }
  }

  return { files, diagnostics }
}

/**
 * A `sources.harnessFiles` record for a home instruction file, recast as that
 * file's claim. A home config may no longer copy a harness file there, so the
 * home instruction file takes the file over in the same run instead of treating
 * it as the user's.
 */
function harnessFileClaim(
  previousArtifacts: OwnedArtifact[],
  bridge: HarnessInstructionBridge,
): OwnedArtifact | undefined {
  const record = previousArtifacts.find(
    (entry) =>
      entry.kind === 'harness-file' &&
      reservedPathKey(entry.path) === reservedPathKey(bridge.path),
  )

  if (record?.kind !== 'harness-file') return undefined

  return {
    id: bridge.ledgerId,
    kind: 'file',
    path: bridge.path,
    contentHash: record.contentHash,
  }
}

/**
 * An active agent that reads another file through the user's own link at its
 * home instruction path, such as Codex through ~/.codex/AGENTS.md linking to
 * ~/AGENTS.md. `linkPath` is home-relative.
 */
type HomeLinkReader = { harnessId: HarnessId; linkPath: string }

/**
 * Maps each file that a user's own link at an active home instruction path
 * points to, by its real path, to every agent reading it that way. agentplan
 * leaves such links alone, so the files they read must be kept and filled.
 */
function homeLinkReaders(
  rootDir: string,
  harnesses: Record<string, HarnessResolution>,
  caseInsensitive: boolean,
): Map<string, HomeLinkReader[]> {
  const readers = new Map<string, HomeLinkReader[]>()

  for (const [name, resolution] of Object.entries(harnesses)) {
    if (!resolution.active) continue

    for (const bridge of HARNESS_BRIDGES[name]?.homeInstructions ?? []) {
      const linkPath = path.join(rootDir, bridge.path)

      if (readLinkTargetIfPresent(linkPath) === null) continue

      const key = fileKey(linkChainEnd(linkPath), caseInsensitive)
      const reader = { harnessId: name as HarnessId, linkPath: bridge.path }

      readers.set(key, [...(readers.get(key) ?? []), reader])
    }
  }

  return readers
}

/**
 * Which text a file read through home links gets, and what to tell the user.
 * The file's own active agent decides its text. Without one, the readers'
 * text goes in when they all need the same, and only the shared text when
 * they differ. Every reader that ends up with text other than its own gets a
 * warning, since a link cannot give two agents different text.
 *
 * Example: Claude Code disabled and ~/.codex/AGENTS.md linking to
 * ~/.claude/CLAUDE.md keeps that file with Codex's text. With Claude Code
 * enabled the file keeps Claude Code's text, and Codex is warned when that
 * differs from its own.
 *
 * `content` is null when nothing reads the file through a link, so its own
 * agent's text applies as usual.
 */
function homeLinkedFilePlan({
  relativePath,
  owner,
  readers,
  contentFor,
  sharedContent,
}: {
  relativePath: string
  owner: HarnessId | null
  readers: HomeLinkReader[]
  contentFor: (harnessId: HarnessId) => string
  sharedContent: string
}): { content: string | null; diagnostics: Diagnostic[] } {
  if (readers.length === 0) return { content: null, diagnostics: [] }

  const diagnostics: Diagnostic[] = []
  const readerContents = new Set(
    readers.map((reader) => contentFor(reader.harnessId)),
  )
  let content: string

  if (owner !== null) {
    content = contentFor(owner)
  } else {
    // A file kept only for links: say so, since agentplan would remove it.
    for (const reader of readers) {
      diagnostics.push(
        notice(
          'home-instructions-linked',
          `${reader.linkPath} links to ${relativePath}, so agentplan keeps ${relativePath} instead of removing it. To have agentplan write ${reader.linkPath} itself, remove the link and run agentplan generate.`,
        ),
      )
    }
    content = readerContents.size === 1 ? [...readerContents][0] : sharedContent
  }

  const holder =
    owner !== null
      ? `${harnessLabel(owner)}'s instructions`
      : 'only the text every agent gets'

  for (const reader of readers) {
    if (contentFor(reader.harnessId) === content) continue

    diagnostics.push(
      diagWarning(
        'home-instructions-link-mismatch',
        `${harnessLabel(reader.harnessId)} reads ${relativePath} through the link at ${reader.linkPath}, but that file holds ${holder}, not ${harnessLabel(reader.harnessId)}'s. To give ${harnessLabel(reader.harnessId)} its own, remove the link and run agentplan generate.`,
      ),
    )
  }

  return { content, diagnostics }
}

/**
 * The file at the end of a chain of links, such as ~/.codex/AGENTS.md to
 * ~/.agents/AGENTS.md to ~/AGENTS.md. The chain is followed even when its last
 * file is missing; a cycle stops after a fixed number of steps.
 */
function linkChainEnd(linkPath: string): string {
  try {
    return fs.realpathSync(linkPath)
  } catch {
    let current = linkPath

    for (let step = 0; step < 40; step += 1) {
      const target = readLinkTargetIfPresent(current)

      if (target === null) break
      current = path.resolve(path.dirname(current), target)
    }

    return realPathOfFile(current)
  }
}

/** A path as the file system compares it: lower case when it ignores case. */
function fileKey(filePath: string, caseInsensitive: boolean): string {
  return caseInsensitive ? filePath.toLowerCase() : filePath
}

/**
 * The real path of a file whose folder exists, even when the file itself does
 * not, so a link and the path it names compare equal.
 */
function realPathOfFile(filePath: string): string {
  try {
    return path.join(
      fs.realpathSync(path.dirname(filePath)),
      path.basename(filePath),
    )
  } catch {
    return filePath
  }
}

/**
 * The notice for an enabled agent with no user-level instruction file on disk,
 * such as Cursor, which keeps user rules in its settings screen. A config in
 * the home folder writes no instructions for it.
 */
function homeInstructionsNoneNotice(harnessId: string): Diagnostic {
  return notice(
    'home-instructions-none',
    `${harnessLabel(harnessId)} has no user-level instruction file on disk, so this config writes no instructions for it.`,
  )
}

/**
 * The warning for an instruction file generate leaves in place because it
 * cannot prove Agentplan wrote the bytes on disk.
 */
function preservedBridgeWarning(relativePath: string): Diagnostic {
  return diagWarning(
    'bridge-preserve-drifted',
    `Preserving existing ${relativePath} because ownership could not be verified`,
    {
      source: relativePath,
      fix: {
        kind: 'note',
        text: 'Copy any edits you want to keep into an instruction source, then move the file aside and rerun agentplan generate.',
      },
    },
  )
}

/**
 * The warning for an instruction bridge, such as CLAUDE.md, that holds a file
 * agentplan did not write. agentplan leaves the file alone, so that harness
 * reads it instead of the instructions built from the config's sources.
 */
function unownedBridgeWarning(relativePath: string): Diagnostic {
  return diagWarning(
    'bridge-unowned',
    `${relativePath} was not written by agentplan, so its harness does not get the generated instructions`,
    {
      source: relativePath,
      fix: {
        kind: 'note',
        text: 'Move its content into an instruction source, delete the file, and rerun agentplan generate.',
      },
    },
  )
}

function planInstructionCopy({
  active,
  dryRun,
  agentsContent,
  ownership,
  ledgerId,
  operations,
  previous,
  trustsGeneratedHeader,
  relativePath,
  rootDir,
  diagnostics,
}: {
  active: boolean
  dryRun: boolean
  agentsContent: string
  ownership: InstructionOwnership
  ledgerId: string
  operations: ArtifactOperations
  previous: OwnedArtifact | undefined
  trustsGeneratedHeader: boolean
  relativePath: string
  rootDir: string
  diagnostics: Diagnostic[]
}): void {
  const absolutePath = path.join(rootDir, relativePath)
  const existing = readFileIfPresent(absolutePath)
  const previousHash =
    previous?.kind === 'file' && previous.path === relativePath
      ? previous.contentHash
      : undefined
  const isCanonical = ledgerId === CANONICAL_INSTRUCTIONS_ID
  const isNonRegular = isNonRegularEntry(absolutePath)

  // A symlink or directory at a bridge path is the user's: Agentplan cannot
  // own one, so it leaves the path alone and, by not carrying the claim
  // forward, stops managing a bridge the user replaced. AGENTS.md is the main
  // output, so a non-file there is reported as blocked further down instead.
  if (!isCanonical && isNonRegular) {
    if (previousHash !== undefined) {
      diagnostics.push(
        diagWarning(
          'bridge-user-replaced',
          `${relativePath} is no longer a regular file, so Agentplan stopped managing it`,
          {
            source: relativePath,
            fix: {
              kind: 'note',
              text: 'Remove it and run generate if Agentplan should write it again.',
            },
          },
        ),
      )
    }
    return
  }

  if (previous?.kind === 'file' && previous.path === relativePath) {
    ownership.prior.push(previous)
  }

  const ownedEntry: Extract<OwnedArtifact, { kind: 'file' }> = {
    id: ledgerId,
    path: relativePath,
    kind: 'file',
    contentHash: hashText(agentsContent),
  }

  if (active) {
    // Desired bytes already on disk are settled whatever hash the ledger holds.
    // Claiming them changes nothing the user wrote, and it is how a run that
    // stopped between its file writes and its lock write recovers.
    const isSettled = existing === agentsContent

    // A read-only preview omits settled writes. Real runs still send these
    // through the executor so adopting unchanged bytes requires a live proof.
    if (dryRun && isSettled) return

    const headerHash =
      trustsGeneratedHeader && existing?.startsWith(GENERATED_HEADER)
        ? hashText(existing)
        : undefined
    const recordHash = previousHash ?? headerHash

    // A bridge file Agentplan never recorded is the user's, unless it already
    // holds the desired bytes. Either way the user is told why it stays: one
    // that starts with the generated header looks like Agentplan's output, such
    // as a bridge a 1.x run wrote; one without it hides the generated
    // instructions from its harness.
    const isUnownedBridge =
      !isCanonical && recordHash === undefined && existing !== null
    if (isUnownedBridge && !isSettled) {
      diagnostics.push(
        existing.startsWith(GENERATED_HEADER)
          ? preservedBridgeWarning(relativePath)
          : unownedBridgeWarning(relativePath),
      )
      return
    }

    const proofHash = isSettled
      ? ownedEntry.contentHash
      : (recordHash ?? ownedEntry.contentHash)
    const isBlocked =
      isNonRegular || (existing !== null && hashText(existing) !== proofHash)

    // A preview lists only writes the real run can make.
    if (!(dryRun && isBlocked)) {
      operations.writes.push({
        rootRelativePath: relativePath,
        content: agentsContent,
        previousContentHash: proofHash,
      })
      ownership.desired.push(ownedEntry)
    }
    if (isBlocked) diagnostics.push(preservedBridgeWarning(relativePath))
    return
  }

  // A disabled bridge is removed only while it still holds the recorded bytes,
  // or is already gone so the claim can be dropped. An edited bridge stays the
  // user's and keeps its claim.
  if (previousHash === undefined) return
  if (existing !== null && hashText(existing) !== previousHash) return
  // An already-deleted bridge needs no removal; only a real run drops its claim.
  if (existing === null && dryRun) return

  operations.removals.push({
    rootRelativePath: relativePath,
    previousContentHash: previousHash,
    prune: false,
  })
}

/**
 * Warns that a skills bridge path holds something agentplan did not create: a
 * folder, a file, or a symlink it cannot prove it made. agentplan leaves it
 * alone. The agent reads whatever is there, which may not be the generated
 * skills.
 */
function occupiedSkillsBridgeWarning(
  relativePath: string,
  target: string,
): Diagnostic {
  return diagWarning(
    'bridge-skills-occupied',
    `${relativePath} is not agentplan's link to ${target}, so agentplan left it alone`,
    {
      source: relativePath,
      fix: {
        kind: 'note',
        text: `For agentplan to manage this link, move anything you keep in ${relativePath} into a skill source, remove it, then run agentplan generate.`,
      },
    },
  )
}

function planSkillsBridge({
  active,
  diagnostics,
  ledger,
  ledgerId,
  operations,
  previous,
  relativePath,
  rootDir,
  target,
}: {
  active: boolean
  diagnostics: Diagnostic[]
  ledger: OwnedArtifact[]
  ledgerId: string
  operations: ArtifactOperations
  previous: OwnedArtifact | undefined
  relativePath: string
  rootDir: string
  target: string
}): void {
  const absolutePath = path.join(rootDir, relativePath)
  // Only the recorded target proves a link is agentplan's.
  const acceptedTargets =
    previous?.kind === 'symlink' ? [previous.linkTarget] : []

  const currentTarget = readLinkTargetIfPresent(absolutePath)
  const ownedEntry: OwnedArtifact = {
    id: ledgerId,
    path: relativePath,
    kind: 'symlink',
    linkTarget: target,
  }

  if (active) {
    if (currentTarget === target) {
      ledger.push(ownedEntry)

      return
    }

    if (currentTarget === null && fs.existsSync(absolutePath)) {
      // A non-symlink occupying the bridge path is the user's.
      diagnostics.push(occupiedSkillsBridgeWarning(relativePath, target))

      return
    }

    if (currentTarget !== null && !acceptedTargets.includes(currentTarget)) {
      // A symlink the user pointed somewhere else stays theirs.
      diagnostics.push(occupiedSkillsBridgeWarning(relativePath, target))

      return
    }

    operations.linkWrites.push({
      rootRelativePath: relativePath,
      target,
      acceptedTargets,
    })
    ledger.push(ownedEntry)

    return
  }

  if (currentTarget === null) return
  const removableTargets = [target, ...acceptedTargets]

  if (removableTargets.includes(currentTarget)) {
    operations.linkRemovals.push({
      rootRelativePath: relativePath,
      acceptedTargets: removableTargets,
    })
  }
}

function readFileIfPresent(absolutePath: string): string | null {
  try {
    if (!fs.lstatSync(absolutePath).isFile()) return null
    return fs.readFileSync(absolutePath, 'utf8')
  } catch {
    return null
  }
}

function readLinkTargetIfPresent(absolutePath: string): string | null {
  try {
    return fs.readlinkSync(absolutePath)
  } catch {
    return null
  }
}

export {
  HARNESS_BRIDGES,
  occupiedSkillsBridgeWarning,
  readLinkTargetIfPresent,
  gateReason,
  type HarnessResolution,
  type InstructionFileTarget,
  type StaleHarnessConfigPath,
  detectStaleHarnessConfigPaths,
  isHarnessInstalled,
  planHarnessArtifacts,
  planInstructionFiles,
  preservedBridgeWarning,
  projectHarnessBridges,
  resolveHarnesses,
  unownedBridgeWarning,
}
