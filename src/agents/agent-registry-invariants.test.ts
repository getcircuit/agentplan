import { describe, expect, test } from 'vitest'

import {
  AGENTS,
  assertRegistryWritePathsContained,
  isRepoContainedWritePath,
  surfaceWritePaths,
} from './index.ts'

describe('Agentplan registry invariants', () => {
  test('every surface write path stays inside the repo root', () => {
    for (const agent of AGENTS) {
      for (const surface of agent.surfaces) {
        for (const writePath of surfaceWritePaths(surface)) {
          // A failure here means a surface declares a write target that would be
          // joined onto a path OUTSIDE the repo. See the assertion message for
          // the ownership gap that must be closed before such a target ships.
          expect(
            isRepoContainedWritePath(writePath),
            `${agent.id} surface declares write path '${writePath}' that escapes the repo root; a home/absolute artifact path needs the cross-repo ownership design before it can ship safely.`,
          ).toBe(true)
        }
      }
    }
  })

  test('isRepoContainedWritePath rejects the escape shapes', () => {
    expect(isRepoContainedWritePath('.claude/agents')).toBe(true)
    expect(isRepoContainedWritePath('AGENTS.md')).toBe(true)
    expect(isRepoContainedWritePath('/etc/passwd')).toBe(false)
    expect(isRepoContainedWritePath('~/.claude.json')).toBe(false)
    expect(isRepoContainedWritePath('../escape')).toBe(false)
    expect(isRepoContainedWritePath('..')).toBe(false)
  })

  test('the runtime tripwire passes for the current registry', () => {
    expect(() => assertRegistryWritePathsContained()).not.toThrow()
  })
})
