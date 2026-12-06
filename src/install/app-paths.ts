import os from 'node:os'
import path from 'node:path'

import { UserFacingError } from '../user-facing-error.ts'

/**
 * Refuse to resolve install paths on native Windows. The data-root and
 * install-root resolvers below only branch on `darwin` vs everything-else, so on
 * win32 they would silently emit POSIX-shaped paths under a Windows home and the
 * launcher/symlink wiring would land in the wrong place. Guard the earliest
 * resolver both install entry points and self-update reach through, so the
 * failure is one clear message instead of a corrupted install. WSL2 reports as
 * linux, so it passes through unaffected.
 */
function assertSupportedPlatform(): void {
  if (process.platform === 'win32') {
    throw new UserFacingError(
      'Windows is not supported; use WSL2 to install and run agentplan.',
    )
  }
}

/**
 * Resolve the OS-appropriate user data root.
 *
 * Honors `AGENTPLAN_DATA_HOME` then `XDG_DATA_HOME` before falling back to the
 * platform default: macOS `~/Library/Application Support`, Linux
 * `~/.local/share`. Throws a {@link UserFacingError} on native Windows.
 */
function resolveUserDataRoot(): string {
  assertSupportedPlatform()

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
 *
 * Throws a {@link UserFacingError} on native Windows before honoring any
 * override, so the env escape hatch cannot smuggle an install onto win32.
 */
function resolveAgentplanInstallRoot(): string {
  assertSupportedPlatform()

  if (process.env.AGENTPLAN_INSTALL_ROOT) {
    return process.env.AGENTPLAN_INSTALL_ROOT
  }

  return path.join(resolveAgentplanDataRoot(), 'install')
}

export { resolveAgentplanDataRoot, resolveAgentplanInstallRoot }
