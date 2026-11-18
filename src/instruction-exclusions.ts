import path from 'node:path'

import type { AgentId } from './agents/contract.ts'
import type { InstructionExclusion } from './declared-config.ts'
import { resolveUserPath } from './paths.ts'

/** Matches resolved instruction paths for one output. Null represents AGENTS.md. */
function resolveInstructionExclusions(
  rootDir: string,
  exclusions: InstructionExclusion[],
): (source: string, target: AgentId | null) => boolean {
  if (exclusions.length === 0) return () => false

  const byPath = new Map<string, Set<AgentId | null>>()
  for (const exclusion of exclusions) {
    const absolutePath = path.normalize(
      resolveUserPath(rootDir, exclusion.path),
    )
    const targets = byPath.get(absolutePath) ?? new Set<AgentId | null>()
    for (const target of exclusion.targets ?? [null]) {
      targets.add(target)
    }
    byPath.set(absolutePath, targets)
  }

  return (source, target) => {
    const absolutePath = path.normalize(resolveUserPath(rootDir, source))
    const targets = byPath.get(absolutePath)
    return targets?.has(null) === true || targets?.has(target) === true
  }
}

export { resolveInstructionExclusions }
