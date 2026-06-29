// A small, dependency-free TOML writer and subset parser for the Codex
// mcp_servers config shape. Private to the codex agent: this is pure
// serialization (CodexMcpEntry <-> TOML text) with no knowledge of MCP config
// semantics. The adapter in ./index.ts owns the mapping and field validation.

import { finalizeArtifactContent } from '../../validation.ts'

type CodexMcpEntry = {
  command?: string
  args?: string[]
  url?: string
  cwd?: string
  enabled?: boolean
  startup_timeout_ms?: number
  scopes?: string[]
  oauth_resource?: string
  env?: Record<string, string>
  http_headers?: Record<string, string>
}

type ParsedTable = {
  serverName: string
  nestedTable: 'env' | 'http_headers' | null
}

const codexScalarFields = new Set([
  'args',
  'command',
  'cwd',
  'enabled',
  'oauth_resource',
  'scopes',
  'startup_timeout_ms',
  'url',
])
const codexNestedTables = new Set(['env', 'http_headers'])

/**
 * A flat top-level Codex document: bare `key = value` pairs, no tables. Codex
 * custom-agent files (`.codex/agents/<name>.toml`) use this shape, unlike the
 * `[mcp_servers.*]` table layout above. Only the field types a custom agent
 * needs are modeled; the writer and the subset parser below share the same
 * string escaping (quoteTomlString), so a value with quotes, newlines, or
 * backslashes round-trips.
 */
type CodexFlatDocument = Record<string, string | number | boolean | string[]>

function formatCodexFlatToml(document: CodexFlatDocument): string {
  const lines: string[] = []
  for (const [key, value] of Object.entries(document)) {
    if (typeof value === 'string') {
      lines.push(`${formatTomlKey(key)} = ${quoteTomlString(value)}`)
    } else if (typeof value === 'boolean') {
      lines.push(`${formatTomlKey(key)} = ${value ? 'true' : 'false'}`)
    } else if (typeof value === 'number') {
      lines.push(`${formatTomlKey(key)} = ${value}`)
    } else {
      lines.push(
        `${formatTomlKey(key)} = [${value
          .map((item) => quoteTomlString(item))
          .join(', ')}]`,
      )
    }
  }
  return finalizeArtifactContent(lines.join('\n'))
}

/**
 * Parses a flat top-level Codex document back into typed key/value pairs,
 * reusing the same value grammar as the mcp-table parser. Used by the
 * custom-agent renderer's round-trip self-check: serialize, parse back, and
 * confirm every string field survived escaping intact.
 */
function parseCodexFlatToml(
  content: string,
): { ok: true; value: CodexFlatDocument } | { ok: false; errors: string[] } {
  const document: CodexFlatDocument = {}
  const errors: string[] = []

  for (const [index, rawLine] of content.split(/\r?\n/).entries()) {
    const lineNumber = index + 1
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) {
      continue
    }
    if (line.startsWith('[')) {
      errors.push(`line ${lineNumber}: a flat document has no tables`)
      continue
    }

    const separatorIndex = line.indexOf('=')
    if (separatorIndex === -1) {
      errors.push(`line ${lineNumber}: assignment must contain =`)
      continue
    }
    const key = parseTomlKey(
      line.slice(0, separatorIndex).trim(),
      lineNumber,
      errors,
    )
    if (!key) {
      continue
    }
    const value = parseTomlValue(
      line.slice(separatorIndex + 1).trim(),
      lineNumber,
      errors,
    )
    if (value === undefined) {
      continue
    }
    document[key] = value
  }

  return errors.length > 0
    ? { ok: false, errors }
    : { ok: true, value: document }
}

function formatCodexToml(entries: Record<string, CodexMcpEntry>): string {
  const blocks: string[] = []
  for (const [name, entry] of Object.entries(entries)) {
    const lines = [`[mcp_servers.${quoteTomlString(name)}]`]

    pushStringField(lines, 'command', entry.command)
    pushStringArrayField(lines, 'args', entry.args)
    pushStringField(lines, 'url', entry.url)
    pushStringField(lines, 'cwd', entry.cwd)
    pushBooleanField(lines, 'enabled', entry.enabled)
    pushNumberField(lines, 'startup_timeout_ms', entry.startup_timeout_ms)
    pushStringArrayField(lines, 'scopes', entry.scopes)
    pushStringField(lines, 'oauth_resource', entry.oauth_resource)

    blocks.push(lines.join('\n'))
    pushStringMapBlock(blocks, name, 'env', entry.env)
    pushStringMapBlock(blocks, name, 'http_headers', entry.http_headers)
  }
  return finalizeArtifactContent(blocks.join('\n\n'))
}

function pushStringField(
  lines: string[],
  name: string,
  value: string | undefined,
): void {
  if (value !== undefined) {
    lines.push(`${name} = ${quoteTomlString(value)}`)
  }
}

function pushStringArrayField(
  lines: string[],
  name: string,
  value: string[] | undefined,
): void {
  if (value !== undefined) {
    lines.push(
      `${name} = [${value.map((item) => quoteTomlString(item)).join(', ')}]`,
    )
  }
}

function pushBooleanField(
  lines: string[],
  name: string,
  value: boolean | undefined,
): void {
  if (value !== undefined) {
    lines.push(`${name} = ${value ? 'true' : 'false'}`)
  }
}

function pushNumberField(
  lines: string[],
  name: string,
  value: number | undefined,
): void {
  if (value !== undefined) {
    lines.push(`${name} = ${value}`)
  }
}

function pushStringMapBlock(
  blocks: string[],
  serverName: string,
  tableName: 'env' | 'http_headers',
  value: Record<string, string> | undefined,
): void {
  if (!value) {
    return
  }

  const lines = [`[mcp_servers.${quoteTomlString(serverName)}.${tableName}]`]
  for (const [key, item] of Object.entries(value).sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    lines.push(`${formatTomlKey(key)} = ${quoteTomlString(item)}`)
  }
  blocks.push(lines.join('\n'))
}

// A high surrogate without a following low surrogate, or a low surrogate
// without a preceding high one.
const loneSurrogatePattern =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

function quoteTomlString(value: string): string {
  // TOML requires \uXXXX escapes to be Unicode scalar values; JSON.stringify
  // emits a lone surrogate as an escape Codex's strict parser rejects, taking
  // the whole config.toml down. The value may carry secrets, so the error
  // must not echo it.
  if (loneSurrogatePattern.test(value)) {
    throw new Error(
      'string contains a lone surrogate, which TOML cannot represent',
    )
  }

  // JSON.stringify leaves U+007F (DEL) literal, but TOML forbids unescaped
  // control characters in basic strings.
  return JSON.stringify(value).replace(/\u007f/g, '\\u007F')
}

function formatTomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : quoteTomlString(key)
}

function parseCodexMcpToml(
  content: string,
):
  | { ok: true; value: Record<string, CodexMcpEntry> }
  | { ok: false; errors: string[] } {
  const entries: Record<string, CodexMcpEntry> = {}
  const errors: string[] = []
  let currentTable: ParsedTable | null = null

  for (const [index, rawLine] of content.split(/\r?\n/).entries()) {
    const lineNumber = index + 1
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) {
      continue
    }

    if (line.startsWith('[') && line.endsWith(']')) {
      const table = parseCodexTable(line, lineNumber, errors)
      if (table) {
        currentTable = table
        entries[table.serverName] ??= {}
      }
      continue
    }

    if (!currentTable) {
      errors.push(`line ${lineNumber}: value must be inside mcp_servers table`)
      continue
    }

    parseCodexAssignment(line, lineNumber, currentTable, entries, errors)
  }

  return errors.length > 0
    ? { ok: false, errors }
    : { ok: true, value: entries }
}

function parseCodexTable(
  line: string,
  lineNumber: number,
  errors: string[],
): ParsedTable | null {
  const table = line.slice(1, -1).trim()
  const match =
    /^mcp_servers\."((?:[^"\\]|\\.)*)"(?:\.(env|http_headers))?$/.exec(table)
  if (!match) {
    errors.push(`line ${lineNumber}: table must be [mcp_servers."id"]`)
    return null
  }

  try {
    return {
      serverName: JSON.parse(`"${match[1]}"`) as string,
      nestedTable: (match[2] as 'env' | 'http_headers' | undefined) ?? null,
    }
  } catch {
    errors.push(`line ${lineNumber}: table key must be a valid TOML string`)
    return null
  }
}

function parseCodexAssignment(
  line: string,
  lineNumber: number,
  table: ParsedTable,
  entries: Record<string, CodexMcpEntry>,
  errors: string[],
): void {
  const separatorIndex = line.indexOf('=')
  if (separatorIndex === -1) {
    errors.push(`line ${lineNumber}: assignment must contain =`)
    return
  }

  const rawKey = line.slice(0, separatorIndex).trim()
  const rawValue = line.slice(separatorIndex + 1).trim()
  const key = parseTomlKey(rawKey, lineNumber, errors)
  if (!key) {
    return
  }

  const value = parseTomlValue(rawValue, lineNumber, errors)
  if (value === undefined) {
    return
  }

  // Table parsing creates the entry before any assignment can reference it.
  const entry = (entries[table.serverName] ??= {})

  if (table.nestedTable) {
    if (typeof value !== 'string') {
      errors.push(
        `mcp_servers.${table.serverName}.${table.nestedTable}.${key} must be a string`,
      )
      return
    }
    const nested = entry[table.nestedTable] ?? {}
    nested[key] = value
    entry[table.nestedTable] = nested
    return
  }

  if (!codexScalarFields.has(key)) {
    errors.push(`mcp_servers.${table.serverName}.${key} is not supported`)
    return
  }
  ;(entry as Record<string, unknown>)[key] = value
}

function parseTomlKey(
  rawKey: string,
  lineNumber: number,
  errors: string[],
): string | null {
  if (/^[A-Za-z0-9_-]+$/.test(rawKey)) {
    return rawKey
  }

  if (rawKey.startsWith('"') && rawKey.endsWith('"')) {
    try {
      return JSON.parse(rawKey) as string
    } catch {
      errors.push(`line ${lineNumber}: key must be a valid TOML string`)
      return null
    }
  }

  errors.push(`line ${lineNumber}: key is not supported`)
  return null
}

function parseTomlValue(
  rawValue: string,
  lineNumber: number,
  errors: string[],
): string | boolean | number | string[] | undefined {
  if (rawValue === 'true') return true
  if (rawValue === 'false') return false
  if (/^-?\d+(?:\.\d+)?$/.test(rawValue)) return Number(rawValue)
  if (rawValue.startsWith('"') && rawValue.endsWith('"')) {
    try {
      return JSON.parse(rawValue) as string
    } catch {
      errors.push(`line ${lineNumber}: string value is invalid`)
      return undefined
    }
  }
  if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
    return parseTomlStringArray(rawValue, lineNumber, errors)
  }

  errors.push(`line ${lineNumber}: value type is not supported`)
  return undefined
}

function parseTomlStringArray(
  rawValue: string,
  lineNumber: number,
  errors: string[],
): string[] | undefined {
  try {
    const parsed = JSON.parse(rawValue) as unknown
    if (
      Array.isArray(parsed) &&
      parsed.every((item) => typeof item === 'string')
    ) {
      return parsed
    }
  } catch {
    // Fall through to the shared validation error below.
  }

  errors.push(`line ${lineNumber}: array must contain only strings`)
  return undefined
}

export {
  formatCodexFlatToml,
  formatCodexToml,
  parseCodexFlatToml,
  parseCodexMcpToml,
}
export type { CodexFlatDocument, CodexMcpEntry }
