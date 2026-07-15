import { expect, test } from 'vitest'

import { field, unsupported } from '../custom-agents/trait-bindings.ts'
import type { McpServer } from '../mcp/validator.ts'
import { defineAgent } from './define-agent.ts'

const enabledServer: McpServer = {
  enabled: true,
  type: 'local',
  command: 'node',
  args: [],
}
const disabledServer: McpServer = { enabled: false }
const syntheticTraits = {
  name: field('name'),
  description: field('description'),
  surface: unsupported(),
  readonly: unsupported(),
}

test('normalizes adapter defaults and one co-hosted config into runtime surfaces', () => {
  const agent = defineAgent({
    id: 'pi',
    label: 'Synthetic',
    detection: null,
    surfaces: {
      instructions: [{ path: 'AGENTS.md' }],
      skills: [{ path: '.pi/skills' }],
      configs: [
        {
          path: '.pi/config.json',
          format: 'json',
          mcp: {
            containerKey: 'mcpServers',
            birth: { schema: 'https://example.test/schema.json' },
            mapServer: (server) => server.type,
            doctor: () => [],
          },
          settingsTarget: true,
        },
      ],
      customAgents: [
        {
          directory: '.pi/agents',
          traits: syntheticTraits,
        },
      ],
      nativeFiles: [{ root: '.pi' }],
    },
  })

  expect(agent.surfaces).toMatchObject([
    {
      kind: 'instruction',
      surfaceId: 'pi',
      path: 'AGENTS.md',
      ambient: true,
    },
    {
      kind: 'skills',
      surfaceId: 'pi',
      path: '.pi/skills',
      target: '../.agents/skills',
    },
    {
      kind: 'mcp',
      surfaceId: 'pi',
      artifactPath: '.pi/config.json',
      entryLocation: {
        containerPath: ['mcpServers'],
        format: 'json',
        birth: { schema: 'https://example.test/schema.json' },
      },
      doctor: expect.any(Function),
    },
    {
      kind: 'settings',
      surfaceId: 'pi',
      artifactPath: '.pi/config.json',
      format: 'json',
    },
    {
      kind: 'customAgents',
      surfaceId: 'pi',
      dir: '.pi/agents',
      fileSuffix: '.md',
      renderer: { format: 'markdown' },
      crossReadsSurfaceIds: [],
      ownDirWins: true,
      extensionSignal: null,
    },
    { kind: 'nativeFiles', surfaceId: 'pi', root: '.pi' },
  ])

  const mcp = agent.surfaces.find((surface) => surface.kind === 'mcp')
  expect(mcp?.mapServer(disabledServer, 'off')).toBeUndefined()
  expect(mcp?.mapServer(enabledServer, 'on')).toBe('local')
})

test('preserves explicit ids and mapped disabled servers', () => {
  const agent = defineAgent({
    id: 'pi',
    label: 'Synthetic',
    detection: null,
    surfaces: {
      instructions: [
        { id: 'pi.instructions.one', path: 'ONE.md' },
        { id: 'pi.instructions.two', path: 'TWO.md' },
      ],
      configs: [
        {
          id: 'pi.enterprise',
          path: '.pi/enterprise.toml',
          format: 'toml',
          mcp: {
            containerKey: 'mcp',
            disabled: 'map',
            fieldOrder: ['enabled'],
            mapServer: (server) => ({ enabled: server.enabled }),
          },
        },
      ],
    },
  })

  expect(
    agent.surfaces.map((surface) => [surface.kind, surface.surfaceId]),
  ).toEqual([
    ['instruction', 'pi.instructions.one'],
    ['instruction', 'pi.instructions.two'],
    ['mcp', 'pi.enterprise'],
  ])
  const mcp = agent.surfaces.find((surface) => surface.kind === 'mcp')
  expect(mcp?.entryLocation).toEqual({
    containerPath: ['mcp'],
    format: 'toml',
    fieldOrder: ['enabled'],
  })
  expect(mcp?.mapServer(disabledServer, 'off')).toEqual({ enabled: false })
})

test('normalizes a settings-only config into one settings surface', () => {
  const agent = defineAgent({
    id: 'pi',
    label: 'Synthetic',
    detection: null,
    surfaces: {
      configs: [
        {
          path: '.pi/settings.json',
          format: 'json',
          settingsTarget: true,
        },
      ],
    },
  })

  expect(agent.surfaces).toEqual([
    {
      kind: 'settings',
      surfaceId: 'pi',
      artifactPath: '.pi/settings.json',
      format: 'json',
    },
  ])
})

test('preserves explicit custom-agent reads and a precedence exception', () => {
  const agent = defineAgent({
    id: 'pi',
    label: 'Synthetic',
    detection: null,
    surfaces: {
      customAgents: [
        {
          id: 'pi.work',
          directory: '.pi/work-agents',
          reads: ['claudeCode.work'],
          ownDirectoryWins: false,
          traits: syntheticTraits,
        },
      ],
    },
  })

  expect(agent.surfaces).toMatchObject([
    {
      kind: 'customAgents',
      surfaceId: 'pi.work',
      crossReadsSurfaceIds: ['claudeCode.work'],
      ownDirWins: false,
    },
  ])
})

test('rejects duplicate default ids within one surface kind', () => {
  expect(() =>
    defineAgent({
      id: 'pi',
      label: 'Synthetic',
      detection: null,
      surfaces: {
        instructions: [{ path: 'ONE.md' }, { path: 'TWO.md' }],
      },
    }),
  ).toThrow("pi declares duplicate instruction surface id 'pi'")
})

test('rejects invalid config capability combinations', () => {
  expect(() =>
    defineAgent({
      id: 'pi',
      label: 'Synthetic',
      detection: null,
      surfaces: {
        configs: [{ path: '.pi/empty.json', format: 'json' }],
      },
    }),
  ).toThrow('must declare mcp, settingsTarget, or both')
  expect(() =>
    defineAgent({
      id: 'pi',
      label: 'Synthetic',
      detection: null,
      surfaces: {
        configs: [
          {
            path: '.pi/config.toml',
            format: 'toml',
            mcp: {
              containerKey: 'mcp',
              birth: { schema: 'https://example.test/schema.json' },
              mapServer: () => ({}),
            },
          },
        ],
      },
    }),
  ).toThrow('can declare MCP birth only for JSON')
  expect(() =>
    defineAgent({
      id: 'pi',
      label: 'Synthetic',
      detection: null,
      surfaces: {
        configs: [
          {
            path: '.pi/config.json',
            format: 'json',
            mcp: {
              containerKey: 'mcp',
              fieldOrder: ['command'],
              mapServer: () => ({}),
            },
          },
        ],
      },
    }),
  ).toThrow('can declare MCP fieldOrder only for TOML')
})
