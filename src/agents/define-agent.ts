import path from 'node:path'

import { markdownCustomAgentRenderer } from '../custom-agents/renderers/markdown.ts'
import type {
  Harness,
  HarnessDefinition,
  ConfigDefinition,
  McpSurface,
  OwnedEntryServerMapper,
  SettingsSurface,
  Surface,
} from './contract.ts'

const CANONICAL_SKILLS_DIRECTORY = '.agents/skills'

function surfaceId(harness: HarnessDefinition, id: string | undefined): string {
  return id ?? harness.id
}

function configSurfaces(
  harness: HarnessDefinition,
  config: ConfigDefinition,
): Surface[] {
  if (config.mcp === undefined && config.settingsTarget !== true) {
    throw new Error(
      `${harness.id} config '${config.path}' must declare mcp, settingsTarget, or both`,
    )
  }

  if (config.mcp?.birth !== undefined && config.format !== 'json') {
    throw new Error(
      `${harness.id} config '${config.path}' can declare MCP birth only for JSON`,
    )
  }

  if (config.mcp?.fieldOrder !== undefined && config.format !== 'toml') {
    throw new Error(
      `${harness.id} config '${config.path}' can declare MCP fieldOrder only for TOML`,
    )
  }

  if (
    (config.mcp?.nestedContainerKeys !== undefined ||
      config.mcp?.migrateEntries !== undefined) &&
    config.format !== 'json'
  ) {
    throw new Error(
      `${harness.id} config '${config.path}' can declare nested MCP container keys or entry migrations only for JSON`,
    )
  }

  const id = surfaceId(harness, config.id)
  const surfaces: Surface[] = []

  if (config.mcp !== undefined) {
    const mcp = config.mcp
    const mapServer: OwnedEntryServerMapper =
      mcp.disabled === 'map'
        ? mcp.mapServer
        : (server, name) =>
            server.enabled ? mcp.mapServer(server, name) : undefined

    const entryLocation: McpSurface['entryLocation'] =
      config.format === 'toml'
        ? {
            containerPath: [mcp.containerKey],
            ...(mcp.fieldOrder === undefined
              ? {}
              : { fieldOrder: mcp.fieldOrder }),
            format: 'toml',
          }
        : {
            containerPath: [
              mcp.containerKey,
              ...(mcp.nestedContainerKeys ?? []),
            ],
            ...(mcp.birth === undefined ? {} : { birth: mcp.birth }),
            ...(mcp.migrateEntries === undefined
              ? {}
              : { migrateEntries: mcp.migrateEntries }),
            format: 'json',
          }

    const surface: McpSurface = {
      kind: 'mcp',
      surfaceId: id,
      artifactPath: config.path,
      homeOnly: mcp.homeOnly ?? false,
      entryLocation,
      mapServer,
    }

    if (mcp.diagnostics !== undefined) {
      surface.collectDiagnostics = mcp.diagnostics
    }
    if (mcp.secrets !== undefined) {
      surface.secretReference = mcp.secrets
    }
    if (mcp.doctor !== undefined) {
      surface.doctor = mcp.doctor
    }
    surfaces.push(surface)
  }

  if (config.settingsTarget === true) {
    const surface: SettingsSurface = {
      kind: 'settings',
      surfaceId: id,
      artifactPath: config.path,
      format: config.format,
    }
    surfaces.push(surface)
  }

  return surfaces
}

/**
 * Validates and normalizes one adapter declaration into the internal surface
 * records consumed by planners. Adapters describe native capabilities; this is
 * the only boundary that creates planner identities and mechanical defaults.
 */
function defineHarness<const T extends HarnessDefinition>(
  definition: T,
): Harness {
  const surfaces: Surface[] = [
    ...(definition.surfaces.instructions ?? []).map((instruction) => ({
      kind: 'instruction' as const,
      surfaceId: surfaceId(definition, instruction.id),
      path: instruction.path,
      ambient: instruction.ambient ?? true,
      homePath: instruction.homePath ?? null,
    })),
    ...(definition.surfaces.skills ?? []).map((skills) => ({
      kind: 'skills' as const,
      surfaceId: surfaceId(definition, skills.id),
      path: skills.path,
      homeOnly: skills.homeOnly ?? false,
      target: path.posix.relative(
        path.posix.dirname(skills.path),
        CANONICAL_SKILLS_DIRECTORY,
      ),
    })),
    ...(definition.surfaces.configs ?? []).flatMap((config) =>
      configSurfaces(definition, config),
    ),
    ...(definition.surfaces.customAgents ?? []).map((customAgents) => ({
      kind: 'customAgents' as const,
      surfaceId: surfaceId(definition, customAgents.id),
      dir: customAgents.directory,
      fileSuffix: customAgents.suffix ?? '.md',
      renderer: customAgents.renderer ?? markdownCustomAgentRenderer,
      traits: customAgents.traits,
      crossReadsSurfaceIds: customAgents.reads ?? [],
      ownDirWins: customAgents.ownDirectoryWins ?? true,
      extensionSignal: customAgents.extension ?? null,
    })),
    ...(definition.surfaces.harnessFiles ?? []).map((harnessFiles) => ({
      kind: 'harnessFiles' as const,
      surfaceId: surfaceId(definition, harnessFiles.id),
      root: harnessFiles.root,
    })),
  ]

  const seen = new Set<string>()
  for (const surface of surfaces) {
    const key = `${surface.kind}:${surface.surfaceId}`
    if (seen.has(key)) {
      throw new Error(
        `${definition.id} declares duplicate ${surface.kind} surface id '${surface.surfaceId}'`,
      )
    }
    seen.add(key)
  }

  return {
    id: definition.id,
    label: definition.label,
    detection: definition.detection,
    surfaces,
  }
}

export { defineHarness }
