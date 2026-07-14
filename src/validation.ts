import crypto from 'node:crypto'

import { parse, printParseErrorCode } from './vendor/jsonc-parser.mjs'
import type { ParseError } from './vendor/jsonc-parser.mjs'

type ValidationIssue = {
  path: string
  message: string
}

/**
 * Parses the JSONC subset agentplan config files use (comments and trailing
 * commas allowed), throwing on malformed input. The throw is the contract:
 * callers catch it to distinguish a parse failure from a parsed value, since
 * the vendored parser is otherwise tolerant and would return a partial result.
 */
function parseJsonc<T>(text: string): T {
  const errors: ParseError[] = []
  const value = parse(text, errors, { allowTrailingComma: true })

  if (errors.length > 0) {
    const { error, offset } = errors[0]

    throw new SyntaxError(
      `Invalid JSONC at offset ${offset}: ${printParseErrorCode(error)}`,
    )
  }

  return value
}

type ValidationSuccess<T> = { ok: true; value: T; errors: [] }

type ValidationFailure = { ok: false; errors: ValidationIssue[] }

type ValidationResult<T = void> = ValidationSuccess<T> | ValidationFailure

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * True ONLY for a plain object literal: a non-null object that is not an array
 * and whose prototype is `Object.prototype` or `null`. Unlike {@link isRecord},
 * this EXCLUDES `Date` (and smol-toml's `TomlDate`), `Map`, `RegExp`, and any
 * class instance, whose prototype is not `Object.prototype`. A value is a plain
 * data bag only when its prototype is the object literal's or a null-prototype
 * parser bag's.
 *
 * The settings array-element merge uses this to decide whether to RECURSE INTO a
 * value: a plain object is walked key-by-key, but a `Date`/`TomlDate` is an
 * ATOMIC scalar leaf owned or preserved whole. Recursing into a datetime would
 * rebuild it from its zero enumerable keys as `{}` and destroy it, so the
 * classifier must reject it here.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Escapes a string for literal use inside a regular expression. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Validates a value is a record of string-to-string for an MCP output shape,
 * pushing flat `<path> <message>` strings (not ValidationIssue objects) so an
 * output validator's error list stays homogeneous. Shared by the mcpServers and
 * vscodeServers families, whose `headers`/`env` checks are identical.
 */
function validateStringRecordForOutput(
  value: unknown,
  path: string,
  errors: string[],
): void {
  const issues: ValidationIssue[] = []

  validateStringRecord(value, path, issues, {
    objectMessage: 'must be an object',
  })
  errors.push(...issues.map((issue) => `${issue.path} ${issue.message}`))
}

/** Drops keys whose value is undefined, preserving the object's type. */
function omitUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined),
  ) as T
}

function formatObjectKey(key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
    ? `.${key}`
    : `[${JSON.stringify(key)}]`
}

function joinPath(path: string, key: string): string {
  return `${path}${formatObjectKey(key)}`
}

function rejectUnknownKeys(
  value: Record<string, unknown>,
  allowedKeys: ReadonlySet<string> | readonly string[],
  path: string,
  errors: ValidationIssue[],
): void {
  const allowed =
    allowedKeys instanceof Set ? allowedKeys : new Set(allowedKeys)

  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      errors.push({ path: joinPath(path, key), message: 'is not supported' })
    }
  }
}

function rejectFields(
  value: Record<string, unknown>,
  fields: readonly string[],
  path: string,
  errors: ValidationIssue[],
  message = 'is not valid for this MCP server type',
): void {
  for (const field of fields) {
    if (value[field] !== undefined) {
      errors.push({ path: joinPath(path, field), message })
    }
  }
}

function validateOptionalString(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
): string | undefined {
  if (value === undefined) {
    return undefined
  }

  if (typeof value !== 'string' || value.trim() === '') {
    errors.push({ path, message: 'must be a non-empty string' })

    return undefined
  }

  return value
}

function validateOptionalStringArray(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
): string[] | undefined {
  if (value === undefined) {
    return undefined
  }

  if (!Array.isArray(value)) {
    errors.push({ path, message: 'must be an array of strings' })

    return undefined
  }

  const result: string[] = []

  value.forEach((item, index) => {
    if (typeof item !== 'string') {
      errors.push({ path: `${path}[${index}]`, message: 'must be a string' })

      return
    }

    result.push(item)
  })

  return result
}

function validateStringRecord(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
  options: { objectMessage?: string } = {},
): Record<string, string> | undefined {
  if (!isRecord(value)) {
    errors.push({
      path,
      message: options.objectMessage || 'must be an object with string values',
    })

    return undefined
  }

  const result: Record<string, string> = {}

  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') {
      errors.push({ path: joinPath(path, key), message: 'must be a string' })
      continue
    }

    result[key] = item
  }

  return result
}

function validateOptionalStringRecord(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
  options: { objectMessage?: string } = {},
): Record<string, string> | undefined {
  if (value === undefined) {
    return undefined
  }

  return validateStringRecord(value, path, errors, options)
}

function validateOptionalPositiveNumber(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
): number | undefined {
  if (value === undefined) {
    return undefined
  }

  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    errors.push({ path, message: 'must be a positive number' })

    return undefined
  }

  return value
}

function validateRequiredBoolean(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
): boolean | null {
  if (typeof value === 'boolean') {
    return value
  }

  errors.push({ path, message: 'must be a boolean' })

  return null
}

function validateEnumValue<T extends string>(
  value: unknown,
  values: ReadonlySet<T> | readonly T[],
  path: string,
  errors: ValidationIssue[],
  message: string,
): T | undefined {
  const allowed = values instanceof Set ? values : new Set(values)

  if (typeof value !== 'string' || !allowed.has(value as T)) {
    errors.push({ path, message })

    return undefined
  }

  return value as T
}

function formatValidationIssues(errors: readonly ValidationIssue[]): string {
  return errors.map((error) => `${error.path}: ${error.message}`).join('\n')
}

function ok(): { ok: true; errors: [] }
function ok<T>(value: T): ValidationResult<T>
function ok<T>(value?: T): { ok: true; errors: [] } | ValidationResult<T> {
  if (arguments.length === 0) {
    return { ok: true, errors: [] }
  }

  return { ok: true, value: value as T, errors: [] }
}

function fail<T = void>(errors: ValidationIssue[]): ValidationResult<T> {
  return { ok: false, errors }
}

/**
 * Normalizes generated artifact content to exactly one trailing newline (empty
 * content stays empty). Every output builder finalizes through this so the
 * content hashed for drift detection has a single, consistent trailing-newline
 * contract rather than each builder reimplementing it.
 */
function finalizeArtifactContent(content: string): string {
  const body = content.replace(/\n+$/, '')

  return body.length > 0 ? `${body}\n` : ''
}

/**
 * Normalizes a raw source file's bytes before they are concatenated into a
 * generated artifact: strip a leading UTF-8 BOM and rewrite every CRLF/CR line
 * ending to a bare LF. Without this a BOM read from one fragment injects a
 * zero-width character mid-file, and a teammate whose git `autocrlf` checks out
 * CRLF would hash different bytes than a teammate on LF, producing perpetual
 * false-positive doctor drift on the same logical content. Apply this at the
 * source-read boundary so every downstream consumer (assembly, the empty-content
 * check, the content hash) sees the same canonical LF/no-BOM bytes.
 */
function normalizeSourceContent(content: string): string {
  return content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
}

/** SHA-256 hex digest of a string. Used to prove lock ownership of artifacts. */
function hashText(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex')
}

export {
  escapeRegExp,
  fail,
  finalizeArtifactContent,
  formatObjectKey,
  formatValidationIssues,
  hashText,
  isPlainObject,
  isRecord,
  normalizeSourceContent,
  ok,
  omitUndefined,
  parseJsonc,
  rejectFields,
  rejectUnknownKeys,
  validateEnumValue,
  validateOptionalPositiveNumber,
  validateOptionalString,
  validateOptionalStringArray,
  validateOptionalStringRecord,
  validateRequiredBoolean,
  validateStringRecord,
  validateStringRecordForOutput,
}
export type { ValidationIssue, ValidationResult }
