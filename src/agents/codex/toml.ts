// A small, dependency-free TOML writer and subset parser for flat Codex
// documents. Private to the codex agent: this is pure serialization with no
// knowledge of custom-agent semantics, which ./custom-agent.ts owns.

import {
  formatTomlKey,
  quoteTomlString,
} from '../../artifacts/toml-strategy.ts'
import { finalizeArtifactContent } from '../../validation.ts'

/**
 * A flat top-level Codex document: bare `key = value` pairs, no tables. Codex
 * custom-agent files (`.codex/agents/<name>.toml`) use this shape. Only the
 * field types a custom agent needs are modeled. The writer escapes strings with
 * quoteTomlString and the parser reads them back as JSON strings, so a value
 * with quotes, newlines, or backslashes round-trips.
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
 * Parses a flat top-level Codex document back into typed key/value pairs. Used by the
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

export { formatCodexFlatToml, parseCodexFlatToml }
export type { CodexFlatDocument }
