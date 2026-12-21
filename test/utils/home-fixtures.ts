import childProcess from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { onTestFinished } from 'vitest'

const agentplanCliPath = fileURLToPath(new URL('../../cli.ts', import.meta.url))

/**
 * Creates an empty home folder for one test and removes it when the test
 * finishes. The folder sits one level down, at `<temp>/home`, so a test can
 * add a sibling folder outside home.
 */
export function makeHome(): string {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-layout-')),
  )

  onTestFinished(() => {
    fs.rmSync(root, { force: true, recursive: true })
  })
  fs.mkdirSync(path.join(root, 'home'))

  return path.join(root, 'home')
}

/** Runs the CLI with no --config, from `cwd`, with HOME pointed at `home`. */
export function runDiscovering(args: string[], cwd: string, home: string) {
  return childProcess.spawnSync('node', [agentplanCliPath, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, HOME: home, NO_COLOR: '1' },
  })
}

/** Writes `config` as the home folder's agentplan.jsonc. */
export function writeHomeConfig(home: string, config: unknown): void {
  fs.writeFileSync(path.join(home, 'agentplan.jsonc'), JSON.stringify(config))
}
