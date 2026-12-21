import { describe, expect, test } from 'vitest'

import {
  HARNESSES,
  assertRegistryWritePathsContained,
  isRepoContainedWritePath,
  surfaceWritePaths,
} from './index.ts'
import { CANONICAL_AGENTS_FILENAME } from './contract.ts'

describe('Agentplan registry invariants', () => {
  test('every surface write path stays inside the repo root', () => {
    for (const harness of HARNESSES) {
      for (const surface of harness.surfaces) {
        for (const writePath of surfaceWritePaths(surface)) {
          // A failure here means a surface declares a write target that would be
          // joined onto a path OUTSIDE the repo. See the assertion message for
          // the ownership gap that must be closed before such a target ships.
          expect(
            isRepoContainedWritePath(writePath),
            `${harness.id} surface declares write path '${writePath}' that escapes the config's folder; a target outside it needs its own ownership design before it can ship safely.`,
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

  test('every surfaceId is unique within its kind', () => {
    // Capability seams (generate, lock, doctor) filter surfaces by kind and then
    // key by surfaceId, so identity only has to be unique per kind — one harness
    // legitimately reuses its id across an instruction and a skills surface. A
    // collision WITHIN a kind would let one surface's plan silently shadow
    // another's. Nothing enforced it.
    const seen = new Map<string, string>()

    for (const harness of HARNESSES) {
      for (const surface of harness.surfaces) {
        const key = `${surface.kind}:${surface.surfaceId}`
        const prior = seen.get(key)

        expect(
          prior,
          `${surface.kind} surfaceId '${surface.surfaceId}' is declared by both '${prior}' and '${harness.id}'; per-kind surface identity must be unique so locks and outcomes never collide.`,
        ).toBeUndefined()
        seen.set(key, harness.id)
      }
    }
  })

  test('every harnessFiles root is a dot-prefixed single segment, unique across harnesses', () => {
    // A harnessFiles surface's `root` is the attribution key native-target matches
    // an expanded `to` against. Two invariants keep that matching
    // sound: (1) a root must be a SINGLE dot-prefixed segment — a non-dot or
    // multi-segment root would either miss the harness dot-dir or widen the
    // anti-dumping allowlist past one home; (2) no two harnesses may declare the same
    // root — a shared root would make one owner silently shadow the other in the
    // first-match attribution loop. Both were implicit in the old leading-segment
    // derivation; pin them now that the root is declared.
    const rootOwner = new Map<string, string>()

    for (const harness of HARNESSES) {
      for (const surface of harness.surfaces) {
        if (surface.kind !== 'harnessFiles') continue

        expect(
          surface.root.startsWith('.'),
          `${harness.id} harnessFiles root '${surface.root}' must be dot-prefixed (a harness-private dot-dir).`,
        ).toBe(true)
        expect(
          surface.root.includes('/'),
          `${harness.id} harnessFiles root '${surface.root}' must be a single segment, not a nested path.`,
        ).toBe(false)

        const prior = rootOwner.get(surface.root)

        expect(
          prior,
          `harnessFiles root '${surface.root}' is declared by both '${prior}' and '${harness.id}'; a native root must have exactly one owner so attribution is unambiguous.`,
        ).toBeUndefined()
        rootOwner.set(surface.root, harness.id)
      }
    }
  })

  test('no two surfaces of the same kind materialize to the same path', () => {
    // Two harnesses writing the same file (a bridge copy, a skills symlink, an mcp
    // artifact, a custom-agents dir) would clobber each other and corrupt the
    // ownership ledger. The one legitimate shared target is the canonical
    // AGENTS.md instruction pointer: the base generator writes it once and every
    // AGENTS-convention harness merely reads it, so it is excluded here.
    const byKind = new Map<string, Map<string, string>>()

    for (const harness of HARNESSES) {
      for (const surface of harness.surfaces) {
        const paths = byKind.get(surface.kind) ?? new Map<string, string>()

        byKind.set(surface.kind, paths)

        for (const writePath of surfaceWritePaths(surface)) {
          // Only the shared AGENTS.md itself is skipped; a home path declared
          // beside it, such as .codex/AGENTS.md, must still be unique.
          const isSharedCanonical =
            surface.kind === 'instruction' &&
            writePath === CANONICAL_AGENTS_FILENAME

          if (isSharedCanonical) continue

          const prior = paths.get(writePath)

          expect(
            prior,
            `${surface.kind} surfaces from '${prior}' and '${harness.id}' both materialize to '${writePath}'; per-kind write targets must be unique so harnesses never clobber each other.`,
          ).toBeUndefined()
          paths.set(writePath, harness.id)
        }
      }
    }
  })
})
