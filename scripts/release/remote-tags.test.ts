import { expect, test } from 'vitest'
import { remoteTagExists } from './remote-tags.ts'

test('detects a lightweight tag in ls-remote output', () => {
  const output = '459eacaf69f99dccafa03f494be4b3a57033f37a\trefs/tags/v0.1.0\n'

  expect(remoteTagExists(output, 'v0.1.0')).toBe(true)
})

test('detects an annotated tag via its peeled ref', () => {
  const output = [
    '1111111111111111111111111111111111111111\trefs/tags/v0.2.0',
    '2222222222222222222222222222222222222222\trefs/tags/v0.2.0^{}',
  ].join('\n')

  expect(remoteTagExists(output, 'v0.2.0')).toBe(true)
})

test('reports a tag absent when no matching ref is present', () => {
  const output = '459eacaf69f99dccafa03f494be4b3a57033f37a\trefs/tags/v0.1.0\n'

  expect(remoteTagExists(output, 'v0.2.0')).toBe(false)
})

test('treats empty ls-remote output as no tag', () => {
  expect(remoteTagExists('', 'v0.1.0')).toBe(false)
})

test('does not match a tag that is a prefix of an existing one', () => {
  const output = '459eacaf69f99dccafa03f494be4b3a57033f37a\trefs/tags/v0.1.0\n'

  // A prefix collision (v0.1 vs v0.1.0) must not be a false positive.
  expect(remoteTagExists(output, 'v0.1')).toBe(false)
})
