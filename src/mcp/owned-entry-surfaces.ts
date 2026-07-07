// The single registry of MCP surfaces that own individual server entries inside a
// user-owned native config file, rather than owning the whole file (design-04).
// Two consumers read it:
//
// - the owned-entry PLANNER (generate) builds one grouped operation per surface,
//   upserting each desired server with the surface's per-server value mapper and
//   removing every previously-claimed entry that fell out of the config;
// - the owned-entry RESOLVER (clean/doctor) maps a lock record back to its format
//   strategy from the record's ledger id and path alone, no surface config in
//   scope.
//
// Keeping both off one registry means the strategy the planner writes with and the
// strategy clean/doctor read with can never diverge: same container key, same
// birth scaffolding, same canonicalization law.
//
// Every MCP surface is registered here — no MCP config file uses the whole-file
// path any longer (design-04, extended after an ownership audit). The JSONC
// surfaces carry a per-server mapper and env predicate and plan through the
// generic planner: opencode (`opencode.json`), Gemini (`.gemini/settings.json`),
// Claude Code (`.mcp.json`), Cursor (`.cursor/mcp.json`), Junie
// (`.junie/mcp/mcp.json`), and Copilot/VS Code (`.vscode/mcp.json`, container key
// `servers`). Codex (`.codex/config.toml`, TOML) is resolver-only — it plans
// through its own mapMcpToCodexEntries path and runs its own TOML secrets gate.

import { mapClaudeCodeServerEntry } from '../agents/claude-code.ts'
import { mapCopilotServerEntry } from '../agents/copilot.ts'
import { mapCursorServerEntry } from '../agents/cursor.ts'
import { mapGeminiServerEntry } from '../agents/gemini.ts'
import { mapJunieServerEntry } from '../agents/junie.ts'
import {
  mapOpencodeServerEntry,
  OPENCODE_SCHEMA_URL,
} from '../agents/opencode.ts'
import { createJsoncOwnedEntryStrategy } from '../artifacts/jsonc-strategy.ts'
import { createTomlOwnedEntryStrategy } from '../artifacts/toml-strategy.ts'
import type { OwnedEntryFormatStrategy } from '../artifacts/owned-entry.ts'
import type { McpServer } from './validator.ts'

/**
 * Maps one canonical MCP server to the value this surface writes under its
 * container, or `undefined` to OMIT the server entirely. Undefined is how a
 * harness that cannot persist a disabled server (Gemini: enablement lives in a
 * separate file) drops it — the planner then removes any previously-claimed
 * entry for it and never upserts one. opencode instead maps a disabled server to
 * `{ enabled: false }` (never undefined), because it persists disablement in the
 * config. The returned value is byte-identical to the per-server shape the
 * whole-file renderer emitted, so the harness-visible schema is unchanged.
 */
type OwnedEntryServerMapper = (server: McpServer) => unknown

/**
 * One MCP surface whose ownership is per server entry inside a user-owned file.
 * `surfaceId` and `artifactPath` key the lock record (`mcp-entries:<surfaceId>`
 * at `artifactPath`); `createStrategy` parses and splices that file.
 *
 * `mapServer` and `envReference` drive the GENERIC (JSONC) planner and secrets
 * gate and are present only for surfaces those generic paths handle. Codex is
 * registered for `createStrategy` alone — the resolver (clean/doctor) must
 * reach its TOML strategy from the lock — but plans through its own
 * `mapMcpToCodexEntries` path and runs a richer TOML-specific secrets gate
 * (trust, blocked keys, `args`), so it omits both. The generic planner and
 * secrets scanner skip any surface lacking the field they need.
 *
 * `mapServer` produces each managed entry's canonical value; `envReference` is
 * THIS harness's documented env-reference syntax as a regex (the secrets gate
 * must not accept another harness's syntax — the other harness reads it as a
 * literal). The scanner needs the pattern itself, not just a boolean predicate:
 * a mixed value ("Bearer sk-literal ${TOKEN}") must have its references
 * STRIPPED so the residual literal is still judged, or the literal would ride
 * a reference through the gate.
 */
type OwnedEntryMcpSurface = {
  surfaceId: string
  artifactPath: string
  createStrategy: () => OwnedEntryFormatStrategy
  mapServer?: OwnedEntryServerMapper
  envReference?: RegExp
}

/**
 * opencode substitutes `{env:VAR}` anywhere in a config string value
 * (opencode.ai/docs/mcp-servers). `$VAR` is NOT substitution for opencode; it
 * stays a literal, so it must not pass the secrets gate there.
 */
const OPENCODE_ENV_REFERENCE = /\{env:[A-Za-z_][A-Za-z0-9_]*\}/

/**
 * Gemini CLI substitutes `$VAR` and `${VAR}` in env/headers values
 * (google-gemini.github.io/gemini-cli MCP docs). `{env:VAR}` carries no `$`
 * and is a literal for Gemini, so it must not pass the secrets gate there.
 */
const GEMINI_ENV_REFERENCE = /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/

/**
 * Claude Code expands `${VAR}` and `${VAR:-default}` anywhere in a `.mcp.json`
 * string value (code.claude.com/docs/en/mcp). It does NOT expand `$VAR` (no
 * braces) or `{env:VAR}`, so those stay literals and must not pass the gate here.
 */
const CLAUDE_CODE_ENV_REFERENCE = /\$\{[A-Za-z_][A-Za-z0-9_]*(:-[^}]*)?\}/

/**
 * Cursor substitutes `${env:VAR}` in `.cursor/mcp.json` string values
 * (forum.cursor.com "How to use environment variables in mcp.json"). A bare
 * `${VAR}` (no `env:` prefix) or `$VAR` is a literal for Cursor, so only the
 * `${env:...}` form passes.
 */
const CURSOR_ENV_REFERENCE = /\$\{env:[A-Za-z_][A-Za-z0-9_]*\}/

/**
 * Junie references env vars in `.junie/mcp/mcp.json` two documented ways: bare
 * `$VAR` in the `env` map, and `${env:VAR}` in remote headers
 * (junie.jetbrains.com/docs/junie-cli-mcp-configuration.html). Both count as
 * indirection here; the `${env:...}` alternative is tried first so a header value
 * is not mis-read as a bare `$env` reference.
 */
const JUNIE_ENV_REFERENCE =
  /\$\{env:[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*/

/**
 * VS Code (Copilot) resolves two indirection forms in `.vscode/mcp.json`:
 * `${input:id}` prompts for a value from the top-level `inputs` array
 * (code.visualstudio.com/docs/agents/reference/mcp-configuration), and
 * `${env:VAR}` reads an environment variable (the general VS Code variable
 * reference, code.visualstudio.com/docs/reference/variables-reference). Either
 * form is indirection; a bare `$VAR` or `${VAR}` is a literal for VS Code.
 */
const VSCODE_ENV_REFERENCE =
  /\$\{(input:[A-Za-z0-9_-]+|env:[A-Za-z_][A-Za-z0-9_]*)\}/

const OWNED_ENTRY_MCP_SURFACES: OwnedEntryMcpSurface[] = [
  {
    surfaceId: 'opencode',
    artifactPath: 'opencode.json',
    createStrategy: () =>
      createJsoncOwnedEntryStrategy({
        containerKey: 'mcp',
        birth: { schema: OPENCODE_SCHEMA_URL },
      }),
    // opencode persists disablement, so a disabled server maps to
    // `{ enabled: false }` and is never omitted (undefined is impossible here).
    mapServer: (server) => mapOpencodeServerEntry(server),
    envReference: OPENCODE_ENV_REFERENCE,
  },
  {
    surfaceId: 'gemini',
    artifactPath: '.gemini/settings.json',
    createStrategy: () =>
      createJsoncOwnedEntryStrategy({ containerKey: 'mcpServers' }),
    // Gemini omits disabled servers: enablement lives outside settings.json.
    mapServer: (server) =>
      server.enabled ? mapGeminiServerEntry(server) : undefined,
    envReference: GEMINI_ENV_REFERENCE,
  },
  {
    // Claude Code owns its `mcpServers.<name>` entries inside the user's project
    // `.mcp.json` (`claude mcp add --scope project` writes into the same file).
    surfaceId: 'claudeCode',
    artifactPath: '.mcp.json',
    createStrategy: () =>
      createJsoncOwnedEntryStrategy({ containerKey: 'mcpServers' }),
    // `.mcp.json` has no in-file disabled stub, so a disabled server is omitted
    // (mapClaudeCodeServerEntry returns undefined), matching the whole-file path.
    mapServer: (server) => mapClaudeCodeServerEntry(server),
    envReference: CLAUDE_CODE_ENV_REFERENCE,
  },
  {
    // Cursor owns its `mcpServers.<name>` entries inside the user's
    // `.cursor/mcp.json` (Cursor's UI writes project-scope servers there).
    surfaceId: 'cursor',
    artifactPath: '.cursor/mcp.json',
    createStrategy: () =>
      createJsoncOwnedEntryStrategy({ containerKey: 'mcpServers' }),
    // Cursor omits disabled servers (no in-file disabled stub).
    mapServer: (server) => mapCursorServerEntry(server),
    envReference: CURSOR_ENV_REFERENCE,
  },
  {
    // Junie owns its `mcpServers.<name>` entries inside the user's
    // `.junie/mcp/mcp.json` (Junie's MCP Installation Assistant writes it). The
    // nested `.junie/mcp/` parent is created at birth by the executor's
    // recursive mkdir; pruning it on removal is never allowed (design-04).
    surfaceId: 'junie',
    artifactPath: '.junie/mcp/mcp.json',
    createStrategy: () =>
      createJsoncOwnedEntryStrategy({ containerKey: 'mcpServers' }),
    // Junie omits disabled servers (no in-file disabled stub).
    mapServer: (server) => mapJunieServerEntry(server),
    envReference: JUNIE_ENV_REFERENCE,
  },
  {
    // Copilot/VS Code owns its `servers.<name>` entries inside the user's
    // `.vscode/mcp.json` (VS Code "MCP: Add Server" writes it, and the same file
    // legitimately carries top-level user content: an `inputs` array and a
    // `sandbox` key). The container key is `servers`, NOT `mcpServers`.
    surfaceId: 'copilot',
    artifactPath: '.vscode/mcp.json',
    createStrategy: () =>
      createJsoncOwnedEntryStrategy({ containerKey: 'servers' }),
    // VS Code stores enable/disable state outside the file, so a disabled server
    // is omitted (mapCopilotServerEntry returns undefined).
    mapServer: (server) => mapCopilotServerEntry(server),
    envReference: VSCODE_ENV_REFERENCE,
  },
  {
    // Codex (TOML). Registered only so the resolver can reach its strategy from
    // the lock; it plans through mapMcpToCodexEntries and runs its own TOML
    // secrets gate, so it omits mapServer/envReference and the generic planner
    // and secrets scanner skip it.
    surfaceId: 'codex',
    artifactPath: '.codex/config.toml',
    createStrategy: () => createTomlOwnedEntryStrategy(),
  },
]

const OWNED_ENTRY_MCP_SURFACE_BY_ID = new Map(
  OWNED_ENTRY_MCP_SURFACES.map((surface) => [surface.surfaceId, surface]),
)

/** The set of surface ids that own MCP entries rather than the whole file. */
const OWNED_ENTRY_MCP_SURFACE_IDS = new Set(
  OWNED_ENTRY_MCP_SURFACES.map((surface) => surface.surfaceId),
)

/**
 * The root-relative paths agentplan owns per ENTRY, never as a whole file.
 * Under design-04 these files are user-owned; agentplan only ever splices
 * individual MCP server entries into them. No code path may EVER plan a
 * whole-file unlink of one of these paths, whatever a lock record's id or kind
 * says: the invariant is enforced by PATH, not by recognizing a well-formed id,
 * so a malformed or renamed ledger id (e.g. `mcp:opencode-old`) pointing at
 * `opencode.json` still cannot route the user's file into a removal. Clean's
 * never-whole-file-delete guard and generate's orphan-cleanup guard both
 * enforce against this one shared set.
 */
const OWNED_ENTRY_SURFACE_PATHS: ReadonlySet<string> = new Set(
  OWNED_ENTRY_MCP_SURFACES.map((surface) => surface.artifactPath),
)

export {
  OWNED_ENTRY_MCP_SURFACES,
  OWNED_ENTRY_MCP_SURFACE_BY_ID,
  OWNED_ENTRY_MCP_SURFACE_IDS,
  OWNED_ENTRY_SURFACE_PATHS,
}
export type { OwnedEntryMcpSurface, OwnedEntryServerMapper }
