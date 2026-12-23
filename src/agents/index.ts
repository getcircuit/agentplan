import path from 'node:path'

import {
  canonicalizeRootRelativePath,
  isContainedRelativePath,
} from '../paths.ts'
import { CANONICAL_AGENTS_FILENAME } from './contract.ts'
import type {
  Harness,
  HarnessId,
  HarnessSurfaceRow,
  CustomAgentsSurface,
  InstructionSurface,
  McpSurface,
  SettingsSurface,
  SkillsSurface,
  Surface,
} from './contract.ts'

import { harness as opencodeHarness } from './opencode.ts'
import { harness as claudeCodeHarness } from './claude-code.ts'
import { harness as codexHarness } from './codex/index.ts'
import { harness as cursorHarness } from './cursor.ts'
import { harness as junieHarness } from './junie.ts'
import { harness as geminiHarness } from './gemini.ts'
import { harness as copilotHarness } from './copilot.ts'
import { harness as piHarness } from './pi.ts'
import { harness as antigravityHarness } from './antigravity.ts'

const HARNESSES: Harness[] = [
  opencodeHarness,
  claudeCodeHarness,
  codexHarness,
  cursorHarness,
  junieHarness,
  geminiHarness,
  copilotHarness,
  piHarness,
  antigravityHarness,
]

/**
 * Every registered harness id. The root `harnesses` gate spans all surfaces a
 *  harness owns, so gate validation and the schema enum key off this, not the
 *  MCP-only subset.
 */
const HARNESS_IDS = HARNESSES.map((harness) => harness.id)

const HARNESS_ID_SET: ReadonlySet<string> = new Set<string>(HARNESS_IDS)

/** Every declared surface paired with the adapter that owns and gates it. */
function surfaceRows(
  harnesses: readonly Harness[] = HARNESSES,
): HarnessSurfaceRow[] {
  return harnesses.flatMap((harness) =>
    harness.surfaces.map((surface) => ({ harness, surface })),
  )
}

/**
 * Narrows an arbitrary string (e.g. a lock harness key, which can carry any
 * value) to a registered HarnessId. Lets readers filter unknown keys instead of
 * blindly casting a string to HarnessId.
 */
function isHarnessId(value: string): value is HarnessId {
  return HARNESS_ID_SET.has(value)
}

/**
 * Every mcp surface across all harnesses, in registry order. The single source for
 * the owned-entry planner, the lock/list/doctor projections, and the schema
 * harness enum.
 */
function mcpSurfaces(
  harnesses: readonly Harness[] = HARNESSES,
): HarnessSurfaceRow<McpSurface>[] {
  return surfaceRows(harnesses).filter(
    (row): row is HarnessSurfaceRow<McpSurface> => row.surface.kind === 'mcp',
  )
}

/**
 * Resolves one MCP surface by its registry identity.
 *
 * @throws When no registered MCP surface has that identity.
 */
function getMcpSurface(surfaceId: string): McpSurface {
  const row = mcpSurfaces().find(
    ({ surface }) => surface.surfaceId === surfaceId,
  )

  if (!row) {
    throw new Error(`unknown Agentplan MCP surface: ${surfaceId}`)
  }

  return row.surface
}

/**
 * Every settings surface across all harnesses, in registry order. The single source
 * for the derived `SETTINGS_TARGETS` list (`src/settings/settings-targets.ts`),
 * which projects each row into the settings-target shape and computes reserved
 * keys by a by-path scan over the mcp surfaces.
 */
function settingsSurfaces(
  harnesses: readonly Harness[] = HARNESSES,
): HarnessSurfaceRow<SettingsSurface>[] {
  return surfaceRows(harnesses).filter(
    (row): row is HarnessSurfaceRow<SettingsSurface> =>
      row.surface.kind === 'settings',
  )
}

/** Instruction surfaces an harness declares, in registry order. */
function instructionSurfaces(harness: Harness): InstructionSurface[] {
  return harness.surfaces.filter(
    (surface): surface is InstructionSurface => surface.kind === 'instruction',
  )
}

/** Skills bridge surfaces an harness declares, in registry order. */
function skillsSurfaces(harness: Harness): SkillsSurface[] {
  return harness.surfaces.filter(
    (surface): surface is SkillsSurface => surface.kind === 'skills',
  )
}

/** The mcp surfaces an harness declares, in registry order. */
function harnessMcpSurfaces(harness: Harness): McpSurface[] {
  return harness.surfaces.filter(
    (surface): surface is McpSurface => surface.kind === 'mcp',
  )
}

/** Every customAgents surface across all harnesses, in registry order. */
function customAgentsSurfaces(
  harnesses: readonly Harness[] = HARNESSES,
): HarnessSurfaceRow<CustomAgentsSurface>[] {
  return surfaceRows(harnesses).filter(
    (row): row is HarnessSurfaceRow<CustomAgentsSurface> =>
      row.surface.kind === 'customAgents',
  )
}

const MCP_HARNESS_IDS = [
  ...new Set(mcpSurfaces().map(({ harness }) => harness.id)),
]

function getHarness(id: HarnessId): Harness {
  const harness = HARNESSES.find((candidate) => candidate.id === id)

  if (!harness) {
    throw new Error(`unknown Agentplan harness: ${id}`)
  }

  return harness
}

/**
 * The human-facing name for an harness id, falling back to the id itself for an
 * id outside the registry (a harness gate can name an unknown harness). Keeps
 * presentation in one place so no surface hard-codes "Claude Code".
 */
function harnessLabel(id: string): string {
  return HARNESSES.find((candidate) => candidate.id === id)?.label ?? id
}

/**
 * The non-canonical instruction paths agentplan writes as bridges for this
 * harness, in registry order. Empty when the harness reads the canonical AGENTS.md
 * directly. An harness may own several instruction bridges.
 */
function harnessBridgeInstructionPaths(harness: Harness): string[] {
  return instructionSurfaces(harness)
    .filter((surface) => surface.path !== CANONICAL_AGENTS_FILENAME)
    .map((surface) => surface.path)
}

/**
 * Every home instruction file a config in the home folder writes, relative to
 * the home folder, such as `.codex/AGENTS.md`.
 */
function homeInstructionPaths(): string[] {
  return [
    ...new Set(
      HARNESSES.flatMap((harness) => instructionFilesAt(harness, true)),
    ),
  ]
}

/**
 * Whether a root-relative path names a home instruction file in any spelling,
 * such as `./.codex/agents.md` for `.codex/AGENTS.md`. Paths compare
 * canonical and lowercased, like `reservedPathKey`: macOS and Windows volumes
 * ignore case, and on a case-sensitive volume the fold only over-matches, which
 * refuses a harness file there rather than touching a home instruction file.
 */
function isHomeInstructionPath(relativePath: string): boolean {
  const key = (candidate: string) =>
    canonicalizeRootRelativePath(candidate).toLowerCase()

  return homeInstructionPaths().some(
    (homePath) => key(homePath) === key(relativePath),
  )
}

/**
 * The home instruction path that a root-relative path names as the same file,
 * or null. Spellings like `./.codex/AGENTS.md` match; letter case matches only
 * on a volume that ignores it, since on a case-sensitive volume
 * `.codex/agents.md` is a different file. Use this, not
 * {@link isHomeInstructionPath}, where a match hands a file's ownership over.
 */
function homeInstructionPathOf(
  relativePath: string,
  caseInsensitive: boolean,
): string | null {
  const key = (candidate: string) => {
    const canonical = canonicalizeRootRelativePath(candidate)

    return caseInsensitive ? canonical.toLowerCase() : canonical
  }

  return (
    homeInstructionPaths().find(
      (homePath) => key(homePath) === key(relativePath),
    ) ?? null
  )
}

/**
 * A source can target a harness only if it reads at least one instruction
 * file here and every file is exclusive to it. AGENTS.md is always shared.
 */
function ownInstructionFileHarnesses(
  atHome: boolean,
  harnesses: readonly Harness[] = HARNESSES,
): HarnessId[] {
  return harnesses
    .filter((harness) => {
      const files = instructionFilesAt(harness, atHome)
      return (
        files.length > 0 &&
        files.every(
          (file) =>
            path.basename(file) !== CANONICAL_AGENTS_FILENAME &&
            !harnesses.some(
              (other) =>
                other !== harness &&
                instructionFilesAt(other, atHome).includes(file),
            ),
        )
      )
    })
    .map((harness) => harness.id)
}

/**
 * The instruction files a harness reads for a config in a project or in the
 * home folder, relative to that folder: `path` in a project, `homePath` at
 * home. Empty for Cursor at home, which keeps user rules in its settings.
 */
function instructionFilesAt(harness: Harness, atHome: boolean): string[] {
  return instructionSurfaces(harness).flatMap((surface) => {
    const file = atHome ? surface.homePath : surface.path

    return file === null ? [] : [file]
  })
}

/**
 * Whether a config in this folder can write the surface.
 */
function appliesAtLocation(
  surface: { homeOnly: boolean },
  atHome: boolean,
): boolean {
  return atHome || !surface.homeOnly
}

/**
 * Where the harness needs an instruction or skills bridge.
 */
function harnessBridgeScope(
  harness: Harness,
): 'none' | 'home-only' | 'project' {
  const skills = skillsSurfaces(harness)
  if (
    harnessBridgeInstructionPaths(harness).length > 0 ||
    skills.some((surface) => appliesAtLocation(surface, false))
  ) {
    return 'project'
  }
  return skills.length > 0 ? 'home-only' : 'none'
}

/**
 * Unique basenames of every ambient instruction surface across all harnesses,
 * sorted for stable output. These are the filenames an AGENTS-convention
 * harness auto-loads from anywhere in the tree, so a skill package that ships
 * one leaks it into every session. Derived from the registry: adding a harness
 * (or its ambient instruction file) updates the reserved-file guard with no
 * parallel list to keep in sync.
 */
function reservedInstructionBasenames(): string[] {
  const basenames = new Set<string>()

  for (const harness of HARNESSES) {
    for (const surface of instructionSurfaces(harness)) {
      if (surface.ambient) {
        basenames.add(path.posix.basename(surface.path))
      }
    }
  }

  return [...basenames].sort()
}

/**
 * True when a path stays inside the Agentplan repo root when joined and written:
 * not absolute, not `~`-home-anchored, and not escaping upward after
 * normalization. Every harness write target is materialized by joining it onto
 * the root, so any of those forms would clobber a file OUTSIDE the repo. Sibling
 * of `isContainedRelativePath`, hardened with the tilde check
 * because a write target that reaches into the user's home is exactly the
 * cross-repo escape this guards against.
 */
function isRepoContainedWritePath(value: string): boolean {
  return !value.startsWith('~') && isContainedRelativePath(value)
}

/**
 * Every path field on a surface that agentplan WRITES to (a file, an instruction bridge,
 * a symlink location, or a native subagent dir), joined onto the repo root at
 * materialization. The exhaustive switch over the surface union forces a new
 * surface kind (or a new write-path field) to be classified here rather than
 * silently escaping the containment guard. A skills surface's `target` is
 * excluded on purpose: it is the symlink's POINTER (legitimately `../.agents/…`),
 * not a location agentplan writes to.
 */
function surfaceWritePaths(surface: Surface): string[] {
  // eslint-disable-next-line default-case -- The return type requires every surface kind to be handled.
  switch (surface.kind) {
    case 'instruction':
      return surface.homePath === null
        ? [surface.path]
        : [surface.path, surface.homePath]
    case 'skills':
      return [surface.path]
    case 'mcp':
      return [surface.artifactPath]
    case 'customAgents':
      return [surface.dir]
    case 'settings':
      // A settings surface materializes into its fixed co-authored file, so its
      // write path is `artifactPath` — mirroring mcp (both are owned-entry files
      // agentplan co-authors, guarded whole-file by OWNED_ENTRY_SURFACE_PATHS).
      return [surface.artifactPath]
    case 'harnessFiles':
      // Attribution only: concrete writes come from sources.harnessFiles and are
      // containment-checked after expansion.
      return []
  }
}

/**
 * Asserts every write-target path in the registry stays inside the repo root.
 * Detection only: it throws a named error the moment a surface declares an
 * absolute, home-anchored, or `..`-escaping write path, so an unvetted
 * cross-repo write target fails loudly at generate time instead of silently
 * clobbering a file in another repo. Every write target is relative to the
 * config's folder, `homePath` included: it is written only when that folder is
 * the home folder. A target outside the config's folder needs its own
 * ownership design first.
 */
function assertRegistryWritePathsContained(): void {
  for (const harness of HARNESSES) {
    for (const surface of harness.surfaces) {
      for (const writePath of surfaceWritePaths(surface)) {
        if (!isRepoContainedWritePath(writePath)) {
          throw new Error(
            `${harness.id} surface declares write path '${writePath}' that escapes the config's folder; a target outside it needs its own ownership design before it can ship safely.`,
          )
        }
      }
    }
  }
}

export {
  HARNESSES,
  HARNESS_IDS,
  MCP_HARNESS_IDS,
  assertRegistryWritePathsContained,
  isRepoContainedWritePath,
  surfaceWritePaths,
  homeInstructionPathOf,
  instructionFilesAt,
  isHomeInstructionPath,
  ownInstructionFileHarnesses,
  harnessLabel,
  homeInstructionPaths,
  harnessMcpSurfaces,
  appliesAtLocation,
  harnessBridgeScope,
  customAgentsSurfaces,
  getHarness,
  getMcpSurface,
  instructionSurfaces,
  isHarnessId,
  mcpSurfaces,
  reservedInstructionBasenames,
  settingsSurfaces,
  skillsSurfaces,
}
