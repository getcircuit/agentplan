// Shared, pure fixtures for the dashboard browser tests. No api mock, no store:
// these build fresh, fully-valid domain objects that each test overrides slices
// of before rendering. Building them fresh per test keeps tests independent.
import type { CustomAgent, McpServer, ResolvedState, Skill, Source } from './types'

// A full, valid ResolvedState. Tests override slices of the returned object
// before rendering. Building it fresh per test keeps them independent.
export function seedState(): ResolvedState {
  return {
    config: {
      path: '/ws/agentplan.jsonc',
      atHome: false,
      skills: [],
      harnesses: [],
      skillsets: [],
      mcp: [],
      sources: { skills: [], instructions: [] },
      preferences: [],
      groupAmbients: {},
    },
    plan: {
      skills: {
        status: 'synced',
        enabled: 0,
        disabled: 0,
        total: 0,
        problems: [],
        globalSkills: [],
        skills: [],
        unmanagedRuntimeSkills: [],
      },
    },
    disk: {
      mcp: null,
    },
    environment: { harnesses: [] },
    customAgents: { sources: [], agents: [] },
    issues: [],
  }
}

// A resolved custom agent with sensible defaults and one written harness row.
// Tests override slices (harness statuses, sources) before rendering.
export function seedCustomAgent(overrides: Partial<CustomAgent> = {}): CustomAgent {
  return {
    name: 'reviewer',
    description: 'A demo custom agent.',
    sourcePath: '.agents/agents/reviewer.md',
    harnesses: [
      {
        surfaceId: 'claude-code',
        label: 'Claude Code',
        status: 'written',
        artifactPath: '.claude/agents/reviewer.md',
      },
    ],
    ...overrides,
  }
}

// A resolved skill with sensible defaults. `sourcePath` doubles as the exact
// preference key (matching the store's skillKeyOf), so a `reason.pattern` equal
// to it reads as an exact user override.
export function seedSkill(overrides: Partial<Skill> = {}): Skill {
  return {
    name: 'demo',
    sourcePath: 'skills/demo',
    sourceRoot: 'skills',
    enabled: true,
    description: 'A demo skill.',
    skillsets: [],
    reason: { pattern: 'skills/demo', kind: 'path', label: 'demo' },
    provenance: 'inherited',
    ...overrides,
  }
}

// The declared skill roots that claim these skills, one global root per distinct
// `sourceRoot`, each with the `<root>/**` key its group master writes.
export function skillRoots(skills: Skill[]): Source[] {
  const roots = [...new Set(skills.map((skill) => skill.sourceRoot ?? null))].filter(
    (root): root is string => root !== null,
  )

  return roots.map((root) => ({
    path: root,
    provenance: 'inherited',
    exposure: 'global',
    isGlob: false,
    matched: [root],
    ruleKey: `${root}/**`,
  }))
}

export function localMcpServer(overrides: Partial<McpServer> = {}): McpServer {
  return {
    name: 'knip',
    type: 'local',
    enabled: true,
    provenance: 'user',
    materializedHarnesses: [],
    command: 'npx',
    args: ['@knip/mcp'],
    envKeys: ['GITHUB_TOKEN'],
    ...overrides,
  }
}
