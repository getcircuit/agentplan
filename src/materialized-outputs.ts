// Enumerates the paths agentplan MATERIALIZES that no configured SOURCE may
// point at or nest inside. This is the OUTPUT side of the source↔output overlap
// guard (source-output-guard.ts).
//
// Every MATERIALIZING surface kind contributes: every custom-agent surface
// dir, every instruction bridge file (and the canonical AGENTS.md itself),
// every per-harness skills BRIDGE location (`.claude/skills`, `.junie/skills`,
// …), every MCP artifact file, and every settings file. The one kind that
// contributes NOTHING is `harnessFiles`: it is attribution-only (it declares a
// harness's harness-file territory, not a fixed output path), and its
// user-declared `to` targets are guarded as dynamic output candidates elsewhere
// (see the no-op arm in the scan below). Enumeration is exhaustive over the registry
// — EVERY surface, regardless of whether its harness is detected or its gate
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
  HARNESSES,
  appliesAtLocation,
  customAgentsSurfaces,
} from './agents/index.ts'
import { CANONICAL_AGENTS_FILENAME } from './agents/contract.ts'
import type { LabeledCandidate } from './source-output-guard.ts'
import { isHomeFolder } from './paths.ts'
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
  const atHome = isHomeFolder(rootDir)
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

  for (const harness of HARNESSES) {
    for (const surface of harness.surfaces) {
      // Enablement can change, but a project folder never writes home-only surfaces.
      if ('homeOnly' in surface && !appliesAtLocation(surface, atHome)) continue
      if (surface.kind === 'instruction') {
        add(surface.path)
        // A config in the home folder writes the home file too.
        if (atHome && surface.homePath !== null) add(surface.homePath)
      } else if (surface.kind === 'skills') {
        add(surface.path)
      } else if (surface.kind === 'mcp') {
        add(surface.artifactPath)
      } else if (surface.kind === 'settings') {
        // A settings surface co-authors a harness config file agentplan owns
        // per-key. It is the SAME ownership class as an mcp surface (also a
        // co-authored owned-entry file), so it contributes its `artifactPath`
        // here exactly as mcp does: no configured SOURCE may point at or nest
        // inside a file agentplan splices keys into. Per-key protection against
        // whole-file deletes still rides OWNED_ENTRY_SURFACE_PATHS; this guard is
        // the source/output overlap check, which the file must not escape.
        add(surface.artifactPath)
      } else if (surface.kind === 'harnessFiles') {
        // ATTRIBUTION-ONLY: a harnessFiles surface declares a harness's harness-file
        // TERRITORY (its dot-dir), not a fixed artifact this surface materializes.
        // The concrete files are USER-declared via `sources.harnessFiles`, and each
        // expanded `to` is guarded as a DYNAMIC output candidate at plan time
        // (guard-materializable-sources.ts / harness-files-plan.ts). There is no
        // static output path to enumerate here, so this is a deliberate no-op, not
        // an omission — enumerating the bare dot-dir would wrongly forbid every
        // source under a shared harness home.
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
