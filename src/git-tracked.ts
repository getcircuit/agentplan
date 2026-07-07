import { spawnSync } from 'node:child_process'
import path from 'node:path'

/**
 * The `git ls-files` probe, injectable at the OS edge so tests drive the real
 * decision logic without a git repo. Returns whether the given root-relative
 * path is tracked by git in the repo rooted at `rootDir`.
 */
type GitTrackedProbe = (rootDir: string, rootRelativePath: string) => boolean

/**
 * Whether a path is tracked by git, via `git ls-files --error-unmatch`. Exit 0
 * means tracked; any non-zero (untracked, ignored, not a repo, git absent) means
 * not tracked, which fails the secrets gate CLOSED in the safe direction: a file
 * git does not track cannot leak a secret into history, so the gate does not fire.
 *
 * The path is passed after `--` so a name starting with `-` is never read as a
 * flag, and resolved relative to `rootDir` (git is run with cwd `rootDir`).
 */
const gitTracksPath: GitTrackedProbe = (rootDir, rootRelativePath) => {
  const result = spawnSync(
    'git',
    ['ls-files', '--error-unmatch', '--', path.normalize(rootRelativePath)],
    { cwd: rootDir, stdio: 'ignore' },
  )
  return result.status === 0
}

export { gitTracksPath }
export type { GitTrackedProbe }
