---
description: How Agentplan maps canonical MCP server config into per-harness owned-entry values. Covers the four per-server value shapes, their exact generated shapes, OAuth and disabled-server handling per shape, secret safety, and how to add or reuse a shape.
---

# Agentplan MCP output families

An output family is the per-server value shape between the canonical MCP server model and a harness-specific artifact. Shapes are decoupled from harnesses: one shape can serve multiple harness targets that share the same file format and root key, so the mapping logic is written once and reused.

There are four per-server value shapes:

| Shape           | Format        | Harness targets                           |
| --------------- | ------------- | ----------------------------------------- |
| `mcpServers`    | JSON          | `claudeCode`, `cursor`, `junie`, `gemini` |
| `codexToml`     | TOML (subset) | `codex`                                   |
| `opencode`      | JSON          | `opencode`                                |
| `vscodeServers` | JSON          | `copilot`                                 |

`vscodeServers` is the VS Code MCP shape GitHub Copilot reads from `.vscode/mcp.json`. Its root key is `servers` instead of `mcpServers`, and VS Code requires an explicit transport `type` on every entry: `"stdio"` for local servers and `"http"` (or `"sse"`) for remote servers. The canonical McpConfig has no http/sse discriminant, so all remote entries default to `type: "http"`. It has its own mapper (`mapVscodeServersEntry`) because that `type` requirement diverges from the `mcpServers` shape (which rejects `type` on local entries).

`opencode` has its own shape because it uses a different root key (`mcp` instead of `mcpServers`), a command array instead of a command string, and an `environment` key instead of `env`. `codexToml` is separate because it uses TOML, has no shared serializer with the JSON families, and carries Codex-specific OAuth fields. `mcpServers` is shared because Claude Code, Cursor, Junie, and Gemini all accept the same JSON root key with the same local entry shape and nearly identical remote shape. The only difference within the shape is the remote transport marker: Claude Code and Gemini emit `type: "http"` on remote entries; Cursor and Junie omit it. A per-mapper option selects which of the two remote shapes to render, so the shape stays one mapper (`mapMcpServersEntry`).

Each shape exposes a single per-server mapper. The owned-entry planner splices each mapper's output as one entry into the user-owned file (see [lifecycle.md](lifecycle.md#owned-entry-per-entry-ownership)); there is no whole-file builder and no output-family validator registry. Doctor no longer validates on-disk files against an output family — owned-entry files are judged per entry by the owned-entry resolver's canonical-hash proof and the owned-entry secrets check. The one surviving content validator is Codex's `validateCodexMcpTomlContent`, used only by Codex's blocked-key diagnostic (it serializes the Codex entries to check for ignored top-level key families), not by any on-disk doctor pass.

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

Claude Code's project `.mcp.json` tags remote HTTP entries with `type: "http"` (verified against [Claude Code MCP docs](https://code.claude.com/docs/en/mcp), checked 2026-06-10), so `mapClaudeCodeServerEntry` maps with `remoteTransportType: 'http'`. Gemini also maps with `remoteTransportType: 'http'`: its modern Streamable HTTP remote is `url` + `type` (the legacy `httpUrl` key is deprecated upstream), so `mapGeminiServerEntry` produces the same with-type shape. The `type` field is written before `url` so the harness reads the transport first. Cursor and Junie omit the field because their official JSON examples carry no transport marker. In every case the canonical `oauth` object is dropped entirely and `url`/`headers` are written as-is. Claude Code authorizes remote servers at runtime, as do Cursor (dynamic OAuth registration) and Junie (its `/mcp` Authorize action), so no OAuth config field needs to appear in the artifact.

### Disabled servers

The per-server wrapper for each harness (`mapClaudeCodeServerEntry`, `mapCursorServerEntry`, `mapJunieServerEntry`, `mapGeminiServerEntry`) returns `undefined` for a disabled server, so the owned-entry planner omits it and removes any entry it previously claimed. `mapMcpServersEntry` itself throws if handed a disabled server (`disabled MCP servers must be omitted before mapping`), which is why each wrapper guards on `server.enabled` first. The `mcpServers` shape has no in-file disabled stub: a disabled server appears in `agentplan list` output but is absent from the file.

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

`mapOpencodeServerEntry` returns `{ enabled: false }` when `server.enabled` is false, with no other fields (unlike the other harness wrappers, it never returns `undefined`, because opencode persists disablement in the file). opencode documents the `enabled` boolean on both local and remote entries, making disabled stubs well-defined.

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

`validateCodexMcpTomlContent` parses generated Codex content through `parseCodexMcpToml` and validates each entry with `validateCodexEntry`. The parser is a line-by-line reader that handles the supported subset only: it does not accept multi-line strings, inline tables, dotted keys, or any TOML feature outside what the writer produces. It is the one output validator still called, and only by Codex's blocked-key diagnostic (`collectCodexBlockedKeyDiagnostics`, fed by `buildCodexMcpArtifact`), which serializes the Codex entries to detect top-level key families Codex ignores in project config. No on-disk doctor pass runs it.

## OAuth and connection-detail handling per family

`McpOAuthConfig` is typed at the config boundary as `boolean | { resource?: string; scopes?: string[] }`. `validateOptionalOAuth` in `validator.ts` parses the raw input, rejects unknown keys (such as `clientSecret`), and type-checks `resource` and `scopes` before the value reaches any family. Families receive a typed value and do not re-validate it.

| Family       | Remote OAuth object                           | Remote url/headers        | Claude Code remote transport                                            |
| ------------ | --------------------------------------------- | ------------------------- | ----------------------------------------------------------------------- |
| `mcpServers` | Dropped entirely                              | Written as-is             | `type: "http"` for Claude Code and Gemini; omitted for Cursor and Junie |
| `opencode`   | Passed through as the typed `McpOAuthConfig`  | Written as-is             | n/a                                                                     |
| `codexToml`  | `scopes` and `resource` mapped to TOML fields | Written to `http_headers` | n/a                                                                     |

Within the `mcpServers` shape, Claude Code and Gemini tag remote entries with a transport type. `mapClaudeCodeServerEntry` (`claude-code.ts`) opts in by passing the mapper option:

```ts
function mapClaudeCodeServerEntry(
  server: McpConfig['servers'][string],
): McpServersEntry | undefined {
  if (!server.enabled) return undefined
  return mapMcpServersEntry(server, { remoteTransportType: 'http' })
}
```

Cursor and Junie (`mapCursorServerEntry`/`mapJunieServerEntry`) pass no `remoteTransportType`, so their remote entries stay url-only. The `oauth` object is absent from the `McpServersEntry` type across the whole shape, so it is structurally dropped by the mapper regardless of harness.

## Secret safety

`env` and `headers` are the secret-bearing fields. They can hold tokens, API keys, and other credentials that the harness reads at runtime. `oauth` holds only `resource` (a URL) and `scopes` (a list of scope names), neither of which is a secret. `env` and `headers` must not appear in:

- lock metadata (an owned-entry record stores only each managed server name mapped to a canonical-value hash, never the value)
- `agentplan list` or `agentplan doctor` output
- validation error messages
- any other command output

Ownership is proven per entry, not per file: the owned-entry proof canonicalizes each managed entry's value (sorted keys at every depth, a normalized representation) and hashes it (`hashCanonicalValue` in `artifacts/canonical-value.ts`). The lock stores that hash, so a legitimate whole-file re-serialization by the harness or user never divorces a managed entry, and no secret value reaches the lock. The owned-entry secrets check (`checkOwnedEntrySecrets`) scans only managed entries of git-tracked files for secret-looking literals, recognizing each harness's env-reference syntax; see [harnesses.md](harnesses.md) for the per-harness reference forms and [lifecycle.md](lifecycle.md#owned-entry-per-entry-ownership) for the proof.

## The thin per-agent adapter pattern

Each harness target is a one-function per-server mapper in its own file. The pattern:

```ts
// cursor.ts
function mapCursorServerEntry(
  server: McpConfig['servers'][string],
): McpServersEntry | undefined {
  if (!server.enabled) return undefined
  return mapMcpServersEntry(server, {})
}
```

```ts
// claude-code.ts
function mapClaudeCodeServerEntry(
  server: McpConfig['servers'][string],
): McpServersEntry | undefined {
  if (!server.enabled) return undefined
  return mapMcpServersEntry(server, { remoteTransportType: 'http' })
}
```

The per-agent file is the place for target-specific rendering knobs (like Claude Code's `type: "http"` remote transport) and the disabled-server rule (return `undefined` to omit). `mapMcpServersEntry` holds the shared mapping logic and exposes per-harness differences through its option rather than separate code paths. Each wrapper is declared as its surface's `mapServer` on the harness adapter's `McpSurface` row, and the `OWNED_ENTRY_MCP_TARGETS` projection carries it through by reference.

### Adding a new per-server shape

Write a per-server mapper (analogous to `mapMcpServersEntry` or `mapOpencodeServerEntry`) that maps one canonical `McpServer` to the target's entry value, returning `undefined` for a disabled server the format cannot represent. Declare the surface ON the harness adapter's `McpSurface` row: its `entryLocation` (the container path, `format`, and opencode-only birth scaffolding), that `mapServer`, and an `envReference` regex. `OWNED_ENTRY_MCP_TARGETS` (`mcp/owned-entry-targets.ts`) is a projection of those rows, so the splice strategy (built by `buildMcpStrategy`) and the reserved container key both derive from the same `entryLocation`. You never restate the container key or hand-build a strategy. No output-family registry or whole-file builder is involved.

### Reusing an existing shape

If the new target uses `mcpServers` JSON (same root key, same `command`/`args`/`env` + `url`/`headers` shapes), add a per-agent wrapper over `mapMcpServersEntry` (with or without `remoteTransportType`) and declare the surface's `entryLocation.containerPath` as `['mcpServers']`. No changes to `mapMcpServersEntry` are needed.

If the new target uses a root key other than `mcpServers` but is otherwise JSON, give it its own mapper and `entryLocation.containerPath` (example: GitHub Copilot for VS Code uses `['servers']` and `mapVscodeServersEntry`).

## See also

- [agentplan-mcp-contract.md](../agentplan-mcp-contract.md): canonical MCP config contract and per-target mapping rules
- [mcp-harness-support.md](../mcp-harness-support.md): verified harness schemas, evidence matrix, and support tiers
- [harnesses.md](harnesses.md): harness bridge packaging and per-target artifact paths
- [lifecycle.md](lifecycle.md): ownership, drift detection, and artifact write lifecycle
- [usage.md](usage.md): end-to-end examples for enabling and configuring targets
