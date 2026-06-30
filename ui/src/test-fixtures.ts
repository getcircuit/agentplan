// Shared, pure fixtures for the dashboard browser tests. No api mock, no store:
// these build fresh, fully-valid domain objects that each test overrides slices
// of before rendering. Building them fresh per test keeps tests independent.
import type { CustomAgent, McpServer, ResolvedState, Skill } from './types'

// A full, valid ResolvedState. Tests override slices of the returned object
// before rendering. Building it fresh per test keeps them independent.
export function seedState(): ResolvedState {
  return {
    config: {
      path: '/ws/agentplan.jsonc',
      skills: [],
      targets: [],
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
    environment: { agents: [] },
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
        surfaceId: 'claudeCode',
        label: 'Claude Code',
        status: 'written',
        artifactPath: '.claude/agents/reviewer.md',
      },
    ],
    ...overrides,
  }
}

// A resolved skill with sensible defaults. `source` doubles as the exact
// preference key (matching the store's skillKeyOf), so a `reason.pattern` equal
// to it reads as an exact user override.
export function seedSkill(overrides: Partial<Skill> = {}): Skill {
  const source = overrides.source ?? 'demo:demo'

  return {
    name: 'demo',
    source,
    // Core tags namespace from the same authoritative source the key is minted
    // from, so default it from the effective source; an explicit override wins.
    namespace: source.split(':')[0] || 'demo',
    enabled: true,
    description: 'A demo skill.',
    skillsets: [],
    reason: { pattern: 'demo:demo', via: 'manifest', kind: 'exact', label: 'demo' },
    provenance: 'inherited',
    ...overrides,
  }
}

export function localMcpServer(overrides: Partial<McpServer> = {}): McpServer {
  return {
    name: 'knip',
    type: 'local',
    enabled: true,
    provenance: 'user',
    materializedTargets: [],
    command: 'npx',
    args: ['@knip/mcp'],
    envKeys: ['GITHUB_TOKEN'],
    ...overrides,
  }
}
