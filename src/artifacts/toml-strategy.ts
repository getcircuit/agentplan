// The production TOML owned-entry strategy: Codex's `.codex/config.toml`. This
// is a user-owned TOML file whose MCP servers live as `[mcp_servers.<name>]`
// tables (with optional `[mcp_servers.<name>.env]` / `.http_headers` sub-tables).
// agentplan owns only those server tables; everything else in the file — other
// Codex settings, comments, formatting, sibling servers a user added — is the
// user's and must survive every edit untouched (design-04 "Per-format strategy:
// TOML").
//
// Two responsibilities split across two engines:
//
//   - Semantic reading (parse, extractEntryValue, residue, empty/birth baselines)
//     uses the vendored smol-toml: spec-compliant TOML 1.0, fail-closed. This is
//     what proves ownership and drives the executor's post-edit invariant.
//   - Text splicing (applyEntries) is HAND-ROLLED and deliberately conservative:
//     a table-span scanner that handles the common Codex shapes and DECLINES
//     anything it cannot confidently span (returning the input unchanged, which
//     makes the executor's scheduledEditsLanded postcondition decline the write).
//     A splicer miss is therefore a refused write, never corruption — smol-toml
//     re-parses the output and the residue invariant is the net.
//
// Why hand-rolled splicing rather than a position-aware CST: a CST TOML parser is
// a heavier, less-trusted dependency (design-04). The conservative scanner plus
// the semantic verification net clears the same safety bar at a fraction of the
// surface.

import { finalizeArtifactContent, isPlainObject } from '../validation.ts'
import { parse, TomlError } from '../vendor/smol-toml.mjs'
import { hashCanonicalValue } from './canonical-value.ts'
import type { OwnedEntryFormatStrategy } from './owned-entry.ts'

/**
 * The single top-level table Codex reads MCP servers from. Passed as the codex
 * surface's `containerPath` (`['mcp_servers']`); exported so the owned-entry
 * registry reuses the literal instead of re-typing it.
 */
const CODEX_MCP_CONTAINER_KEY = 'mcp_servers'

/**
 * The value-free error thrown when a `Date`/`TomlDate` reaches the serializer.
 * agentplan cannot re-serialize a TOML datetime without losing precision or
 * offset: smol-toml retains no source literal, and `toISOString` truncates to
 * milliseconds and normalizes the zone. Rather than emit a wrong datetime (or an
 * empty table), the serializer FAILS; `applyEntries` and `birthDocument` catch
 * this and decline the whole write, leaving the user's datetime byte-for-byte
 * intact. The message carries no value, since a datetime sibling could sit beside
 * a secret in the same table. (design-08 fail-closed; the settings merge path
 * declines datetime keys upstream, so this is defense-in-depth.)
 */
const DATETIME_UNSERIALIZABLE =
  'a TOML datetime cannot be re-serialized without losing precision or offset'

/**
 * Config for one TOML owned-entry strategy instance. `containerPath` addresses
 * the table whose sub-tables are the managed entries: `['mcp_servers']`
 * reproduces Codex's `[mcp_servers.<name>]` tables exactly. `[]` means the
 * DOCUMENT ROOT — the managed entries are top-level TOML keys (`model = "..."`
 * for a scalar, `[<name>]` for an object), which is how a settings surface owns
 * declared keys.
 */
type TomlStrategyConfig = {
  containerPath: string[]
}

/**
 * The opaque parsed document for the TOML strategy: the file's plain-object root
 * value as smol-toml returns it. smol-toml materializes tables as ordinary
 * objects whose keys — including a table literally named `__proto__` — are real
 * OWN data properties (verified: no prototype pollution, `Object.hasOwn` sees
 * them, the value is the table's data, not `Object.prototype`), so downstream
 * code can treat it as a `Record<string, unknown>` and read entries with
 * `Object.hasOwn` exactly like the JSONC strategy does.
 */
type TomlDocument = Record<string, unknown>

/**
 * Coerces the executor's opaque `ParsedDocument` back to the object shape `parse`
 * always returns. The executor only ever hands back a document `parse` produced
 * (never null, always an object root), so a non-object here is impossible in the
 * real flow; coercing to `{}` keeps every operation total and cast-free.
 */
function asDocument(doc: unknown): TomlDocument {
  if (doc !== null && typeof doc === 'object' && !Array.isArray(doc)) {
    return doc as TomlDocument
  }
  return {}
}

/**
 * The container table's members, or `{}` when it is absent or not a plain
 * object. A managed entry is a member of this. `containerPath` navigates from the
 * root: an empty path returns the document itself (the root IS the container), so
 * a root-owned surface reads its entries as top-level keys.
 */
function containerMembers(
  doc: TomlDocument,
  containerPath: string[],
): Record<string, unknown> {
  let node: unknown = doc
  for (const segment of containerPath) {
    if (!isPlainObject(node)) return {}
    node = node[segment]
  }
  return isPlainObject(node) ? node : {}
}

/**
 * Parses TOML text into its plain-object root, or `undefined` when the text is
 * not TOML this strategy can own entries inside. Fail-closed, mirroring the JSONC
 * strategy's decisions where they translate:
 *
 * - A `TomlError` (malformed syntax) declines the whole surface.
 * - smol-toml natively rejects a DUPLICATE table or key (`[mcp_servers.foo]`
 *   twice, or a repeated `key =`) with a `TomlError` — the TOML analogue of the
 *   JSONC duplicate-key fail-closed, so ambiguous ownership never reaches the
 *   proof chain. (Verified against the vendored build; see the strategy test.)
 * - smol-toml natively rejects an integer literal outside JS's safe range
 *   ("integer value cannot be represented losslessly") because it parses TOML
 *   int64 as `number` and refuses lossy ones rather than silently rounding. That
 *   is exactly the JSONC unsafe-integer fail-closed (two distinct out-of-range
 *   literals must not collapse to one double and prove identically) — smol-toml
 *   enforces it at parse, so this strategy needs no hand-rolled integer check.
 *
 * A non-object root is impossible in TOML (the root is always a table), so no
 * explicit root-shape guard is needed beyond `asDocument`'s coercion downstream.
 */
function parseTomlDocument(text: string): TomlDocument | undefined {
  try {
    const value = parse(text)
    // smol-toml always returns a plain object for a valid TOML document (the
    // root is a table). Guard defensively so a surprising shape declines rather
    // than flowing on as a bad document.
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return undefined
    }
    return value as TomlDocument
  } catch (error) {
    // Fail closed on any parse failure. TomlError is the expected shape; a
    // non-TomlError throw (e.g. the lossy-integer guard) is treated identically —
    // an unparseable-for-our-purposes file declines the whole surface.
    if (error instanceof TomlError) return undefined
    return undefined
  }
}

/**
 * Serializes one canonical entry value into its `[mcp_servers.<name>]` table
 * block, in the exact format the existing Codex TOML writer emits
 * (`src/agents/codex/toml.ts`: quoted server name, scalar/array fields on the
 * header table, nested string maps as `.<sub>` sub-tables). Keeping the two in
 * lockstep means a spliced-in entry is byte-shaped like a freshly generated one,
 * so the artifact style stays consistent across the whole-file writer and this
 * splicer.
 *
 * The canonical value is `unknown` (it comes from the planner or a re-parse), so
 * this handles exactly the shapes an MCP entry produces — scalars, string
 * arrays, and one level of nested string tables — and treats any other emittable
 * shape as one it will not emit (the executor's post-splice re-parse + edit-landed
 * check then declines the write if the block does not round-trip). It THROWS only
 * for an unrepresentable value — a lone surrogate, or a `Date`/`TomlDate` that
 * cannot be re-serialized losslessly — which the caller's try/catch turns into a
 * declined write, never echoing a possibly-secret value.
 */
function serializeEntrySpan(
  name: string,
  value: unknown,
  containerPath: string[],
): string {
  // Defense-in-depth (design-08): a `Date`/`TomlDate` as the whole entry value is
  // unserializable at any container depth. FAIL rather than emit a lossy datetime
  // (root scalar) or an empty `[table]` (nested container); the caller's try/catch
  // turns this into a declined write. The settings merge path already declines a
  // datetime-containing key before it reaches here, so this guards the whole-value
  // path and any future caller.
  if (value instanceof Date) throw new Error(DATETIME_UNSERIALIZABLE)

  // Root container + a scalar/array value: a top-level `name = value` assignment,
  // not a table. This is the shape a settings surface owns (`model = "gpt"`). A
  // shape renderScalarField will not emit yields `''`, which the executor's
  // edit-landed net turns into a declined write. (For a nested container the
  // value is always an object, so this branch is never taken.)
  if (containerPath.length === 0 && !isPlainObject(value)) {
    return renderScalarField(name, value) ?? ''
  }

  // ponytail: known cosmetic (tracked task #11). A root-container object
  // entry (a settings key like `statusLine: {...}`) is emitted with a QUOTED header
  // key (`["statusLine"]`) and CODEX_FIELD_ORDER, both inherited from the MCP path
  // this serializer is shared with. It is semantically fine — the canonical hash is
  // quote- and order-insensitive, so ownership proofs and idempotency are unaffected
  // — just not the plainest byte shape for a root key. NOT fixed on purpose: the MCP
  // path (`containerPath: ['mcp_servers']`) must stay byte-identical, and branching
  // this shared serializer on root-vs-nested to drop the quotes/order risks that
  // guarantee for no functional gain.
  const headerLines: string[] = [`[${entryHeaderPath(name, containerPath)}]`]
  const subTableBlocks: string[] = []

  if (isPlainObject(value)) {
    const record = value
    // Emit scalar/array fields in the SAME fixed order as the whole-file Codex
    // writer (src/agents/codex/toml.ts) so a spliced entry is byte-identical to a
    // freshly generated one; any field the writer does not know is appended after
    // in the value's own key order (stable, still valid TOML).
    for (const key of orderedFieldKeys(record)) {
      const field = record[key]
      if (isNestedStringTable(field)) {
        subTableBlocks.push(serializeSubTable(name, key, field, containerPath))
      } else {
        const rendered = renderScalarField(key, field)
        if (rendered !== undefined) headerLines.push(rendered)
      }
    }
  }

  return [headerLines.join('\n'), ...subTableBlocks].join('\n\n')
}

/**
 * The dotted key path of an entry's own table header, WITHOUT brackets:
 * `containerPath` segments as bare-safe keys, then the entry name always quoted
 * (matching the whole-file Codex writer). For `['mcp_servers']` + `linear` this
 * is `mcp_servers."linear"`; for `[]` + `statusLine` it is `"statusLine"`.
 */
function entryHeaderPath(name: string, containerPath: string[]): string {
  return [...containerPath.map(formatTomlKey), quoteTomlString(name)].join('.')
}

/**
 * The canonical field-emission order the whole-file Codex writer uses, so a
 * spliced entry matches a generated one byte-for-byte. Known fields come first in
 * this fixed order; any other key (a future field, or the `env`/`http_headers`
 * sub-tables which sort themselves after) follows in the value's own key order.
 */
const CODEX_FIELD_ORDER = [
  'command',
  'args',
  'url',
  'cwd',
  'enabled',
  'startup_timeout_ms',
  'scopes',
  'oauth_resource',
]

function orderedFieldKeys(record: Record<string, unknown>): string[] {
  const present = new Set(Object.keys(record))
  const ordered = CODEX_FIELD_ORDER.filter((key) => present.has(key))
  const rest = Object.keys(record).filter(
    (key) => !CODEX_FIELD_ORDER.includes(key),
  )
  return [...ordered, ...rest]
}

/** True when a value is a plain object whose every member is a string. */
function isNestedStringTable(value: unknown): value is Record<string, string> {
  // Strict isPlainObject: a `Date`/`TomlDate`, `Map`, or class instance is not a
  // plain data bag and never a string sub-table. Without this a datetime (zero
  // enumerable members) would pass the `every` vacuously and emit as an empty
  // `[...]` sub-table, destroying it; strict classification excludes it so a stray
  // datetime falls to `renderScalarField`, which fails closed.
  if (!isPlainObject(value)) return false
  return Object.values(value).every((item) => typeof item === 'string')
}

/** Renders one `[mcp_servers.<name>.<sub>]` string-map sub-table block. */
function serializeSubTable(
  serverName: string,
  subKey: string,
  table: Record<string, string>,
  containerPath: string[],
): string {
  const lines = [
    `[${entryHeaderPath(serverName, containerPath)}.${formatTomlKey(subKey)}]`,
  ]
  for (const key of Object.keys(table)) {
    lines.push(`${formatTomlKey(key)} = ${quoteTomlString(table[key])}`)
  }
  return lines.join('\n')
}

/**
 * Renders one scalar/array field assignment, or `undefined` for a shape this
 * writer does not emit inline (a nested object is a sub-table, handled above; an
 * unexpected shape is skipped so the round-trip check declines the write). A
 * `Date`/`TomlDate` propagates the {@link renderTomlValue} throw, which the
 * caller's try/catch turns into a declined write, preserving the user's value.
 */
function renderScalarField(key: string, value: unknown): string | undefined {
  const rendered = renderTomlValue(value)
  return rendered === undefined
    ? undefined
    : `${formatTomlKey(key)} = ${rendered}`
}

/**
 * Renders one canonical VALUE as its inline TOML literal (no `key =` prefix), or
 * `undefined` for a shape TOML cannot represent inline (a plain object is a
 * sub-table, not an inline value; `null`/`undefined` have no TOML form; an array
 * with a non-emittable element cannot be rendered whole). The array-element merge
 * splice (design-08 phase 2) uses this to re-render an owned array's value span
 * and to write a scalar leaf.
 *
 * Kept byte-compatible with the field renderer above for the shapes an MCP entry
 * produces (string, boolean, finite number, string array), so a spliced value is
 * shaped like a freshly generated one. It THROWS only for a `Date`/`TomlDate`,
 * which cannot be re-serialized without losing precision or offset (smol-toml keeps
 * no source literal, `toISOString` truncates to ms and normalizes the zone) — the
 * caller turns the throw into a declined write, never echoing a possibly-secret
 * value.
 */
function renderTomlValue(value: unknown): string | undefined {
  if (typeof value === 'string') return quoteTomlString(value)
  if (value instanceof Date) throw new Error(DATETIME_UNSERIALIZABLE)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number' && Number.isFinite(value)) return `${value}`
  if (Array.isArray(value)) {
    // An array is emittable only when EVERY element is (a string, finite number,
    // boolean, or nested emittable array). A non-emittable element (an inline table,
    // `null`) makes the whole array unrenderable, so the caller declines rather than
    // emit a partial array; a `Date` element propagates its throw.
    const items = value.map(renderTomlValue)
    if (items.some((item) => item === undefined)) return undefined
    return `[${items.join(', ')}]`
  }
  return undefined
}

// A high surrogate without a following low surrogate, or a low surrogate without
// a preceding high one. Copied from src/agents/codex/toml.ts so the two writers
// escape identically; a lone surrogate has no valid TOML representation.
const loneSurrogatePattern =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

/**
 * Quotes a string as a TOML basic string, matching the Codex whole-file writer.
 * A lone surrogate has no TOML representation; rather than emit an escape Codex's
 * strict parser rejects, this returns `undefined`-signalling by producing text
 * that will fail the post-splice re-parse — but since the value may carry a
 * secret, it must never appear in an error. So it throws a value-free error,
 * which `applyEntries` catches and turns into a declined write.
 */
function quoteTomlString(value: string): string {
  if (loneSurrogatePattern.test(value)) {
    throw new Error(
      'string contains a lone surrogate, which TOML cannot represent',
    )
  }
  // JSON.stringify leaves U+007F (DEL) literal, but TOML forbids unescaped
  // control characters in basic strings.
  return JSON.stringify(value).replace(/\u007f/g, '\\u007F')
}

/** A bare TOML key when safe, otherwise a quoted basic string. */
function formatTomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : quoteTomlString(key)
}

/**
 * A parsed TOML table header line: the raw header text without brackets, split
 * into dotted key segments (each unquoted or dequoted). `null` when the line is
 * not a table header this scanner understands (an array-of-tables `[[...]]`, or a
 * header whose key path it cannot losslessly split — both force a decline).
 */
type TableHeader = {
  /** The dotted key path, e.g. `['mcp_servers', 'foo', 'env']`. */
  segments: string[]
}

/**
 * The conservative table-span scanner (design-04). `applyEntries` upserts and
 * removes whole `[mcp_servers.<name>]` spans in the RAW text, preserving every
 * other byte, and DECLINES (returns the input unchanged) the moment it sees a
 * shape it cannot confidently span. The executor's re-parse + edit-landed
 * postcondition + residue invariant turn a decline into a refused write.
 *
 * Confident-span rules — the scanner proceeds only when the WHOLE file is a
 * sequence of simple lines it can classify with a line-oriented pass:
 *
 *  - Every non-blank, non-comment line is either a `[table.header]` on its own
 *    line or a `key = value` assignment on its own line.
 *  - No multi-line construct: no multi-line (triple-quoted) string anywhere, no
 *    inline-table or array VALUE that spans lines, no line continuation. A
 *    multi-line string can contain a line that LOOKS like a `[header]`, which
 *    would fool a line scanner into splicing inside a string literal.
 *  - `mcp_servers` appears ONLY as table headers (`[mcp_servers.<name>]` and
 *    their `.env`/sub sub-tables), never as: a plain `[mcp_servers]` table with
 *    inline `foo = ...` entries, a dotted assignment `mcp_servers.name.key = ...`
 *    outside a header, or an array-of-tables `[[mcp_servers...]]`. Each of those
 *    stores servers in a shape whose textual span this scanner cannot delimit,
 *    so any of them declines the whole splice.
 *
 * On a confident file the managed span for server `<name>` runs from its
 * `[mcp_servers."<name>"]` header line through every following line up to (but
 * not including) the next header that is NOT a sub-table of that server — that
 * covers the server's `.env`/`.http_headers` sub-tables and its own assignment
 * lines, and stops at the next sibling server or any other top-level table.
 */
type ScanResult =
  | { ok: true; lines: string[]; spans: Map<string, EntrySpan> }
  | { ok: false }

/**
 * The line range one managed server owns, half-open `[start, end)` over the
 * scanned line array. `start` is the server's `[mcp_servers."<name>"]` header
 * line; `end` is the first line NOT part of the server (the next sibling/top
 * header, or the array end).
 */
type EntrySpan = {
  start: number
  end: number
}

/** Splits raw text into lines, remembering whether it ended with a newline. */
function splitLines(text: string): {
  lines: string[]
  trailingNewline: boolean
} {
  const trailingNewline = text.endsWith('\n')
  const body = trailingNewline ? text.slice(0, -1) : text
  // An empty body yields one empty "line"; treat truly empty text as no lines.
  const lines = body === '' && !trailingNewline ? [] : body.split('\n')
  return { lines, trailingNewline }
}

/** True when a stripped line has no unterminated multi-line-string opener. */
function lineHasNoOpenMultilineString(line: string): boolean {
  // A triple-quote anywhere is a multi-line-string boundary this line-oriented
  // scanner will not reason about. `"""` or `'''` forces a decline.
  return !line.includes('"""') && !line.includes("'''")
}

/**
 * True when a value's text spans no lines and opens no multi-line construct we
 * cannot span: it rejects an assignment whose value starts an inline
 * table/array but does not close it on the same line. A single-line inline table
 * or array is allowed as an opaque value (it is not `mcp_servers` storage), but
 * an UNCLOSED opener means the value continues onto later lines, which would
 * desynchronize the line scanner.
 */
function assignmentValueIsSingleLine(valueText: string): boolean {
  const trimmed = valueText.trim()
  if (trimmed === '') return false
  // Bracket/brace balance on this one line. If an opener is not matched by a
  // closer on the same line, the value continues onto the next line: decline.
  // Counted OUTSIDE of strings so a bracket inside a quoted value does not skew
  // the balance; a triple-quote would already have been rejected upstream.
  let depth = 0
  let inString: '"' | "'" | null = null
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (inString) {
      if (ch === '\\' && inString === '"') {
        i++ // skip the escaped char in a basic string
        continue
      }
      if (ch === inString) inString = null
      continue
    }
    if (ch === '"' || ch === "'") {
      inString = ch
      continue
    }
    if (ch === '#') break // a comment starts; the rest is not value text
    if (ch === '[' || ch === '{') depth++
    else if (ch === ']' || ch === '}') depth--
  }
  // A still-open string or bracket means the value did not close on this line.
  return inString === null && depth === 0
}

/**
 * Parses a table-header line (already known to start with `[` and not `[[`) into
 * its dotted segments, or `null` when the key path cannot be split losslessly
 * (which forces a decline). Handles bare keys and quoted keys with dots inside.
 */
function parseTableHeader(headerInner: string): TableHeader | null {
  const segments: string[] = []
  let i = 0
  const text = headerInner.trim()
  while (i < text.length) {
    // Skip leading dot/space between segments.
    while (i < text.length && (text[i] === ' ' || text[i] === '.')) i++
    if (i >= text.length) break
    if (text[i] === '"' || text[i] === "'") {
      const quote = text[i]
      i++
      let value = ''
      let closed = false
      while (i < text.length) {
        const ch = text[i]
        if (ch === '\\' && quote === '"') {
          // Dequote a basic-string escape via JSON, one char pair at a time.
          const next = text[i + 1]
          if (next === undefined) return null
          try {
            value += JSON.parse(`"\\${next}"`) as string
          } catch {
            return null
          }
          i += 2
          continue
        }
        if (ch === quote) {
          closed = true
          i++
          break
        }
        value += ch
        i++
      }
      if (!closed) return null
      segments.push(value)
    } else {
      let value = ''
      while (i < text.length && text[i] !== '.' && text[i] !== ' ') {
        value += text[i]
        i++
      }
      if (!/^[A-Za-z0-9_-]+$/.test(value)) return null
      segments.push(value)
    }
  }
  return segments.length > 0 ? { segments } : null
}

/**
 * Classifies the whole file line-by-line and, on a confident file, records where
 * each managed server's span starts and ends. Returns `{ ok: false }` the moment
 * it sees a shape outside the confident grammar (see {@link ScanResult}).
 */
function scanDocument(text: string, containerPath: string[]): ScanResult {
  const { lines } = splitLines(text)
  const spans = new Map<string, EntrySpan>()

  // Which server is currently open, so its span can grow as its content lines
  // are consumed. `null` when the current position is not inside a managed
  // server span.
  //
  // A span's END is maintained INCREMENTALLY: it advances only when a line that
  // provably belongs to the server is consumed (its header, its assignments, its
  // sub-table headers). Comment and blank lines never advance it, so a span
  // always ends after its last non-comment, non-blank line — trailing
  // comment-only/blank lines before the next header are SEPARATORS, outside the
  // span, and survive an upsert or removal of the entry. Comments BETWEEN a
  // table's own content lines are inside the span (a later content line advances
  // past them); those are the documented design-04 forfeit, lost only when the
  // entry itself is edited.
  let openServer: string | null = null

  // ROOT container only: true while the current position is inside an UNOWNED
  // dotted top-level table (`[profiles.fast]`) that agentplan does not manage.
  // Such a table's following assignment lines belong to IT, not to a root key,
  // so they must be kept verbatim rather than read as new scalar entries. It is
  // meaningful only when `openServer` is null; opening any managed entry (a
  // single-segment table or a scalar assignment) clears it. Never set for a
  // nested container (mcp_servers), whose grammar has no root-key ambiguity.
  let inUnownedTable = false

  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index]
    const line = raw.trim()

    if (line === '' || line.startsWith('#')) continue

    if (!lineHasNoOpenMultilineString(raw)) return { ok: false }

    if (line.startsWith('[[')) {
      // Array-of-tables. If it targets mcp_servers, this file stores servers in a
      // shape we cannot span. Even if not, `[[` array-of-tables sit between
      // server spans ambiguously, so any of them is outside the confident grammar.
      return { ok: false }
    }

    if (line.startsWith('[')) {
      const end = line.indexOf(']')
      if (end === -1) return { ok: false }
      // Anything after the closing bracket (other than a comment) is not a shape
      // we understand on a header line.
      const trailing = line.slice(end + 1).trim()
      if (trailing !== '' && !trailing.startsWith('#')) return { ok: false }

      const header = parseTableHeader(line.slice(1, end))
      if (header === null) return { ok: false }

      const rest = restUnderContainer(header.segments, containerPath)
      if (rest === null) {
        // A top-level table outside the container prefix ends any open entry span
        // (which already stops at its last content line, before trailing
        // comments). Only reachable for a nested container; a root container has
        // no prefix, so every top-level table is an entry (handled below).
        openServer = null
        continue
      }
      if (rest.length === 0) {
        // The container table itself — e.g. a plain `[mcp_servers]` whose members
        // would be inline entries — is a shape whose per-entry spans we cannot
        // delimit. Decline. (Unreachable for a root container: an empty header is
        // not valid TOML.)
        return { ok: false }
      }
      const name = rest[0]
      if (rest.length === 1) {
        // The entry's own table opens its span. A duplicate header would make the
        // span ambiguous (smol-toml already fails duplicates, but the scanner
        // guards independently). A header for a DIFFERENT entry implicitly ends
        // the open one — its span already stops at its last content line.
        if (spans.has(name)) return { ok: false }
        spans.set(name, { start: index, end: index + 1 })
        openServer = name
        inUnownedTable = false
      } else if (openServer === name) {
        // A sub-table of the CURRENTLY open entry (`[mcp_servers.<x>.env]` of the
        // open server, or `[statusLine.env]` of an open root `[statusLine]`
        // object): part of that entry's span.
        extendSpanTo(spans, openServer, index + 1)
      } else if (containerPath.length === 0 && spans.has(name)) {
        // ROOT container: a sub-table of an owned root OBJECT entry whose `[name]`
        // opened earlier but is no longer open — an intervening table closed it,
        // so this `[name.sub]` is NON-CONTIGUOUS with its entry's span. Splicing
        // the entry cannot cover it without swallowing the tables in between, so
        // DECLINE explicitly (the same stance the mcp_servers surface takes for an
        // out-of-order sub-table). v1 ceiling: owning an object value whose
        // sub-table is non-contiguous in the target is unsupported — consolidate
        // the table into one contiguous block.
        return { ok: false }
      } else if (containerPath.length === 0) {
        // ROOT container: a `>=2`-segment top-level header whose first segment is
        // NOT a managed entry (`[profiles.fast]`, `[tool.ruff.lint]`) is a WHOLE
        // UNOWNED table. Span it verbatim WHATEVER its dotted arity — an
        // agentplan-owned object entry always opens with its own single-segment
        // `[name]` header, so a bare dotted table whose head we never opened can
        // never be one of ours. Its following assignment lines belong to it, so
        // mark the unowned region.
        openServer = null
        inUnownedTable = true
      } else {
        // NESTED container (mcp_servers): a sub-table must belong to the open
        // entry. TOML permits a sub-table of an earlier entry to appear after
        // other tables, but that would make the earlier entry's span
        // non-contiguous (removing it would swallow everything in between), so any
        // out-of-place sub-table declines the whole splice.
        return { ok: false }
      }
      continue
    }

    // An assignment line (`key = value`).
    const eq = indexOfTopLevelEquals(line)
    if (eq === -1) return { ok: false }
    const keyText = line.slice(0, eq).trim()
    const valueText = line.slice(eq + 1)

    // A dotted assignment whose key path lies under the container prefix stores
    // entry data outside a table header — a shape we cannot span. Decline. (For a
    // root container there is no prefix, so this never fires; a bare top-level
    // assignment is a scalar entry, handled below.)
    const keyHeader = parseTableHeader(keyText)
    if (keyHeader === null) return { ok: false }
    if (
      containerPath.length > 0 &&
      restUnderContainer(keyHeader.segments, containerPath) !== null
    ) {
      return { ok: false }
    }

    if (!assignmentValueIsSingleLine(valueText)) return { ok: false }

    // TOML assignments always belong to the most recent table, so an assignment
    // encountered while an entry is open is inside that entry: extend its span to
    // include this line.
    if (openServer !== null) {
      extendSpanTo(spans, openServer, index + 1)
      continue
    }

    // A top-level assignment with no entry open. For a nested container it is user
    // content, left untouched. For a ROOT container it is itself a managed
    // candidate: a bare `name = value` (a single key segment) is a scalar entry
    // spanning this one line.
    if (containerPath.length === 0) {
      if (inUnownedTable) {
        // Inside an unowned dotted top-level table (`[profiles.fast]`): this
        // assignment is that table's content, not a root key — keep it verbatim.
        continue
      }
      if (keyHeader.segments.length !== 1) {
        // A dotted top-level assignment (`a.b = c`) whose head is not an open
        // managed entry is unowned user content — keep it verbatim. It does not
        // open a persistent table context, so the region flag is left unchanged.
        continue
      }
      const scalarName = keyHeader.segments[0]
      if (spans.has(scalarName)) return { ok: false }
      spans.set(scalarName, { start: index, end: index + 1 })
    }
  }

  return { ok: true, lines, spans }
}

/**
 * The header/key segments that lie UNDER `containerPath`, or `null` when the
 * segments are not prefixed by it. `[]` (root) matches everything and returns the
 * full segments. For `['mcp_servers']`: `['mcp_servers','linear']` → `['linear']`,
 * `['other']` → `null`, `['mcp_servers']` → `[]` (the container table itself).
 */
function restUnderContainer(
  segments: string[],
  containerPath: string[],
): string[] | null {
  if (segments.length < containerPath.length) return null
  for (let i = 0; i < containerPath.length; i++) {
    if (segments[i] !== containerPath[i]) return null
  }
  return segments.slice(containerPath.length)
}

/**
 * Advances the open server's span end to `end` (exclusive). Called only for
 * lines that provably belong to the server, so comment/blank lines never grow a
 * span and every span ends after its last content line.
 */
function extendSpanTo(
  spans: Map<string, EntrySpan>,
  server: string,
  end: number,
): void {
  const span = spans.get(server)
  if (span) span.end = end
}

/**
 * The index of the top-level `=` in an assignment line: the first `=` that is not
 * inside a quoted key. Returns -1 when there is none (not an assignment).
 */
function indexOfTopLevelEquals(line: string): number {
  let inString: '"' | "'" | null = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inString) {
      if (ch === '\\' && inString === '"') {
        i++
        continue
      }
      if (ch === inString) inString = null
      continue
    }
    if (ch === '"' || ch === "'") {
      inString = ch
      continue
    }
    if (ch === '#') return -1 // a comment, no assignment
    if (ch === '=') return i
  }
  return -1
}

// ── Surgical path-level splice (design-08 phase 2) ────────────────────────────
// The whole-value `applyEntries` path re-serializes an owned key's ENTIRE value,
// which loses precision on a datetime SIBLING of a merged array and can delete a
// user's empty container. These leaf-level primitives edit ONLY the target path's
// value span, leaving the rest of the containing table byte-for-byte intact
// (sibling keys, their comments, datetime siblings, blank lines, the header, the
// container). They REUSE the strategy's line-classification machinery
// (`scanDocument` as the confident-file safety gate, `parseTableHeader` /
// `indexOfTopLevelEquals` / `splitLines`) rather than a fresh TOML scanner. The
// only named ceiling: a comment INSIDE a merged array is re-rendered away (the
// array's whole value span is rewritten); everything OUTSIDE the array is
// preserved. A value TOML cannot represent inline, or a non-confident file, THROWS
// so the settings-merge caller nets it into a declined write.

/** True when two dotted key paths are equal segment-for-segment. */
function pathsEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((segment, i) => segment === b[i])
}

/**
 * The index in `text` of the first `#` that starts a comment (not inside a quoted
 * value), or `text.length` when there is none. String-aware, mirroring the string
 * handling in {@link indexOfTopLevelEquals}, so a `#` inside a basic/literal string
 * is not mistaken for a comment.
 */
function commentStartIndex(text: string): number {
  let inString: '"' | "'" | null = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (ch === '\\' && inString === '"') {
        i++
        continue
      }
      if (ch === inString) inString = null
      continue
    }
    if (ch === '"' || ch === "'") {
      inString = ch
      continue
    }
    if (ch === '#') return i
  }
  return text.length
}

/**
 * The line holding the assignment at dotted `path`, and the exact character span of
 * its VALUE (after `=`, before any trailing comment, whitespace-trimmed), or `null`
 * when no assignment matches. Tracks the active `[table]` context exactly as
 * {@link scanDocument} does, so an assignment's FULL path is the current table path
 * plus its own (possibly dotted) key segments. Only called after `scanDocument`
 * proves the file is line-classifiable, so every non-blank/comment line is a
 * `[header]` or a single-line `key = value`.
 */
type LeafLocation = { lineIndex: number; valueStart: number; valueEnd: number }

function locateLeaf(lines: string[], path: string[]): LeafLocation | null {
  let tablePath: string[] = []
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index]
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue

    if (line.startsWith('[')) {
      const end = line.indexOf(']')
      if (end === -1) return null
      const header = parseTableHeader(line.slice(1, end))
      if (header === null) return null
      tablePath = header.segments
      continue
    }

    const eq = indexOfTopLevelEquals(raw)
    if (eq === -1) continue
    const keyHeader = parseTableHeader(raw.slice(0, eq).trim())
    if (keyHeader === null) continue
    if (!pathsEqual([...tablePath, ...keyHeader.segments], path)) continue

    // The value span: from just after `=`, skip leading whitespace and stop before
    // a trailing comment, right-trimming whitespace so only the value is replaced.
    const afterEq = eq + 1
    const rest = raw.slice(afterEq)
    const commentAt = commentStartIndex(rest)
    let start = 0
    while (start < commentAt && (rest[start] === ' ' || rest[start] === '\t')) {
      start++
    }
    let stop = commentAt
    while (
      stop > start &&
      (rest[stop - 1] === ' ' || rest[stop - 1] === '\t')
    ) {
      stop--
    }
    return {
      lineIndex: index,
      valueStart: afterEq + start,
      valueEnd: afterEq + stop,
    }
  }
  return null
}

/** The line index of the `[table]` header whose segments equal `tablePath`, or -1. */
function findTableHeaderIndex(lines: string[], tablePath: string[]): number {
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim()
    if (!line.startsWith('[') || line.startsWith('[[')) continue
    const end = line.indexOf(']')
    if (end === -1) continue
    const header = parseTableHeader(line.slice(1, end))
    if (header !== null && pathsEqual(header.segments, tablePath)) return index
  }
  return -1
}

/**
 * The reified `undefined`-throw the splice primitives raise when they cannot edit a
 * path safely: an unrenderable value, a non-confident file, or a missing array. The
 * settings-merge caller catches it and declines the whole operation rather than
 * write a corrupted or partial file.
 */
function spliceUneditable(reason: string): never {
  throw new Error(`toml splice cannot edit: ${reason}`)
}

/**
 * Requires the whole file be line-classifiable (the same confident grammar
 * `applyEntries` demands), then returns its lines. A non-confident file (a
 * multi-line string, a value that spans lines, an array-of-tables) cannot be
 * spliced by line, so it THROWS — the caller declines. The trailing newline is not
 * threaded through: {@link joinLines} normalizes it via `finalizeArtifactContent`,
 * exactly as `applyEntries` does.
 */
function scannedLines(text: string): { lines: string[] } {
  if (!scanDocument(text, []).ok) {
    spliceUneditable(
      'the file is not a confidently line-classifiable TOML shape',
    )
  }
  return { lines: splitLines(text).lines }
}

/**
 * Sets (creates or replaces) the value at `path`, rewriting ONLY that assignment's
 * value span. When the assignment is absent it is inserted: a top-level path lands
 * before the first table header (a top-level key after a table would bind to it); a
 * nested path lands just after its `[table]` header, creating the header when it is
 * absent. THROWS for a value TOML cannot represent inline (an object, `null`, a
 * datetime), which the caller nets into a declined write.
 */
function setValueAtPath(text: string, path: string[], value: unknown): string {
  if (path.length === 0) spliceUneditable('an empty path names no assignment')
  const rendered = renderTomlValue(value)
  if (rendered === undefined) {
    spliceUneditable('the value has no inline TOML representation')
  }

  const { lines } = scannedLines(text)
  const located = locateLeaf(lines, path)
  if (located !== null) {
    const raw = lines[located.lineIndex]
    lines[located.lineIndex] =
      raw.slice(0, located.valueStart) + rendered + raw.slice(located.valueEnd)
    return joinLines(lines)
  }
  return insertAssignment(lines, path, rendered)
}

/**
 * Inserts a brand-new `key = value` assignment for an absent `path`. A top-level
 * key is placed before the first table header (or appended when there is none) so
 * it stays a top-level key. A nested key is placed just after its `[table]` header,
 * with the header created (a blank line separating the new block) when absent.
 */
function insertAssignment(
  lines: string[],
  path: string[],
  rendered: string,
): string {
  const key = path[path.length - 1]
  const tablePath = path.slice(0, -1)
  const assignmentLine = `${formatTomlKey(key)} = ${rendered}`
  const out = [...lines]

  if (tablePath.length === 0) {
    const firstTable = out.findIndex((line) => line.trim().startsWith('['))
    if (firstTable === -1) out.push(assignmentLine)
    else out.splice(firstTable, 0, assignmentLine)
    return joinLines(out)
  }

  const headerIndex = findTableHeaderIndex(out, tablePath)
  if (headerIndex === -1) {
    if (out.length > 0 && out[out.length - 1].trim() !== '') out.push('')
    out.push(`[${tablePath.map(formatTomlKey).join('.')}]`)
    out.push(assignmentLine)
  } else {
    out.splice(headerIndex + 1, 0, assignmentLine)
  }
  return joinLines(out)
}

/** Rejoins spliced lines, normalizing to the artifact single-trailing-newline law. */
function joinLines(lines: string[]): string {
  return finalizeArtifactContent(lines.join('\n'))
}

/**
 * Removes ONLY the assignment line at `path`, preserving siblings, comments, and
 * the containing table header. A no-op (input returned unchanged) when no
 * assignment matches, so a removal for an already-absent leaf never disturbs the
 * file. Never removes a `[table]` header — only an assignment line.
 */
function removeValueAtPath(text: string, path: string[]): string {
  const { lines } = scannedLines(text)
  const located = locateLeaf(lines, path)
  if (located === null) return text
  const out = [...lines]
  out.splice(located.lineIndex, 1)
  return joinLines(out)
}

/**
 * The live array at `path` in a parsed document, or `null` when the path does not
 * resolve to an array (absent, drifted to another kind, or an intermediate that is
 * not a table). Used by the leaf-level array rewrites to read the current array
 * before computing the new one.
 */
function readArrayAt(text: string, path: string[]): unknown[] | null {
  const doc = parseTomlDocument(text)
  if (doc === undefined) return null
  let node: unknown = doc
  for (const segment of path) {
    if (!isPlainObject(node)) return null
    node = node[segment]
  }
  return Array.isArray(node) ? node : null
}

/**
 * Removes the element at `index` from the array at `path` by a LEAF-LEVEL rewrite:
 * read the current array, drop the element, and re-render ONLY the array's value
 * span. Everything OUTSIDE the array (a datetime sibling, other keys, comments on
 * other keys, the container) is preserved; a comment INSIDE the array is
 * re-rendered away (the named ceiling). THROWS when the path is not an array.
 */
function removeArrayElementAtPath(
  text: string,
  path: string[],
  index: number,
): string {
  const current = readArrayAt(text, path)
  if (current === null) spliceUneditable('no array at the path to remove from')
  return setValueAtPath(
    text,
    path,
    current.filter((_, i) => i !== index),
  )
}

/**
 * Appends `value` at the END of the array at `path` by a LEAF-LEVEL rewrite: read
 * the current array, append, and re-render ONLY the array's value span. Preserves
 * everything outside the array (same ceiling as {@link removeArrayElementAtPath}).
 * THROWS when the path is not an array, or when `value` (or an existing element)
 * has no inline TOML form — the caller nets the throw into a declined write.
 */
function appendArrayElementAtPath(
  text: string,
  path: string[],
  value: unknown,
): string {
  const current = readArrayAt(text, path)
  if (current === null) spliceUneditable('no array at the path to append to')
  return setValueAtPath(text, path, [...current, value])
}

/**
 * Creates a TOML owned-entry format strategy. Codex's `.codex/config.toml` passes
 * `containerPath: ['mcp_servers']` (per-server `[mcp_servers.<name>]` tables); a
 * settings surface passes `[]` (top-level keys). The executor drives it exactly
 * like the JSONC strategy and the plain-JSON test strategy, but against real
 * TOML. Every operation is pure and fail-closed; `hashCanonicalValue` is the
 * shared canonicalization law, so a semantically equal entry hashes identically
 * whether Codex reordered keys or dropped comments in a rewrite.
 */
function createTomlOwnedEntryStrategy(
  config: TomlStrategyConfig,
): OwnedEntryFormatStrategy {
  const { containerPath } = config

  function extractEntryValue(doc: unknown, name: string): unknown {
    const members = containerMembers(asDocument(doc), containerPath)
    // Object.hasOwn, never `in`: an entry exists only as an OWN key. smol-toml
    // materializes even a `__proto__` table key as an own data property, so this
    // reads the real entry and inherited names never masquerade as present.
    return Object.hasOwn(members, name) ? members[name] : undefined
  }

  function applyEntries(
    text: string,
    upserts: { name: string; value: unknown }[],
    removals: string[],
  ): string {
    const scan = scanDocument(text, containerPath)
    // Not a confident file: decline by returning the input unchanged. The
    // executor's edit-landed postcondition then declines the write, since no
    // scheduled edit reached disk.
    if (!scan.ok) return text

    let serializeError = false
    const spanText = (name: string, value: unknown): string | null => {
      try {
        return serializeEntrySpan(name, value, containerPath)
      } catch {
        // A lone-surrogate (or otherwise unrepresentable) value: signal a decline
        // by returning the input unchanged from applyEntries, never echoing the
        // possibly-secret value.
        serializeError = true
        return null
      }
    }

    // Build the new line array by walking the original lines and, at each managed
    // server's span, replacing/removing it; then append inserts for upserts of
    // servers not already present.
    const removalSet = new Set(removals)
    const upsertByName = new Map(upserts.map((u) => [u.name, u.value]))
    const output = spliceLines(scan, removalSet, upsertByName, spanText)
    if (serializeError || output === null) return text

    return finalizeArtifactContent(output.join('\n'))
  }

  return {
    containerPath,
    parse: parseTomlDocument,
    extractEntryValue,
    applyEntries,
    birthDocument: (upserts) => birthDocument(upserts, containerPath),
    emptyDocument,
    residueWithoutEntries: (doc, names) =>
      residueWithoutEntries(doc, names, containerPath),
    hashCanonicalValue,
    splice: {
      setValueAtPath,
      removeValueAtPath,
      removeArrayElementAtPath,
      appendArrayElementAtPath,
    },
  }
}

/**
 * Rebuilds the file's line array with managed-server spans replaced/removed and
 * new upserts appended. Returns `null` when a shape it cannot handle is hit mid-
 * splice (which declines the whole write). Preserves every non-span line exactly.
 */
function spliceLines(
  scan: Extract<ScanResult, { ok: true }>,
  removalSet: Set<string>,
  upsertByName: Map<string, unknown>,
  spanText: (name: string, value: unknown) => string | null,
): string[] | null {
  const { lines, spans } = scan
  const result: string[] = []
  const inserted = new Set<string>()

  let index = 0
  while (index < lines.length) {
    const serverAtLine = serverStartingAt(spans, index)
    if (serverAtLine === null) {
      result.push(lines[index])
      index++
      continue
    }

    const span = spans.get(serverAtLine)!
    if (removalSet.has(serverAtLine)) {
      // Remove the whole span: skip its lines, and also swallow a single blank
      // separator line following it so removals do not leave a double blank.
      index = span.end
      index = skipOneBlankSeparator(lines, index, result)
      continue
    }
    if (upsertByName.has(serverAtLine)) {
      const block = spanText(serverAtLine, upsertByName.get(serverAtLine))
      if (block === null) return null
      result.push(...block.split('\n'))
      inserted.add(serverAtLine)
      index = span.end
      continue
    }
    // A managed server neither removed nor upserted: keep its span verbatim.
    for (let i = span.start; i < span.end; i++) result.push(lines[i])
    index = span.end
  }

  // Place upserts for entries that were NOT already present (new entries). A
  // block whose first line is a `[table]` header (every `mcp_servers` entry, and
  // every object-valued root entry) is valid anywhere, so it appends at the end,
  // a blank line separating it from prior content — matching the whole-file
  // writer's double-newline block separator. A block that is a bare `key = value`
  // assignment (only a scalar root entry produces one) is NOT valid after a
  // table, since TOML binds it to that table; it must sit before the first table
  // header (or at the end when there is none) to stay a top-level key.
  const bareAssignmentLines: string[] = []
  for (const [name, value] of upsertByName) {
    if (inserted.has(name) || spans.has(name)) continue
    const block = spanText(name, value)
    if (block === null) return null
    if (block.startsWith('[')) {
      if (result.length > 0 && result[result.length - 1].trim() !== '') {
        result.push('')
      }
      result.push(...block.split('\n'))
    } else {
      bareAssignmentLines.push(...block.split('\n'))
    }
  }

  // ponytail: known cosmetic (tracked task #10). Inserting or removing a
  // ROOT scalar can leave a whitespace wrinkle at the join — a bare `key = value`
  // spliced in before the first table gets no blank separator from it, a removed
  // scalar can leave a leading blank, and a comment directly above a removed scalar
  // can be orphaned. All valid TOML, hash-clean, and invariant-safe (the residue
  // check only sees the value tree, never blank lines), so cosmetic only. Left as
  // is: a correct blank-line/comment-reflow pass over the raw text is a non-local
  // change to the conservative splicer, out of proportion to a stray blank line.
  if (bareAssignmentLines.length > 0) {
    const firstTable = result.findIndex((line) => line.trim().startsWith('['))
    if (firstTable === -1) result.push(...bareAssignmentLines)
    else result.splice(firstTable, 0, ...bareAssignmentLines)
  }

  return result
}

/** The managed server whose span starts exactly at `index`, or `null`. */
function serverStartingAt(
  spans: Map<string, EntrySpan>,
  index: number,
): string | null {
  for (const [name, span] of spans) {
    if (span.start === index) return name
  }
  return null
}

/**
 * When the next line is a lone blank separator, skip it (so removing a span does
 * not leave two consecutive blanks). Returns the possibly-advanced index. Only a
 * SINGLE blank is swallowed; user-authored blank runs are otherwise preserved.
 */
function skipOneBlankSeparator(
  lines: string[],
  index: number,
  result: string[],
): number {
  // Only swallow the blank when the previous emitted line is not itself blank,
  // so we never collapse a user's intentional blank run at the join.
  const prevBlank =
    result.length === 0 || result[result.length - 1].trim() === ''
  if (!prevBlank && index < lines.length && lines[index].trim() === '') {
    return index + 1
  }
  return index
}

/**
 * Composes the initial file text for the no-file case: a user-owned document
 * holding only the managed entries. TOML has no birth scaffolding (Codex's config
 * needs no `$schema`), so this is just the entry spans joined with the writer's
 * blank-line block separator. Composed directly rather than by editing an empty
 * file.
 *
 * Bare `key = value` assignments (only scalar ROOT entries produce them) are
 * emitted BEFORE any `[table]` block so they stay top-level keys — a top-level
 * assignment after a table would bind to that table. For a nested container every
 * entry is a table, so the order is a no-op and the output is byte-identical to
 * the un-generalized writer.
 */
function birthDocument(
  upserts: { name: string; value: unknown }[],
  containerPath: string[],
): string {
  let serializeError = false
  const blocks = upserts.map((entry) => {
    try {
      return serializeEntrySpan(entry.name, entry.value, containerPath)
    } catch {
      // A lone-surrogate (or otherwise unrepresentable) value: signal a decline
      // rather than throw, exactly as the edit path's `spanText` does. Returning
      // '' aborts the birth (below), and never echoes the possibly-secret value.
      // Without this guard the throw propagates out of the executor and crashes
      // the whole generate run, breaking the strategy's fail-closed contract.
      serializeError = true
      return ''
    }
  })
  // An unrepresentable birth value declines the whole operation: return '' so the
  // executor's edit-landed net (the upserts never land in an empty document) turns
  // it into a clean decline, mirroring applyEntries returning the input unchanged.
  if (serializeError) return ''

  const assignments = blocks.filter(
    (block) => block !== '' && !block.startsWith('['),
  )
  const tables = blocks.filter((block) => block.startsWith('['))
  const unemittable = blocks.filter((block) => block === '')
  return finalizeArtifactContent(
    [...assignments, ...tables, ...unemittable].join('\n\n'),
  )
}

/**
 * The birth baseline the post-edit invariant compares a newborn document
 * against: an empty TOML document has no content at all, so its residue is the
 * empty object. TOML has no scaffolding to carry here (unlike opencode's
 * `$schema`), so the empty document is simply `{}`.
 */
function emptyDocument(): TomlDocument {
  return {}
}

/**
 * A canonically comparable projection of the parsed document with the named
 * managed entries removed — everything EXCEPT those entries.
 *
 * Root container (`[]`): the entries are top-level keys; drop them and keep every
 * other key. There is no container to drop — the document is the user's and
 * always survives, so an all-owned-keys removal reduces to `{}`, never a deleted
 * file.
 *
 * Nested container (`['mcp_servers']`): when removing the named members empties
 * the table, the container key is dropped too, so an empty container is
 * residue-equivalent to no container. That normalization lets both legitimate
 * last-entry-removal outcomes satisfy the post-edit invariant (the splicer
 * dropping the emptied `mcp_servers` block, or a re-parse seeing no `mcp_servers`
 * table at all). Comments are invisible to smol-toml's value tree, so a
 * kept-but-emptied container never reads as new residue. Codex uses a single-level
 * container; deep container paths are not a TOML shape this strategy emits.
 */
function residueWithoutEntries(
  doc: unknown,
  names: string[],
  containerPath: string[],
): unknown {
  const document = asDocument(doc)
  const rest: Record<string, unknown> = { ...document }

  if (containerPath.length === 0) {
    for (const name of names) delete rest[name]
    return rest
  }

  const containerKey = containerPath[0]
  const members = { ...containerMembers(document, containerPath) }
  for (const name of names) delete members[name]

  if (Object.keys(members).length === 0) {
    delete rest[containerKey]
  } else {
    rest[containerKey] = members
  }
  return rest
}

// Exported under a descriptive name so the owned-entry MCP registry (and, through
// it, the settings-target registry) can reuse the codex container key instead of
// re-typing the `mcp_servers` literal a second time.
export { createTomlOwnedEntryStrategy, CODEX_MCP_CONTAINER_KEY }
export type { TomlStrategyConfig }
