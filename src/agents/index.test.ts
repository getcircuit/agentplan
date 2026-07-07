import { describe, expect, test } from 'vitest'

import {
  AGENTS,
  AGENT_IDS,
  AGENT_MCP_TARGET_IDS,
  agentMcpSurfaces,
  agentNeedsBridge,
  getAgent,
  instructionSurfaces,
  skillsSurface,
} from './index.ts'

/** The sole mcp surface an agent declares today, for the per-agent assertions. */
function mcpSurface(agentId: Parameters<typeof getAgent>[0]) {
  return agentMcpSurfaces(getAgent(agentId))[0]
}

describe('Agentplan harness package registry', () => {
  test('declares the initial package ids', () => {
    expect(AGENTS.map((agent) => agent.id)).toEqual([
      'opencode',
      'claudeCode',
      'codex',
      'cursor',
      'junie',
      'gemini',
      'copilot',
      'pi',
    ])

    expect(AGENT_IDS).toEqual([
      'opencode',
      'claudeCode',
      'codex',
      'cursor',
      'junie',
      'gemini',
      'copilot',
      'pi',
    ])

    // Pi declares no MCP surface, so it is absent from the MCP target ids while
    // still a registered agent and gate.
    expect(AGENT_MCP_TARGET_IDS).toEqual([
      'opencode',
      'claudeCode',
      'codex',
      'cursor',
      'junie',
      'gemini',
      'copilot',
    ])
  })

  test('represents harnesses that read the canonical AGENTS.md without a bridge', () => {
    const opencode = getAgent('opencode')

    expect(instructionSurfaces(opencode)).toEqual([])
    expect(skillsSurface(opencode)).toBeNull()
    expect(agentNeedsBridge(opencode)).toBe(false)
    expect(mcpSurface('opencode')).toMatchObject({
      surfaceId: 'opencode',
      targetId: 'opencode',
      artifactPath: 'opencode.json',
      outputFamily: 'opencode',
      supportsDisabledEntries: true,
      // opencode owns its server entries inside a user-owned opencode.json rather
      // than generating the whole file (design-04), so it declares no whole-file
      // builder and carries the owned-entry ownership mode.
      ownershipMode: 'owned-entries',
    })
    expect(mcpSurface('opencode').buildArtifact).toBeNull()

    // Codex and Cursor read AGENTS.md ambiently, so they declare a canonical
    // surface (which feeds the reserved-file guard) but need no bridge.
    const codex = getAgent('codex')

    expect(codex.detection).toEqual({ globalConfigPaths: ['.codex'] })
    expect(instructionSurfaces(codex)).toEqual([
      {
        kind: 'instruction',
        surfaceId: 'codex',
        path: 'AGENTS.md',
        ambient: true,
      },
    ])
    expect(skillsSurface(codex)).toBeNull()
    expect(agentNeedsBridge(codex)).toBe(false)
    expect(mcpSurface('codex')).toMatchObject({
      surfaceId: 'codex',
      targetId: 'codex',
      artifactPath: '.codex/config.toml',
      outputFamily: 'codexToml',
      supportsDisabledEntries: true,
      // Codex owns its `[mcp_servers.<name>]` tables inside the user's file
      // (design-04), so the whole-file builder is off.
      ownershipMode: 'owned-entries',
    })
    expect(mcpSurface('codex').buildArtifact).toBeNull()

    const cursor = getAgent('cursor')

    expect(cursor.detection).toEqual({ globalConfigPaths: ['.cursor'] })
    expect(instructionSurfaces(cursor)).toEqual([
      {
        kind: 'instruction',
        surfaceId: 'cursor',
        path: 'AGENTS.md',
        ambient: true,
      },
    ])
    expect(skillsSurface(cursor)).toBeNull()
    expect(agentNeedsBridge(cursor)).toBe(false)
    expect(mcpSurface('cursor')).toMatchObject({
      surfaceId: 'cursor',
      targetId: 'cursor',
      artifactPath: '.cursor/mcp.json',
      outputFamily: 'mcpServers',
      supportsDisabledEntries: false,
      // Cursor owns its server entries inside a user-owned .cursor/mcp.json
      // rather than generating the whole file (design-04), so it declares no
      // whole-file builder and carries the owned-entry ownership mode.
      ownershipMode: 'owned-entries',
    })
    expect(mcpSurface('cursor').buildArtifact).toBeNull()
  })

  test('captures existing instruction and skill bridge paths', () => {
    expect(instructionSurfaces(getAgent('claudeCode'))).toEqual([
      {
        kind: 'instruction',
        surfaceId: 'claudeCode',
        path: 'CLAUDE.md',
        ambient: true,
      },
    ])
    expect(skillsSurface(getAgent('claudeCode'))).toMatchObject({
      path: '.claude/skills',
      target: '../.agents/skills',
    })
    expect(mcpSurface('claudeCode')).toMatchObject({
      surfaceId: 'claudeCode',
      targetId: 'claudeCode',
      artifactPath: '.mcp.json',
      outputFamily: 'mcpServers',
      // Claude Code owns its server entries inside a user-owned .mcp.json
      // rather than generating the whole file (design-04), so it declares no
      // whole-file builder and carries the owned-entry ownership mode.
      ownershipMode: 'owned-entries',
    })
    expect(agentNeedsBridge(getAgent('claudeCode'))).toBe(true)
    expect(mcpSurface('claudeCode').buildArtifact).toBeNull()

    expect(instructionSurfaces(getAgent('junie'))).toEqual([
      {
        kind: 'instruction',
        surfaceId: 'junie',
        path: '.junie/guidelines.md',
        ambient: false,
      },
    ])
    expect(skillsSurface(getAgent('junie'))).toMatchObject({
      path: '.junie/skills',
      target: '../.agents/skills',
    })
    expect(mcpSurface('junie')).toMatchObject({
      surfaceId: 'junie',
      targetId: 'junie',
      artifactPath: '.junie/mcp/mcp.json',
      outputFamily: 'mcpServers',
      supportsDisabledEntries: false,
      // Junie owns its server entries inside a user-owned .junie/mcp/mcp.json
      // rather than generating the whole file (design-04), so it declares no
      // whole-file builder and carries the owned-entry ownership mode.
      ownershipMode: 'owned-entries',
    })
    expect(agentNeedsBridge(getAgent('junie'))).toBe(true)
    expect(mcpSurface('junie').buildArtifact).toBeNull()
  })

  test('Gemini reads a GEMINI.md bridge and owns its .gemini/settings.json MCP entries', () => {
    const gemini = getAgent('gemini')

    expect(instructionSurfaces(gemini)).toEqual([
      {
        kind: 'instruction',
        surfaceId: 'gemini',
        path: 'GEMINI.md',
        ambient: true,
      },
    ])
    expect(skillsSurface(gemini)).toBeNull()
    expect(gemini.detection).toEqual({ globalConfigPaths: ['.gemini'] })
    // GEMINI.md is not the canonical file, so Gemini gets an instruction bridge.
    expect(agentNeedsBridge(gemini)).toBe(true)
    expect(mcpSurface('gemini')).toMatchObject({
      surfaceId: 'gemini',
      targetId: 'gemini',
      artifactPath: '.gemini/settings.json',
      outputFamily: 'mcpServers',
      supportsDisabledEntries: false,
      // Gemini owns its server entries inside the user's .gemini/settings.json
      // rather than generating the whole file (design-04): no whole-file builder,
      // owned-entry ownership mode.
      ownershipMode: 'owned-entries',
    })
    expect(mcpSurface('gemini').buildArtifact).toBeNull()
  })

  test('Copilot reads canonical AGENTS.md and writes .vscode/mcp.json servers MCP', () => {
    const copilot = getAgent('copilot')

    // Copilot reads root AGENTS.md natively and `.agents/skills` directly, so it
    // declares only the ambient canonical instruction surface and needs neither
    // an instruction bridge nor a skills bridge.
    expect(instructionSurfaces(copilot)).toEqual([
      {
        kind: 'instruction',
        surfaceId: 'copilot',
        path: 'AGENTS.md',
        ambient: true,
      },
    ])
    expect(skillsSurface(copilot)).toBeNull()
    expect(agentNeedsBridge(copilot)).toBe(false)
    expect(copilot.detection).toEqual({ globalConfigPaths: ['.copilot'] })
    expect(mcpSurface('copilot')).toMatchObject({
      surfaceId: 'copilot',
      targetId: 'copilot',
      artifactPath: '.vscode/mcp.json',
      outputFamily: 'vscodeServers',
      supportsDisabledEntries: false,
      // Copilot/VS Code owns its server entries inside a user-owned
      // .vscode/mcp.json rather than generating the whole file (design-04), so
      // it declares no whole-file builder and carries the owned-entry
      // ownership mode.
      ownershipMode: 'owned-entries',
    })
    expect(mcpSurface('copilot').buildArtifact).toBeNull()
  })

  test('Pi reads canonical AGENTS.md and declares no MCP surface', () => {
    const pi = getAgent('pi')

    expect(instructionSurfaces(pi)).toEqual([
      {
        kind: 'instruction',
        surfaceId: 'pi',
        path: 'AGENTS.md',
        ambient: true,
      },
    ])
    expect(skillsSurface(pi)).toBeNull()
    expect(agentNeedsBridge(pi)).toBe(false)
    expect(pi.detection).toEqual({ globalConfigPaths: ['.pi/agent'] })
    // Pi has no core MCP support, so it materializes no MCP artifact in v1.
    expect(agentMcpSurfaces(pi)).toEqual([])
  })

  test('every harness package declares its global config dir for detection', () => {
    expect(getAgent('opencode').detection).toEqual({
      globalConfigPaths: ['.config/opencode'],
    })
    expect(getAgent('claudeCode').detection).toEqual({
      globalConfigPaths: ['.claude', '.claude.json'],
    })
    expect(getAgent('codex').detection).toEqual({
      globalConfigPaths: ['.codex'],
    })
    expect(getAgent('cursor').detection).toEqual({
      globalConfigPaths: ['.cursor'],
    })
    expect(getAgent('junie').detection).toEqual({
      globalConfigPaths: ['.junie'],
    })
    expect(getAgent('gemini').detection).toEqual({
      globalConfigPaths: ['.gemini'],
    })
    expect(getAgent('copilot').detection).toEqual({
      globalConfigPaths: ['.copilot'],
    })
    expect(getAgent('pi').detection).toEqual({
      globalConfigPaths: ['.pi/agent'],
    })

    // Every package teaches its own installation signal.
    for (const agent of AGENTS) {
      expect(agent.detection?.globalConfigPaths.length).toBeGreaterThan(0)
    }
  })
})
