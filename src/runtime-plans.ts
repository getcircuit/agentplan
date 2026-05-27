import fs from 'node:fs'
import path from 'node:path'

import { MANAGED_MARKER } from './managed-packages.ts'
import { generatedProxyShapeMatches } from './skills/runtime-skill-state.ts'

type RuntimeIdentity =
  | { kind: 'link'; sourceDir: string }
  | {
      kind: 'proxy'
      name: string
      namespace: string
      sourcePath: string
      skillFile?: string
    }

type DesiredRuntimeIdentity =
  | Extract<RuntimeIdentity, { kind: 'link' }>
  | {
      kind: 'proxy'
      name: string
      namespace: string
      sourcePath: string
      skillFile: string
    }

/** A desired-state plan for one runtime entry in `.agents/skills/`. */
type RuntimePlan =
  | { type: 'ensure-root'; path: string }
  | {
      type: 'reconcile'
      desired?: DesiredRuntimeIdentity
      previous?: RuntimeIdentity
      runtimeDir: string
    }

type RuntimeState =
  | { type: 'absent' }
  | { type: 'legacy-managed' }
  | { type: 'managed-link' }
  | { type: 'managed-proxy' }
  | { type: 'unmanaged' }

type RuntimeDecision =
  | { type: 'create-link'; runtimeDir: string; sourceDir: string }
  | { type: 'create-proxy'; runtimeDir: string; skillFile: string }
  | { type: 'remove'; runtimeDir: string }
  | { type: 'replace-with-link'; runtimeDir: string; sourceDir: string }
  | { type: 'replace-with-proxy'; runtimeDir: string; skillFile: string }
  | { type: 'preserve' }

function isLegacyManagedPackage(runtimePath: string): boolean {
  // TODO(agentplan): remove after old `.agentplan-owned` skill runtimes have
  // aged out. Normal `agentplan skills generate` runs migrate them silently.
  try {
    if (fs.lstatSync(runtimePath).isSymbolicLink()) {
      return false
    }
  } catch {
    return false
  }

  if (!fs.existsSync(path.join(runtimePath, MANAGED_MARKER))) {
    return false
  }

  return true
}

function symlinkPointsTo({
  expectedTarget,
  runtimePath,
}: {
  expectedTarget: string
  runtimePath: string
}): boolean {
  try {
    const stats = fs.lstatSync(runtimePath)
    if (!stats.isSymbolicLink()) {
      return false
    }

    const target = fs.readlinkSync(runtimePath)
    return path.resolve(path.dirname(runtimePath), target) === expectedTarget
  } catch {
    return false
  }
}

function runtimePathExists(runtimePath: string): boolean {
  try {
    fs.lstatSync(runtimePath)
    return true
  } catch {
    return false
  }
}

function isGeneratedProxy({
  expected,
  runtimePath,
}: {
  expected: Extract<RuntimeIdentity, { kind: 'proxy' }>
  runtimePath: string
}): boolean {
  const skillFile = path.join(runtimePath, 'SKILL.md')
  if (!fs.existsSync(skillFile)) {
    return false
  }

  try {
    const entries = fs.readdirSync(runtimePath)
    if (entries.length !== 1 || entries[0] !== 'SKILL.md') {
      return false
    }
  } catch {
    return false
  }

  const content = fs.readFileSync(skillFile, 'utf8')
  if (expected.skillFile && content === expected.skillFile) {
    return true
  }

  if (
    !generatedProxyShapeMatches({
      content,
      expectedName: expected.name,
      expectedNamespace: expected.namespace,
      expectedSourcePath: expected.sourcePath,
    })
  ) {
    return false
  }

  return true
}

function classifyRuntimeEntry({
  expected,
  runtimePath,
}: {
  expected: RuntimeIdentity
  runtimePath: string
}): RuntimeState {
  if (!runtimePathExists(runtimePath)) {
    return { type: 'absent' }
  }

  if (isLegacyManagedPackage(runtimePath)) {
    return { type: 'legacy-managed' }
  }

  if (expected.kind === 'link') {
    if (
      symlinkPointsTo({
        expectedTarget: expected.sourceDir,
        runtimePath,
      })
    ) {
      return { type: 'managed-link' }
    }
    return { type: 'unmanaged' }
  }

  if (isGeneratedProxy({ expected, runtimePath })) {
    return { type: 'managed-proxy' }
  }

  return { type: 'unmanaged' }
}

function reconcileRuntimePlan({
  desired,
  previous,
  runtimePath,
}: {
  desired?: DesiredRuntimeIdentity
  previous: RuntimeIdentity
  runtimePath: string
}): RuntimeDecision {
  const desiredIdentity = desired
  const actual = classifyRuntimeEntry({
    expected: desiredIdentity || previous,
    runtimePath,
  })
  const actualPrevious =
    actual.type === 'unmanaged' && desiredIdentity
      ? classifyRuntimeEntry({ expected: previous, runtimePath })
      : actual

  if (!desired) {
    if (actual.type === 'absent' || actual.type === 'unmanaged') {
      return { type: 'preserve' }
    }
    return { type: 'remove', runtimeDir: runtimePath }
  }

  if (desired.kind === 'link') {
    if (actual.type === 'managed-link') {
      return { type: 'preserve' }
    }
    if (actual.type === 'absent') {
      return {
        type: 'create-link',
        runtimeDir: runtimePath,
        sourceDir: desired.sourceDir,
      }
    }
    if (
      actual.type === 'legacy-managed' ||
      actualPrevious.type === 'managed-link' ||
      actualPrevious.type === 'managed-proxy'
    ) {
      return {
        type: 'replace-with-link',
        runtimeDir: runtimePath,
        sourceDir: desired.sourceDir,
      }
    }
    return { type: 'preserve' }
  }

  if (actual.type === 'unmanaged' && actualPrevious.type === 'unmanaged') {
    return { type: 'preserve' }
  }
  if (actual.type === 'absent') {
    return {
      type: 'create-proxy',
      runtimeDir: runtimePath,
      skillFile: desired.skillFile,
    }
  }
  return {
    type: 'replace-with-proxy',
    runtimeDir: runtimePath,
    skillFile: desired.skillFile,
  }
}

function createLink(runtimeDir: string, sourceDir: string): void {
  fs.mkdirSync(path.dirname(runtimeDir), { recursive: true })
  fs.symlinkSync(
    path.relative(path.dirname(runtimeDir), sourceDir),
    runtimeDir,
    'dir',
  )
}

function createProxy(runtimeDir: string, skillFile: string): void {
  fs.mkdirSync(runtimeDir, { recursive: true })
  fs.writeFileSync(path.join(runtimeDir, 'SKILL.md'), skillFile)
}

function removeRuntimePath(runtimeDir: string): void {
  try {
    if (fs.lstatSync(runtimeDir).isSymbolicLink()) {
      fs.unlinkSync(runtimeDir)
      return
    }
  } catch {
    return
  }

  fs.rmSync(runtimeDir, { force: true, recursive: true })
}

function applyRuntimeDecision(decision: RuntimeDecision): void {
  if (decision.type === 'preserve') {
    return
  }
  if (decision.type === 'remove') {
    removeRuntimePath(decision.runtimeDir)
    return
  }
  if (decision.type === 'create-link') {
    createLink(decision.runtimeDir, decision.sourceDir)
    return
  }
  if (decision.type === 'create-proxy') {
    createProxy(decision.runtimeDir, decision.skillFile)
    return
  }
  if (decision.type === 'replace-with-link') {
    removeRuntimePath(decision.runtimeDir)
    createLink(decision.runtimeDir, decision.sourceDir)
    return
  }
  if (decision.type === 'replace-with-proxy') {
    removeRuntimePath(decision.runtimeDir)
    createProxy(decision.runtimeDir, decision.skillFile)
  }
}

/**
 * Executes runtime plans returned by the skill generator. Each plan describes
 * previous and desired managed identity; reconciliation decides the filesystem
 * operation only after classifying the current runtime entry.
 */
function executeRuntimePlans(plans: RuntimePlan[]): void {
  for (const plan of plans) {
    if (plan.type === 'ensure-root') {
      fs.mkdirSync(plan.path, { recursive: true })
      continue
    }

    if (plan.type === 'reconcile') {
      const previous = plan.previous || plan.desired
      if (!previous) {
        continue
      }

      applyRuntimeDecision(
        reconcileRuntimePlan({
          desired: plan.desired,
          previous,
          runtimePath: plan.runtimeDir,
        }),
      )
      continue
    }

    const _exhaustive: never = plan
    throw new Error(
      `Unknown runtime plan type: ${(_exhaustive as RuntimePlan).type}`,
    )
  }
}

export { executeRuntimePlans, type RuntimeIdentity, type RuntimePlan }
