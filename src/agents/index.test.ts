import { describe, expect, test } from 'vitest'

import { AGENTS, AGENT_MCP_TARGET_IDS, getAgent } from './index.ts'

describe('Agentplan harness package registry', () => {
  test('declares the initial package ids', () => {
    expect(AGENTS.map((agent) => agent.id)).toEqual([
      'opencode',
      'claudeCode',
      'codex',
      'cursor',
      'junie',
    ])

    expect(AGENT_MCP_TARGET_IDS).toEqual([
      'opencode',
      'claudeCode',
      'codex',
      'cursor',
      'junie',
    ])
  })

  test('represents harnesses without instruction or skill bridge surfaces', () => {
    const opencode = getAgent('opencode')

    expect(opencode.harnessConfigId).toBeNull()
    expect(opencode.instructions).toBeNull()
    expect(opencode.skills).toBeNull()
    expect(opencode.mcp).toMatchObject({
      targetId: 'opencode',
      artifactPath: 'opencode.json',
      outputFamily: 'opencode',
      supportsDisabledEntries: true,
    })
    expect(typeof opencode.mcp?.buildArtifact).toBe('function')

    const codex = getAgent('codex')
    expect(codex.harnessConfigId).toBeNull()
    expect(codex.detection).toEqual({ globalConfigPaths: ['.codex'] })
    expect(codex.instructions).toBeNull()
    expect(codex.skills).toBeNull()
    expect(codex.mcp).toMatchObject({
      targetId: 'codex',
      artifactPath: '.codex/config.toml',
      outputFamily: 'codexToml',
      supportsDisabledEntries: true,
    })
    expect(typeof codex.mcp?.buildArtifact).toBe('function')

    const cursor = getAgent('cursor')
    expect(cursor.harnessConfigId).toBeNull()
    expect(cursor.detection).toEqual({ globalConfigPaths: ['.cursor'] })
    expect(cursor.instructions).toBeNull()
    expect(cursor.skills).toBeNull()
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
      harnessConfigId: 'claude',
      instructions: { path: 'CLAUDE.md' },
      skills: { path: '.claude/skills', target: '../.agents/skills' },
      mcp: {
        targetId: 'claudeCode',
        artifactPath: '.mcp.json',
        outputFamily: 'mcpServers',
      },
    })
    expect(typeof getAgent('claudeCode').mcp?.buildArtifact).toBe('function')

    expect(getAgent('junie')).toMatchObject({
      harnessConfigId: 'junie',
      instructions: { path: '.junie/guidelines.md' },
      skills: { path: '.junie/skills', target: '../.agents/skills' },
      mcp: {
        targetId: 'junie',
        artifactPath: '.junie/mcp/mcp.json',
        outputFamily: 'mcpServers',
        supportsDisabledEntries: false,
      },
    })
    expect(typeof getAgent('junie').mcp?.buildArtifact).toBe('function')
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

    // Every package teaches its own installation signal.
    for (const agent of AGENTS) {
      expect(agent.detection?.globalConfigPaths.length).toBeGreaterThan(0)
    }
  })
})
