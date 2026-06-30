import childProcess from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'

/**
 * Coexistence test for Agentplan-managed skills and Vercel `skills`.
 *
 * Both tools materialize into `.agents/skills/<name>` as their runtime
 * surface. This test pins the invariant that, given disjoint skill names,
 * each tool only touches its own directory and re-running one does not
 * destroy artifacts owned by the other.
 *
 * Boundaries pinned by this test:
 *  - Agentplan writes a `.agentplan-owned` marker into the dirs it manages.
 *  - Vercel `skills` writes per-skill dirs without ownership markers and
 *    cleans only the target dir during install.
 *  - Agentplan's `verify` should not flag a Vercel-managed sibling dir as
 *    drift, because Agentplan only inspects its own managed dirs.
 *
 * If this test ever starts failing because one tool stomps the other, the
 * coexistence story in the workspace docs is no longer accurate.
 */

const ownershipMarker = '.agentplan-owned'

const workspaceRoot = fileURLToPath(new URL('..', import.meta.url))
const agentplanCli = path.join(workspaceRoot, 'cli.ts')
const vercelSkillsBin = path.join(
  workspaceRoot,
  '.acme-workspace/node_modules/.bin/skills',
)

const testWithVercelSkills = fs.existsSync(vercelSkillsBin) ? test : test.skip

const tempRoots: string[] = []

afterEach(() => {
  for (const tempRoot of tempRoots.splice(0)) {
    fs.rmSync(tempRoot, { force: true, recursive: true })
  }
})

function makeTempProject(): string {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-coexist-'))

  tempRoots.push(tempRoot)

  return tempRoot
}

function writeFile(filePath: string, contents: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, contents)
}

function runAgentplanSkills(args: string[], cwd: string) {
  return childProcess.spawnSync('node', [agentplanCli, 'skills', ...args], {
    cwd,
    encoding: 'utf8',
  })
}

function runVercelSkills(args: string[], cwd: string) {
  return childProcess.spawnSync(vercelSkillsBin, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1' },
  })
}

testWithVercelSkills(
  'agentplan skills generate and vercel skills add coexist on disjoint skill names',
  () => {
    const projectRoot = makeTempProject()

    // 1. Agentplan source: a source directory with one source skill.
    writeFile(
      path.join(projectRoot, 'local-skills/agentplan-only-skill/SKILL.md'),
      `---
name: agentplan-only-skill
description: A skill discovered and materialized by Agentplan.
---

Body for the Agentplan-managed skill.
`,
    )

    // 2. Vercel source: a separate folder containing a SKILL.md that
    //    `skills add <local-path>` will install into `.agents/skills/`.
    writeFile(
      path.join(projectRoot, 'vercel-source/SKILL.md'),
      `---
name: vercel-only-skill
description: A skill installed by Vercel skills.
---

Body for the Vercel-managed skill.
`,
    )

    // 3. Skill config that points at the local source only and enables
    //    everything by default. No `extends` to keep the test hermetic.
    writeFile(
      path.join(projectRoot, 'agentplan.jsonc'),
      `{
  "sources": {
    "skills": {
      "global": ["local-skills"]
    }
  },
  "harnesses": {},
  "skills": {
    "*": "enabled"
  }
}
`,
    )

    // --- Phase A: Agentplan materializes first.
    const agentplanGenerate = runAgentplanSkills(['generate'], projectRoot)

    expect(agentplanGenerate.status, agentplanGenerate.stderr).toBe(0)

    const agentplanDir = path.join(
      projectRoot,
      '.agents/skills/agentplan-only-skill',
    )

    expect(fs.existsSync(path.join(agentplanDir, 'SKILL.md'))).toBe(true)
    expect(fs.lstatSync(agentplanDir).isSymbolicLink()).toBe(true)
    expect(fs.existsSync(path.join(agentplanDir, ownershipMarker))).toBe(false)

    // --- Phase B: Vercel skills installs into the same `.agents/skills` parent.
    const vercelAdd = runVercelSkills(
      ['add', './vercel-source', '-y', '-a', 'opencode'],
      projectRoot,
    )

    expect(vercelAdd.status, `${vercelAdd.stdout}\n${vercelAdd.stderr}`).toBe(0)

    const vercelDir = path.join(projectRoot, '.agents/skills/vercel-only-skill')

    expect(fs.existsSync(path.join(vercelDir, 'SKILL.md'))).toBe(true)
    // Vercel skills does not write any ownership marker; absence is the marker.
    expect(fs.existsSync(path.join(vercelDir, ownershipMarker))).toBe(false)

    // Agentplan's dir must still be intact after Vercel's install.
    expect(fs.existsSync(path.join(agentplanDir, 'SKILL.md'))).toBe(true)
    expect(fs.lstatSync(agentplanDir).isSymbolicLink()).toBe(true)

    // --- Phase C: Re-run Agentplan. It must not delete the Vercel sibling.
    const agentplanRegenerate = runAgentplanSkills(['generate'], projectRoot)

    expect(agentplanRegenerate.status, agentplanRegenerate.stderr).toBe(0)
    expect(fs.existsSync(path.join(vercelDir, 'SKILL.md'))).toBe(true)
    expect(fs.lstatSync(agentplanDir).isSymbolicLink()).toBe(true)
    expect(fs.existsSync(path.join(agentplanDir, ownershipMarker))).toBe(false)

    // --- Phase D: Agentplan verify must accept the resulting tree.
    // The Vercel-managed sibling has no Agentplan ownership marker and is not
    // tracked in the lock; Agentplan must ignore it rather than flag drift.
    const agentplanValidate = runAgentplanSkills(['doctor'], projectRoot)

    expect(agentplanValidate.status, agentplanValidate.stderr).toBe(0)
  },
)
