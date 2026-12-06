// Shared contract for adapter-owned MCP compatibility diagnostics. Lives next
// to the adapters so they can import it without creating a cycle through
// `index.ts`, which itself imports each adapter's `collectDiagnostics`.

import type { Diagnostic } from '../diagnostics.ts'
import type { McpServer } from '../mcp/validator.ts'

/**
 * Per-surface input. Each adapter sees only the servers it will actually emit
 * on its artifact (enabled, included in the per-surface plan), so the adapter
 * never re-derives surface membership.
 */
type HarnessMcpDiagnosticInput = {
  servers: Array<{ name: string; server: McpServer }>
  omittedServers?: string[]
}

type HarnessMcpDiagnosticCollector = (
  input: HarnessMcpDiagnosticInput,
) => Diagnostic[]

export type { HarnessMcpDiagnosticCollector, HarnessMcpDiagnosticInput }
