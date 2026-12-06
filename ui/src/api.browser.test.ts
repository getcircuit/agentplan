// The real api module against a stubbed fetch: a failed state load must carry
// the server's explanation, not only the status code.
import { afterEach, expect, test, vi } from 'vitest'

import { fetchState } from './api'

afterEach(() => {
  vi.unstubAllGlobals()
})

test('a failed state load shows the message the server sent', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('agentplan.jsonc: Unexpected token at line 3', { status: 500 })),
  )

  await expect(fetchState()).rejects.toThrow(
    'Failed to load state: agentplan.jsonc: Unexpected token at line 3',
  )
})

test('a failed state load with an empty body falls back to the status code', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })))

  await expect(fetchState()).rejects.toThrow('Failed to load state (500)')
})
