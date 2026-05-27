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

type ReconcileRuntimePlan = {
  type: 'reconcile'
  runtimeDir: string
} & (
  | { desired: DesiredRuntimeIdentity; previous?: RuntimeIdentity }
  | { desired?: undefined; previous: RuntimeIdentity }
)

/** A desired-state plan for one runtime entry in `.agents/skills/`. */
type RuntimePlan = { type: 'ensure-root'; path: string } | ReconcileRuntimePlan

type RuntimeState =
  | { type: 'absent' }
  | { type: 'legacy-managed' }
  | { type: 'managed-link' }
  | { type: 'managed-proxy-exact' }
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

function generatedProxyState({
  expected,
  runtimeDir,
}: {
  expected: Extract<RuntimeIdentity, { kind: 'proxy' }>
  runtimeDir: string
}): Extract<
  RuntimeState,
  { type: 'managed-proxy-exact' | 'managed-proxy' }
> | null {
  const skillFile = path.join(runtimeDir, 'SKILL.md')
  if (!fs.existsSync(skillFile)) {
    return null
  }

  try {
    const entries = fs.readdirSync(runtimeDir)
    if (entries.length !== 1 || entries[0] !== 'SKILL.md') {
      return null
    }
  } catch {
    return null
  }

  const content = fs.readFileSync(skillFile, 'utf8')
  if (expected.skillFile && content === expected.skillFile) {
    return { type: 'managed-proxy-exact' }
  }

  if (
    !generatedProxyShapeMatches({
      content,
      expectedName: expected.name,
      expectedNamespace: expected.namespace,
      expectedSourcePath: expected.sourcePath,
    })
  ) {
    return null
  }

  return { type: 'managed-proxy' }
}

function classifyRuntimeEntry({
  expected,
  runtimeDir,
}: {
  expected: RuntimeIdentity
  runtimeDir: string
}): RuntimeState {
  if (!runtimePathExists(runtimeDir)) {
    return { type: 'absent' }
  }

  if (isLegacyManagedPackage(runtimeDir)) {
    return { type: 'legacy-managed' }
  }

  if (expected.kind === 'link') {
    if (
      symlinkPointsTo({
        expectedTarget: expected.sourceDir,
        runtimePath: runtimeDir,
      })
    ) {
      return { type: 'managed-link' }
    }
    return { type: 'unmanaged' }
  }

  const proxyState = generatedProxyState({ expected, runtimeDir })
  if (proxyState) {
    return proxyState
  }

  return { type: 'unmanaged' }
}

function reconcileRuntimePlan({
  desired,
  previous,
  runtimeDir,
}: {
  desired?: DesiredRuntimeIdentity
  previous: RuntimeIdentity
  runtimeDir: string
}): RuntimeDecision {
  const desiredIdentity = desired
  const actual = classifyRuntimeEntry({
    expected: desiredIdentity || previous,
    runtimeDir,
  })
  const actualAsPrevious =
    actual.type === 'unmanaged' && desiredIdentity
      ? classifyRuntimeEntry({ expected: previous, runtimeDir })
      : actual

  if (!desired) {
    if (actual.type === 'absent' || actual.type === 'unmanaged') {
      return { type: 'preserve' }
    }
    return { type: 'remove', runtimeDir }
  }

  if (desired.kind === 'link') {
    if (actual.type === 'managed-link') {
      return { type: 'preserve' }
    }
    if (actual.type === 'absent') {
      return {
        type: 'create-link',
        runtimeDir,
        sourceDir: desired.sourceDir,
      }
    }
    if (
      actual.type === 'legacy-managed' ||
      actualAsPrevious.type === 'managed-link' ||
      actualAsPrevious.type === 'managed-proxy-exact' ||
      actualAsPrevious.type === 'managed-proxy'
    ) {
      return {
        type: 'replace-with-link',
        runtimeDir,
        sourceDir: desired.sourceDir,
      }
    }
    return { type: 'preserve' }
  }

  if (actual.type === 'unmanaged' && actualAsPrevious.type === 'unmanaged') {
    return { type: 'preserve' }
  }
  if (actual.type === 'managed-proxy-exact') {
    return { type: 'preserve' }
  }
  if (actual.type === 'absent') {
    return {
      type: 'create-proxy',
      runtimeDir,
      skillFile: desired.skillFile,
    }
  }
  return {
    type: 'replace-with-proxy',
    runtimeDir,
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
      const previous = plan.previous ?? plan.desired
      if (!previous) {
        throw new Error('Runtime reconcile plan requires previous or desired')
      }

      applyRuntimeDecision(
        reconcileRuntimePlan({
          desired: plan.desired,
          previous,
          runtimeDir: plan.runtimeDir,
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
