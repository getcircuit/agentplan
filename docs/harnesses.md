---
description: How Agentplan harness adapters declare capabilities and project them into runtime surfaces.
---

# Harness adapters

Each supported tool owns one file in `src/agents/`. That file has one export,
`agent`, containing every tool-specific fact. `src/agents/index.ts` imports the
declarations, aggregates them as `AGENTS`, and projects their surfaces for the
rest of the program. It does not define harness behavior.

The generated [supported-harnesses](../README.md#supported-harnesses) and
[custom-agent-support](../README.md#custom-agent-support) tables are the current
capability matrix. They are generated from the adapters; this document does not
repeat them.

agentplan targets each tool's current stable release. One older floor is known:
Gemini CLI 0.22 and earlier reject the `type` field agentplan writes into remote
MCP entries.

## Declaration contract

`defineAgent` type-checks and normalizes one author-facing declaration:

```ts
export const agent = defineAgent({
  id: 'example',
  label: 'Example',
  detection: { globalConfigPaths: ['.example'] },
  surfaces: {
    instructions: [{ path: 'AGENTS.md' }],
    configs: [
      {
        path: '.example/settings.json',
        format: 'json',
        settingsTarget: true,
        mcp: {
          containerKey: 'mcpServers',
          mapServer,
          secrets: {
            pattern: /\$\{[A-Z_][A-Z0-9_]*\}/,
            example: '${TOKEN}',
          },
        },
      },
    ],
    customAgents: [{ directory: '.example/agents', traits }],
    nativeFiles: [{ root: '.example' }],
  },
})
```

Adapters describe native harness capabilities. They do not construct planner
records. `defineAgent` creates the internal flat `Surface[]`, deriving
`surfaceId`, config `artifactPath`/`entryLocation`, skill link targets, and
custom-agent defaults in one place.

The adapter's `id` is the default surface identity and root
`targets.<agentId>` gate. A declaration supplies `id` only when the same harness
has multiple surfaces of one kind. When a consumer needs both the normalized
surface and its owner, the registry projects an `AgentSurfaceRow`:

```ts
type AgentSurfaceRow<T extends Surface> = {
  agent: Agent
  surface: T
}
```

This keeps one direction: adapter declaration → normalized surfaces → runtime
projections. Existing lock ids remain stable because an omitted declaration id
normalizes to the owning adapter id.

## Surface kinds

The declaration groups related native facts. Every group is an array so a
harness can declare multiple entries without a single-or-array union.

- `instructions`: native instruction locations. `AGENTS.md` is the shared
  canonical surface; every other path is a dedicated bridge. Targeted
  `sources.instructions` entries may name an agent only when it owns at least
  one dedicated bridge. `ambient` defaults to `true`.
- `skills`: harness skill locations. The relative link to `.agents/skills` is
  derived from the declared path.
- `configs`: native config files, each declaring `path` and `format` once. A
  config may declare `mcp`, `settingsTarget: true`, or both. MCP declares its
  container key, mapper, disabled-server policy, optional JSON birth scaffold or
  TOML field order, diagnostics, safe secret-reference syntax, and optional
  provider-owned doctor hook. `settingsTarget` authorizes `sources.settings` to
  target that file; normalization derives the settings ownership strategy.
- `customAgents`: native agent directories and portable trait bindings.
  Markdown, `.md`, empty sibling reads, own-directory precedence, and no
  extension gate are defaults; adapters state only exceptions. `reads` names
  exact custom-agent surface ids, which default to their adapter ids.
- `nativeFiles`: explicit harness-owned roots for `sources.files` attribution.

MCP and settings are separate surface kinds because they receive different
canonical inputs. Grouping them under one native config declaration removes path
duplication; normalization still emits separate internal surfaces and lock
namespaces.

## Projection pipeline

```text
src/agents/<harness>.ts
  -> AgentDefinition
  -> defineAgent
  -> normalized agent
  -> AGENTS
  -> rows filtered by surface kind
  -> HARNESSES / OWNED_ENTRY_MCP_TARGETS / SETTINGS_TARGETS / planners
  -> locks, list, doctor, schema, and generated files
```

The important rules are:

1. Harness-specific facts live only in the adapter.
2. Shared contracts and projection helpers live in `contract.ts` and `index.ts`.
3. Projected target rows may carry `targetId`, but it is always derived from
   `row.agent.id`; adapter surfaces never restate it.
4. Runtime consumers iterate all projected rows.
5. The root target gate is resolved once per adapter and applies to every
   surface it owns. MCP additionally requires at least one declared server.
6. Source declarations name agent ids, never native paths or surface ids.
   Adapters own destinations; the instruction planner filters the ordered source
   stream for each destination.

## MCP entry shapes

Each adapter maps a canonical `mcp` server to its harness's entry shape. Four
mappers cover the seven harnesses that support MCP; Pi has none.

| Canonical        | `mcpServers` (Claude Code, Gemini, Cursor, Junie)         | `vscodeServers` (Copilot)         | `opencode`                              | `codexToml`                  |
| ---------------- | --------------------------------------------------------- | --------------------------------- | --------------------------------------- | ---------------------------- |
| container        | `mcpServers`                                              | `servers`                         | `mcp`                                   | `[mcp_servers."<name>"]`     |
| `command`+`args` | `command`, `args`                                         | `type:"stdio"`, `command`, `args` | `type:"local"`, `command:[cmd,...args]` | `command`, `args`            |
| `env`            | `env`                                                     | `env`                             | `environment`                           | `.env` table                 |
| `url`+`headers`  | `url`, `headers`; `type:"http"` on Claude Code and Gemini | `type:"http"`, `url`, `headers`   | `type:"remote"`, `url`, `headers`       | `url`, `.http_headers` table |
| `cwd`            | dropped                                                   | dropped                           | `cwd`                                   | `cwd`                        |
| `timeoutMs`      | dropped                                                   | dropped                           | `timeout`                               | `startup_timeout_ms`         |
| `oauth`          | dropped                                                   | dropped                           | passed through                          | `scopes`, `oauth_resource`   |
| disabled server  | omitted                                                   | omitted                           | `{ "enabled": false }`                  | `enabled = false`            |

Harnesses that drop `oauth` authorize remote servers interactively at runtime.
Codex drops a boolean `oauth`, which has nothing to map. Codex reads a
project's `.codex/config.toml` only when the project is trusted, so `doctor`
warns when it is not.

How agentplan owns these entries inside user files is in
[architecture.md](architecture.md#ownership).

## Detection and gates

If `targets.<agentId>` is explicit, it wins. Otherwise, Agentplan checks the
adapter's `detection.globalConfigPaths` under the user's home directory. A
detected tool is enabled by default.

The same result gates every surface the adapter owns. An enabled adapter with no
declared MCP servers can still receive instructions, skills, custom agents,
settings, or native files; it simply gets no empty MCP artifact.

## Adding a harness

1. Add its `AgentId` to the shared contract.
2. Create `src/agents/<harness>.ts` with a sole `agent` export built through
   `defineAgent`.
3. Declare every native capability on that object. Co-hosted MCP and settings
   belong to one config entry; provider-specific checks belong on that entry.
4. Import and aggregate the declaration in `src/agents/index.ts`.
5. Add boundary tests proving every declared surface reaches its runtime
   projection and that sibling surface kinds remain valid.
6. Run `yarn gen:support-table` to regenerate the README support tables.

Do not add harness branches to planners, duplicate paths in error messages, or
create a parallel registry. A new surface _kind_ may require shared pipeline
work; a new harness using existing kinds should not.

## See also

- [architecture.md](architecture.md): the generate pipeline, ownership and the adapter rule
- [custom-agents.md](custom-agents.md): portable subagent traits and safety
