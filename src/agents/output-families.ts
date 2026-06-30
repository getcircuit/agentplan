// The output-family registry: maps each MCP output family to its validators so
// verify can check a materialized artifact (or a user-edited file on disk)
// against the shape its tool expects. The renderers live with their families
// (mcp-servers.ts, opencode.ts, codex/); this module only dispatches.

import { validateCodexMcpTomlContent } from './codex/index.ts'
import type { AgentMcpOutputFamily } from './index.ts'
import { validateMcpServersOutput } from './mcp-servers.ts'
import { validateOpencodeMcpOutput } from './opencode.ts'
import { validateVscodeServersOutput } from './vscode-servers.ts'

type McpOutputFamilyValidationResult =
  | { ok: true; errors: [] }
  | { ok: false; errors: string[] }

type McpOutputFamilyAdapter = {
  id: AgentMcpOutputFamily
  validateArtifact: ((value: unknown) => McpOutputFamilyValidationResult) | null
  validateContent?: (content: string) => McpOutputFamilyValidationResult
}

// Total over AgentMcpOutputFamily: every family has exactly one adapter, so a
// lookup is never undefined and there is no unknown-family fallback.
const MCP_OUTPUT_FAMILIES: Record<
  AgentMcpOutputFamily,
  McpOutputFamilyAdapter
> = {
  codexToml: {
    id: 'codexToml',
    validateArtifact: null,
    validateContent: validateCodexMcpTomlContent,
  },
  opencode: {
    id: 'opencode',
    validateArtifact: validateOpencodeOutputFamilyArtifact,
  },
  mcpServers: {
    id: 'mcpServers',
    validateArtifact: validateMcpServersOutput,
  },
  vscodeServers: {
    id: 'vscodeServers',
    validateArtifact: validateVscodeServersOutput,
  },
}

function validateMcpOutputFamilyContent(
  outputFamily: AgentMcpOutputFamily,
  content: string,
): string[] {
  const adapter = MCP_OUTPUT_FAMILIES[outputFamily]

  if (adapter.validateContent) {
    const result = adapter.validateContent(content)

    return result.ok ? [] : result.errors
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(content)
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)]
  }

  return validateMcpOutputFamilyArtifact(outputFamily, parsed)
}

function validateMcpOutputFamilyArtifact(
  outputFamily: AgentMcpOutputFamily,
  value: unknown,
): string[] {
  const adapter = MCP_OUTPUT_FAMILIES[outputFamily]

  if (!adapter.validateArtifact) {
    return []
  }

  const result = adapter.validateArtifact(value)

  return result.ok ? [] : result.errors
}

function validateOpencodeOutputFamilyArtifact(
  value: unknown,
): McpOutputFamilyValidationResult {
  const result = validateOpencodeMcpOutput(value)

  return result.ok
    ? { ok: true, errors: [] }
    : {
        ok: false,
        errors: result.errors.map((error) => `${error.path}: ${error.message}`),
      }
}

export {
  MCP_OUTPUT_FAMILIES,
  validateMcpOutputFamilyContent,
  validateMcpOutputFamilyArtifact,
}
export type { McpOutputFamilyAdapter, McpOutputFamilyValidationResult }
