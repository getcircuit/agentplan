// Codex-specific correctness checks for the owned-entry MCP surface. Two
// independent gates, each grounded in a verified Codex
// runtime fact:
//
//   1. Trust (doctor warning): project-local `.codex/config.toml` is read ONLY in
//      a trusted project (`trust_level` under `[projects]` in the user-global
//      `~/.codex/config.toml`). Generating into an untrusted project "succeeds"
//      into a file Codex silently ignores, so doctor warns.
//   2. Secret literals (doctor error): managed entries land in a file the user may
//      commit. Codex supports env indirection for MCP servers (`env_vars`,
//      `bearer_token_env_var`, `env_http_headers`), but agentplan's mapper writes
//      `env`/`http_headers` as INLINE LITERALS, so a secret-looking value inside a
//      MANAGED entry of a git-tracked config is a leak. doctor errors on it.
//
// Every gate is pure over injected inputs (trust map, git-tracked predicate) so
// it is unit-testable without touching the host filesystem or a real git repo.

import {
  error as diagError,
  warning as diagWarning,
} from '../../diagnostics.ts'
import type { Diagnostic } from '../../diagnostics.ts'
import type { ConfigDoctorHook } from '../contract.ts'
import { parse } from '../../vendor/smol-toml.mjs'
import { isHomeFolder } from '../../paths.ts'
import { isRecord } from '../../validation.ts'

/**
 * The trust state of a project directory, as read from the user-global Codex
 * config's `[projects."<path>"]` table. `trusted` is the terminal verdict; the
 * raw `trust_level` is carried for the diagnostic detail.
 */
type CodexProjectTrust = {
  trusted: boolean
  trustLevel: string | undefined
}

/**
 * Reads the Codex trust map from user-global config text (`~/.codex/config.toml`)
 * and resolves the trust of `projectDir`. A project is trusted when its
 * `[projects."<dir>"]` table sets `trust_level = "trusted"`. Absent config,
 * absent table, or any other level (including Codex's default untrusted) is NOT
 * trusted. Injectable: the caller reads the file (or not) and passes the text, so
 * this is pure and testable. Fail-open on parse errors would be wrong (it would
 * suppress a real untrusted warning), so an unparseable global config resolves to
 * "not trusted" and the warning fires — the safe direction for a warning.
 */
function resolveCodexProjectTrust(
  globalConfigText: string | undefined,
  projectDir: string,
): CodexProjectTrust {
  if (globalConfigText === undefined) {
    return { trusted: false, trustLevel: undefined }
  }

  let parsed: unknown
  try {
    parsed = parse(globalConfigText)
  } catch {
    return { trusted: false, trustLevel: undefined }
  }

  if (!isRecord(parsed) || !isRecord(parsed.projects)) {
    return { trusted: false, trustLevel: undefined }
  }

  const entry = parsed.projects[projectDir]
  const trustLevel =
    isRecord(entry) && typeof entry.trust_level === 'string'
      ? entry.trust_level
      : undefined

  return { trusted: trustLevel === 'trusted', trustLevel }
}

/**
 * Builds the doctor warning for an untrusted Codex project, or null when the
 * project is trusted. A single warning: generate wrote `.codex/config.toml`, but
 * Codex will ignore it in this untrusted project, so MCP management is inert until
 * the user trusts the project (`codex` prompts on first run, or they set
 * `trust_level = "trusted"` under `[projects]` in `~/.codex/config.toml`).
 */
function codexUntrustedDiagnostic(
  trust: CodexProjectTrust,
  artifactPath: string,
): Diagnostic | null {
  if (trust.trusted) return null

  const levelNote =
    trust.trustLevel === undefined
      ? 'this project has no trust entry'
      : `this project's trust_level is "${trust.trustLevel}"`

  return diagWarning(
    'codex-project-untrusted',
    `Codex will ignore ${artifactPath} in this untrusted project`,
    {
      source: artifactPath,
      detail:
        `Codex reads a project-local \`${artifactPath}\` only in a TRUSTED project, but ${levelNote}. ` +
        `agentplan wrote the file, but Codex will silently skip it, so the managed MCP servers will not load. ` +
        `Trust the project in Codex (it prompts on first run) or set \`trust_level = "trusted"\` under the ` +
        `\`[projects."<abs-path>"]\` table in \`~/${artifactPath}\`.`,
    },
  )
}

// Heuristics for a secret-looking literal. The goal is to catch a value that is
// plainly a credential sitting inline where env indirection should be used, while
// not flagging obviously-safe values (a short flag, a boolean-ish word, a URL).
// This is a doctor gate, so a false positive is a warning the user dismisses, not
// a blocked write — but it errors, so keep it conservative.

/**
 * A key name that names a credential slot regardless of its value. Matched as a
 * SUBSTRING so common header/field names (`Authorization`, `X-Api-Key`,
 * `GITHUB_TOKEN`, `bearerToken`) are all caught; these tokens are specific enough
 * that a substring match rarely false-positives on a non-secret key.
 */
const SECRET_KEY_PATTERN =
  /token|secret|password|passwd|api[_-]?key|apikey|authorization|credential|access[_-]?key|private[_-]?key|client[_-]?secret|bearer/i

/**
 * True when a value LOOKS like a secret: a long, high-entropy-ish opaque string
 * (a run of URL-safe/base64-ish characters at least 20 long with no spaces), or a
 * recognizable credential prefix. Deliberately conservative — short values, words
 * with spaces, and plain URLs do not match — because it errors. A leading auth
 * scheme (`Bearer `, `Basic `, `Token `) is stripped first so a `Bearer <token>`
 * header value is judged on the token, not rejected for the space.
 */
function valueLooksLikeSecret(rawValue: string): boolean {
  const trimmed = rawValue.trim().replace(/^(?:Bearer|Basic|Token)\s+/i, '')
  if (trimmed.length < 16) return false
  // Recognizable credential prefixes (GitHub, Slack, Stripe, AWS, OpenAI, …).
  if (
    /^(?:gh[pousr]_|xox[baprs]-|sk-|pk_|rk_|AKIA|ASIA|ya29\.|eyJ)/.test(trimmed)
  ) {
    return true
  }
  // A long opaque token: 20+ chars, only credential-ish characters, no spaces,
  // and a mix of letter+digit (so a long lowercase English phrase is not a hit).
  if (
    trimmed.length >= 20 &&
    /^[A-Za-z0-9._~+/=-]+$/.test(trimmed) &&
    /[A-Za-z]/.test(trimmed) &&
    /[0-9]/.test(trimmed)
  ) {
    return true
  }
  return false
}

/**
 * True when a `key = value` pair inside a managed entry is a secret literal: the
 * KEY names a credential slot, or the VALUE looks like a secret. Either signal is
 * enough — a credential-named key holding a literal is a leak even if the value
 * is short, and a secret-looking value under any key is a leak.
 */
function isSecretLiteral(key: string, value: string): boolean {
  return SECRET_KEY_PATTERN.test(key) || valueLooksLikeSecret(value)
}

/** A UUID: high-entropy-shaped but almost always an identifier, not a secret. */
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The indexes of secret-looking literals in a command's `args`. Two signals,
 * mirroring the key/value split of the env check:
 *
 * - PAIRED: a flag whose name matches the credential-key pattern
 *   (`--api-key`, `-token`, `--password`) marks its VALUE — the next argument,
 *   or the `=`-suffix of a `--flag=value` form — as a secret regardless of the
 *   value's entropy, exactly like a credential-named env key.
 * - STANDALONE: an argument that itself looks like a secret (recognizable
 *   credential prefix, or a long opaque letters+digits run). UUIDs are excluded
 *   here — they match the entropy shape but are ids in practice, and args carry
 *   them routinely — keeping the standalone signal conservative.
 */
function secretArgIndexes(args: string[]): number[] {
  const indexes: number[] = []

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]

    if (arg.startsWith('-')) {
      const equals = arg.indexOf('=')
      if (equals !== -1) {
        // `--flag=value`: judge the flag name and the inline value.
        const flagName = arg.slice(0, equals)
        const value = arg.slice(equals + 1)
        if (
          SECRET_KEY_PATTERN.test(flagName) ||
          (valueLooksLikeSecret(value) && !UUID_PATTERN.test(value))
        ) {
          indexes.push(i)
        }
        continue
      }
      // `--flag value`: a credential-named flag marks the FOLLOWING argument.
      const next = args[i + 1]
      if (
        SECRET_KEY_PATTERN.test(arg) &&
        next !== undefined &&
        !next.startsWith('-')
      ) {
        indexes.push(i + 1)
        i++ // the value is consumed; do not re-judge it standalone
      }
      continue
    }

    if (valueLooksLikeSecret(arg) && !UUID_PATTERN.test(arg)) {
      indexes.push(i)
    }
  }

  return indexes
}

/**
 * The managed-server entry values to scan for secrets, keyed by server name. Each
 * value is the canonical entry object (as `extractEntryValue` returns), whose
 * `env` and `http_headers` sub-tables are the string maps that carry literal
 * credentials. Passed in rather than re-read so the caller controls which servers
 * are agentplan's managed entries.
 */
type ManagedCodexEntries = Record<string, unknown>

/**
 * Scans the MANAGED Codex entries for secret literals inside their `env` and
 * `http_headers` string maps AND their `args` array, returning one error per
 * offending `server.table.key` / `server.args[i]`. Only fires when the config
 * file is git-tracked (`gitTracked`), because an un-committed local file carrying
 * a literal is the user's own risk, not a repository leak — the secrets
 * gate is specifically about committed files. TOML has no env indirection for an
 * ARBITRARY inline `env`/`http_headers`/`args` value in agentplan's current
 * mapping, and agentplan cannot write Codex's env-indirection fields, so the
 * doctor error is the whole gate: it tells the user to declare the server in the
 * user-level `~/.codex/config.toml` instead. The literal value is NEVER echoed in
 * the diagnostic.
 */
function collectCodexSecretDiagnostics(
  managedEntries: ManagedCodexEntries,
  gitTracked: boolean,
  artifactPath: string,
): Diagnostic[] {
  if (!gitTracked) return []

  const diagnostics: Diagnostic[] = []
  const report = (serverName: string, slot: string, remedy: string) => {
    diagnostics.push(
      diagError(
        'codex-secret-literal',
        `secret-looking literal in committed ${artifactPath}: ${serverName}.${slot}`,
        {
          source: artifactPath,
          detail:
            `The managed MCP entry "${serverName}" stores a secret-looking value inline at ` +
            `\`${slot}\` in a git-tracked file. ${remedy}. ` +
            `The value itself is not shown here to avoid leaking it further.`,
        },
      ),
    )
  }

  for (const serverName of Object.keys(managedEntries).sort()) {
    const entry = managedEntries[serverName]
    if (!isRecord(entry)) continue

    for (const table of ['env', 'http_headers'] as const) {
      const map = entry[table]
      if (!isRecord(map)) continue
      for (const key of Object.keys(map).sort()) {
        const value = map[key]
        if (typeof value !== 'string') continue
        if (!isSecretLiteral(key, value)) continue
        report(
          serverName,
          `${table}.${key}`,
          'Codex has no inline environment reference, and agentplan cannot write its env_vars or ' +
            'bearer_token_env_var fields, so declare this server in ~/.codex/config.toml instead of agentplan.jsonc',
        )
      }
    }

    // args: a credential-named flag's paired value, or a standalone value that
    // itself looks like a secret (see secretArgIndexes).
    const args = entry.args
    if (Array.isArray(args) && args.every((a) => typeof a === 'string')) {
      for (const index of secretArgIndexes(args)) {
        report(
          serverName,
          `args[${index}]`,
          'Keep the credential off the command line: declare this server in ~/.codex/config.toml ' +
            'instead of agentplan.jsonc',
        )
      }
    }
  }

  return diagnostics
}

/**
 * Codex's adapter-owned checks over its managed config. In the home folder
 * that config is Codex's own `~/.codex/config.toml`, which Codex always reads,
 * so the project trust check applies only to a project.
 */
const checkCodexConfig: ConfigDoctorHook = (input) => {
  const diagnostics: Diagnostic[] = []

  if (!isHomeFolder(input.rootDir)) {
    const trust = resolveCodexProjectTrust(
      input.readHomeFile(input.artifactPath),
      input.rootDir,
    )
    const untrusted = codexUntrustedDiagnostic(trust, input.artifactPath)

    if (untrusted) diagnostics.push(untrusted)
  }
  diagnostics.push(
    ...collectCodexSecretDiagnostics(
      input.managedEntries,
      input.gitTracked,
      input.artifactPath,
    ),
  )
  return diagnostics
}

export {
  checkCodexConfig,
  codexUntrustedDiagnostic,
  collectCodexSecretDiagnostics,
  isSecretLiteral,
  resolveCodexProjectTrust,
}
export type { CodexProjectTrust, ManagedCodexEntries }
