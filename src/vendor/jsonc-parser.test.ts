import { expect, test } from 'vitest'

import {
  modify,
  applyEdits,
  parseTree,
  findNodeAtLocation,
  getNodeValue,
} from './jsonc-parser.mjs'

// Guards that the vendored bundle resolves under the repo's bare-node setup and
// that the comment-preserving edit API agentplan depends on still works.
// If a re-vendor breaks loading or behavior, this fails loudly.

const fmt = { formattingOptions: { insertSpaces: true, tabSize: 2 } }

const source = `{
  // human comment, must survive
  "skills": {
    "*": "enabled" // trailing comment
  },
  "mcp": { "github": { "url": "https://x", "enabled": true } }
}
`

test('edits agentplan-shaped JSONC in place while preserving comments', () => {
  let text = applyEdits(
    source,
    modify(source, ['skills', 'frontend:foo'], 'disabled', fmt),
  )
  text = applyEdits(text, modify(text, ['mcp', 'github', 'enabled'], false, fmt))
  text = applyEdits(text, modify(text, ['targets', 'cursor'], 'disabled', fmt))

  expect(text).toContain('human comment, must survive')
  expect(text).toContain('// trailing comment')
  expect(text).toContain('"frontend:foo": "disabled"')
  expect(text).toMatch(/"enabled":\s*false/)
  expect(text).toMatch(/"targets":\s*\{[\s\S]*"cursor":\s*"disabled"/)
})

test('reads a positioned tree for provenance and locating values', () => {
  const tree = parseTree(source)
  expect(tree).toBeDefined()
  const node = findNodeAtLocation(tree!, ['mcp', 'github', 'url'])
  expect(node).toBeDefined()
  expect(getNodeValue(node!)).toBe('https://x')
  expect(typeof node!.offset).toBe('number')
})
