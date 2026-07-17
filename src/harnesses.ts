import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  AGENTS,
  agentNeedsBridge,
  instructionSurfaces,
  skillsSurfaces,
} from './agents/index.ts'
import type { Agent, AgentDetection, AgentId } from './agents/contract.ts'
import { emptyOperations } from './artifacts/materialize.ts'
import type { ArtifactOperations } from './artifacts/materialize.ts'
import type { OwnedArtifact } from './artifacts/ledger.ts'
import { warning as diagWarning } from './diagnostics.ts'
import type { Diagnostic } from './diagnostics.ts'
import { resolveAgentGate } from './gate.ts'
import type { TargetPreference } from './gate.ts'
import { hashText } from './validation.ts'

// The user's home directory is fixed for the process lifetime, so resolve it
// once instead of per detection probe (detection runs across every agent, and
// across several commands per run).
const HOME_DIR = os.homedir()

/**
 * Whether an agent's tool appears installed, based on its declared global config
 * paths under the user's home directory. This is the only host-filesystem probe
 * in the harness layer; the AGENTS registry stays a pure declaration.
 */
function isAgentInstalled(detection: AgentDetection | null): boolean {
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
  agentId: AgentId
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
  detectedAgents: Set<AgentId>,
): StaleHarnessConfigPath[] {
  const stale: StaleHarnessConfigPath[] = []

  for (const agent of AGENTS) {
    if (!agent.detection || !detectedAgents.has(agent.id)) continue

    const [expectedPath, ...secondaryPaths] = agent.detection.globalConfigPaths

    // A single-path harness is detected exactly when its expected path exists,
    // so it can never be "detected but expected-path-absent". Skip it: probing
    // would only ever confirm the path is present.
    if (expectedPath === undefined || secondaryPaths.length === 0) continue

    if (fs.existsSync(path.join(HOME_DIR, expectedPath))) continue

    const presentPaths = agent.detection.globalConfigPaths.filter((relative) =>
      fs.existsSync(path.join(HOME_DIR, relative)),
    )

    stale.push({
      agentId: agent.id,
      label: agent.label,
      expectedPath,
      presentPaths,
    })
  }

  return stale
}

/**
 * Known agent harness surfaces. Each harness has a fixed convention for where
 * it reads instructions and skills. The canonical surface is always `AGENTS.md`
 * and `.agents/skills/`; harness entries here describe the bridges needed for
 * tools that read from different paths.
 */

/** One managed instruction bridge an agent owns. */
type HarnessInstructionBridge = {
  /** Ledger id embedding this bridge's independent surface id. */
  ledgerId: string
  /** File path for the instruction bridge, relative to repo root. */
  path: string
}

/** One managed skills-symlink bridge an agent owns. */
type HarnessSkillsBridge = {
  /** Ledger id embedding this bridge's independent surface id. */
  ledgerId: string
  /** Symlink path for the skills bridge, relative to repo root. */
  path: string
  /** Symlink target, relative to the symlink's parent directory. */
  target: string
}

/**
 * Every bridge surface an agent owns, as rows. An agent may declare several
 * instruction bridges; planning consumes the rows directly rather than a single
 * nullable field, so a second bridge is materialized instead of silently
 * dropped.
 */
type HarnessSurface = {
  instructions: HarnessInstructionBridge[]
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
 * The ledger id for a skills bridge surface. Derived from the surface's own
 * `surfaceId`, decoupled from the adapter id. */
function skillsLedgerId(surfaceId: string): string {
  return `skills-bridge:${surfaceId}`
}

/**
 * Registry of supported harness surfaces, bridge paths, and auto-detection
 * rules. Keyed by AgentId for every agent that owns a bridge surface (an
 * instruction bridge or a skills bridge); the same key the root `targets` gate
 * and the MCP planner use.
 */
function projectHarnesses(
  agents: readonly Agent[],
): Record<string, HarnessSurface> {
  return Object.fromEntries(
    agents.flatMap((agent) => {
      if (!agentNeedsBridge(agent)) {
        return []
      }

      const skills = skillsSurfaces(agent)
      const bridgeInstructionSurfaces = instructionSurfaces(agent).filter(
        (surface) => surface.path !== 'AGENTS.md',
      )

      return [
        [
          agent.id,
          {
            instructions: bridgeInstructionSurfaces.map((surface) => ({
              ledgerId: instructionLedgerId(surface.surfaceId),
              path: surface.path,
            })),
            skills: skills.map((surface) => ({
              ledgerId: skillsLedgerId(surface.surfaceId),
              path: surface.path,
              target: surface.target,
            })),
            detect: () => isAgentInstalled(agent.detection),
          },
        ],
      ]
    }),
  )
}

const HARNESSES: Record<string, HarnessSurface> = projectHarnesses(AGENTS)

/** Whether a harness is active and why (explicit config or auto-detected). */
type HarnessResolution = {
  active: boolean
  reason: 'config' | 'detected'
}

/**
 * Resolves which harness bridges are active from the unified root `targets`
 * gate and the detected-agent set. A bridge has no intrinsic precondition, so
 * it is active exactly when its agent's gate is enabled (see ADR 0002,
 * Constraint A). An explicit `targets` entry reports reason "config"; an
 * agent following detection reports "detected".
 */
function resolveHarnesses(
  targets: Record<string, TargetPreference>,
  detectedAgents: Set<AgentId>,
): Record<string, HarnessResolution> {
  const result: Record<string, HarnessResolution> = {}

  for (const agent of AGENTS) {
    if (!agentNeedsBridge(agent)) {
      continue
    }

    const gate = resolveAgentGate(
      agent.id,
      targets,
      detectedAgents.has(agent.id),
    )

    result[agent.id] = {
      active: gate.value === 'enabled',
      reason: gate.source === 'explicit' ? 'config' : 'detected',
    }
  }

  return result
}

/** Returns the generated header marker used to identify managed instruction files. */
const GENERATED_HEADER =
  '<!-- Generated by agentplan. Do not edit directly. -->'

/**
 * Plans the harness surface artifacts (instruction bridges and skills bridge
 * symlinks) as engine operations plus the ledger entries proving ownership of
 * what this run will create. All disk reads happen here at plan time; the
 * executor re-proves ownership at write time.
 *
 * Ownership rules, mirroring the MCP planner:
 * - A ledger entry is the authority. Content matching it may be rewritten;
 *   content that drifted from it is preserved with a warning.
 * - With no ledger entry, the generated header (or the predecessor script's
 *   header) is a one-time adoption marker: such files are taken over exactly
 *   as earlier versions did. Files without any marker are the user's.
 * - A symlink already pointing at the desired target is adopted; one pointing
 *   at a recorded or legacy managed target is retargeted; anything else is
 *   the user's.
 */
function planHarnessArtifacts({
  rootDir,
  instructionContentByAgent,
  harnesses,
  previousArtifacts,
}: {
  rootDir: string
  instructionContentByAgent: Record<AgentId, string>
  harnesses: Record<string, HarnessResolution>
  previousArtifacts: OwnedArtifact[]
}): {
  operations: ArtifactOperations
  ledger: OwnedArtifact[]
  diagnostics: Diagnostic[]
} {
  const operations = emptyOperations()
  const ledger: OwnedArtifact[] = []
  const diagnostics: Diagnostic[] = []
  const previousById = new Map(
    previousArtifacts.map((entry) => [entry.id, entry]),
  )

  for (const [name, resolution] of Object.entries(harnesses)) {
    const surface = HARNESSES[name]

    if (!surface) continue

    for (const bridge of surface.instructions) {
      planInstructionCopy({
        active: resolution.active,
        agentsContent: instructionContentByAgent[name as AgentId],
        ledger,
        ledgerId: bridge.ledgerId,
        operations,
        previous: previousById.get(bridge.ledgerId),
        relativePath: bridge.path,
        rootDir,
        diagnostics,
      })
    }

    for (const bridge of surface.skills) {
      planSkillsBridge({
        active: resolution.active,
        ledger,
        ledgerId: bridge.ledgerId,
        operations,
        previous: previousById.get(bridge.ledgerId),
        relativePath: bridge.path,
        rootDir,
        target: bridge.target,
      })
    }
  }

  return { operations, ledger, diagnostics }
}

function planInstructionCopy({
  active,
  agentsContent,
  ledger,
  ledgerId,
  operations,
  previous,
  relativePath,
  rootDir,
  diagnostics,
}: {
  active: boolean
  agentsContent: string
  ledger: OwnedArtifact[]
  ledgerId: string
  operations: ArtifactOperations
  previous: OwnedArtifact | undefined
  relativePath: string
  rootDir: string
  diagnostics: Diagnostic[]
}): void {
  const absolutePath = path.join(rootDir, relativePath)
  const existing = readFileIfPresent(absolutePath)
  const previousHash =
    previous?.kind === 'file' ? previous.contentHash : undefined

  const ownedEntry: OwnedArtifact = {
    id: ledgerId,
    path: relativePath,
    kind: 'file',
    contentHash: hashText(agentsContent),
  }

  if (active) {
    if (existing === null) {
      operations.writes.push({
        rootRelativePath: relativePath,
        content: agentsContent,
      })
      ledger.push(ownedEntry)

      return
    }

    // Byte-identical content is adopted regardless of what the ledger
    // remembers; claiming it re-records ownership and self-heals the ledger.
    if (existing === agentsContent) {
      ledger.push(ownedEntry)

      return
    }

    if (previousHash !== undefined) {
      if (hashText(existing) === previousHash) {
        operations.writes.push({
          rootRelativePath: relativePath,
          content: agentsContent,
          previousContentHash: previousHash,
        })
        ledger.push(ownedEntry)

        return
      }

      diagnostics.push(
        diagWarning(
          'bridge-preserve-drifted',
          `Preserving existing ${relativePath} because it changed since Agentplan last wrote it`,
          {
            source: relativePath,
            fix: {
              kind: 'note',
              text: 'Remove the file before regenerating if Agentplan should own it.',
            },
          },
        ),
      )

      return
    }

    if (isAdoptableInstructionFile(existing)) {
      operations.writes.push({
        rootRelativePath: relativePath,
        content: agentsContent,
        previousContentHash: hashText(existing),
      })
      ledger.push(ownedEntry)

      return
    }

    // A file without any marker and without a ledger record is the user's;
    // earlier versions also left these alone, silently.
    return
  }

  if (existing === null) return
  if (previousHash !== undefined && hashText(existing) === previousHash) {
    operations.removals.push({
      rootRelativePath: relativePath,
      previousContentHash: previousHash,
      prune: false,
    })

    return
  }

  if (isAdoptableInstructionFile(existing)) {
    operations.removals.push({
      rootRelativePath: relativePath,
      previousContentHash: hashText(existing),
      prune: false,
    })
  }
}

function planSkillsBridge({
  active,
  ledger,
  ledgerId,
  operations,
  previous,
  relativePath,
  rootDir,
  target,
}: {
  active: boolean
  ledger: OwnedArtifact[]
  ledgerId: string
  operations: ArtifactOperations
  previous: OwnedArtifact | undefined
  relativePath: string
  rootDir: string
  target: string
}): void {
  const absolutePath = path.join(rootDir, relativePath)
  // Earlier versions created this bridge as an absolute link; both spellings
  // are managed and may be retargeted or removed.
  const legacyAbsoluteTarget = path.join(rootDir, '.agents/skills')
  const previousTarget =
    previous?.kind === 'symlink' ? previous.linkTarget : undefined

  const acceptedTargets = [
    ...(previousTarget ? [previousTarget] : []),
    legacyAbsoluteTarget,
  ]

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
      return
    }

    if (currentTarget !== null && !acceptedTargets.includes(currentTarget)) {
      // A symlink the user pointed somewhere else stays theirs.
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
    if (!fs.statSync(absolutePath).isFile()) return null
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

/**
 * Whether a file with no ledger record may be adopted: it carries the
 * generated header or the predecessor reconcile script's header. The header
 * stays in every written bridge as a human courtesy, but once a ledger entry
 * exists the hash is the authority, not the header.
 */
function isAdoptableInstructionFile(content: string): boolean {
  return content.startsWith(GENERATED_HEADER) || isLegacyGeneratedFile(content)
}

/**
 * Detects files generated by the previous reconcile-workspace-surfaces.sh script
 * so agentplan can safely take ownership of them during migration.
 */
function isLegacyGeneratedFile(content: string): boolean {
  return content.startsWith(
    '<!-- Generated by .acme-workspace/bin/reconcile-workspace-surfaces.',
  )
}

export {
  GENERATED_HEADER,
  HARNESSES,
  type HarnessResolution,
  type StaleHarnessConfigPath,
  detectStaleHarnessConfigPaths,
  isAgentInstalled,
  planHarnessArtifacts,
  projectHarnesses,
  resolveHarnesses,
}
