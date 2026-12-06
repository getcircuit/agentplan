import { expect, test, vi } from 'vitest'

import type { FetchFn } from './github-release.ts'
import {
  normalizeReleaseTarget,
  readAgentplanRelease,
  stripReleaseTagPrefix,
} from './release.ts'

// These drive the real readAgentplanRelease through an injected fetch, so the
// URL choice, response checks and parsing all run. Only the network is replaced.

const API = 'https://api.github.com/repos/getcircuit/agentplan/releases'

/** A fetch stub answering with a release response for `tagName`. */
function releaseFetch(tagName: string) {
  return vi.fn<FetchFn>(async () =>
    Response.json({
      tag_name: tagName,
      html_url: `https://example.test/${tagName}`,
      assets: [
        { name: 'agentplan-1.2.3.tgz', url: `${API}/assets/1` },
        { name: 'broken-entry' },
      ],
    }),
  )
}

test('reads the latest release and its asset download URLs', async () => {
  const fetchStub = releaseFetch('agentplan@1.2.3')

  const release = await readAgentplanRelease(undefined, { fetch: fetchStub })

  expect(fetchStub.mock.calls[0]?.[0]).toBe(`${API}/latest`)
  expect(release).toEqual({
    tagName: 'agentplan@1.2.3',
    version: '1.2.3',
    url: 'https://example.test/agentplan@1.2.3',
    assets: { 'agentplan-1.2.3.tgz': `${API}/assets/1` },
  })
})

test('reads a pinned version by its percent-encoded release tag', async () => {
  const fetchStub = releaseFetch('agentplan@1.2.3')

  await readAgentplanRelease('1.2.3', { fetch: fetchStub })

  expect(fetchStub.mock.calls[0]?.[0]).toBe(`${API}/tags/agentplan%401.2.3`)
})

test('a missing release names the target, the status and the GitHub message', async () => {
  const fetchStub: FetchFn = async () =>
    Response.json({ message: 'Not Found' }, { status: 404 })

  await expect(
    readAgentplanRelease('9.9.9', { fetch: fetchStub }),
  ).rejects.toThrow(
    'Could not read agentplan agentplan@9.9.9 from getcircuit/agentplan. GitHub responded with HTTP 404: Not Found',
  )
})

test('a rate-limited lookup surfaces the GitHub message', async () => {
  const fetchStub: FetchFn = async () =>
    Response.json(
      { message: 'API rate limit exceeded for 203.0.113.1.' },
      { status: 403 },
    )

  await expect(
    readAgentplanRelease(undefined, { fetch: fetchStub }),
  ).rejects.toThrow(/HTTP 403: API rate limit exceeded/)
})

test('a response without a tag name is rejected', async () => {
  const fetchStub: FetchFn = async () => Response.json({ html_url: 'x' })

  await expect(
    readAgentplanRelease(undefined, { fetch: fetchStub }),
  ).rejects.toThrow('GitHub release response did not include tag_name')
})

test('stripReleaseTagPrefix strips the agentplan@ prefix', () => {
  expect(stripReleaseTagPrefix('agentplan@1.2.3')).toBe('1.2.3')
})

test('stripReleaseTagPrefix tolerates a tag missing the prefix instead of corrupting it', () => {
  expect(stripReleaseTagPrefix('1.2.3')).toBe('1.2.3')
  expect(stripReleaseTagPrefix('v1.2.3')).toBe('v1.2.3')
})

// Regression: an installed binary from before the `agentplan@<version>` tag
// format could not parse the new tags, so `agentplan update` failed with
// "invalid agentplan version: agentplan@0.4.1". normalizeReleaseTarget must
// accept every form a user or the release API can hand it.
test('normalizeReleaseTarget accepts bare, v-prefixed, and agentplan@ tag forms', () => {
  expect(normalizeReleaseTarget('1.2.3')).toEqual({
    tagName: 'agentplan@1.2.3',
    version: '1.2.3',
  })
  expect(normalizeReleaseTarget('v1.2.3')).toEqual({
    tagName: 'agentplan@1.2.3',
    version: '1.2.3',
  })
  expect(normalizeReleaseTarget('agentplan@1.2.3')).toEqual({
    tagName: 'agentplan@1.2.3',
    version: '1.2.3',
  })
})

test('normalizeReleaseTarget rejects a non-version target', () => {
  expect(() => normalizeReleaseTarget('agentplan@not-a-version')).toThrow(
    /invalid agentplan version/,
  )
})

// Regression: `agentplan update agentplan@1.2.3` (a user copying the tag they
// saw) must resolve, not throw. readAgentplanRelease(target) runs the target
// through normalizeReleaseTarget before touching the network.
test('readAgentplanRelease accepts an agentplan@ tag as the update target', async () => {
  const release = await readAgentplanRelease('agentplan@1.2.3', {
    fetch: releaseFetch('agentplan@1.2.3'),
  })

  expect(release.version).toBe('1.2.3')
  expect(release.tagName).toBe('agentplan@1.2.3')
})
