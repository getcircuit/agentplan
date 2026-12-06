import childProcess from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'

const cliPath = fileURLToPath(new URL('../cli.ts', import.meta.url))
const tempRoots: string[] = []

afterEach(() => {
  for (const tempRoot of tempRoots.splice(0)) {
    fs.rmSync(tempRoot, { force: true, recursive: true })
  }
})

function makeTempWorkspace(): string {
  const workspaceRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-skill-modes-'),
  )

  tempRoots.push(workspaceRoot)

  return workspaceRoot
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
}

function runGenerate(workspaceRoot: string) {
  return childProcess.spawnSync(process.execPath, [cliPath, 'generate'], {
    cwd: workspaceRoot,
    encoding: 'utf8',
    env: { ...process.env, HOME: workspaceRoot },
  })
}

test('copied skill packages preserve nested file modes and repair executable-bit drift', () => {
  const workspaceRoot = makeTempWorkspace()
  const sourcePackage = path.join(workspaceRoot, 'skills', 'attachments')
  const sourceScript = path.join(sourcePackage, 'scripts', 'upload.sh')
  const sourceText = path.join(sourcePackage, 'scripts', 'README.md')

  writeFile(
    path.join(workspaceRoot, 'agentplan.jsonc'),
    `${JSON.stringify(
      {
        sources: {
          instructions: [],
          skills: { global: ['skills'], scoped: [] },
        },
        skills: { '*': 'enabled' },
        harnesses: {},
      },
      null,
      2,
    )}\n`,
  )
  writeFile(
    path.join(sourcePackage, 'SKILL.md'),
    '---\nname: attachments\ndescription: Upload attachments.\n---\n\nUpload files.\n',
  )
  writeFile(sourceScript, '#!/bin/sh\necho uploaded\n')
  writeFile(sourceText, 'Not executable.\n')
  fs.chmodSync(sourceScript, 0o755)
  fs.chmodSync(sourceText, 0o644)

  const firstGenerate = runGenerate(workspaceRoot)

  expect(firstGenerate.status, firstGenerate.stderr).toBe(0)

  const runtimePackage = path.join(
    workspaceRoot,
    '.agents',
    'skills',
    'attachments',
  )

  const runtimeScript = path.join(runtimePackage, 'scripts', 'upload.sh')
  const runtimeText = path.join(runtimePackage, 'scripts', 'README.md')

  expect(
    fs.existsSync(runtimeScript),
    `${firstGenerate.stdout}\n${firstGenerate.stderr}`,
  ).toBe(true)
  expect(fs.statSync(runtimeScript).mode & 0o777).toBe(0o755)
  expect(fs.statSync(runtimeText).mode & 0o777).toBe(0o644)

  fs.chmodSync(runtimeScript, 0o644)

  const secondGenerate = runGenerate(workspaceRoot)

  expect(secondGenerate.status, secondGenerate.stderr).toBe(0)
  expect(fs.statSync(runtimeScript).mode & 0o777).toBe(0o755)
  expect(fs.statSync(runtimeText).mode & 0o777).toBe(0o644)
})
