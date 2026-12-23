import { describe, expect, test } from 'vitest'

import {
  HARNESSES,
  HARNESS_IDS,
  MCP_HARNESS_IDS,
  harnessMcpSurfaces,
  harnessBridgeScope,
  getHarness,
  homeInstructionPaths,
  ownInstructionFileHarnesses,
  instructionSurfaces,
  skillsSurfaces,
} from './index.ts'

/** The sole mcp surface an harness declares today, for the per-agent assertions. */
function mcpSurface(harnessId: Parameters<typeof getHarness>[0]) {
  return harnessMcpSurfaces(getHarness(harnessId))[0]
}

describe('Agentplan harness package registry', () => {
  test('declares the initial package ids', () => {
    expect(HARNESSES.map((harness) => harness.id)).toEqual([
      'opencode',
      'claude-code',
      'codex',
      'cursor',
      'junie',
      'gemini',
      'copilot',
      'pi',
      'antigravity',
    ])

    expect(HARNESS_IDS).toEqual(HARNESSES.map((harness) => harness.id))

    // Pi declares no MCP surface, so it is absent from the MCP target ids while
    // still a registered harness and gate.
    expect(MCP_HARNESS_IDS).toEqual(
      HARNESSES.filter((harness) => harnessMcpSurfaces(harness).length > 0).map(
        (harness) => harness.id,
      ),
    )
    expect(MCP_HARNESS_IDS).not.toContain('pi')
  })

  test('represents harnesses that read the canonical AGENTS.md without a bridge', () => {
    const opencode = getHarness('opencode')

    expect(opencode.label).toBe('OpenCode')
    expect(instructionSurfaces(opencode)).toEqual([
      {
        kind: 'instruction',
        surfaceId: 'opencode',
        path: 'AGENTS.md',
        ambient: true,
        homePath: '.config/opencode/AGENTS.md',
      },
    ])
    expect(skillsSurfaces(opencode)).toEqual([])
    expect(harnessBridgeScope(opencode)).toBe('none')
    // opencode owns its server entries inside a user-owned opencode.json rather
    // than generating the whole file; the owned-entry planner drives
    // it via the owned-entry surface registry.
    expect(mcpSurface('opencode')).toMatchObject({
      surfaceId: 'opencode',
      artifactPath: 'opencode.json',
    })

    // Codex and Cursor read AGENTS.md ambiently, so they declare a canonical
    // surface (which feeds the reserved-file guard) but need no bridge.
    const codex = getHarness('codex')

    expect(codex.detection).toEqual({ globalConfigPaths: ['.codex'] })
    expect(instructionSurfaces(codex)).toEqual([
      {
        kind: 'instruction',
        surfaceId: 'codex',
        path: 'AGENTS.md',
        ambient: true,
        homePath: '.codex/AGENTS.md',
      },
    ])
    expect(skillsSurfaces(codex)).toEqual([])
    expect(harnessBridgeScope(codex)).toBe('none')
    // Codex owns its `[mcp_servers.<name>]` tables inside the user's file;
    // its own owned-entry planner drives the surface.
    expect(mcpSurface('codex')).toMatchObject({
      surfaceId: 'codex',
      artifactPath: '.codex/config.toml',
    })

    const cursor = getHarness('cursor')

    expect(cursor.detection).toEqual({ globalConfigPaths: ['.cursor'] })
    expect(instructionSurfaces(cursor)).toEqual([
      {
        kind: 'instruction',
        surfaceId: 'cursor',
        path: 'AGENTS.md',
        ambient: true,
        homePath: null,
      },
    ])
    expect(skillsSurfaces(cursor)).toEqual([])
    expect(harnessBridgeScope(cursor)).toBe('none')
    // Cursor owns its server entries inside a user-owned .cursor/mcp.json rather
    // than generating the whole file; the owned-entry planner drives it.
    expect(mcpSurface('cursor')).toMatchObject({
      surfaceId: 'cursor',
      artifactPath: '.cursor/mcp.json',
    })
  })

  test('captures existing instruction and skill bridge paths', () => {
    expect(instructionSurfaces(getHarness('claude-code'))).toEqual([
      {
        kind: 'instruction',
        surfaceId: 'claude-code',
        path: 'CLAUDE.md',
        ambient: true,
        homePath: '.claude/CLAUDE.md',
      },
    ])
    expect(skillsSurfaces(getHarness('claude-code'))).toMatchObject([
      { path: '.claude/skills', target: '../.agents/skills' },
    ])
    // Claude Code owns its server entries inside a user-owned .mcp.json rather
    // than generating the whole file; the owned-entry planner drives it.
    expect(mcpSurface('claude-code')).toMatchObject({
      surfaceId: 'claude-code',
      artifactPath: '.mcp.json',
    })
    expect(harnessBridgeScope(getHarness('claude-code'))).toBe('project')

    expect(instructionSurfaces(getHarness('junie'))).toEqual([
      {
        kind: 'instruction',
        surfaceId: 'junie',
        path: '.junie/guidelines.md',
        ambient: false,
        homePath: '.junie/AGENTS.md',
      },
    ])
    expect(skillsSurfaces(getHarness('junie'))).toMatchObject([
      { path: '.junie/skills', target: '../.agents/skills' },
    ])
    // Junie owns its server entries inside a user-owned .junie/mcp/mcp.json
    // rather than generating the whole file; the owned-entry planner
    // drives it.
    expect(mcpSurface('junie')).toMatchObject({
      surfaceId: 'junie',
      artifactPath: '.junie/mcp/mcp.json',
    })
    expect(harnessBridgeScope(getHarness('junie'))).toBe('project')
  })

  test('Gemini has its own project file and shares its home file with Antigravity', () => {
    expect(harnessBridgeScope(getHarness('antigravity'))).toBe('home-only')
    expect(getHarness('antigravity').detection?.globalConfigPaths).toEqual([
      '.gemini/config',
      '.gemini/antigravity',
    ])
    expect(
      homeInstructionPaths().filter((file) => file === '.gemini/GEMINI.md'),
    ).toHaveLength(1)
    expect(ownInstructionFileHarnesses(false)).toContain('gemini')
    expect(ownInstructionFileHarnesses(true)).not.toContain('gemini')
    expect(ownInstructionFileHarnesses(true)).not.toContain('antigravity')
  })

  test('a private file cannot make shared home instructions eligible for scoped sources', () => {
    const gemini = getHarness('gemini')
    const privateFile = {
      ...instructionSurfaces(gemini)[0],
      surfaceId: 'private',
      path: 'PRIVATE.md',
      homePath: '.gemini/PRIVATE.md',
    }
    const harnesses = [
      { ...gemini, surfaces: [...gemini.surfaces, privateFile] },
      getHarness('antigravity'),
    ]
    expect(ownInstructionFileHarnesses(true, harnesses)).not.toContain('gemini')
    expect(ownInstructionFileHarnesses(false, harnesses)).toContain('gemini')
  })

  test('Gemini reads a GEMINI.md bridge and owns its .gemini/settings.json MCP entries', () => {
    const gemini = getHarness('gemini')

    expect(instructionSurfaces(gemini)).toEqual([
      {
        kind: 'instruction',
        surfaceId: 'gemini',
        path: 'GEMINI.md',
        ambient: true,
        homePath: '.gemini/GEMINI.md',
      },
    ])
    expect(skillsSurfaces(gemini)).toEqual([])
    // GEMINI.md is not the canonical file, so Gemini gets an instruction bridge.
    expect(harnessBridgeScope(gemini)).toBe('project')
    // Gemini owns its server entries inside the user's .gemini/settings.json
    // rather than generating the whole file; the owned-entry planner
    // drives it.
    expect(mcpSurface('gemini')).toMatchObject({
      surfaceId: 'gemini',
      artifactPath: '.gemini/settings.json',
    })
  })

  test('Copilot reads canonical AGENTS.md and writes .vscode/mcp.json servers MCP', () => {
    const copilot = getHarness('copilot')

    // Copilot reads root AGENTS.md natively and `.agents/skills` directly, so it
    // declares only the ambient canonical instruction surface and needs neither
    // an instruction bridge nor a skills bridge.
    expect(instructionSurfaces(copilot)).toEqual([
      {
        kind: 'instruction',
        surfaceId: 'copilot',
        path: 'AGENTS.md',
        ambient: true,
        homePath: '.copilot/copilot-instructions.md',
      },
    ])
    expect(skillsSurfaces(copilot)).toEqual([])
    expect(harnessBridgeScope(copilot)).toBe('none')
    expect(copilot.detection).toEqual({ globalConfigPaths: ['.copilot'] })
    // Copilot/VS Code owns its server entries inside a user-owned .vscode/mcp.json
    // rather than generating the whole file; the owned-entry planner
    // drives it.
    expect(mcpSurface('copilot')).toMatchObject({
      surfaceId: 'copilot',
      artifactPath: '.vscode/mcp.json',
    })
  })

  test('Pi reads canonical AGENTS.md and declares no MCP surface', () => {
    const pi = getHarness('pi')

    expect(instructionSurfaces(pi)).toEqual([
      {
        kind: 'instruction',
        surfaceId: 'pi',
        path: 'AGENTS.md',
        ambient: true,
        homePath: '.pi/agent/AGENTS.md',
      },
    ])
    expect(skillsSurfaces(pi)).toEqual([])
    expect(harnessBridgeScope(pi)).toBe('none')
    expect(pi.detection).toEqual({ globalConfigPaths: ['.pi/agent'] })
    // Pi has no core MCP support, so it materializes no MCP artifact in v1.
    expect(harnessMcpSurfaces(pi)).toEqual([])
  })

  test('every harness declares its global detection paths', () => {
    expect(getHarness('opencode').detection).toEqual({
      globalConfigPaths: ['.config/opencode'],
    })
    expect(getHarness('claude-code').detection).toEqual({
      globalConfigPaths: ['.claude', '.claude.json'],
      expectFirstPath: true,
    })
    expect(getHarness('codex').detection).toEqual({
      globalConfigPaths: ['.codex'],
    })
    expect(getHarness('cursor').detection).toEqual({
      globalConfigPaths: ['.cursor'],
    })
    expect(getHarness('junie').detection).toEqual({
      globalConfigPaths: ['.junie'],
    })
    expect(getHarness('gemini').detection).toEqual({
      globalConfigPaths: [
        '.gemini/settings.json',
        '.gemini/oauth_creds.json',
        '.gemini/google_accounts.json',
        '.gemini/projects.json',
        '.gemini/trustedFolders.json',
      ],
    })
    expect(getHarness('copilot').detection).toEqual({
      globalConfigPaths: ['.copilot'],
    })
    expect(getHarness('pi').detection).toEqual({
      globalConfigPaths: ['.pi/agent'],
    })

    // Every package teaches its own installation signal.
    for (const harness of HARNESSES) {
      expect(harness.detection?.globalConfigPaths.length).toBeGreaterThan(0)
    }
  })
})
