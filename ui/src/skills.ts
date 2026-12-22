// Small pure helpers shared across the skills components. The skill key is the
// stable identity used everywhere a skill is keyed (rows, members, anchors): the
// skill's path from the project root, which is also its exact-path preference
// key, falling back to the name. It matches the store's internal skillKeyOf.
import type { RuleKind, Skill } from './types'

export function skillKey(skill: Skill): string {
  return skill.sourcePath ?? skill.name ?? ''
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
// governs the skill. The plain default, the skill's own group rule (`groupKey`),
// and the skill's own path rule are conveyed by the group it sits under and the
// edited/lock markers, so a chip there would be noise; null suppresses it.
export function ruleChip(
  reason: (Reason & { pattern: string }) | undefined,
  groupKey: string | null,
): string | null {
  if (!reason) return null
  switch (reason.kind) {
    case 'name':
    case 'name-glob':
      return `name: ${reason.label}`
    case 'skillset':
      return `skillset: ${reason.label}`
    case 'path-glob':
      return reason.pattern === groupKey ? null : `path: ${reason.label}`
    default:
      return null
  }
}

// A plain-language explanation of why a skill is on or off, for the expanded
// detail. Shows the rule in words instead of the raw key and its constant `skills:` origin.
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
    case 'path-glob':
      return `${state} by the ${reason.label} path rule.`
    case 'name':
    case 'name-glob':
      return `${state} by the ${reason.label} name rule, which applies wherever the skill lives.`
    case 'skillset':
      return `${state} by the ${reason.label} skillset.`
    case 'path':
      return provenance === 'user'
        ? `${state} by your own rule.`
        : `${state} by a rule in the base config.`
  }
}
