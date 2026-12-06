/**
 * Upgrade hints for input written for agentplan 1.x, and the takeover of a
 * 1.x lock.
 *
 * Core validation rejects every 1.x spelling on its own, as an unknown key,
 * field, flag or harness id. This module only adds a sentence to that error
 * naming what 2.0 expects instead. It never makes old input valid.
 *
 * `lock-1x.ts` lets the first 2.0 generate take ownership of everything a 1.x
 * lock records. Without it, a 1.x lock grants no ownership in any command.
 *
 * To delete this folder:
 *
 * - replace each `withUpgradeHint(message, subject)` call with `message`;
 * - in src/generate.ts, replace the `takeOverLock1x(...)` call with `null`;
 * - in src/doctor.ts, replace the `isLock1x(...)` call with `false`;
 * - delete docs/migrating-to-2.0.md and its entry in src/docs-guides.ts.
 *
 * Core keeps one rule of its own that stays after that: a skill key with a
 * `<prefix>:` other than `skillset:` is rejected with its own
 * `skill-preference-unknown-prefix` error (src/skills/skill-preferences.ts).
 */

import { namespaceKeyReplacement } from './skill-keys.ts'

/** One rejected piece of input that a 1.x config, agent file or script may contain. */
type UpgradeSubject =
  | {
      kind: 'config-key'
      /** The object the key sits in. */
      scope: 'root' | 'sources' | 'instruction'
      key: string
    }
  | { kind: 'harness-id'; id: string }
  | { kind: 'custom-agent-field'; field: string }
  | { kind: 'skill-key'; key: string }
  | { kind: 'cli-flag'; command: string; flag: string }

const renamedConfigKeys: Record<
  'root' | 'sources' | 'instruction',
  Readonly<Record<string, string>>
> = {
  root: { targets: 'harnesses' },
  sources: {
    files: 'sources.harnessFiles',
    global: 'sources.skills.global',
    scoped: 'sources.skills.scoped',
  },
  instruction: { targets: 'harnesses' },
}

const renamedHarnessIds: Readonly<Record<string, string>> = {
  claudeCode: 'claude-code',
}

/**
 * Custom-agent fields 2.0 replaced, with the hint for each. `surface` became
 * a boolean, so the hint gives the value mapping as well as the new name.
 */
const replacedCustomAgentFields: Readonly<Record<string, string>> = {
  surface:
    'agentplan 2.0 replaced it with "launchable": write "launchable: true" for surface: primary, and delete surface: delegate',
}

const renamedCliFlags: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  update: {
    '--target': 'pass the version as an argument: agentplan update <version>',
  },
}

/** The value `table` maps `key` to, or null; never reads inherited properties. */
function lookup(
  table: Readonly<Record<string, string>>,
  key: string,
): string | null {
  return Object.hasOwn(table, key) ? table[key] : null
}

/** The 2.0 name of a renamed key, harness id or field, or null. */
function renamedTo(subject: UpgradeSubject): string | null {
  if (subject.kind === 'config-key') {
    return lookup(renamedConfigKeys[subject.scope], subject.key)
  }

  if (subject.kind === 'harness-id')
    return lookup(renamedHarnessIds, subject.id)

  return null
}

/**
 * The sentence that tells a 1.x user what 2.0 expects instead of `subject`,
 * or null when `subject` is not a 1.x spelling.
 */
function upgradeHint(subject: UpgradeSubject): string | null {
  if (subject.kind === 'cli-flag') {
    const flags = renamedCliFlags[subject.command]
    const replacement = flags ? lookup(flags, subject.flag) : null

    return replacement === null
      ? null
      : `agentplan 2.0 removed ${subject.flag}; ${replacement}`
  }

  if (subject.kind === 'custom-agent-field') {
    return lookup(replacedCustomAgentFields, subject.field)
  }

  if (subject.kind === 'skill-key') {
    const replacement = namespaceKeyReplacement(subject.key)

    if (replacement === null) {
      return "agentplan 2.0 removed skill namespaces; use the skill's name or its path from the project root"
    }

    // A name key selects that name in every folder, while the 1.x key
    // selected it in one namespace only.
    const narrowedToOneNamespace =
      !subject.key.startsWith('*:') && !replacement.includes('/')

    return narrowedToOneNamespace
      ? `agentplan 2.0 removed skill namespaces; use "${replacement}", or the skill's path from the project root when other folders have a skill of that name`
      : `agentplan 2.0 removed skill namespaces; use "${replacement}"`
  }

  const replacement = renamedTo(subject)

  return replacement === null
    ? null
    : `agentplan 2.0 renamed it to "${replacement}"`
}

/**
 * The sentence that sends a reader, often a coding agent, to the full upgrade
 * guide. Each hint carries it, so whichever 1.x error comes first leads to the
 * guide's steps rather than one key at a time.
 */
const UPGRADE_GUIDE_POINTER =
  'To upgrade the whole project, run agentplan docs migrating-to-2.0 and follow its steps. Commit first: the first generate overwrites hand edits to generated files'

/**
 * Returns `message` followed by the upgrade hint for `subject` and the
 * pointer to the upgrade guide, or `message` unchanged when there is no hint.
 * Core error sites call this with the message they would show anyway.
 */
function withUpgradeHint(message: string, subject: UpgradeSubject): string {
  const hint = upgradeHint(subject)

  return hint === null
    ? message
    : `${message}. ${hint}. ${UPGRADE_GUIDE_POINTER}`
}

export {
  renamedHarnessIds,
  UPGRADE_GUIDE_POINTER,
  upgradeHint,
  withUpgradeHint,
}
export type { UpgradeSubject }
