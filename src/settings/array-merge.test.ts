import { expect, test } from 'vitest'

import { reconcileArray } from './array-merge.ts'

/**
 * A simple deterministic element hash for the tests: JSON of a canonicalized
 * value with object keys sorted at every depth, so two objects that differ only
 * in key order hash identically (mirroring the wiring's key-order-insensitive
 * canonical hash without importing it). Legible enough that each scenario reads
 * as "these two elements are the same" or "different".
 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const record = value as Record<string, unknown>
  const members = Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
  return `{${members.join(',')}}`
}

const hashElement = (value: unknown): string => stableStringify(value)

/** Build the owned-hash set the way the lock would, from the element values. */
const ownedOf = (...elements: unknown[]): ReadonlySet<string> =>
  new Set(elements.map(hashElement))

test('base list merges into a user list, both survive, ours appended after theirs', () => {
  const result = reconcileArray({
    desired: ['WebSearch', 'Bash(gh *)'],
    current: ['EnterPlanMode'], // the user's element, never ours
    previouslyOwned: ownedOf(), // first run: we owned nothing yet
    hashElement,
  })

  expect(result.merged).toEqual(['EnterPlanMode', 'WebSearch', 'Bash(gh *)'])
  expect(result.owned).toEqual([
    hashElement('WebSearch'),
    hashElement('Bash(gh *)'),
  ])
  expect(result.declined).toEqual([])
})

test('base drops one of its own elements: it is removed, the user elements stay', () => {
  const result = reconcileArray({
    desired: ['WebSearch'], // the base dropped 'Bash(gh *)'
    current: ['EnterPlanMode', 'WebSearch', 'Bash(gh *)'],
    previouslyOwned: ownedOf('WebSearch', 'Bash(gh *)'),
    hashElement,
  })

  // The dropped owned element is gone; the user's element stays in place.
  expect(result.merged).toEqual(['EnterPlanMode', 'WebSearch'])
  expect(result.owned).toEqual([hashElement('WebSearch')])
  expect(result.declined).toEqual([])
})

test('user appends an element: it survives and is never claimed as ours', () => {
  const result = reconcileArray({
    desired: ['WebSearch'],
    current: ['WebSearch', 'UserAdded'], // user appended 'UserAdded'
    previouslyOwned: ownedOf('WebSearch'),
    hashElement,
  })

  expect(result.merged).toEqual(['WebSearch', 'UserAdded'])
  // The user's element is not in owned, so a later run never removes it.
  expect(result.owned).toEqual([hashElement('WebSearch')])
  expect(result.declined).toEqual([])
})

test('user removes a base-owned element: it is NOT re-added, one owned-element-removed declined', () => {
  const result = reconcileArray({
    desired: ['WebSearch', 'Bash(gh *)'], // base still desires both
    current: ['WebSearch'], // user deleted 'Bash(gh *)'
    previouslyOwned: ownedOf('WebSearch', 'Bash(gh *)'),
    hashElement,
  })

  expect(result.merged).toEqual(['WebSearch'])
  expect(result.owned).toEqual([hashElement('WebSearch')])
  expect(result.declined).toEqual([
    { reason: 'owned-element-removed', element: 'Bash(gh *)' },
  ])
})

test('user writes an element identical to a base element (squatter): not duplicated, not claimed, one user-squatter-collision declined', () => {
  const result = reconcileArray({
    desired: ['WebSearch'],
    current: ['WebSearch'], // the user wrote this independently; we never owned it
    previouslyOwned: ownedOf(), // no prior ownership of 'WebSearch'
    hashElement,
  })

  // Kept once (the user's), not duplicated.
  expect(result.merged).toEqual(['WebSearch'])
  // Not claimed: the user's squatter never enters owned.
  expect(result.owned).toEqual([])
  expect(result.declined).toEqual([
    { reason: 'user-squatter-collision', element: 'WebSearch' },
  ])
})

test('user edits a base-owned element: the edit is preserved, the original is not re-added, owned-element-removed declined', () => {
  const original = { rule: 'Bash(gh *)' }
  const edited = { rule: 'Bash(gh pr *)' } // user narrowed the rule; hash changed
  const result = reconcileArray({
    desired: [original], // the base still desires the ORIGINAL
    current: [edited], // only the edited element is on disk now
    previouslyOwned: ownedOf(original),
    hashElement,
  })

  // The edited element is the user's now (its hash is not owned) and is preserved.
  expect(result.merged).toEqual([edited])
  // The original is "gone" (its hash left current), so it is not re-added.
  expect(result.owned).toEqual([])
  expect(result.declined).toEqual([
    { reason: 'owned-element-removed', element: original },
  ])
})

test('owned after a clean run is exactly the desired hashes present', () => {
  const result = reconcileArray({
    desired: ['a', 'b', 'c'],
    current: ['userX', 'a', 'b', 'c'],
    previouslyOwned: ownedOf('a', 'b', 'c'),
    hashElement,
  })

  expect(result.merged).toEqual(['userX', 'a', 'b', 'c'])
  expect(result.owned).toEqual([
    hashElement('a'),
    hashElement('b'),
    hashElement('c'),
  ])
  expect(result.declined).toEqual([])
})

test('object elements identify by whole content, key order insensitive (a reordered-keys duplicate is equal)', () => {
  const desiredEl = { tool: 'Bash', scope: 'gh' }
  const currentEl = { scope: 'gh', tool: 'Bash' } // same content, keys reordered
  const result = reconcileArray({
    desired: [desiredEl],
    current: [currentEl],
    previouslyOwned: ownedOf(desiredEl), // we owned it (any key order)
    hashElement,
  })

  // Recognized as the same element: kept once, re-owned, no decline.
  expect(result.merged).toEqual([currentEl])
  expect(result.owned).toEqual([hashElement(desiredEl)])
  expect(result.declined).toEqual([])
})

test('object squatter with reordered keys is a collision, not a duplicate', () => {
  const desiredEl = { tool: 'Bash', scope: 'gh' }
  const userEl = { scope: 'gh', tool: 'Bash' } // same content, user-authored
  const result = reconcileArray({
    desired: [desiredEl],
    current: [userEl],
    previouslyOwned: ownedOf(), // never ours
    hashElement,
  })

  expect(result.merged).toEqual([userEl])
  expect(result.owned).toEqual([])
  expect(result.declined).toEqual([
    { reason: 'user-squatter-collision', element: userEl },
  ])
})

test('empty desired removes only owned elements and leaves user elements', () => {
  const result = reconcileArray({
    desired: [],
    current: ['userA', 'ownedB', 'userC'],
    previouslyOwned: ownedOf('ownedB'),
    hashElement,
  })

  // The owned element is dropped; the user's elements stay in order.
  expect(result.merged).toEqual(['userA', 'userC'])
  expect(result.owned).toEqual([])
  expect(result.declined).toEqual([])
})

test('empty current makes all desired new', () => {
  const result = reconcileArray({
    desired: ['a', 'b'],
    current: [],
    previouslyOwned: ownedOf(), // nothing to remember
    hashElement,
  })

  expect(result.merged).toEqual(['a', 'b'])
  expect(result.owned).toEqual([hashElement('a'), hashElement('b')])
  expect(result.declined).toEqual([])
})

test('a user duplicate element is never dropped, even while a base owns the same value', () => {
  // Degenerate but real: the user has two copies of an element the base also
  // desires but never owned. Both user copies are preserved (we never drop user
  // data), our duplicate is not added, and the collision is reported once.
  const result = reconcileArray({
    desired: ['X'],
    current: ['X', 'X'],
    previouslyOwned: ownedOf(),
    hashElement,
  })

  expect(result.merged).toEqual(['X', 'X'])
  expect(result.owned).toEqual([])
  expect(result.declined).toEqual([
    { reason: 'user-squatter-collision', element: 'X' },
  ])
})

test('an owned element the user duplicated is preserved twice, unowned, one owned-duplicate-ambiguous decline', () => {
  // agentplan owned 'WebSearch'; the user appended a second identical copy. Its
  // identity is now ambiguous (which copy is ours?), so BOTH are preserved, the
  // hash is relinquished (owned excludes it), and one decline is reported. Keeping
  // only the first would delete the user's appended copy.
  const result = reconcileArray({
    desired: ['WebSearch'],
    current: ['WebSearch', 'WebSearch'],
    previouslyOwned: ownedOf('WebSearch'),
    hashElement,
  })

  expect(result.merged).toEqual(['WebSearch', 'WebSearch'])
  expect(result.owned).toEqual([])
  expect(result.declined).toEqual([
    { reason: 'owned-duplicate-ambiguous', element: 'WebSearch' },
  ])
})

test('the base dropping a duplicated owned element still preserves BOTH copies (cannot tell ours from the users)', () => {
  // Same duplicated-owned state, but the base no longer desires the element. It
  // must NOT be removed: without a way to distinguish our copy from the user's,
  // owning (and so removing) it would delete BOTH. Both stay, unowned, one decline.
  const result = reconcileArray({
    desired: [],
    current: ['WebSearch', 'WebSearch'],
    previouslyOwned: ownedOf('WebSearch'),
    hashElement,
  })

  expect(result.merged).toEqual(['WebSearch', 'WebSearch'])
  expect(result.owned).toEqual([])
  expect(result.declined).toEqual([
    { reason: 'owned-duplicate-ambiguous', element: 'WebSearch' },
  ])
})

test('a duplicate within desired is added only once', () => {
  const result = reconcileArray({
    desired: ['dup', 'dup', 'other'],
    current: [],
    previouslyOwned: ownedOf(),
    hashElement,
  })

  expect(result.merged).toEqual(['dup', 'other'])
  expect(result.owned).toEqual([hashElement('dup'), hashElement('other')])
  expect(result.declined).toEqual([])
})

test('a fresh element added to an already-merged pair appends after existing owned elements', () => {
  // Second run: 'a' and 'b' are already ours and present; the base now also wants
  // 'c'. 'c' is appended after the kept owned elements, the user's stays first.
  const result = reconcileArray({
    desired: ['a', 'b', 'c'],
    current: ['userTop', 'a', 'b'],
    previouslyOwned: ownedOf('a', 'b'),
    hashElement,
  })

  expect(result.merged).toEqual(['userTop', 'a', 'b', 'c'])
  expect(result.owned).toEqual([
    hashElement('a'),
    hashElement('b'),
    hashElement('c'),
  ])
  expect(result.declined).toEqual([])
})
