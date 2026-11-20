// Small pure helpers shared across the skills components. The skill key is the
// stable identity used everywhere a skill is keyed (rows, members, anchors): the
// preference source, falling back to the name. It matches the store's internal
// skillKeyOf so a row's key lines up with its preference rule.
import type { RuleKind, Skill } from './types'

export function skillKey(skill: Skill): string {
  return skill.source ?? skill.name ?? ''
}

// A quiet annotation for members governed by a more specific rule than a group's
// wildcard, so the master toggle does not control them. Empty when the group rule
// covers every member.
export function exceptionsNote(count: number): string {
  return count === 1 ? '1 set elsewhere' : `${count} set elsewhere`
}

// The winning rule's cascade kind and its human label, classified in core and
// carried on the skill's reason. The UI switches on `kind` and renders `label`;
// it never re-parses the raw preference key.
type Reason = { kind: RuleKind; label: string }

// A short, human chip for the row header, shown ONLY when a non-obvious rule
// governs the skill. The plain default, the skill's own group, and the skill's
// own override are conveyed by the group it sits under and the edited/lock
// markers, so a chip there would be noise; null suppresses it.
export function ruleChip(reason: Reason | undefined): string | null {
  if (!reason) return null
  switch (reason.kind) {
    case 'cross-cutting':
      return `${reason.label} · every repo`
    case 'skillset':
      return `skillset: ${reason.label}`
    case 'source':
      return `source: ${reason.label}`
    default:
      return null
  }
}

// A plain-language explanation of why a skill is on or off, for the expanded
// detail. Replaces the raw key + "via manifest" (which was constant noise).
export function whyText(
  reason: Reason | undefined,
  on: boolean,
  provenance: string,
): string {
  const state = on ? 'On' : 'Off'

  // The explicit return type makes additions to the union a type error here.
  // oxlint-disable-next-line default-case
  switch (reason?.kind) {
    case undefined:
    case 'default':
      return on
        ? 'On by the workspace default.'
        : 'Off by default (no rule matched).'
    case 'group':
      return `${state} by the ${reason.label} group default.`
    case 'cross-cutting':
      return `${state} by the ${reason.label} rule, which applies in every repo.`
    case 'skillset':
      return `${state} by the ${reason.label} skillset.`
    case 'source':
      return `${state} by the ${reason.label} source default.`
    case 'exact':
      return provenance === 'user'
        ? `${state} by your own rule.`
        : `${state} by a rule in the base config.`
  }
}
