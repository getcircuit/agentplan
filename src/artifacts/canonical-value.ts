// The single canonicalization law for owned-entry values. Two values that are
// semantically equal as JSON must produce the same canonical string, and hence
// the same hash, no matter how their source spelled them: object keys in any
// order, extra whitespace, comments (already gone by the time a value reaches
// here), or a different-but-equal number spelling. This one hash is THE hash
// across the whole owned-entry chain — the ledger proof, the touch-time proof,
// the post-edit invariant residue, and doctor's disk check all route through
// `hashCanonicalValue`, so the law lives in one tested module and nowhere else.

import { hashText } from '../validation.ts'

/**
 * The canonical serialization of an entry value: deterministic regardless of
 * the source's key order or formatting. The rules, applied at every depth:
 *
 * - Objects: keys sorted lexicographically (by UTF-16 code unit, `Array.sort`'s
 *   default), each value canonicalized recursively. A `{ b, a }` and an
 *   `{ a, b }` that are otherwise equal serialize identically.
 * - Arrays: order preserved (array order is semantic in JSON), each element
 *   canonicalized recursively.
 * - Primitives: rendered by `JSON.stringify`'s own normalized form — a string is
 *   escaped canonically, a boolean/null is its literal, and a number is its
 *   shortest round-tripping decimal (so `1`, `1.0`, and `1e0` all collapse to
 *   `1`). This piggybacks on the JS number->string contract rather than
 *   re-deriving it.
 * - `undefined` and functions never appear in a parsed config value; if one is
 *   somehow present it is treated as `null`, so canonicalization is total and
 *   never throws or emits a hole.
 *
 * The result is a compact JSON string with no incidental whitespace, built by
 * hand (not `JSON.stringify(value, null, 0)` over a pre-sorted clone) so the
 * key-sorting and the primitive normalization are one pass and one law.
 */
function canonicalValue(value: unknown): string {
  if (value === null || value === undefined) return 'null'

  if (typeof value === 'number') {
    // A non-finite number has no JSON form; `JSON.stringify` renders it `null`,
    // and canonicalization must agree so it stays total.
    return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  }

  if (typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value)
  }

  // Dates must canonicalize by their instant, not by enumerable keys: a Date has
  // none, so the generic object branch below would collapse EVERY date to `{}`
  // and two different datetimes would hash identically — an invariant blind spot
  // for user documents that carry them (TOML datetimes parse to smol-toml's
  // TomlDate, a Date subclass whose toISOString also renders local date/time
  // values). An invalid date has no instant and degrades to `null`, keeping
  // canonicalization total.
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? 'null'
      : JSON.stringify(value.toISOString())
  }

  if (Array.isArray(value)) {
    return `[${value.map(canonicalValue).join(',')}]`
  }

  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const members = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalValue(record[key])}`)
    return `{${members.join(',')}}`
  }

  // A function, symbol, or bigint has no place in a parsed config value. Treat it
  // as absent (`null`) so the function is total; a real value never reaches here.
  return 'null'
}

/**
 * The canonical hash of an entry value: `hashText` (the repo's SHA-256 hex
 * digest) of its {@link canonicalValue}. This is the one hash every owned-entry
 * proof compares, so two semantically equal values — however their source was
 * formatted or key-ordered — always hash identically and a harness's benign
 * re-serialization never spuriously divorces a managed entry.
 */
function hashCanonicalValue(value: unknown): string {
  return hashText(canonicalValue(value))
}

export { canonicalValue, hashCanonicalValue }
