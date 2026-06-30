import os from 'node:os'
import path from 'node:path'

/**
 * Resolve the OS-appropriate user data root.
 *
 * Honors `AGENTPLAN_DATA_HOME` then `XDG_DATA_HOME` before falling back to the
 * platform default: macOS `~/Library/Application Support`, Linux
 * `~/.local/share`.
 */
function resolveUserDataRoot(): string {
  if (process.env.AGENTPLAN_DATA_HOME) return process.env.AGENTPLAN_DATA_HOME
  if (process.env.XDG_DATA_HOME) return process.env.XDG_DATA_HOME

  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support')
  }

  return path.join(os.homedir(), '.local', 'share')
}

/** Resolve agentplan's data root: `<userDataRoot>/agentplan`. */
function resolveAgentplanDataRoot(): string {
  return path.join(resolveUserDataRoot(), 'agentplan')
}

/**
 * Resolve the install root that owns the installed CLI package (`pkg`) and
 * `install.json`.
 *
 * Precedence: `AGENTPLAN_INSTALL_ROOT` when set, otherwise
 * `<agentplanDataRoot>/install`:
 * - macOS: `~/Library/Application Support/agentplan/install`
 * - Linux: `~/.local/share/agentplan/install`
 */
function resolveAgentplanInstallRoot(): string {
  if (process.env.AGENTPLAN_INSTALL_ROOT) {
    return process.env.AGENTPLAN_INSTALL_ROOT
  }

  return path.join(resolveAgentplanDataRoot(), 'install')
}

export { resolveAgentplanDataRoot, resolveAgentplanInstallRoot }
