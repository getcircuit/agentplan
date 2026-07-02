import { expect, test } from 'vitest'

import { deriveTag, versionFromTag } from './release-target.ts'

test('deriveTag uses RELEASE_TAG when provided, else agentplan@<version>', () => {
  expect(deriveTag('0.4.1', 'agentplan@0.4.0')).toBe('agentplan@0.4.0')
  expect(deriveTag('0.4.1', undefined)).toBe('agentplan@0.4.1')
})

test('versionFromTag strips the agentplan@ prefix and a leading v', () => {
  expect(versionFromTag('agentplan@0.4.0')).toBe('0.4.0')
  expect(versionFromTag('v0.4.0')).toBe('0.4.0')
  expect(versionFromTag('0.4.0')).toBe('0.4.0')
})

// Regression: a manual repair (RELEASE_TAG=agentplan@0.4.0) run from a newer
// checkout must name assets for the TAG's version (0.4.0), not the checked-out
// package.json version — otherwise the assets land under the wrong name and
// `agentplan update 0.4.0` can never find them.
test('upload target derives the asset version from RELEASE_TAG, not the package version', () => {
  const packageVersion = '0.4.1'
  const tag = deriveTag(packageVersion, 'agentplan@0.4.0')
  const assetVersion = versionFromTag(tag)

  expect(tag).toBe('agentplan@0.4.0')
  expect(assetVersion).toBe('0.4.0')
  expect(assetVersion).not.toBe(packageVersion)
})
