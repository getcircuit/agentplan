// Enumerates the paths agentplan MATERIALIZES that no configured SOURCE may
// point at or nest inside. This is the OUTPUT side of the source↔output overlap
// guard (source-output-guard.ts).
//
// Every surface kind in the registry contributes: every custom-agent surface
// dir, every instruction bridge file (and the canonical AGENTS.md itself),
// every per-harness skills BRIDGE location (`.claude/skills`, `.junie/skills`,
// …), and every MCP artifact file. Enumeration is exhaustive over the registry
// — EVERY surface, regardless of whether its harness is detected or its target
// enabled — because enabling a currently-off harness later would start
// materializing into a dir an existing source already occupies. Detection and
// enablement decide WHETHER a surface writes on a given run, never whether an
// overlap with it is safe.
//
// DELIBERATE EXEMPTION: the skills runtime root `.agents/skills` is materialized
// too, but it is the ONE materializable path that is also a legitimate source.
// It is the universal, harness-agnostic skills location that every per-harness
// bridge points INTO, so a user can author (or link) skills there and have
// agentplan bridge them to each harness. The default base config itself
// declares `.agents/skills` as a skills source. It is therefore intentionally
// NOT enumerated here — the guard must not reject it — while every OTHER
// materialized output (the bridges above) remains forbidden as a source.

import path from 'node:path'

import {
  AGENTS,
  CANONICAL_AGENTS_FILENAME,
  customAgentsSurfaces,
} from './agents/index.ts'
import type { LabeledCandidate } from './source-output-guard.ts'
import { candidateDir } from './source-output-guard.ts'

/**
 * Every materialized output path for one workspace root, as labeled
 * candidates ready for the overlap guard. `label` is the root-relative path a
 * diagnostic names the output by. De-duplicated by label so a path several
 * surfaces share (e.g. two agents both writing the canonical AGENTS.md) is
 * reported once.
 */
function materializedOutputs(rootDir: string): LabeledCandidate[] {
  const resolvedRoot = path.resolve(rootDir)
  const labels = new Set<string>()
  const outputs: LabeledCandidate[] = []

  function add(relativeOrAbsolute: string): void {
    const absolute = path.isAbsolute(relativeOrAbsolute)
      ? relativeOrAbsolute
      : path.resolve(resolvedRoot, relativeOrAbsolute)

    const label = path.isAbsolute(relativeOrAbsolute)
      ? relativeOrAbsolute
      : path.relative(resolvedRoot, absolute)

    if (labels.has(label)) return
    labels.add(label)
    outputs.push({ label, dir: candidateDir(absolute) })
  }

  // NOTE: the skills runtime root `.agents/skills` is intentionally NOT added —
  // it is the universal skills location that per-harness bridges point into and
  // is a legitimate source (see the exemption note in the module header).

  // The canonical AGENTS.md every AGENTS-convention harness reads, plus every
  // per-harness instruction bridge copy and skills bridge symlink location.
  add(CANONICAL_AGENTS_FILENAME)

  for (const agent of AGENTS) {
    for (const surface of agent.surfaces) {
      if (surface.kind === 'instruction') {
        add(surface.path)
      } else if (surface.kind === 'skills') {
        add(surface.path)
      } else if (surface.kind === 'mcp') {
        add(surface.artifactPath)
      }
    }
  }

  // Every registered custom-agent output dir, regardless of enablement — same
  // registry-wide stance the original custom-agent-only guard used.
  for (const { surface } of customAgentsSurfaces()) {
    add(surface.dir)
  }

  return outputs
}

export { materializedOutputs }
