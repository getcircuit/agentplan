import { describe, expect, test } from 'vitest'

import {
  AGENTS,
  AGENT_IDS,
  AGENT_MCP_TARGET_IDS,
  agentNeedsBridge,
  getAgent,
} from './index.ts'

describe('Agentplan harness package registry', () => {
  test('declares the initial package ids', () => {
    expect(AGENTS.map((agent) => agent.id)).toEqual([
      'opencode',
      'claudeCode',
      'codex',
      'cursor',
      'junie',
      'gemini',
    ])

    expect(AGENT_IDS).toEqual([
      'opencode',
      'claudeCode',
      'codex',
      'cursor',
      'junie',
      'gemini',
    ])

    expect(AGENT_MCP_TARGET_IDS).toEqual([
      'opencode',
      'claudeCode',
      'codex',
      'cursor',
      'junie',
      'gemini',
    ])
  })

  test('represents harnesses that read the canonical AGENTS.md without a bridge', () => {
    const opencode = getAgent('opencode')

    expect(opencode.instructions).toEqual([])
    expect(opencode.skills).toBeNull()
    expect(agentNeedsBridge(opencode)).toBe(false)
    expect(opencode.mcp).toMatchObject({
      targetId: 'opencode',
      artifactPath: 'opencode.json',
      outputFamily: 'opencode',
      supportsDisabledEntries: true,
    })
    expect(typeof opencode.mcp?.buildArtifact).toBe('function')

    // Codex and Cursor read AGENTS.md ambiently, so they declare a canonical
    // surface (which feeds the reserved-file guard) but need no bridge.
    const codex = getAgent('codex')
    expect(codex.detection).toEqual({ globalConfigPaths: ['.codex'] })
    expect(codex.instructions).toEqual([{ path: 'AGENTS.md', ambient: true }])
    expect(codex.skills).toBeNull()
    expect(agentNeedsBridge(codex)).toBe(false)
    expect(codex.mcp).toMatchObject({
      targetId: 'codex',
      artifactPath: '.codex/config.toml',
      outputFamily: 'codexToml',
      supportsDisabledEntries: true,
    })
    expect(typeof codex.mcp?.buildArtifact).toBe('function')

    const cursor = getAgent('cursor')
    expect(cursor.detection).toEqual({ globalConfigPaths: ['.cursor'] })
    expect(cursor.instructions).toEqual([{ path: 'AGENTS.md', ambient: true }])
    expect(cursor.skills).toBeNull()
    expect(agentNeedsBridge(cursor)).toBe(false)
    expect(cursor.mcp).toMatchObject({
      targetId: 'cursor',
      artifactPath: '.cursor/mcp.json',
      outputFamily: 'mcpServers',
      supportsDisabledEntries: false,
    })
    expect(typeof cursor.mcp?.buildArtifact).toBe('function')
  })

  test('captures existing instruction and skill bridge paths', () => {
    expect(getAgent('claudeCode')).toMatchObject({
      instructions: [{ path: 'CLAUDE.md', ambient: true }],
      skills: { path: '.claude/skills', target: '../.agents/skills' },
      mcp: {
        targetId: 'claudeCode',
        artifactPath: '.mcp.json',
        outputFamily: 'mcpServers',
      },
    })
    expect(agentNeedsBridge(getAgent('claudeCode'))).toBe(true)
    expect(typeof getAgent('claudeCode').mcp?.buildArtifact).toBe('function')

    expect(getAgent('junie')).toMatchObject({
      instructions: [{ path: '.junie/guidelines.md', ambient: false }],
      skills: { path: '.junie/skills', target: '../.agents/skills' },
      mcp: {
        targetId: 'junie',
        artifactPath: '.junie/mcp/mcp.json',
        outputFamily: 'mcpServers',
        supportsDisabledEntries: false,
      },
    })
    expect(agentNeedsBridge(getAgent('junie'))).toBe(true)
    expect(typeof getAgent('junie').mcp?.buildArtifact).toBe('function')
  })

  test('Gemini reads a GEMINI.md bridge and writes .gemini/settings.json MCP', () => {
    const gemini = getAgent('gemini')

    expect(gemini.instructions).toEqual([{ path: 'GEMINI.md', ambient: true }])
    expect(gemini.skills).toBeNull()
    expect(gemini.detection).toEqual({ globalConfigPaths: ['.gemini'] })
    // GEMINI.md is not the canonical file, so Gemini gets an instruction bridge.
    expect(agentNeedsBridge(gemini)).toBe(true)
    expect(gemini.mcp).toMatchObject({
      targetId: 'gemini',
      artifactPath: '.gemini/settings.json',
      outputFamily: 'mcpServers',
      supportsDisabledEntries: false,
    })
    expect(typeof gemini.mcp?.buildArtifact).toBe('function')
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

    // Every package teaches its own installation signal.
    for (const agent of AGENTS) {
      expect(agent.detection?.globalConfigPaths.length).toBeGreaterThan(0)
    }
  })
})
