import { mapMcpServersEntry } from './mcp-servers.ts'
import type { McpServersEntry } from './mcp-servers.ts'
import type { McpConfig } from '../mcp/validator.ts'

// Gemini CLI reads project MCP servers from `.gemini/settings.json` under the
// common `mcpServers` root. Its modern remote transport is `url` + `type`
// (`"http"` for Streamable HTTP, `"sse"` for SSE), which is byte-identical to
// the shape Claude Code emits, so Gemini reuses the common mapper with the http
// transport tag rather than its own. The legacy `httpUrl` key is deprecated
// upstream (google-gemini/gemini-cli PR #13762) in favor of `url` + `type`, so
// it is intentionally not emitted.
//
// Version floor: Gemini 0.22.x and earlier rejected the `type` key outright
// ("Unrecognized key(s) in object: 'type'", issue #15551), fixed upstream by
// PR #15465 and in stable since early 2026 (latest 0.46.0 as of 2026-06). A
// developer pinned to a pre-fix release would need the deprecated `httpUrl`
// instead; we target current Gemini.
//
// Known limitations (the canonical MCP model cannot express these, so they are
// not Gemini-specific regressions): every remote is tagged `type: "http"`
// because the model carries no SSE-vs-HTTP discriminant, so a genuinely SSE-only
// server is unsupported; and local `cwd`/`timeout`, plus OAuth and
// trust/tool-filter fields, are dropped. Disabled servers are omitted: Gemini
// persists enablement in a separate `~/.gemini/mcp-server-enablement.json`, not
// a `settings.json` field.
//
// `.gemini/settings.json` is Gemini's whole settings file, not an MCP-only file:
// agentplan owns only the MCP server entries it wrote (owned-entry, design-04),
// preserving the user's other settings.

/**
 * The per-server value Gemini writes for one canonical MCP server under
 * `mcpServers.<name>` — the same `http`-tagged remote / command-based local
 * shape Claude Code emits. Exposed for the owned-entry planner.
 *
 * Gemini omits disabled servers (enablement lives in a separate file, not
 * settings.json), so the caller must never pass a disabled server here;
 * `mapMcpServersEntry` throws if it does.
 */
function mapGeminiServerEntry(
  server: McpConfig['servers'][string],
): McpServersEntry {
  return mapMcpServersEntry(server, { remoteTransportType: 'http' })
}

/**
 * The owned-entry surface mapper for Gemini: omits disabled servers (enablement
 * lives in a separate file, not settings.json) by returning `undefined`, and maps
 * every enabled server through {@link mapGeminiServerEntry}. The planner treats
 * `undefined` as "omit", so a disabled server is neither upserted nor left behind.
 */
function mapGeminiOwnedEntry(
  server: McpConfig['servers'][string],
): McpServersEntry | undefined {
  return server.enabled ? mapGeminiServerEntry(server) : undefined
}

/**
 * Gemini substitutes `$VAR` and `${VAR}` in env/headers values
 * (google-gemini.github.io/gemini-cli MCP docs). `{env:VAR}` carries no `$`
 * and is a literal for Gemini, so it must not pass the secrets gate there.
 */
const GEMINI_ENV_REFERENCE = /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/

export { GEMINI_ENV_REFERENCE, mapGeminiOwnedEntry, mapGeminiServerEntry }
