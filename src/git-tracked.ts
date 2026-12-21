import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

/**
 * The `git ls-files` probe, injectable at the OS edge so tests drive the real
 * decision logic without a git repo. Returns whether the given root-relative
 * path is tracked by git in the repo rooted at `rootDir`.
 */
type GitTrackedProbe = (rootDir: string, rootRelativePath: string) => boolean

/** Whether `dir` or one of its parent folders holds a `.git` entry. */
function isInsideGitRepo(dir: string): boolean {
  let currentDir = path.resolve(dir)

  while (true) {
    if (fs.existsSync(path.join(currentDir, '.git'))) return true

    const parent = path.dirname(currentDir)

    if (parent === currentDir) return false

    currentDir = parent
  }
}

/**
 * Whether a path is tracked by git, via `git ls-files --error-unmatch`.
 *
 * Exit 0 means tracked and exit 1 means untracked. Any other result means git
 * could not answer: it is not installed, it refused the repository (for
 * example `safe.directory`), or the repository is broken. Then the answer
 * depends on where the path is: outside any repository nothing can be
 * committed, so it counts as untracked; inside one it counts as tracked. The
 * secrets check relies on this: it warns about secret literals only in
 * tracked files, so an unanswerable probe inside a repository must keep the
 * warning rather than drop it.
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

  if (result.status === 0) return true
  if (result.status === 1) return false

  return isInsideGitRepo(rootDir)
}

export { gitTracksPath }
export type { GitTrackedProbe }
