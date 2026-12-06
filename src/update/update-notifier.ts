import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { compareSemver, isSemverString } from '../install/semver.ts'
import { resolveAgentplanDataRoot } from '../install/app-paths.ts'
import { readAgentplanRelease } from './release.ts'
import type { AgentplanRelease } from './release.ts'

/**
 * How long a background update check stays fresh. One check per day at most, so
 * a heavy CLI user never triggers more than a single detached probe a day.
 */
const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000

/** Name of the hidden internal command the detached probe runs. */
const UPDATE_CHECK_COMMAND = '__update-check'

/** Persisted background-check state under the agentplan data root. */
type UpdateCheckCache = {
  /** Epoch millis of the last completed background check. */
  lastCheckAt: number
  /** Latest release version last seen, or null when unknown. */
  latestVersion: string | null
}

/** A never-checked cache: forces the next `maybeStartBackgroundCheck` to probe. */
const NEVER_CHECKED: UpdateCheckCache = { lastCheckAt: 0, latestVersion: null }

/**
 * Resolve the cache file path lazily. {@link resolveAgentplanDataRoot} throws on
 * native Windows, so callers must guard this behind a try/catch and treat a
 * throw as "notifier unsupported here" rather than a real failure.
 */
function cacheFilePath(): string {
  return path.join(resolveAgentplanDataRoot(), 'update-check.json')
}

/**
 * Whether the update notifier may run at all. Off when any of the standard
 * opt-out envs are set (`AGENTPLAN_NO_UPDATE_NOTIFIER`, the community
 * `NO_UPDATE_NOTIFIER`) or when running under `CI`. The print site adds a
 * non-TTY guard on top of this; keeping the whole feature off in CI keeps the
 * detached probe from ever spawning in automation.
 */
function notifierEnabled(): boolean {
  if (process.env.AGENTPLAN_NO_UPDATE_NOTIFIER) return false
  if (process.env.NO_UPDATE_NOTIFIER) return false
  if (process.env.CI) return false

  return true
}

/**
 * Read the cache defensively. A missing or corrupt file reads as never-checked
 * so the caller always gets a well-formed value and never throws on parse.
 */
function readCache(): UpdateCheckCache {
  try {
    const raw = fs.readFileSync(cacheFilePath(), 'utf8')
    const parsed = JSON.parse(raw) as {
      lastCheckAt?: unknown
      latestVersion?: unknown
    }

    const lastCheckAt =
      typeof parsed.lastCheckAt === 'number' &&
      Number.isFinite(parsed.lastCheckAt)
        ? parsed.lastCheckAt
        : 0

    const latestVersion =
      typeof parsed.latestVersion === 'string' ? parsed.latestVersion : null

    return { lastCheckAt, latestVersion }
  } catch {
    return NEVER_CHECKED
  }
}

/** Write the cache, creating the data root if needed. Swallows write errors. */
function writeCache(cache: UpdateCheckCache): void {
  try {
    const file = cacheFilePath()

    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(cache))
  } catch {
    // A read-only or unwritable data home must not surface into a real command.
  }
}

/** The detached-spawn seam, injectable so tests assert without launching a process. */
type SpawnCheck = (entry: string) => void

/**
 * Spawn a detached, `unref`'d child running the hidden `__update-check` command,
 * then let the current process exit immediately. `stdio: 'ignore'` keeps the
 * probe's output off both streams; `detached` + `unref` detach its lifetime from
 * the parent so nothing is ever awaited or blocked on.
 */
function defaultSpawnCheck(entry: string, spawnFn: typeof spawn = spawn): void {
  spawnFn(process.execPath, [entry, UPDATE_CHECK_COMMAND], {
    detached: true,
    stdio: 'ignore',
  }).unref()
}

/**
 * Kick off a throttled, non-blocking background update check.
 *
 * A no-op when the notifier is disabled or when the last check is still within
 * {@link UPDATE_CHECK_INTERVAL_MS}. Otherwise it fires a detached child (see
 * {@link defaultSpawnCheck}) that refreshes the cache for a later run. The entry
 * script is resolved from `process.argv[1]` (the running CLI: `dist/cli.mjs`
 * when installed, `cli.ts` in dev). Everything is wrapped so the notifier can
 * never throw into a real command.
 *
 * @param spawnCheck - Detached-spawn seam; defaults to the real spawn.
 */
function maybeStartBackgroundCheck(
  spawnCheck: SpawnCheck = defaultSpawnCheck,
): void {
  try {
    if (!notifierEnabled()) return

    const cache = readCache()

    if (Date.now() - cache.lastCheckAt < UPDATE_CHECK_INTERVAL_MS) return

    const entry = process.argv[1]

    if (!entry) return

    spawnCheck(entry)
  } catch {
    // The notifier must never break a real command, so absorb any failure here.
  }
}

/** The release-reader seam, injectable so tests avoid touching the network. */
type ReadRelease = () => Promise<AgentplanRelease>

/**
 * Body the hidden `__update-check` command runs: fetch the latest release and
 * write the cache. Every error (offline, rate-limited, unwritable data home) is
 * swallowed silently so the probe never produces output or a nonzero exit.
 *
 * @param readRelease - Release-reader seam; defaults to the GitHub REST API lookup.
 */
async function runUpdateCheck(
  readRelease: ReadRelease = () => readAgentplanRelease(),
): Promise<void> {
  try {
    const release = await readRelease()

    writeCache({ lastCheckAt: Date.now(), latestVersion: release.version })
  } catch {
    // Offline, rate-limited, or an unwritable cache must never surface.
  }
}

/**
 * Refresh the notifier cache with a version `agentplan update` just installed,
 * so the next run's notice reflects the real install instead of a possibly
 * older background probe. Reuses {@link writeCache}, which swallows write errors,
 * so a failed refresh can never fail the update that called it.
 *
 * @param version - The version that was just installed.
 */
function recordInstalledVersion(version: string): void {
  writeCache({ lastCheckAt: Date.now(), latestVersion: version })
}

/** Styler shape borrowed from the TUI so the notice can color itself when supported. */
type Styler = (
  text: string,
  ...styles: Array<'bold' | 'cyan' | 'dim'>
) => string

const identityStyler: Styler = (text) => text

/**
 * Build the "update available" notice for stderr, or null when the cached
 * latest version is not a valid semver strictly greater than `currentVersion`.
 *
 * The notice is two compact lines and degrades cleanly without color. Pass a
 * styler (e.g. `ctx.tui.style`) to highlight it on a color-capable stream.
 *
 * @param currentVersion - The running CLI version.
 * @param style - Optional styler; defaults to an identity passthrough.
 */
function getUpdateNotice(
  currentVersion: string,
  style: Styler = identityStyler,
): string | null {
  const { latestVersion } = readCache()

  if (!latestVersion || !isSemverString(latestVersion)) return null
  if ((compareSemver(latestVersion, currentVersion) ?? 0) <= 0) return null

  // "(or newer)" because the cached version is the latest a background probe
  // last saw; `agentplan update` fetches live and may install something newer.
  // The notice must not promise the named version is THE latest.
  const heading = style(
    `Update available: ${currentVersion} → ${latestVersion} (or newer)`,
    'bold',
    'cyan',
  )

  // The heading already says an update is available and the command is named
  // `update`, so a trailing "to upgrade"/"to update" only stutters. Just the
  // command.
  const action = `Run ${style('agentplan update', 'bold')}.`

  return `${heading}\n${action}`
}

export {
  defaultSpawnCheck,
  getUpdateNotice,
  maybeStartBackgroundCheck,
  notifierEnabled,
  recordInstalledVersion,
  runUpdateCheck,
  type UpdateCheckCache,
  UPDATE_CHECK_INTERVAL_MS,
}
