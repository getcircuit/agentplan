---
description: How Agentplan renders canonical MCP server config into per-harness artifacts. Covers the four output families, their exact generated shapes, OAuth and disabled-server handling per family, secret safety, and how to add or reuse a family.
---

# Agentplan MCP output families

An output family is the rendering layer between the canonical MCP server model and a harness-specific artifact. Families are decoupled from harnesses: one family can serve multiple harness targets that share the same file format and root key, so the serialization logic and output validator are written once and reused.

The `MCP_OUTPUT_FAMILIES` registry in `output-families.ts` lists four entries:

| Family id       | Format        | Harness targets                           |
| --------------- | ------------- | ----------------------------------------- |
| `mcpServers`    | JSON          | `claudeCode`, `cursor`, `junie`, `gemini` |
| `codexToml`     | TOML (subset) | `codex`                                   |
| `opencode`      | JSON          | `opencode`                                |
| `vscodeServers` | JSON          | `copilot`                                 |

`vscodeServers` is the VS Code MCP shape GitHub Copilot reads from `.vscode/mcp.json`. Its root key is `servers` instead of `mcpServers`, and VS Code requires an explicit transport `type` on every entry: `"stdio"` for local servers and `"http"` (or `"sse"`) for remote servers. The canonical McpConfig has no http/sse discriminant, so all remote entries default to `type: "http"`. The family owns its own mapper and its own `validateVscodeServersOutput` validator, which accepts and requires `type` on all entries. It cannot reuse `validateMcpServersOutput`, which rejects `type` on local entries.

`opencode` has its own family because it uses a different root key (`mcp` instead of `mcpServers`), a command array instead of a command string, and an `environment` key instead of `env`. `codexToml` is separate because it uses TOML, has no shared serializer with the JSON families, and carries Codex-specific OAuth fields. `mcpServers` is shared because Claude Code, Cursor, Junie, and Gemini all accept the same JSON root key with the same local entry shape and nearly identical remote shape. The only difference within the family is the remote transport marker: Claude Code and Gemini emit `type: "http"` on remote entries; Cursor and Junie omit it. A per-build option selects which shape to render, so the family stays one builder.

Each family entry holds:

- `id`: the registry key
- `validateArtifact`: validates the parsed artifact object (used by `mcpServers` and `opencode`)
- `validateContent`: validates the serialized content string (used by `codexToml`, which has a hand-rolled TOML parser)

Validation belongs to the family registry. The `doctor` command calls `validateMcpOutputFamilyContent` from `output-families.ts` for on-disk files; there are no per-agent surface validators.

### Ownership: whole-file vs owned-entry

A family renders the per-server value; it does not decide who owns the containing file. After the design-04 ownership audit, **every** MCP target is an owned-entry surface — each MCP config file is also written by the harness's own tooling, so Agentplan splices each managed server as an entry into a user-owned file rather than generating the whole file. The seven surfaces are `opencode` (`opencode.json`), `gemini` (`.gemini/settings.json`), `codex` (`.codex/config.toml`), `claudeCode` (`.mcp.json`), `cursor` (`.cursor/mcp.json`), `junie` (`.junie/mcp/mcp.json`), and `copilot`/VS Code (`.vscode/mcp.json`). No family serves a whole-file target any more. The per-server value shape shown in each family section below is unchanged — the harness-visible schema is identical, byte-for-byte, to what the old whole-file renderer emitted — and only the ownership and write mechanism differ. The owned-entry planner reuses each family's per-server mapper (`mapOpencodeServerEntry`, `mapGeminiServerEntry`, the harness `mapClaudeCodeServerEntry`/`mapCursorServerEntry`/`mapJunieServerEntry`/`mapCopilotServerEntry` wrappers over `mapMcpServersEntry`/`mapVscodeServersEntry`, and Codex's `mapMcpToCodexEntries`) to produce entry values. Each surface's container key is registered alongside its mapper: `mcpServers` for Claude Code / Cursor / Junie / Gemini, `mcp` for opencode, and `servers` for Copilot/VS Code. `.vscode/mcp.json` also legitimately carries top-level user content (an `inputs` array, a `sandbox` key) that the owned-entry post-edit invariant preserves verbatim. See [lifecycle.md](lifecycle.md#owned-entry-per-entry-ownership) for the ownership model.

## The `mcpServers` family

Used by: `claudeCode` (`.mcp.json`), `cursor` (`.cursor/mcp.json`), `junie` (`.junie/mcp/mcp.json`), `gemini` (`.gemini/settings.json`).

### Local server

Canonical config input:

```jsonc
{
  "mcp": {
    "local-docs": {
      "command": "node",
      "args": ["scripts/mcp/local-docs.js"],
      "env": {
        "DOCS_TOKEN": "${DOCS_TOKEN}",
      },
      "enabled": true,
    },
  },
}
```

Generated artifact:

```json
{
  "mcpServers": {
    "local-docs": {
      "command": "node",
      "args": ["scripts/mcp/local-docs.js"],
      "env": {
        "DOCS_TOKEN": "${DOCS_TOKEN}"
      }
    }
  }
}
```

Mapping rules (`mapMcpServersEntry` in `agents/mcp-servers.ts`):

- `command` is kept as a single string.
- `args` is included only when the array is non-empty.
- `env` is included only when present.
- `cwd` and `timeoutMs` are not part of the common family and are not emitted.

### Remote server

Canonical config input:

```jsonc
{
  "mcp": {
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": {
        "Authorization": "Bearer ${GITHUB_TOKEN}",
      },
      "oauth": { "scopes": ["repo"] },
      "enabled": true,
    },
  },
}
```

Generated artifact (Cursor and Junie, url-only):

```json
{
  "mcpServers": {
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": {
        "Authorization": "Bearer ${GITHUB_TOKEN}"
      }
    }
  }
}
```

Generated artifact (Claude Code and Gemini, with the http transport type):

```json
{
  "mcpServers": {
    "github": {
      "type": "http",
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": {
        "Authorization": "Bearer ${GITHUB_TOKEN}"
      }
    }
  }
}
```

Claude Code's project `.mcp.json` tags remote HTTP entries with `type: "http"` (verified against [Claude Code MCP docs](https://code.claude.com/docs/en/mcp), checked 2026-06-10), so `buildClaudeCodeMcpArtifact` builds with `remoteTransportType: 'http'`. Gemini also builds with `remoteTransportType: 'http'`: its modern Streamable HTTP remote is `url` + `type` (the legacy `httpUrl` key is deprecated upstream), so `buildGeminiMcpArtifact` emits the same with-type shape. The `type` field is written before `url` so the harness reads the transport first. Cursor and Junie omit the field because their official JSON examples carry no transport marker. In every case the canonical `oauth` object is dropped entirely and `url`/`headers` are written as-is. Claude Code authorizes remote servers at runtime, as do Cursor (dynamic OAuth registration) and Junie (its `/mcp` Authorize action), so no OAuth config field needs to appear in the artifact.

### Disabled servers

Disabled servers are filtered out before mapping in `mapMcpToMcpServersConfig`:

```ts
.filter(([, server]) => server.enabled)
```

`mapMcpServersEntry` throws if called on a disabled server. The `mcpServers` family emits no disabled stubs: a disabled server appears in `agentplan list` output but is absent from the generated file.

### Validation

`validateMcpServersOutput` is the shared validator used by every harness on this family. It checks:

- Root is an object with an `mcpServers` object.
- Each entry is an object.
- Remote entries: `url` must be an `http(s)` string; `headers` when present must be a string record; `type` when present must be `"http"` (the Claude Code and Gemini shape). A remote entry with no `type` is also valid (the Cursor and Junie shape).
- Local entries: `command` must be a non-empty string; `args` when present must be a string array; `env` when present must be a string record. A `type` is rejected on local entries.

Verify runs this validator against artifacts from all four `mcpServers` harnesses, so it must accept both the with-type (Claude Code and Gemini) and without-type (Cursor and Junie) remote shapes.

The same function is re-run after serialization so mapper drift between the two hand-rolled schemas is caught immediately.

## The `opencode` family

Used by: `opencode` (`opencode.json`).

### Local server

Canonical config input:

```jsonc
{
  "mcp": {
    "local-docs": {
      "command": "node",
      "args": ["scripts/mcp/local-docs.js"],
      "env": {
        "DOCS_TOKEN": "${DOCS_TOKEN}",
      },
      "timeoutMs": 10000,
      "enabled": true,
    },
  },
}
```

Generated artifact:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "local-docs": {
      "type": "local",
      "command": ["node", "scripts/mcp/local-docs.js"],
      "environment": {
        "DOCS_TOKEN": "${DOCS_TOKEN}"
      },
      "enabled": true,
      "timeout": 10000
    }
  }
}
```

Key differences from `mcpServers`:

- Root key is `mcp`, not `mcpServers`.
- `command` is a merged array: `[server.command, ...server.args]`.
- Environment variables use `environment`, not `env`.
- `enabled` is written explicitly for every entry (both enabled and disabled).
- `timeoutMs` maps to `timeout` (same millisecond value, no unit conversion).
- The `$schema` field is always `https://opencode.ai/config.json` (`OPENCODE_SCHEMA_URL`).

### Remote server

Canonical config input:

```jsonc
{
  "mcp": {
    "search": {
      "url": "https://mcp.example.com/search",
      "headers": {
        "X-Acme-Workspace": "${WORKSPACE_ID}",
      },
      "oauth": { "scopes": ["read"] },
      "enabled": true,
    },
  },
}
```

Generated artifact (within the `mcp` object):

```json
{
  "search": {
    "type": "remote",
    "url": "https://mcp.example.com/search",
    "headers": {
      "X-Acme-Workspace": "${WORKSPACE_ID}"
    },
    "oauth": { "scopes": ["read"] },
    "enabled": true
  }
}
```

Unlike the `mcpServers` family, opencode passes `oauth` through as-is when it is an object. It is the only family that retains the canonical oauth object.

### Disabled servers

opencode emits disabled servers as a pure `{ enabled: false }` stub:

```json
{
  "mcp": {
    "github": {
      "enabled": false
    }
  }
}
```

The `mapServer` function in `opencode.ts` returns `{ enabled: false }` when `server.enabled` is false, with no other fields. opencode documents the `enabled` boolean on both local and remote entries, making disabled stubs well-defined.

The validator (`validateEntry`) enforces this: when `enabled` is `false`, any other field (command, url, headers, etc.) is rejected.

### Validation

`validateOpencodeMcpOutput` checks:

- Root is an object with `$schema` set to `OPENCODE_SCHEMA_URL`.
- `mcp` is an object.
- Each entry has a required `enabled` boolean.
- Disabled entries have no other fields.
- `type` must be `"local"` or `"remote"` when present.
- Local entries: `command` must be a non-empty string array; `environment` must be a string record; fields `headers`, `oauth`, `url` are rejected.
- Remote entries: `url` must be an `http(s)` string; `headers` must be a string record; `oauth` must be a boolean or object; fields `command`, `environment` are rejected.
- `timeout` must be a positive number when present.

## The `codexToml` family

Used by: `codex` (`.codex/config.toml`).

The Codex TOML writer is a hand-rolled subset writer. It handles quoted table keys, string scalars, booleans, numbers, arrays of strings, and nested string maps for `env` and `http_headers`. It has no external TOML dependency.

### Local server

Canonical config input:

```jsonc
{
  "mcp": {
    "local-docs": {
      "command": "node",
      "args": ["scripts/mcp/local-docs.js"],
      "cwd": ".",
      "env": {
        "DOCS_TOKEN": "${DOCS_TOKEN}",
      },
      "timeoutMs": 5000,
      "enabled": true,
    },
  },
}
```

Generated artifact:

```toml
[mcp_servers."local-docs"]
command = "node"
args = ["scripts/mcp/local-docs.js"]
cwd = "."
enabled = true
startup_timeout_ms = 5000

[mcp_servers."local-docs".env]
DOCS_TOKEN = "${DOCS_TOKEN}"
```

Mapping rules (`mapCodexServer` in `codex.ts`):

- `command` maps to `command`.
- `args` maps to `args` and is omitted when empty.
- `cwd` maps to `cwd` when present.
- `timeoutMs` maps to `startup_timeout_ms` (same millisecond unit).
- `env` becomes a nested `[mcp_servers."id".env]` table.
- `enabled = true` is always written for enabled entries.

### Remote server

Canonical config input:

```jsonc
{
  "mcp": {
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": {
        "Authorization": "Bearer ${GITHUB_TOKEN}",
      },
      "oauth": {
        "scopes": ["repo"],
        "resource": "https://api.githubcopilot.com",
      },
      "timeoutMs": 5000,
      "enabled": true,
    },
  },
}
```

Generated artifact:

```toml
[mcp_servers."github"]
url = "https://api.githubcopilot.com/mcp/"
enabled = true
startup_timeout_ms = 5000
scopes = ["repo"]
oauth_resource = "https://api.githubcopilot.com"

[mcp_servers."github".http_headers]
Authorization = "Bearer ${GITHUB_TOKEN}"
```

Mapping rules for remote servers:

- `url` maps to `url`.
- `headers` becomes a nested `[mcp_servers."id".http_headers]` table.
- `oauth.scopes` (array of strings) maps to `scopes`.
- `oauth.resource` (string) maps to `oauth_resource`.
- `oauth: true` and `oauth: false` produce no TOML fields.
- `mapCodexOAuth` trusts the typed `McpOAuthConfig` value. Unknown keys are rejected earlier by `validateOptionalOAuth` in `validator.ts`, not here.
- `bearer_token_env_var` and `env_http_headers` are not in the canonical model and are not emitted.
- `enabled = true` is always written for enabled entries.

Field emission order within each table: `command`, `args`, `url`, `cwd`, `enabled`, timeout fields, `scopes`, `oauth_resource`. Nested tables (`env`, `http_headers`) follow the main table block.

### Disabled servers

Codex emits disabled servers as a pure `enabled = false` table:

```toml
[mcp_servers."github"]
enabled = false
```

`mapCodexServer` returns `{ enabled: false }` for disabled entries. `validateDisabledCodexEntry` enforces that disabled entries have no other keys.

### Table key quoting

Every server name is written in the quoted-key form `[mcp_servers."server-name"]`, regardless of whether the name is a valid TOML bare key. This preserves Agentplan server names without a separate TOML naming policy.

Non-alphanumeric-or-underscore-or-hyphen keys in `env` and `http_headers` nested tables are quoted the same way (`formatTomlKey` in `codex.ts`).

### Validation

`validateCodexMcpTomlContent` parses the generated content through `parseCodexMcpToml` and then validates each entry with `validateCodexEntry`. The parser is a line-by-line reader that handles the supported subset only: it does not accept multi-line strings, inline tables, dotted keys, or any TOML feature outside what the writer produces.

## OAuth and connection-detail handling per family

`McpOAuthConfig` is typed at the config boundary as `boolean | { resource?: string; scopes?: string[] }`. `validateOptionalOAuth` in `validator.ts` parses the raw input, rejects unknown keys (such as `clientSecret`), and type-checks `resource` and `scopes` before the value reaches any family. Families receive a typed value and do not re-validate it.

| Family       | Remote OAuth object                           | Remote url/headers        | Claude Code remote transport                                            |
| ------------ | --------------------------------------------- | ------------------------- | ----------------------------------------------------------------------- |
| `mcpServers` | Dropped entirely                              | Written as-is             | `type: "http"` for Claude Code and Gemini; omitted for Cursor and Junie |
| `opencode`   | Passed through as the typed `McpOAuthConfig`  | Written as-is             | n/a                                                                     |
| `codexToml`  | `scopes` and `resource` mapped to TOML fields | Written to `http_headers` | n/a                                                                     |

Within the `mcpServers` family, Claude Code is the only harness that tags remote entries with a transport type. `buildClaudeCodeMcpArtifact` (`claude-code.ts`) opts in by passing the build option:

```ts
function buildClaudeCodeMcpArtifact(mcp: McpConfig): McpServersArtifact {
  return buildMcpServersArtifact(mcp, { remoteTransportType: 'http' })
}
```

Cursor and Junie call `buildMcpServersArtifact(mcp)` with no option, so their remote entries stay url-only. The `oauth` object is absent from the `McpServersEntry` type across the whole family, so it is structurally dropped by the mapper regardless of harness.

## Secret safety and `finalizeArtifactContent`

`env` and `headers` are the secret-bearing fields. They can hold tokens, API keys, and other credentials that the harness reads at runtime. `oauth` holds only `resource` (a URL) and `scopes` (a list of scope names), neither of which is a secret. `env` and `headers` must not appear in:

- lock metadata (only `targetId`, `artifactPath`, and a content hash are required for ownership)
- `agentplan list` or `agentplan doctor` output
- validation error messages
- any other command output

Every output builder calls `finalizeArtifactContent(content)` as the last step before storing the content string. Its contract, from `validation.ts`:

```ts
function finalizeArtifactContent(content: string): string {
  const body = content.replace(/\n+$/, '')
  return body.length > 0 ? `${body}\n` : ''
}
```

This normalizes the trailing newline to exactly one (empty content stays empty). Every builder goes through this function so the content hashed for drift detection has a single consistent trailing-newline contract. Without this, two builders that produce semantically identical content but differ only in trailing whitespace would disagree on the hash, triggering spurious drift warnings.

The drift check in the materialization lifecycle compares the hash of the current on-disk file against the hash stored in the lock. If they match, Agentplan owns the file and may update it. If they differ, the file has drifted and Agentplan preserves it with a warning. The hash is always over the `finalizeArtifactContent` output, so the contract must be stable across regenerations.

## The thin per-agent adapter pattern

Each harness target is a one-function wrapper in its own file. The pattern:

```ts
// cursor.ts
function buildCursorMcpArtifact(mcp: McpConfig): McpServersArtifact {
  return buildMcpServersArtifact(mcp)
}
```

```ts
// claude-code.ts
function buildClaudeCodeMcpArtifact(mcp: McpConfig): McpServersArtifact {
  return buildMcpServersArtifact(mcp, { remoteTransportType: 'http' })
}
```

The per-agent file is the place for target-specific rendering knobs (like Claude Code's `type: "http"` remote transport). The family builder holds the shared rendering logic and exposes per-harness differences through build options rather than separate code paths. The shared `validateMcpServersOutput` function is used by every harness on the `mcpServers` family rather than reimplemented per package.

### Adding a new family

Create a new family id and register it in `MCP_OUTPUT_FAMILIES`. Write a builder function (analogous to `buildMcpServersArtifact` or `buildOpencodeMcpArtifact`) that maps `McpConfig` to the target shape and calls `finalizeArtifactContent`. Write a validator: use `validateArtifact` for JSON families (validates the parsed object) or `validateContent` for text formats with a hand-rolled parser (like `codexToml`). Register the entry.

### Reusing an existing family

If the new target uses `mcpServers` JSON (same root key, same `command`/`args`/`env` + `url`/`headers` shapes), add a new per-agent file that calls `buildMcpServersArtifact` directly. Add any target-specific guards in that file. No changes to the family builder or validator are needed.

If the new target uses a root key other than `mcpServers` but is otherwise JSON, it needs its own family rather than reusing `mcpServers` (example: GitHub Copilot for VS Code uses `servers`). Create a new family id, builder, and validator.

## See also

- [agentplan-mcp-contract.md](../agentplan-mcp-contract.md): canonical MCP config contract and per-target mapping rules
- [mcp-harness-support.md](../mcp-harness-support.md): verified harness schemas, evidence matrix, and support tiers
- [harnesses.md](harnesses.md): harness bridge packaging and per-target artifact paths
- [lifecycle.md](lifecycle.md): ownership, drift detection, and artifact write lifecycle
- [usage.md](usage.md): end-to-end examples for enabling and configuring targets
