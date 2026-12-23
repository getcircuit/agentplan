import { defineHarness } from './define-agent.ts'
import { MCP_SERVERS_CONTAINER_KEY, mapMcpServersEntry } from './mcp-servers.ts'
import { field, unsupported } from '../custom-agents/trait-bindings.ts'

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
// agentplan owns only the MCP server entries it wrote (owned-entry),
// preserving the user's other settings.

export const harness = defineHarness({
  id: 'gemini',
  label: 'Gemini',
  detection: {
    // Only CLI files identify Gemini because Antigravity also creates
    // ~/.gemini/config and ~/.gemini/antigravity.
    globalConfigPaths: [
      '.gemini/settings.json',
      '.gemini/oauth_creds.json',
      '.gemini/google_accounts.json',
      '.gemini/projects.json',
      '.gemini/trustedFolders.json',
    ],
  },
  surfaces: {
    instructions: [{ path: 'GEMINI.md', homePath: '.gemini/GEMINI.md' }],
    configs: [
      {
        path: '.gemini/settings.json',
        format: 'json',
        mcp: {
          containerKey: MCP_SERVERS_CONTAINER_KEY,
          // Gemini stores enablement outside settings.json, so the declaration's
          // default disabled-server policy (omit) is the truthful representation.
          mapServer: (server) =>
            mapMcpServersEntry(server, { remoteTransportType: 'http' }),
          secrets: {
            // Gemini expands both $VAR and ${VAR}; {env:VAR} stays literal.
            pattern: /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/,
            example: '${TOKEN}',
          },
        },
        settingsTarget: true,
      },
    ],
    customAgents: [
      {
        directory: '.gemini/agents',
        traits: {
          name: field('name'),
          description: field('description'),
          launchable: unsupported(),
          readonly: unsupported(),
        },
      },
    ],
    harnessFiles: [{ root: '.gemini' }],
  },
})
