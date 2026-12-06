import fs from 'node:fs'
import { vol } from 'memfs'
import { beforeEach, expect, test, vi } from 'vitest'

vi.mock('node:fs', async () => {
  const { fs: memfs } = await import('memfs')

  return {
    default: memfs,
    ...memfs,
  }
})

vi.mock('node:os', () => ({
  default: { homedir: () => '/home/agent' },
  homedir: () => '/home/agent',
}))

beforeEach(() => {
  vol.reset()
  fs.mkdirSync('/workspace', { recursive: true })
  fs.mkdirSync('/home/agent/.config/opencode', { recursive: true })
})

import { doctor } from './doctor.ts'
import { generate } from './generate.ts'
import {
  createAgentplanWorkspace,
  executeGenerateResult,
  writeText,
} from '#test/utils/agentplan-fixtures.ts'

const CONFIG_PATH = '/workspace/agentplan.jsonc'
const CLAUDE_PATH = '/workspace/CLAUDE.md'
const LOCK_PATH = '/workspace/agentplan.lock.json'

/**
 * A tiny seeded PRNG (mulberry32). The property test must be deterministic:
 * every run explores the same content values, so a failure reproduces instead
 * of surfacing once and vanishing. `Math.random` would defeat that.
 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0

  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state

    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A varied but printable body derived from the PRNG, so each seed differs. */
function randomBody(rng: () => number): string {
  const words = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot']
  const length = 3 + Math.floor(rng() * 8)
  const parts: string[] = []

  for (let i = 0; i < length; i++) {
    parts.push(words[Math.floor(rng() * words.length)])
  }

  return `# Notes\n\n${parts.join(' ')}\n`
}

function generateToFs(): ReturnType<typeof generate> {
  const result = generate({ configPath: CONFIG_PATH })

  executeGenerateResult(CONFIG_PATH, result)

  return result
}

/** Flips the first byte of a file's content so its hash no longer matches. */
function flipFirstByte(filePath: string): void {
  const bytes = fs.readFileSync(filePath)

  bytes[0] ^= 0x01
  fs.writeFileSync(filePath, bytes)
}

// The non-clobber ownership invariant is agentplan's moat: a managed file is
// rewritten only when its on-disk content matches the hash recorded in the
// lock. This exercises both directions of that rule across varied, seeded
// content instead of one hand-picked case:
//   (1) a byte flipped on disk breaks the hash match, so doctor reports drift;
//   (2) a hash corrupted in the lock breaks the match the other way, so the
//       real on-disk file is preserved, never clobbered, on the next generate.
test('non-clobber ownership holds across varied content (seeded property test)', () => {
  const seeds = [1, 7, 42, 1337, 90210, 2654435761]

  for (const seed of seeds) {
    vol.reset()
    fs.mkdirSync('/workspace', { recursive: true })
    fs.mkdirSync('/home/agent/.config/opencode', { recursive: true })

    const rng = mulberry32(seed)

    createAgentplanWorkspace({
      userConfig: {
        $schema: './agentplan.schema.json',
        sources: { instructions: ['doc.md'] },
        harnesses: { 'claude-code': 'enabled' },
      },
      sourceFiles: { 'doc.md': randomBody(rng) },
    })

    generateToFs()

    // The generated CLAUDE.md must be owned (recorded in the lock) so the
    // invariant is actually under test for this seed.
    const originalContent = fs.readFileSync(CLAUDE_PATH, 'utf8')
    const originalLock = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'))
    const claudeEntry = (originalLock.artifacts ?? []).find(
      (entry: { id?: unknown }) => entry.id === 'instructions:claude-code',
    )

    expect(claudeEntry, `seed ${seed}: CLAUDE.md must be owned`).toBeDefined()

    // (1) Flip one byte on disk. The recorded hash no longer matches, so doctor
    // reports drift rather than silently re-adopting the edited file.
    flipFirstByte(CLAUDE_PATH)

    const drift = doctor({ configPath: CONFIG_PATH })

    expect(
      drift.diagnostics.find(
        (d) => d.code === 'owned-artifact-drifted' && d.source === 'CLAUDE.md',
      ),
      `seed ${seed}: doctor must detect the byte flip as drift`,
    ).toBeDefined()

    // Restore the file so the next step isolates the lock-side corruption.
    writeText({ filePath: CLAUDE_PATH, text: originalContent })

    // (2) Corrupt the STORED hash in the lock. Ownership now fails to match a
    // pristine on-disk file, so the next generate must PRESERVE it (treat it as
    // the user's) instead of clobbering it back to generated content.
    claudeEntry.contentHash = 'deadbeef'.repeat(8)
    fs.writeFileSync(LOCK_PATH, `${JSON.stringify(originalLock, null, 2)}\n`)

    // A user edit distinct from the generated content proves preservation is
    // real: if the file were clobbered, this text would be lost.
    const userEdit = `${originalContent}\nMine (seed ${seed}).\n`

    writeText({ filePath: CLAUDE_PATH, text: userEdit })

    const result = generateToFs()

    expect(
      fs.readFileSync(CLAUDE_PATH, 'utf8'),
      `seed ${seed}: user-owned CLAUDE.md must be preserved, not clobbered`,
    ).toBe(userEdit)
    expect(
      result.diagnostics.find(
        (d) => d.code === 'bridge-preserve-drifted' && d.source === 'CLAUDE.md',
      ),
      `seed ${seed}: preservation must be surfaced as a warning`,
    ).toBeDefined()
  }
})
