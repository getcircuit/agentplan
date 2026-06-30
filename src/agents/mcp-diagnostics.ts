// Shared contract for adapter-owned MCP compatibility diagnostics. Lives next
// to the adapters so they can import it without creating a cycle through
// `index.ts`, which itself imports each adapter's `collectDiagnostics`.

import type { Diagnostic } from '../diagnostics.ts'
import type { McpServer } from '../mcp/validator.ts'

/**
 * Per-target input. Each adapter sees only the servers it will actually emit
 * on its artifact (enabled, included in the per-target plan). A server
 * disabled for one target via `mcp.targets` never reaches that target's
 * adapter, so the adapter never re-derives target membership.
 */
type AgentMcpDiagnosticInput = {
  servers: Array<{ name: string; server: McpServer }>
}

type AgentMcpDiagnosticCollector = (
  input: AgentMcpDiagnosticInput,
) => Diagnostic[]

export type { AgentMcpDiagnosticCollector, AgentMcpDiagnosticInput }
