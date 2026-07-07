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

import { parse, TomlError } from '../vendor/smol-toml.mjs'
import { finalizeArtifactContent } from '../validation.ts'
import { hashCanonicalValue } from './canonical-value.ts'
import type { OwnedEntryFormatStrategy } from './owned-entry.ts'

/** The top-level table Codex reads MCP servers from. */
const CONTAINER_KEY = 'mcp_servers'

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
 * The `mcp_servers` table's members, or `{}` when it is absent or not a plain
 * object. A managed entry is a member of this.
 */
function containerMembers(doc: TomlDocument): Record<string, unknown> {
  const container = doc[CONTAINER_KEY]
  if (
    container !== null &&
    typeof container === 'object' &&
    !Array.isArray(container)
  ) {
    return container as Record<string, unknown>
  }
  return {}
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
 * arrays, and one level of nested string tables — and treats anything else as a
 * shape it will not emit. It never THROWS on a bad shape: it returns the block it
 * can build, and the executor's post-splice re-parse + edit-landed check is the
 * net that declines the write if the block does not round-trip to the desired
 * value.
 */
function serializeEntrySpan(name: string, value: unknown): string {
  const headerLines: string[] = [`[${CONTAINER_KEY}.${quoteTomlString(name)}]`]
  const subTableBlocks: string[] = []

  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    // Emit scalar/array fields in the SAME fixed order as the whole-file Codex
    // writer (src/agents/codex/toml.ts) so a spliced entry is byte-identical to a
    // freshly generated one; any field the writer does not know is appended after
    // in the value's own key order (stable, still valid TOML).
    for (const key of orderedFieldKeys(record)) {
      const field = record[key]
      if (isNestedStringTable(field)) {
        subTableBlocks.push(serializeSubTable(name, key, field))
      } else {
        const rendered = renderScalarField(key, field)
        if (rendered !== undefined) headerLines.push(rendered)
      }
    }
  }

  return [headerLines.join('\n'), ...subTableBlocks].join('\n\n')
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
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  return Object.values(value as Record<string, unknown>).every(
    (item) => typeof item === 'string',
  )
}

/** Renders one `[mcp_servers.<name>.<sub>]` string-map sub-table block. */
function serializeSubTable(
  serverName: string,
  subKey: string,
  table: Record<string, string>,
): string {
  const lines = [
    `[${CONTAINER_KEY}.${quoteTomlString(serverName)}.${formatTomlKey(subKey)}]`,
  ]
  for (const key of Object.keys(table)) {
    lines.push(`${formatTomlKey(key)} = ${quoteTomlString(table[key])}`)
  }
  return lines.join('\n')
}

/**
 * Renders one scalar/array field assignment, or `undefined` for a shape this
 * writer does not emit inline (a nested object is a sub-table, handled above; an
 * unexpected shape is skipped so the round-trip check declines the write).
 */
function renderScalarField(key: string, value: unknown): string | undefined {
  if (typeof value === 'string') {
    return `${formatTomlKey(key)} = ${quoteTomlString(value)}`
  }
  if (typeof value === 'boolean') {
    return `${formatTomlKey(key)} = ${value ? 'true' : 'false'}`
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `${formatTomlKey(key)} = ${value}`
  }
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return `${formatTomlKey(key)} = [${value
      .map((item) => quoteTomlString(item as string))
      .join(', ')}]`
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
function scanDocument(text: string): ScanResult {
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
      const [root, name] = header.segments

      if (root === CONTAINER_KEY) {
        if (header.segments.length < 2) {
          // A plain `[mcp_servers]` table (its members would be inline entries):
          // a shape whose per-server spans we cannot delimit. Decline.
          return { ok: false }
        }
        if (header.segments.length === 2) {
          // `[mcp_servers.<name>]` — the server's own table opens its span. A
          // duplicate header would make the span ambiguous (smol-toml already
          // fails duplicates, but the scanner guards independently). A header for
          // a DIFFERENT server implicitly ends the open one — its span already
          // stops at its last content line.
          if (spans.has(name)) return { ok: false }
          spans.set(name, { start: index, end: index + 1 })
          openServer = name
        } else {
          // `[mcp_servers.<name>.<sub>...]` — a sub-table. It must belong to the
          // CURRENTLY open server: TOML permits a sub-table of an earlier server
          // to appear after other tables, but that would make the earlier
          // server's span non-contiguous (removing it would swallow everything in
          // between), so any out-of-place sub-table declines the whole splice.
          if (openServer !== name) return { ok: false }
          extendSpanTo(spans, openServer, index + 1)
        }
      } else {
        // A top-level table for some other key ends any open server span (which
        // already stops at its last content line, before any trailing comments).
        openServer = null
      }
      continue
    }

    // An assignment line (`key = value`).
    const eq = indexOfTopLevelEquals(line)
    if (eq === -1) return { ok: false }
    const keyText = line.slice(0, eq).trim()
    const valueText = line.slice(eq + 1)

    // A dotted assignment whose key path starts at `mcp_servers` stores server
    // data outside a table header — a shape we cannot span. Decline.
    const keyHeader = parseTableHeader(keyText)
    if (keyHeader === null) return { ok: false }
    if (keyHeader.segments[0] === CONTAINER_KEY) return { ok: false }

    if (!assignmentValueIsSingleLine(valueText)) return { ok: false }
    // TOML assignments always belong to the most recent table, so an assignment
    // encountered while a server is open is inside that server: extend its span
    // to include this line. A top-level assignment before any table is not inside
    // a server (openServer is null) and is left as user content.
    if (openServer !== null) extendSpanTo(spans, openServer, index + 1)
  }

  return { ok: true, lines, spans }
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

/**
 * Creates a TOML owned-entry format strategy for Codex's `.codex/config.toml`.
 * The executor drives it exactly like the JSONC strategy and the plain-JSON test
 * strategy, but against real TOML. Every operation is pure and fail-closed;
 * `hashCanonicalValue` is the shared canonicalization law, so a semantically
 * equal entry hashes identically whether Codex reordered keys or dropped
 * comments in a rewrite.
 */
function createTomlOwnedEntryStrategy(): OwnedEntryFormatStrategy {
  function extractEntryValue(doc: unknown, name: string): unknown {
    const members = containerMembers(asDocument(doc))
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
    const scan = scanDocument(text)
    // Not a confident file: decline by returning the input unchanged. The
    // executor's edit-landed postcondition then declines the write, since no
    // scheduled edit reached disk.
    if (!scan.ok) return text

    let serializeError = false
    const spanText = (name: string, value: unknown): string | null => {
      try {
        return serializeEntrySpan(name, value)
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
    parse: parseTomlDocument,
    extractEntryValue,
    applyEntries,
    birthDocument,
    emptyDocument,
    residueWithoutEntries,
    hashCanonicalValue,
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

  // Append upserts for servers that were NOT already present (new entries). A
  // blank line separates each appended block from the prior content, matching the
  // whole-file writer's double-newline block separator.
  for (const [name, value] of upsertByName) {
    if (inserted.has(name) || spans.has(name)) continue
    const block = spanText(name, value)
    if (block === null) return null
    if (result.length > 0 && result[result.length - 1].trim() !== '') {
      result.push('')
    }
    result.push(...block.split('\n'))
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
 * holding only the managed `[mcp_servers.<name>]` tables. TOML has no birth
 * scaffolding (Codex's config needs no `$schema`), so this is just the entry
 * spans joined with the writer's blank-line block separator. Composed directly
 * rather than by editing an empty file.
 */
function birthDocument(upserts: { name: string; value: unknown }[]): string {
  const blocks = upserts.map((entry) =>
    serializeEntrySpan(entry.name, entry.value),
  )
  return finalizeArtifactContent(blocks.join('\n\n'))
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
 * managed entries removed — everything EXCEPT those servers. When removing the
 * named members empties the `mcp_servers` table, the container key is dropped
 * too, so an empty container is residue-equivalent to no container. That
 * normalization lets both legitimate last-entry-removal outcomes satisfy the
 * post-edit invariant (the splicer dropping the emptied `mcp_servers` block, or
 * a re-parse seeing no `mcp_servers` table at all). Comments are invisible to
 * smol-toml's value tree, so a kept-but-emptied container never reads as new
 * residue.
 */
function residueWithoutEntries(doc: unknown, names: string[]): unknown {
  const document = asDocument(doc)
  const rest: Record<string, unknown> = { ...document }
  const members = { ...containerMembers(document) }
  for (const name of names) delete members[name]

  if (Object.keys(members).length === 0) {
    delete rest[CONTAINER_KEY]
  } else {
    rest[CONTAINER_KEY] = members
  }
  return rest
}

export { createTomlOwnedEntryStrategy }
