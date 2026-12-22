---
description: How Agentplan harness adapters declare capabilities and project them into runtime surfaces.
---

# Harness adapters

A harness is a tool such as Claude Code or Codex; an agent is what runs inside
it. Each supported harness owns one file in `src/agents/`. That file has one
export, `harness`, containing every tool-specific fact. `src/agents/index.ts`
imports the declarations, aggregates them as `HARNESSES`, and projects their
surfaces for the rest of the program. It does not define harness behavior.

The generated [supported-harnesses](usage.md#supported-harnesses) and
[custom-agent support](custom-agents.md#what-each-harness-gets) tables are the current
capability matrix. They are generated from the adapters; this document does not
repeat them.

agentplan supports each harness's current stable release. Known older floors
and per-harness MCP caveats are in [usage.md](usage.md#mcp-servers).

## Declaration contract

`defineHarness` type-checks and normalizes one author-facing declaration:

```ts
export const harness = defineHarness({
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
    harnessFiles: [{ root: '.example' }],
  },
})
```

Adapters describe native harness capabilities. They do not construct planner
records. `defineHarness` creates the internal flat `Surface[]`, deriving
`surfaceId`, config `artifactPath`/`entryLocation`, skill link targets, and
custom-agent defaults in one place.

The adapter's `id` is the default surface identity and root
`harnesses.<harnessId>` gate. A declaration supplies `id` only when the same
harness has multiple surfaces of one kind. When a consumer needs both the
normalized surface and its owner, the registry projects a `HarnessSurfaceRow`:

```ts
type HarnessSurfaceRow<T extends Surface> = {
  harness: Harness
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
  canonical surface; every other path is a dedicated bridge. `ambient`
  defaults to `true`. An entry may add `homePath`, the agent's user-level
  instruction file relative to the home folder, such as `.codex/AGENTS.md`. A
  config in the home folder writes `homePath` instead of `path`; an agent
  with no `homePath` gets no instructions there. Like
  `detection.globalConfigPaths`, it names the agent's default location. A
  `sources.instructions` entry may name a harness in `harnesses` only where
  it alone reads the file and its name differs from `AGENTS.md`. When several
  harnesses declare the same `homePath`, agentplan writes it once if any of them
  is active or a home link reads it. The first declaration supplies the lock ID.
- `skills`: harness skill locations. The relative link to `.agents/skills` is
  derived from the declared path. Set `homeOnly: true` for a link that belongs
  only in the home folder.
- `configs`: native config files, each declaring `path` and `format` once. A
  config may declare `mcp`, `settingsTarget: true`, or both. Set `homeOnly: true`
  inside `mcp` to write servers only from a home config. MCP declares its
  container key, mapper, disabled-server policy, optional JSON birth scaffold or
  TOML field order, diagnostics, safe secret-reference syntax, and optional
  provider-owned doctor hook. Set `mcp.birth.treatBlankFileAsNew` only for
  harnesses that leave blank JSON files for the first server to initialize.
  `settingsTarget` authorizes `sources.settings` to
  target that file; normalization derives the settings ownership strategy.
- `customAgents`: native agent directories and portable trait bindings. A new
  portable field is one row in `src/custom-agents/renderers/traits.ts` and one
  binding in every adapter.
  Markdown, `.md`, empty sibling reads, own-directory precedence, and no
  extension gate are defaults; adapters state only exceptions. `reads` names
  exact custom-agent surface ids, which default to their adapter ids.
- `harnessFiles`: explicit harness-owned roots for `sources.harnessFiles` attribution.

MCP and settings are separate surface kinds because they receive different
canonical inputs. Grouping them under one native config declaration removes path
duplication; normalization still emits separate internal surfaces and lock
namespaces.

## Projection pipeline

```text
src/agents/<harness>.ts
  -> HarnessDefinition
  -> defineHarness
  -> normalized harness
  -> HARNESSES
  -> rows filtered by surface kind
  -> HARNESS_BRIDGES / OWNED_ENTRY_MCP_TARGETS / SETTINGS_TARGETS / planners
  -> locks, list, doctor, schema, and generated files
```

The important rules are:

1. Harness-specific facts live only in the adapter.
2. Shared contracts and projection helpers live in `contract.ts` and `index.ts`.
3. Projected MCP and settings rows carry `targetId`, the owning harness id,
   always derived from `row.harness.id`; adapter surfaces never restate it.
4. Runtime consumers iterate all projected rows.
5. The root harness gate is resolved once per adapter and applies to every
   surface it owns. MCP additionally requires at least one declared server.
6. Source declarations name harness ids, never native paths or surface ids.
   Adapters own destinations; the instruction planner filters the ordered source
   stream for each destination.

## MCP entry shapes

Each adapter maps a canonical `mcp` server to its harness's entry shape. Four
mappers cover the eight harnesses that support MCP. Pi has none.

| Canonical        | `mcpServers` (Claude Code, Gemini CLI, Cursor, Junie, Antigravity) | `vscodeServers` (Copilot)         | `opencode`                                                | `codexToml`                  |
| ---------------- | ------------------------------------------------------------------ | --------------------------------- | --------------------------------------------------------- | ---------------------------- |
| container        | `mcpServers`                                                       | `servers`                         | `mcp.servers`                                             | `[mcp_servers."<name>"]`     |
| `command`+`args` | `command`, `args`                                                  | `type:"stdio"`, `command`, `args` | `type:"local"`, `command:[cmd,...args]`                   | `command`, `args`            |
| `env`            | `env`                                                              | `env`                             | `environment`                                             | `.env` table                 |
| `url`+`headers`  | `url`, `headers`; `type:"http"` on Claude Code and Gemini CLI      | `type:"http"`, `url`, `headers`   | `type:"remote"`, `url`, `headers`                         | `url`, `.http_headers` table |
| `cwd`            | dropped                                                            | dropped                           | `cwd`                                                     | `cwd`                        |
| `timeoutMs`      | dropped                                                            | dropped                           | `timeout.startup`, `timeout.catalog`, `timeout.execution` | `startup_timeout_ms`         |
| `oauth`          | dropped                                                            | dropped                           | `false` or a space-separated `scope`                      | `scopes`, `oauth_resource`   |
| disabled server  | omitted                                                            | omitted                           | full entry with `disabled: true`                          | `enabled = false`            |

Harnesses that drop `oauth` authorize remote servers interactively at runtime.
Codex drops a boolean `oauth`, which has nothing to map.

How agentplan owns these entries inside user files is in
[architecture.md](architecture.md#ownership).

## Detection and gates

If `harnesses.<harnessId>` is explicit, it wins (reason `config`). Otherwise,
Agentplan checks the adapter's `detection.globalConfigPaths` under the user's
home directory. Any listed path suffices. Set `expectFirstPath: true` in
`detection` when the first path should always exist. For example, `doctor`
warns if it finds `~/.claude.json` without `~/.claude`. Antigravity and Gemini
CLI each accept any of their paths without a warning.
A detected harness is enabled by default (reason `detected`);
an undetected one is disabled (reason `undetected`).

The same result gates every surface the adapter owns. An enabled adapter with no
declared MCP servers can still receive instructions, skills, custom agents,
settings, or harness files; it simply gets no empty MCP artifact.

## Adding a harness

1. Add its id to the `HarnessId` union in `src/agents/contract.ts`.
2. Create `src/agents/<harness>.ts` with a sole `harness` export built through
   `defineHarness` (`src/agents/define-agent.ts`).
3. Declare every native capability on that object. Co-hosted MCP and settings
   belong to one config entry; provider-specific checks belong on that entry.
4. Import the declaration and append it to `HARNESSES` in
   `src/agents/index.ts`. Append only: the order sets harness ids and list
   order.
5. Add boundary tests proving every declared surface reaches its runtime
   projection and that sibling surface kinds remain valid.
6. Update the tests that pin the registry's data on purpose, so each change to
   it is reviewed:
   - `src/agents/index.test.ts`: the harness ids in registry order.
   - `src/native-target.test.ts`: the `harnessFiles` roots and their owners.
   - `src/generate.test.ts`: the harnesses with an instruction bridge, in the
     generated schema.
   - `src/settings/settings-targets.test.ts`: each settings surface and the
     keys it reserves.
   - `src/agent-registry-invariants.test.ts` and
     `src/skills/reserved-files.test.ts`: the instruction file names harnesses
     read on their own.
7. Run `yarn gen:support-table` to regenerate the support tables in `docs/`, and
   `yarn gen:config-schema` to regenerate the editor schema, which lists every
   harness id under `harnesses`.

Do not add harness branches to planners, duplicate paths in error messages, or
create a parallel registry. A new surface _kind_ may require shared pipeline
work; a new harness using existing kinds should not.

## See also

- [architecture.md](architecture.md): the generate pipeline, ownership and the adapter rule
- [custom-agents.md](custom-agents.md): portable subagent traits and safety
