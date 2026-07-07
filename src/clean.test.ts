// Behavior tests for `clean`: the lock-driven uninstall. Each case generates a
// real workspace, then cleans it and asserts on observable disk state. The
// throughline is that removal re-proves ownership, so a user-edited (drifted)
// artifact survives and keeps the lock alive, while an untouched workspace is
// removed down to (and including) its lock and schema.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'

import { generateWorkspace } from './generate-workspace.ts'
import { cleanWorkspace } from './clean.ts'
import { readLockOwnedArtifacts } from './apply.ts'
import { hashText } from './validation.ts'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/**
 * Generates a real workspace with a variety of owned artifact kinds: instruction
 * copies and MCP files (file artifacts), skill bridges and the skill runtime
 * (symlink artifacts), and a custom-agent file. Returns the config path and root
 * so a test can drift one artifact then clean.
 */
function generatedWorkspace(): { configPath: string; root: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-clean-'))

  tempDirs.push(root)
  // A fake home so detection never reads the developer's real machine.
  fs.mkdirSync(path.join(root, '.fake-home'), { recursive: true })

  fs.writeFileSync(path.join(root, 'AGENTS.base.md'), '# Base\nHello.\n')

  const skillDir = path.join(root, 'skills/demo-skill')

  fs.mkdirSync(skillDir, { recursive: true })
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    '---\nname: demo-skill\ndescription: demo skill.\n---\nBody.\n',
  )

  fs.mkdirSync(path.join(root, '.agents/agents'), { recursive: true })
  fs.writeFileSync(
    path.join(root, '.agents/agents/scout.md'),
    '---\nname: scout\ndescription: recon\n---\nBody.\n',
  )

  const configPath = path.join(root, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({
      sources: {
        instructions: ['AGENTS.base.md'],
        customAgents: ['.agents/agents'],
        skills: { global: ['skills'] },
      },
      // Every MCP surface owns its entries inside a user-owned file now
      // (design-04): claudeCode and cursor are enabled here only to exercise
      // the owned-entry MCP splice/preserve path alongside the whole-file
      // instruction/skill/custom-agent artifacts this suite is really about.
      // Codex is explicitly disabled so the fixture's non-MCP whole-file
      // assertions ("everything removed, lock deleted") stay deterministic
      // regardless of the developer's real `~/.codex` detection.
      targets: { claudeCode: 'enabled', cursor: 'enabled', codex: 'disabled' },
      skills: { '*': 'enabled' },
      mcp: { 'demo-server': { command: 'node', args: ['x.js'] } },
    }),
  )

  const result = generateWorkspace({ configPath })

  if (!result.ok) {
    throw new Error('fixture generate failed')
  }

  return { configPath, root }
}

/**
 * Every whole-file owned artifact path from the lock, absolute. Owned-entry
 * records are excluded: every MCP surface (opencode.json, .gemini/settings.json,
 * .mcp.json, .cursor/mcp.json, .junie/mcp/mcp.json, .vscode/mcp.json) owns only
 * its server entries inside a user-owned file, never the whole file (design-04),
 * so none of them are part of the "every owned artifact is gone" removal set.
 * What remains whole-file-owned here is the instruction copies, skill symlinks,
 * and custom-agent files the fixture also generates.
 */
function ownedAbsolutePaths(configPath: string, root: string): string[] {
  return readLockOwnedArtifacts(configPath)
    .filter((artifact) => artifact.kind !== 'owned-entries')
    .map((artifact) => path.join(root, artifact.path))
}

/** lstat-based existence so a removed symlink reads as gone (existsSync follows it). */
function pathPresent(absolutePath: string): boolean {
  try {
    fs.lstatSync(absolutePath)

    return true
  } catch {
    return false
  }
}

test('clean removes every owned artifact, AGENTS.md, lock, and schema', () => {
  const { configPath, root } = generatedWorkspace()
  const ownedBefore = ownedAbsolutePaths(configPath, root)

  expect(ownedBefore.length).toBeGreaterThan(0)
  const configBytesBefore = fs.readFileSync(configPath, 'utf8')

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return

  // Every owned artifact is gone from disk.
  for (const ownedPath of ownedBefore) {
    expect(pathPresent(ownedPath)).toBe(false)
  }

  // AGENTS.md matched the generated content, so it was removed.
  expect(result.agents.state).toBe('removed')
  expect(fs.existsSync(path.join(root, 'AGENTS.md'))).toBe(false)
  // Nothing preserved, so the manifest itself is deleted.
  expect(result.meta.state).toBe('deleted')
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(false)
  expect(fs.existsSync(path.join(root, 'agentplan.schema.json'))).toBe(false)
  // The user's source config is never touched.
  expect(fs.readFileSync(configPath, 'utf8')).toBe(configBytesBefore)
})

test('clean preserves a drifted artifact and retains the lock', () => {
  const { configPath, root } = generatedWorkspace()
  // Drift one owned FILE artifact: CLAUDE.md is an instruction copy the lock
  // owns by content hash, so editing it breaks the proof.
  const driftedPath = path.join(root, 'CLAUDE.md')

  expect(fs.existsSync(driftedPath)).toBe(true)
  fs.appendFileSync(driftedPath, '\nUser edit that breaks the hash.\n')
  const driftedBytes = fs.readFileSync(driftedPath, 'utf8')

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return

  // The drifted artifact is preserved, with its user edit intact.
  const claudeReport = result.artifacts.find(
    (report) => report.path === 'CLAUDE.md',
  )

  expect(claudeReport?.state).toBe('preserved')
  expect(fs.readFileSync(driftedPath, 'utf8')).toBe(driftedBytes)

  // A different owned artifact (untouched) was still removed: the custom-agent
  // file is a genuine whole-file artifact, unlike the MCP surfaces below.
  expect(fs.existsSync(path.join(root, '.claude', 'agents', 'scout.md'))).toBe(
    false,
  )

  // Every MCP surface owns only its entries (design-04): both claudeCode's
  // `.mcp.json` and cursor's `.cursor/mcp.json` survive clean, with the managed
  // `demo-server` entry spliced out rather than the file deleted.
  expect(fs.existsSync(path.join(root, '.mcp.json'))).toBe(true)
  expect(
    JSON.parse(fs.readFileSync(path.join(root, '.mcp.json'), 'utf8')),
  ).toEqual({})
  expect(fs.existsSync(path.join(root, '.cursor', 'mcp.json'))).toBe(true)
  expect(
    JSON.parse(fs.readFileSync(path.join(root, '.cursor', 'mcp.json'), 'utf8')),
  ).toEqual({})

  // The lock is retained so a future run still owns the survivor; schema too.
  expect(result.meta.state).toBe('retained')
  if (result.meta.state === 'retained') {
    expect(result.meta.preservedCount).toBeGreaterThanOrEqual(1)
  }

  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(true)
  expect(fs.existsSync(path.join(root, 'agentplan.schema.json'))).toBe(true)
})

test('clean preserves a hand-edited AGENTS.md and retains the lock', () => {
  const { configPath, root } = generatedWorkspace()
  const agentsPath = path.join(root, 'AGENTS.md')

  expect(fs.existsSync(agentsPath)).toBe(true)
  fs.appendFileSync(agentsPath, '\nHand-edited tail.\n')

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return

  // AGENTS.md no longer matches the deterministic re-assembly, so it is kept.
  expect(result.agents.state).toBe('preserved')
  if (result.agents.state === 'preserved') {
    expect(result.agents.reason).toBe('drifted')
  }

  expect(fs.existsSync(agentsPath)).toBe(true)

  // The lock is retained because AGENTS.md was preserved.
  expect(result.meta.state).toBe('retained')
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(true)
})

test('clean --dry-run writes nothing but reports the would-remove plan', () => {
  const { configPath, root } = generatedWorkspace()
  const ownedBefore = ownedAbsolutePaths(configPath, root)

  const result = cleanWorkspace({ configPath, dryRun: true })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  expect(result.dryRun).toBe(true)

  // Nothing was written: every owned artifact, AGENTS.md, lock, and schema are
  // all still present.
  for (const ownedPath of ownedBefore) {
    expect(pathPresent(ownedPath)).toBe(true)
  }

  expect(fs.existsSync(path.join(root, 'AGENTS.md'))).toBe(true)
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(true)
  expect(fs.existsSync(path.join(root, 'agentplan.schema.json'))).toBe(true)

  // But the plan reports the would-be removals: every owned artifact is marked
  // 'removed', AGENTS.md would be removed (it matches), and the manifest would
  // be deleted because nothing is preserved.
  const removable = result.artifacts.filter(
    (report) => report.state === 'removed',
  )

  expect(removable.length).toBe(ownedBefore.length)
  expect(result.agents.state).toBe('removed')
  expect(result.meta.state).toBe('deleted')
})

test('clean --dry-run reports a drifted artifact as preserved without touching it', () => {
  // The dry-run path must run the SAME ownership proof as a real clean. Drift an
  // artifact and confirm the plan says preserved + lock retained, while nothing
  // on disk changes.
  const { configPath, root } = generatedWorkspace()
  const driftedPath = path.join(root, 'CLAUDE.md')

  fs.appendFileSync(driftedPath, '\nUser edit.\n')

  const result = cleanWorkspace({ configPath, dryRun: true })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  const claudeReport = result.artifacts.find(
    (report) => report.path === 'CLAUDE.md',
  )

  expect(claudeReport?.state).toBe('preserved')
  expect(result.meta.state).toBe('retained')
  // Still on disk, lock still present: a dry run changed nothing.
  expect(fs.existsSync(driftedPath)).toBe(true)
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(true)
})

test('clean reports nothing-to-clean when no lock exists', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-clean-empty-'))

  tempDirs.push(root)
  const configPath = path.join(root, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({ sources: { instructions: [] } }),
  )

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('nothing-to-clean')
})

test('clean fails closed on a corrupt lock: removes nothing, never orphans', () => {
  // The critical safety case. A lock that exists but cannot be parsed as a
  // manifest must yield zero removals and zero deletions, so the real generated
  // files are never orphaned. Without Fix 1 the corrupt lock reads as an empty
  // manifest, preservedCount is 0, and clean deletes the lock + schema while
  // every artifact stays on disk: orphaned forever.
  const { configPath, root } = generatedWorkspace()
  const ownedBefore = ownedAbsolutePaths(configPath, root)

  expect(ownedBefore.length).toBeGreaterThan(0)

  // Corrupt the lock with invalid JSON.
  const lockPath = path.join(root, 'agentplan.lock.json')

  fs.writeFileSync(lockPath, '{ this is not valid json ]')

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('lock-unreadable')
  // The lock and schema are retained so the manifest can still own the files.
  expect(fs.existsSync(lockPath)).toBe(true)
  expect(fs.existsSync(path.join(root, 'agentplan.schema.json'))).toBe(true)
  // Every generated artifact is still on disk: nothing was orphaned.
  for (const ownedPath of ownedBefore) {
    expect(pathPresent(ownedPath)).toBe(true)
  }

  // AGENTS.md is untouched too.
  expect(fs.existsSync(path.join(root, 'AGENTS.md'))).toBe(true)
})

test('clean fails closed when the lock has no artifacts array', () => {
  // A lock that parses to an object but lacks an `artifacts` array is just as
  // unreadable as a manifest: clean must remove and delete nothing.
  const { configPath, root } = generatedWorkspace()
  const ownedBefore = ownedAbsolutePaths(configPath, root)
  const lockPath = path.join(root, 'agentplan.lock.json')

  fs.writeFileSync(lockPath, JSON.stringify({ version: 1, skills: [] }))

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('lock-unreadable')
  expect(fs.existsSync(lockPath)).toBe(true)
  for (const ownedPath of ownedBefore) {
    expect(pathPresent(ownedPath)).toBe(true)
  }
})

test('clean retains the lock when some lock entries cannot be accounted for', () => {
  // Partial degradation: a lock whose `artifacts` is an array but where some
  // entries are malformed (proof-less) so parseOwnedArtifacts drops them. Those
  // dropped entries may still be on disk, so clean must retain the lock rather
  // than delete it and risk orphaning them.
  const { configPath, root } = generatedWorkspace()
  const lockPath = path.join(root, 'agentplan.lock.json')
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))

  // Append a proof-less file entry: a real-looking path with no contentHash, so
  // parseOwnedArtifacts drops it as carrying no authority.
  lock.artifacts.push({ id: 'mcp:ghost', path: 'ghost.json', kind: 'file' })
  fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`)

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  // The lock is retained because one entry could not be accounted for.
  expect(result.meta.state).toBe('retained')
  if (result.meta.state === 'retained') {
    expect(result.meta.unaccountedCount).toBeGreaterThanOrEqual(1)
  }

  expect(fs.existsSync(lockPath)).toBe(true)
  expect(fs.existsSync(path.join(root, 'agentplan.schema.json'))).toBe(true)
})

test('clean preserves a managed file replaced by a symlink, even at matching bytes', () => {
  // A user who swaps a managed file for a symlink (even one whose target bytes
  // hash to the recorded proof) keeps their symlink: the removal proof must not
  // follow the link and unlink it. CLAUDE.md is an instruction copy owned by
  // content hash.
  const { configPath, root } = generatedWorkspace()
  const claudePath = path.join(root, 'CLAUDE.md')

  expect(fs.existsSync(claudePath)).toBe(true)
  const managedBytes = fs.readFileSync(claudePath, 'utf8')

  // Replace the file with a symlink whose target holds the identical bytes, so
  // a proof that followed the link would (wrongly) match the recorded hash.
  const sidecar = path.join(root, 'claude-target.md')

  fs.writeFileSync(sidecar, managedBytes)
  fs.rmSync(claudePath)
  fs.symlinkSync('claude-target.md', claudePath)

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return

  // The CLAUDE.md row is preserved, not removed.
  const claudeReport = result.artifacts.find(
    (report) => report.path === 'CLAUDE.md',
  )

  expect(claudeReport?.state).toBe('preserved')
  // The symlink is still a symlink on disk: not unlinked, not clobbered.
  expect(fs.lstatSync(claudePath).isSymbolicLink()).toBe(true)
  expect(fs.readlinkSync(claudePath)).toBe('claude-target.md')
  // The lock is retained because a path was preserved.
  expect(result.meta.state).toBe('retained')
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(true)
})

test('clean honors the shared-parent prune model: skills prune, shared dirs do not', () => {
  // Two file artifacts: a custom-agent file under the shared .github/agents dir
  // (prune:false, because agentplan did not create .github) and a skill
  // SKILL.md under the agentplan-owned .agents/skills subtree (prune:true
  // within .agents/skills). After clean, both files are gone, the skill's
  // now-empty package dir is pruned, but the shared .github dir is left
  // standing.
  //
  // This used to fixture a whole-file `mcp:copilot` record at `.vscode/mcp.json`
  // to exercise the same "shared, non-agentplan dir" prune:false behavior, but
  // every MCP surface (including copilot) is owned-entries now (design-04):
  // `.vscode/mcp.json` is a path clean will NEVER whole-file-remove regardless
  // of what a lock record's id says (see isOwnedEntrySurfaceFilePath in
  // clean.ts), so it can no longer stand in as a plain whole-file, shared-dir
  // fixture. `custom-agent:` is still a genuine whole-file id under a shared
  // (non-agentplan-owned) directory, so it exercises the identical prune:false
  // path without depending on stale MCP ownership.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-clean-prune-'))

  tempDirs.push(root)

  const agentContent = '---\nname: scout\ndescription: recon\n---\nBody.\n'
  const skillContent = '---\nname: pkg\ndescription: x\n---\nBody.\n'

  fs.mkdirSync(path.join(root, '.github/agents'), { recursive: true })
  fs.writeFileSync(
    path.join(root, '.github/agents/scout.agent.md'),
    agentContent,
  )
  fs.mkdirSync(path.join(root, '.agents/skills/pkg'), { recursive: true })
  fs.writeFileSync(path.join(root, '.agents/skills/pkg/SKILL.md'), skillContent)

  const configPath = path.join(root, 'agentplan.jsonc')

  fs.writeFileSync(
    configPath,
    JSON.stringify({ sources: { instructions: [] } }),
  )

  // A hand-built lock owning exactly those two file artifacts.
  const lock = {
    version: 1,
    artifacts: [
      {
        id: 'custom-agent:copilot:scout',
        path: '.github/agents/scout.agent.md',
        kind: 'file',
        contentHash: hashText(agentContent),
      },
      {
        id: 'skill:pkg',
        path: '.agents/skills/pkg/SKILL.md',
        kind: 'file',
        contentHash: hashText(skillContent),
      },
    ],
  }

  fs.writeFileSync(
    path.join(root, 'agentplan.lock.json'),
    `${JSON.stringify(lock, null, 2)}\n`,
  )
  fs.writeFileSync(path.join(root, 'agentplan.schema.json'), '{}\n')

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return

  // Both managed files were removed.
  expect(fs.existsSync(path.join(root, '.github/agents/scout.agent.md'))).toBe(
    false,
  )
  expect(fs.existsSync(path.join(root, '.agents/skills/pkg/SKILL.md'))).toBe(
    false,
  )
  // The skill's package dir is pruned (it became empty and lives in the owned
  // subtree); .agents/skills itself is the prune floor and stays.
  expect(fs.existsSync(path.join(root, '.agents/skills/pkg'))).toBe(false)
  expect(fs.existsSync(path.join(root, '.agents/skills'))).toBe(true)
  // The shared .github/agents dir is NOT pruned even though it is now empty.
  expect(fs.existsSync(path.join(root, '.github/agents'))).toBe(true)
  // Nothing preserved, all accounted: the manifest is deleted.
  expect(result.meta.state).toBe('deleted')
  expect(fs.existsSync(path.join(root, 'agentplan.lock.json'))).toBe(false)
})

test('clean strips the managed .gitignore block and preserves user lines', () => {
  const { configPath, root } = generatedWorkspace()
  const gitignorePath = path.join(root, '.gitignore')

  // generate wrote the managed block. Prepend a user line so we can prove it
  // survives the strip.
  const generated = fs.readFileSync(gitignorePath, 'utf8')

  expect(generated).toContain('# BEGIN agentplan')
  fs.writeFileSync(gitignorePath, `node_modules/\n\n${generated}`)

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  expect(result.gitignore.state).toBe('stripped')

  const after = fs.readFileSync(gitignorePath, 'utf8')

  expect(after).not.toContain('# BEGIN agentplan')
  expect(after).toContain('node_modules/')
})

test('clean --dry-run reports a would-strip .gitignore but writes nothing', () => {
  const { configPath, root } = generatedWorkspace()
  const gitignorePath = path.join(root, '.gitignore')
  const before = fs.readFileSync(gitignorePath, 'utf8')

  expect(before).toContain('# BEGIN agentplan')

  const result = cleanWorkspace({ configPath, dryRun: true })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  // The plan reports the would-strip, but the block is still on disk untouched.
  expect(result.gitignore.state).toBe('stripped')
  expect(fs.readFileSync(gitignorePath, 'utf8')).toBe(before)
})

test('clean reports a malformed .gitignore as malformed and leaves it untouched', () => {
  // A merge left two BEGIN markers in the .gitignore. clean's detection shares
  // the well-formed scanner generate uses, so it must NOT falsely claim it
  // stripped the block (the substring check it replaced would have). Instead it
  // reports 'malformed' and leaves every byte in place.
  const { configPath, root } = generatedWorkspace()
  const gitignorePath = path.join(root, '.gitignore')
  const generated = fs.readFileSync(gitignorePath, 'utf8')

  expect(generated).toContain('# BEGIN agentplan')
  // Inject a stray duplicate BEGIN above the real block with a user line caught
  // between them: a buggy strip would delete it.
  const corrupted = `# BEGIN agentplan (managed - do not edit)\nkeep-this-user-line\n${
    generated
  }`

  fs.writeFileSync(gitignorePath, corrupted)

  const result = cleanWorkspace({ configPath })

  expect(result.status).toBe('cleaned')
  if (result.status !== 'cleaned') return
  expect(result.gitignore.state).toBe('malformed')
  // The file is byte-for-byte unchanged; the user line survives.
  expect(fs.readFileSync(gitignorePath, 'utf8')).toBe(corrupted)
  expect(fs.readFileSync(gitignorePath, 'utf8')).toContain(
    'keep-this-user-line',
  )
})
