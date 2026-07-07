import { buildMcpServersArtifact, mapMcpServersEntry } from './mcp-servers.ts'
import type { McpServersArtifact, McpServersEntry } from './mcp-servers.ts'
import type { McpConfig } from '../mcp/validator.ts'

// Gemini CLI reads project MCP servers from `.gemini/settings.json` under the
// common `mcpServers` root. Its modern remote transport is `url` + `type`
// (`"http"` for Streamable HTTP, `"sse"` for SSE), which is byte-identical to
// the shape Claude Code already emits, so Gemini reuses the common family with
// the http transport tag rather than its own mapper. The legacy `httpUrl` key
// is deprecated upstream (google-gemini/gemini-cli PR #13762) in favor of
// `url` + `type`, so it is intentionally not emitted.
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
// a `settings.json` field (supportsDisabledEntries is false in the registry).
//
// `.gemini/settings.json` is Gemini's whole settings file, not an MCP-only
// file. As with Codex's `.codex/config.toml`, Agentplan owns it only when it
// wrote it: a pre-existing user settings file is preserved with a warning
// rather than overwritten (see the artifact ownership model).
function buildGeminiMcpArtifact(mcp: McpConfig): McpServersArtifact {
  return buildMcpServersArtifact(mcp, { remoteTransportType: 'http' })
}

/**
 * The per-server value Gemini writes for one canonical MCP server under
 * `mcpServers.<name>`, byte-identical to what {@link buildGeminiMcpArtifact}
 * places there — the same `http`-tagged remote / command-based local shape the
 * whole-file renderer emitted. Exposed for the owned-entry planner so switching
 * to per-entry ownership does not change Gemini's harness-visible schema.
 *
 * Gemini omits disabled servers (supportsDisabledEntries is false: enablement
 * lives in a separate file, not settings.json), so the caller must never pass a
 * disabled server here; `mapMcpServersEntry` throws if it does, matching the
 * whole-file mapper's contract.
 */
function mapGeminiServerEntry(
  server: McpConfig['servers'][string],
): McpServersEntry {
  return mapMcpServersEntry(server, { remoteTransportType: 'http' })
}

export { buildGeminiMcpArtifact, mapGeminiServerEntry }
