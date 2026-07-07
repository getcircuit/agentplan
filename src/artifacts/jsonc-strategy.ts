// The production JSONC owned-entry strategy: opencode's `opencode.json` and
// Gemini's `.gemini/settings.json`. Both are user-owned JSONC files whose MCP
// servers live as named members of one top-level container object (`mcp` for
// opencode, `mcpServers` for Gemini). agentplan owns only those named members;
// everything else in the file — other settings, comments, formatting, sibling
// servers a user or a harness CLI added — is the user's and must survive every
// edit untouched (design-04 "Per-format strategy: JSONC").
//
// The vendored jsonc-parser does the two hard jobs: fail-closed parsing that
// tolerates the comments and trailing commas these hand-edited files carry, and
// comment/format-preserving position-aware key edits via `modify`/`applyEdits`
// (the same machinery `config-edit.ts` already trusts on `agentplan.jsonc`).

import {
  applyEdits,
  findNodeAtLocation,
  modify,
  parseTree,
} from '../vendor/jsonc-parser.mjs'
import type { Node, ParseError } from '../vendor/jsonc-parser.mjs'
import { hashCanonicalValue } from './canonical-value.ts'
import type { OwnedEntryFormatStrategy } from './owned-entry.ts'

/**
 * The opaque parsed document for the JSONC strategy: the file's plain-object
 * root value. `parse` returns this only for a clean, unambiguous object root, so
 * every operation downstream can treat it as a `Record<string, unknown>` without
 * re-checking. It is deliberately just the value tree, not the jsonc-parser CST:
 * `applyEntries` edits the original TEXT (the executor always hands it the real
 * on-disk bytes), so the strategy never needs positions after parsing.
 */
type JsoncDocument = Record<string, unknown>

/**
 * Birth scaffolding written once, only when the strategy composes a brand-new
 * file, and never owned or updated afterward (design-04). opencode passes its
 * `$schema` URL here so a newborn `opencode.json` gets editor autocomplete;
 * Gemini passes nothing. Anything here is residue-free by construction: it is
 * excluded from every managed-entry proof and from the residue the post-edit
 * invariant compares, because it is not a managed entry and the birth baseline
 * (`emptyDocument`) already accounts for it (see `residueWithoutEntries`).
 *
 * `schema` is the sole scaffolding shape any JSONC harness needs today; it lands
 * as a top-level `$schema` string. Kept a narrow named field rather than an
 * open object so a surface cannot smuggle arbitrary managed-looking content into
 * a birth document past the executor's residue check.
 */
type JsoncBirthScaffolding = {
  schema?: string
}

/**
 * Config for one JSONC owned-entry strategy instance.
 *
 * - `containerKey` names the top-level object whose members are the managed
 *   entries: `mcp` for opencode, `mcpServers` for Gemini. An entry lives at path
 *   `[containerKey, name]`.
 * - `birth` is the optional birth scaffolding (see {@link JsoncBirthScaffolding}).
 *   opencode passes `{ schema }`; Gemini omits it.
 */
type JsoncStrategyConfig = {
  containerKey: string
  birth?: JsoncBirthScaffolding
}

/**
 * Coerces the executor's opaque `ParsedDocument` back to the object shape this
 * strategy's `parse` always returns. The executor only ever hands back a
 * document `parse` produced (never null, always an object root), so a non-object
 * here is impossible in the real flow; coercing to `{}` keeps every operation
 * total and cast-free rather than trusting an unchecked assertion.
 */
function asDocument(doc: unknown): JsoncDocument {
  if (doc !== null && typeof doc === 'object' && !Array.isArray(doc)) {
    return doc as JsoncDocument
  }
  return {}
}

/**
 * The container object's members, or `{}` when the container is absent or not an
 * object. A managed entry is a member of this; a value here is the entry value
 * the caller canonicalizes and proves.
 */
function containerMembers(
  doc: JsoncDocument,
  containerKey: string,
): Record<string, unknown> {
  const container = doc[containerKey]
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
 * True when any object node in the tree has two members with the same property
 * name. jsonc-parser reports NO error for a duplicate key (last-wins on the
 * value), but a file with duplicate keys is ambiguous about which member
 * agentplan would own and edit, so design-04 defines it as unparseable: the
 * whole surface fails closed. Walks the CST once, since the plain value tree has
 * already collapsed duplicates away.
 */
function hasDuplicateKeys(node: Node): boolean {
  if (node.type === 'object') {
    const seen = new Set<string>()
    for (const property of node.children ?? []) {
      const keyNode = property.children?.[0]
      const key = keyNode?.value
      if (typeof key === 'string') {
        if (seen.has(key)) return true
        seen.add(key)
      }
    }
  }
  for (const child of node.children ?? []) {
    if (hasDuplicateKeys(child)) return true
  }
  return false
}

/** Matches a number lexeme in integer form: no decimal point, no exponent. */
const INTEGER_LEXEME = /^-?\d+$/

/**
 * True when any number literal in the tree is written in integer form but parses
 * outside JavaScript's safe integer range. JSON numbers carry IEEE-754 double
 * semantics through the whole proof chain, so distinct out-of-range integer
 * literals (e.g. 9007199254740992 and 9007199254740993) collapse to one double
 * and would hash identically — two different configs proving identically, a
 * false ownership proof. Design-04 (amended) defines such a file as unparseable:
 * fail closed. Non-integer decimals and exponent forms keep double semantics;
 * they already declare themselves approximate.
 */
function hasUnsafeIntegerLiteral(node: Node, text: string): boolean {
  if (node.type === 'number') {
    const lexeme = text.slice(node.offset, node.offset + node.length)
    if (
      INTEGER_LEXEME.test(lexeme) &&
      typeof node.value === 'number' &&
      !Number.isSafeInteger(node.value)
    ) {
      return true
    }
  }
  for (const child of node.children ?? []) {
    if (hasUnsafeIntegerLiteral(child, text)) return true
  }
  return false
}

/**
 * Materializes a parsed CST node into its plain JS value. Mirrors jsonc-parser's
 * own `getNodeValue` but is inlined here so the strategy owns its value shape and
 * never depends on trivia handling changing under it. Only the shapes a config
 * file produces are handled; an unknown node type collapses to `undefined`,
 * which a well-formed object root never contains.
 *
 * Every object is materialized with a NULL prototype so parsed keys are pure
 * data. On a plain `{}`, assigning key `"__proto__"` silently rewrites the
 * prototype instead of creating an own property — a config member named
 * `__proto__` would vanish from the value tree, canonicalize away, and produce a
 * false ownership proof (identical hash to the config without it). With a null
 * prototype the assignment is an ordinary own data property, and inherited names
 * (`constructor`, `toString`, ...) cannot masquerade as present entries.
 */
function nodeValue(node: Node): unknown {
  switch (node.type) {
    case 'object': {
      const result: Record<string, unknown> = Object.create(null) as Record<
        string,
        unknown
      >
      for (const property of node.children ?? []) {
        const keyNode = property.children?.[0]
        const valueNode = property.children?.[1]
        if (keyNode && valueNode && typeof keyNode.value === 'string') {
          result[keyNode.value] = nodeValue(valueNode)
        }
      }
      return result
    }
    case 'array':
      return (node.children ?? []).map(nodeValue)
    case 'string':
    case 'number':
    case 'boolean':
      return node.value
    case 'null':
      return null
    default:
      return undefined
  }
}

/**
 * Creates a JSONC owned-entry format strategy for one container key. opencode and
 * Gemini each instantiate one; the executor drives it exactly like the plain-JSON
 * test strategy, but against real comment-and-trailing-comma-bearing files.
 *
 * Every operation is pure and fail-closed. `hashCanonicalValue` is the shared
 * canonicalization law (`canonical-value.ts`), so a semantically-equal entry
 * hashes identically whether the harness reordered keys or dropped comments.
 */
function createJsoncOwnedEntryStrategy(
  config: JsoncStrategyConfig,
): OwnedEntryFormatStrategy {
  const { containerKey, birth } = config

  const formattingOptions = { tabSize: 2, insertSpaces: true, eol: '\n' }

  function parse(text: string): JsoncDocument | undefined {
    const errors: ParseError[] = []
    // Tolerate comments (default) and trailing commas: these files are
    // hand-edited. Fail closed on any structural error.
    const tree = parseTree(text, errors, { allowTrailingComma: true })
    if (errors.length > 0) return undefined
    // A non-object root (array, bare literal, or empty content -> undefined tree)
    // is not a settings file we can own entries inside: decline it.
    if (tree === undefined || tree.type !== 'object') return undefined
    // Duplicate keys are ambiguous ownership: fail closed (design-04).
    if (hasDuplicateKeys(tree)) return undefined
    // An integer literal outside the safe range collapses distinct source
    // configs onto one double: fail closed (design-04, amended).
    if (hasUnsafeIntegerLiteral(tree, text)) return undefined
    return nodeValue(tree) as JsoncDocument
  }

  function extractEntryValue(doc: unknown, name: string): unknown {
    const members = containerMembers(asDocument(doc), containerKey)
    // Object.hasOwn, never `in`: an entry exists only as an OWN key. With `in`,
    // inherited names (`constructor`, `toString`) would read as present entries
    // on any container, returning prototype junk instead of `undefined`.
    return Object.hasOwn(members, name) ? members[name] : undefined
  }

  function applyEntries(
    text: string,
    upserts: { name: string; value: unknown }[],
    removals: string[],
  ): string {
    let output = text
    for (const { name, value } of upserts) {
      const edits = modify(output, [containerKey, name], value, {
        formattingOptions,
      })
      output = applyEdits(output, edits)
    }

    for (const name of removals) {
      const edits = modify(output, [containerKey, name], undefined, {
        formattingOptions,
      })
      output = applyEdits(output, edits)
    }

    // Design-04 (amended): removing the last managed server drops the emptied
    // container key only when nothing else remains inside it. A user comment
    // still sitting between the container's braces is user-authored content, and
    // never destroying that outranks removing the section — the container is
    // kept, emptied. A container still holding a cohabiting user server is left
    // exactly as is (non-empty, never dropped).
    if (removals.length > 0) {
      output = dropEmptiedContainer(output)
    }

    return output
  }

  /**
   * Drops the container key from the spliced output when it is semantically
   * empty AND textually empty between its braces. The removals above have
   * already been applied, so any text still inside an empty container is user
   * comments that survived the entry removals; those keep the container alive
   * as `"mcp": {}`. Checked on the CST so the emptiness test and the brace
   * offsets come from the same parse; any unexpected shape leaves the output
   * untouched (the executor's post-edit invariant is the net either way).
   */
  function dropEmptiedContainer(output: string): string {
    const errors: ParseError[] = []
    const tree = parseTree(output, errors, { allowTrailingComma: true })
    if (errors.length > 0 || tree === undefined) return output

    const containerNode = findNodeAtLocation(tree, [containerKey])
    if (
      containerNode === undefined ||
      containerNode.type !== 'object' ||
      (containerNode.children ?? []).length > 0
    ) {
      return output
    }

    const innerText = output.slice(
      containerNode.offset + 1,
      containerNode.offset + containerNode.length - 1,
    )
    // Non-whitespace inside an empty object can only be comments: keep them.
    if (innerText.trim() !== '') return output

    const edits = modify(output, [containerKey], undefined, {
      formattingOptions,
    })
    return applyEdits(output, edits)
  }

  function birthDocument(upserts: { name: string; value: unknown }[]): string {
    // Compose the initial document directly (design-04): a user-owned file
    // holding only the managed container plus any birth scaffolding. Built as an
    // object and serialized, not by editing an empty file, so scaffolding needs
    // no second edit pass. Null prototype for the same reason as nodeValue: an
    // entry named `__proto__` must land as data, not rewrite the prototype.
    const container: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >
    for (const { name, value } of upserts) container[name] = value

    const document: Record<string, unknown> = {}
    if (birth?.schema !== undefined) document.$schema = birth.schema
    document[containerKey] = container

    return `${JSON.stringify(document, null, 2)}\n`
  }

  function emptyDocument(): JsoncDocument {
    // The birth baseline the post-edit invariant compares a newborn document
    // against. It carries the SAME birth scaffolding a birth document does, so
    // the residue (everything minus the managed entries) matches: `$schema` is
    // scaffolding, not a managed entry, and must not read as invented residue.
    const document: JsoncDocument = {}
    if (birth?.schema !== undefined) document.$schema = birth.schema
    return document
  }

  function residueWithoutEntries(doc: unknown, names: string[]): unknown {
    const document = asDocument(doc)
    // Everything except the named managed entries, canonically comparable. The
    // container object with the named members deleted, alongside every other
    // top-level key untouched. If dropping the named members empties the
    // container, the container key itself is dropped too: an empty container is
    // residue-equivalent to no container. That normalization is what lets BOTH
    // legitimate last-entry-removal outcomes satisfy the post-edit invariant —
    // `applyEntries` dropping the emptied container key, or keeping it as
    // `"mcp": {}` because user comments remain inside it (comments are invisible
    // to the value tree, so the kept-empty shape must not read as new residue).
    const rest: Record<string, unknown> = { ...document }
    const members = { ...containerMembers(document, containerKey) }
    for (const name of names) delete members[name]

    if (Object.keys(members).length === 0) {
      delete rest[containerKey]
    } else {
      rest[containerKey] = members
    }
    return rest
  }

  return {
    parse,
    extractEntryValue,
    applyEntries,
    birthDocument,
    emptyDocument,
    residueWithoutEntries,
    hashCanonicalValue,
  }
}

export { createJsoncOwnedEntryStrategy }
export type { JsoncBirthScaffolding, JsoncStrategyConfig }
