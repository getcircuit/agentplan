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
  createScanner,
  findNodeAtLocation,
  modify,
  parseTree,
} from '../vendor/jsonc-parser.mjs'
import type { Edit, Node, ParseError } from '../vendor/jsonc-parser.mjs'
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
 * - `containerPath` addresses the object whose members are the managed entries.
 *   `['mcp']` for opencode, `['mcpServers']` for Gemini — an entry then lives at
 *   jsonc path `[...containerPath, name]`. `[]` means the DOCUMENT ROOT: the
 *   managed entries are top-level keys of the file itself (an entry lives at
 *   `[name]`), which is how a settings surface owns declared keys like `model`.
 * - `birth` is the optional birth scaffolding (see {@link JsoncBirthScaffolding}).
 *   opencode passes `{ schema }`; Gemini omits it.
 */
type JsoncStrategyConfig = {
  containerPath: string[]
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

/** True for a non-null, non-array plain object. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * The container object's members, or `{}` when the container is absent or not an
 * object. A managed entry is a member of this; a value here is the entry value
 * the caller canonicalizes and proves. `containerPath` navigates from the root:
 * an empty path returns the document itself (the root IS the container), so a
 * root-owned surface reads its entries as top-level keys.
 */
function containerMembers(
  doc: JsoncDocument,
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
 * Sets `value` at `path` inside `target`, creating null-prototype objects for
 * any missing intermediate segment (only reached with a non-empty path, so the
 * final segment always exists). Null prototype for the same reason as nodeValue:
 * an intermediate segment literally named `__proto__` must be data, not a
 * prototype rewrite.
 */
function assignAtPath(
  target: Record<string, unknown>,
  path: string[],
  value: unknown,
): void {
  let node = target
  for (let i = 0; i < path.length - 1; i++) {
    const segment = path[i]
    if (!isPlainObject(node[segment])) {
      node[segment] = Object.create(null) as Record<string, unknown>
    }
    node = node[segment] as Record<string, unknown>
  }
  node[path[path.length - 1]] = value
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

// jsonc-parser SyntaxKind token codes, inlined as plain numbers. The vendored
// `SyntaxKind` is an ambient `const enum` its `.d.mts` declares, which erasable /
// isolatedModules TypeScript cannot reference by name; the scanner returns these
// same numeric codes at runtime, so naming them here keeps the token checks
// readable without importing the enum. (OpenBracket 3, CloseBracket 4.)
const TOKEN_COMMA = 5
const TOKEN_LINE_COMMENT = 12
const TOKEN_BLOCK_COMMENT = 13
const TOKEN_EOF = 17

/**
 * The offset of the first comma token in the half-open text range `[start, end)`,
 * or `-1` when the range holds none. Scanned with a TRIVIA-preserving jsonc
 * scanner so a comma written inside a comment (`// a, b`) or a string is never
 * mistaken for a structural comma — the comment-aware array removal relies on
 * this to find the exact delimiter comma that binds an element.
 */
function firstCommaOffsetInRange(
  text: string,
  start: number,
  end: number,
): number {
  const scanner = createScanner(text, false)
  scanner.setPosition(start)
  for (;;) {
    const token = scanner.scan()
    const offset = scanner.getTokenOffset()
    if (token === TOKEN_EOF || offset >= end) return -1
    if (token === TOKEN_COMMA) return offset
  }
}

/**
 * True when a comment token overlaps the half-open text range `[start, end)`.
 * Used to detect a comment wedged INSIDE an array element's own token span (an
 * annotated array/object element), which cannot be removed without deleting the
 * comment — the one case the comment-aware removal declines instead of eating it.
 */
function rangeContainsComment(
  text: string,
  start: number,
  end: number,
): boolean {
  const scanner = createScanner(text, false)
  scanner.setPosition(start)
  for (;;) {
    const token = scanner.scan()
    const offset = scanner.getTokenOffset()
    if (token === TOKEN_EOF || offset >= end) return false
    if (
      (token === TOKEN_LINE_COMMENT || token === TOKEN_BLOCK_COMMENT) &&
      offset + scanner.getTokenLength() > start
    ) {
      return true
    }
  }
}

/**
 * The offset of the single delimiter comma that binds the array element at
 * `index`, or `-1` when there is none to remove. design-08 comment-aware removal:
 *
 * - A NON-last element is bound by the comma AFTER it (before the next element).
 * - The LAST of several elements is bound by the comma BEFORE it (after the
 *   previous element), so removing it never leaves a dangling leading comma.
 * - A SOLE element has no separating comma; a TRAILING comma after it (before the
 *   `]`) is still returned so removing the element does not leave `[,]`.
 *
 * The comma is located by scanning ONLY the gap between the relevant sibling
 * boundaries, which holds nothing but whitespace, comments, and that one comma —
 * so a comment in the gap is left untouched (the element and comma are removed as
 * two disjoint spans around it).
 */
function bindingCommaOffset(
  text: string,
  arrayNode: Node,
  children: Node[],
  index: number,
): number {
  const target = children[index]
  const targetEnd = target.offset + target.length

  if (children.length === 1) {
    // Sole element: only a trailing comma (if any) up to the closing bracket.
    return firstCommaOffsetInRange(
      text,
      targetEnd,
      arrayNode.offset + arrayNode.length,
    )
  }
  if (index === children.length - 1) {
    // Last of several: the comma between the previous element and this one.
    const previous = children[index - 1]
    return firstCommaOffsetInRange(
      text,
      previous.offset + previous.length,
      target.offset,
    )
  }
  // A non-last element: the comma between this element and the next.
  const next = children[index + 1]
  return firstCommaOffsetInRange(text, targetEnd, next.offset)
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
  const { containerPath, birth } = config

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
    const members = containerMembers(asDocument(doc), containerPath)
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
      const edits = modify(output, [...containerPath, name], value, {
        formattingOptions,
      })
      output = applyEdits(output, edits)
    }

    for (const name of removals) {
      const edits = modify(output, [...containerPath, name], undefined, {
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
    //
    // NEVER for a root container (`containerPath` is `[]`): there is no container
    // key to drop, the document itself is the user's and is always kept. Removing
    // the last root-owned key leaves the (possibly empty) document intact.
    if (containerPath.length > 0 && removals.length > 0) {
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

    const containerNode = findNodeAtLocation(tree, containerPath)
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

    const edits = modify(output, containerPath, undefined, {
      formattingOptions,
    })
    return applyEdits(output, edits)
  }

  function birthDocument(upserts: { name: string; value: unknown }[]): string {
    // Compose the initial document directly (design-04): a user-owned file
    // holding only the managed entries plus any birth scaffolding. Built as an
    // object and serialized, not by editing an empty file, so scaffolding needs
    // no second edit pass. Null prototype for the same reason as nodeValue: an
    // entry named `__proto__` must land as data, not rewrite the prototype.
    const document: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >
    if (birth?.schema !== undefined) document.$schema = birth.schema

    if (containerPath.length === 0) {
      // Root container: the managed entries ARE the document's top-level keys.
      for (const { name, value } of upserts) document[name] = value
    } else {
      // Nested container (e.g. opencode `mcp`): one object holds the members.
      const container: Record<string, unknown> = Object.create(null) as Record<
        string,
        unknown
      >
      for (const { name, value } of upserts) container[name] = value
      assignAtPath(document, containerPath, container)
    }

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

    if (containerPath.length === 0) {
      // Root container: the owned entries are top-level keys. Drop them and keep
      // every other key. There is no container to drop — the document is the
      // user's and always survives, so an all-owned-keys removal reduces to `{}`,
      // never to a deleted file.
      const rest: Record<string, unknown> = { ...document }
      for (const name of names) delete rest[name]
      return rest
    }

    // Everything except the named managed entries, canonically comparable. The
    // container object with the named members deleted, alongside every other
    // top-level key untouched. If dropping the named members empties the
    // container, the container key itself is dropped too: an empty container is
    // residue-equivalent to no container. That normalization is what lets BOTH
    // legitimate last-entry-removal outcomes satisfy the post-edit invariant —
    // `applyEntries` dropping the emptied container key, or keeping it as
    // `"mcp": {}` because user comments remain inside it (comments are invisible
    // to the value tree, so the kept-empty shape must not read as new residue).
    //
    // The MCP surfaces all use a single-level container (`mcp`, `mcpServers`,
    // `servers`); deep-path ownership is a deferred design-06 extension.
    const containerKey = containerPath[0]
    const rest: Record<string, unknown> = { ...document }
    const members = { ...containerMembers(document, containerPath) }
    for (const name of names) delete members[name]

    if (Object.keys(members).length === 0) {
      delete rest[containerKey]
    } else {
      rest[containerKey] = members
    }
    return rest
  }

  /**
   * Design-08 surgical splice primitives. Each is one position-aware `modify`
   * against the given text, so the user's untouched element nodes AND their
   * comments survive (unlike `applyEntries`, which re-serializes a whole owned
   * value). Paths are ABSOLUTE from the document root; a settings surface's
   * container IS the root, so its leaf paths pass through unprefixed.
   */
  function setValueAtPath(
    text: string,
    entryPath: string[],
    value: unknown,
  ): string {
    return applyEdits(
      text,
      modify(text, entryPath, value, { formattingOptions }),
    )
  }

  function removeValueAtPath(text: string, entryPath: string[]): string {
    return applyEdits(
      text,
      modify(text, entryPath, undefined, { formattingOptions }),
    )
  }

  function removeArrayElementAtPath(
    text: string,
    entryPath: string[],
    index: number,
  ): string {
    // COMMENT-AWARE removal (design-08 BLOCKER fix). The vendored `modify(..., index,
    // undefined)` removes a generic span from the previous element's end to the
    // array's inner end (last element) or to the NEXT element's start (middle) — a
    // span that SWALLOWS any comment sitting on the neighbor or inside the array.
    // The post-edit net only compares parsed values, so that comment loss is
    // invisible to it. Instead, locate the element and its single binding comma via
    // the parse tree and scanner, and remove EXACTLY those two token spans as
    // DISJOINT edits, so a comment between them (or elsewhere in the array) survives.
    const errors: ParseError[] = []
    const tree = parseTree(text, errors, { allowTrailingComma: true })
    const arrayNode =
      tree === undefined ? undefined : findNodeAtLocation(tree, entryPath)
    const children = arrayNode?.children
    if (
      errors.length > 0 ||
      arrayNode === undefined ||
      arrayNode.type !== 'array' ||
      children === undefined ||
      index < 0 ||
      index >= children.length
    ) {
      // The element is not confidently locatable. DECLINE (throw) rather than fall
      // back to the comment-eating vendored removal; the settings-merge caller nets
      // the throw into a whole-operation decline that touches nothing.
      throw new Error(
        `jsonc array element removal declined: no array element at ${JSON.stringify(
          [...entryPath, index],
        )}`,
      )
    }

    const target = children[index]
    // A comment wedged INSIDE the element's own token span (an annotated array/
    // object element the user commented within) cannot be removed without deleting
    // the comment. design-08: never delete a comment — DECLINE this removal instead,
    // leaving the element in place. The caller nets the throw into a decline.
    if (
      rangeContainsComment(text, target.offset, target.offset + target.length)
    ) {
      throw new Error(
        `jsonc array element removal declined: a comment lives inside the element at ${JSON.stringify(
          [...entryPath, index],
        )}`,
      )
    }

    const edits: Edit[] = [
      { offset: target.offset, length: target.length, content: '' },
    ]
    const commaOffset = bindingCommaOffset(text, arrayNode, children, index)
    if (commaOffset !== -1) {
      edits.push({ offset: commaOffset, length: 1, content: '' })
    }
    // Two disjoint, non-overlapping edits: applyEdits sorts and applies them from
    // the end, so removing the element and its comma never disturbs a comment
    // between them.
    return applyEdits(text, edits)
  }

  function appendArrayElementAtPath(
    text: string,
    entryPath: string[],
    value: unknown,
  ): string {
    // `-1` is jsonc-parser's append sentinel: it inserts at the array's end,
    // whether the array is empty or already holds the user's elements.
    return applyEdits(
      text,
      modify(text, [...entryPath, -1], value, { formattingOptions }),
    )
  }

  return {
    containerPath,
    parse,
    extractEntryValue,
    applyEntries,
    birthDocument,
    emptyDocument,
    residueWithoutEntries,
    hashCanonicalValue,
    splice: {
      setValueAtPath,
      removeValueAtPath,
      removeArrayElementAtPath,
      appendArrayElementAtPath,
    },
  }
}

export { createJsoncOwnedEntryStrategy }
export type { JsoncBirthScaffolding, JsoncStrategyConfig }
