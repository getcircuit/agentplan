import type { ListSkillsResult } from '../../skills/list-skills.ts'
import { stdoutColor } from './colors.ts'

/** Renders the `skills list` table: per-skill rows, unmanaged and home-folder notes, and the sync verdict. */
export function formatSkillsListText(result: ListSkillsResult): string {
  const {
    disabled,
    enabled,
    globalSkills,
    problems,
    shadowed,
    skills,
    unmanagedRuntimeSkills,
  } = result

  const nameW = Math.max(
    4,
    ...skills.map((skill) => String(skill.name).length),
    ...shadowed.map((skill) => skill.name.length),
  )
  const statusW = 8
  const scopeW = 10
  const sourceW = Math.max(
    6,
    ...skills.map((skill) => String(skill.sourcePath).length),
    ...shadowed.map((skill) => skill.sourcePath.length),
  )

  const statusText = (skill: ListSkillsResult['skills'][number]) =>
    skill.enabled
      ? stdoutColor('enabled'.padEnd(statusW), 'green')
      : stdoutColor('disabled'.padEnd(statusW), 'red')

  const scopeText = (skill: ListSkillsResult['skills'][number]) =>
    skill.materialization === 'proxied'
      ? stdoutColor('scoped'.padEnd(scopeW), 'yellow')
      : stdoutColor('global'.padEnd(scopeW), 'blue')

  const nameText = (skill: ListSkillsResult['skills'][number]) => {
    const name = String(skill.name).padEnd(nameW)

    if (skill.materialization !== 'proxied') return name

    const prefix = `${skill.scope ?? ''}-`

    if (!skill.scope || !String(skill.name).startsWith(prefix)) return name

    return stdoutColor(prefix, 'dim') + name.slice(prefix.length)
  }

  const matchedByText = (skill: ListSkillsResult['skills'][number]) => {
    const matchedBy = skill.matchedBy || '-'

    if (matchedBy !== '-') {
      return stdoutColor(matchedBy, 'cyan')
    }

    return matchedBy
  }

  const lines = [
    stdoutColor(
      `${'NAME'.padEnd(nameW)}  ${'STATUS'.padEnd(statusW)}  ${'SCOPE'.padEnd(scopeW)}  ${'PATH'.padEnd(sourceW)}  MATCHED BY`,
      'bold',
    ),
    stdoutColor(
      `${'-'.repeat(nameW)}  ${'-'.repeat(statusW)}  ${'-'.repeat(scopeW)}  ${'-'.repeat(sourceW)}  ${'-'.repeat(20)}`,
      'dim',
    ),
  ]

  for (const skill of skills) {
    lines.push(
      `${nameText(skill)}  ${statusText(skill)}  ${scopeText(skill)}  ${String(skill.sourcePath).padEnd(sourceW)}  ${matchedByText(skill)}`,
    )
  }

  for (const skill of shadowed) {
    lines.push(
      `${skill.name.padEnd(nameW)}  ${stdoutColor('shadowed'.padEnd(statusW), 'yellow')}  ${'-'.padEnd(scopeW)}  ${skill.sourcePath.padEnd(sourceW)}  ${stdoutColor(`shadowed by ${skill.shadowedBy}`, 'dim')}`,
    )
  }

  if (unmanagedRuntimeSkills.length > 0) {
    const unmanagedNameW = Math.max(
      4,
      ...unmanagedRuntimeSkills.map((skill) => skill.length),
    )

    const unmanagedSourceW = Math.max(
      6,
      ...unmanagedRuntimeSkills.map(
        (skill) => `.agents/skills/${skill}`.length,
      ),
    )

    lines.push(
      '',
      stdoutColor('Local unmanaged skills:', 'bold'),
      stdoutColor(`${'NAME'.padEnd(unmanagedNameW)}  SOURCE`, 'bold'),
      stdoutColor(
        `${'-'.repeat(unmanagedNameW)}  ${'-'.repeat(unmanagedSourceW)}`,
        'dim',
      ),
    )

    for (const skill of unmanagedRuntimeSkills) {
      lines.push(`${skill.padEnd(unmanagedNameW)}  .agents/skills/${skill}`)
    }
  }

  if (globalSkills.length > 0) {
    lines.push(
      '',
      stdoutColor(
        `Home ~/.agents/skills (not managed): ${globalSkills.join(', ')}`,
        'dim',
      ),
    )
  }

  lines.push(
    '',
    `${stdoutColor(`${skills.length} skills`, 'bold')} (${stdoutColor(`${enabled} enabled`, 'green')}, ${stdoutColor(`${disabled} disabled`, 'red')})`,
  )

  if (problems.length === 0) {
    lines.push(`Skills status: ${stdoutColor('synced', 'green')}`)
  } else {
    lines.push(`Skills status: ${stdoutColor('out of sync', 'yellow')}`)
    lines.push(`Reason: ${problems[0].message}`)
    if (problems.length > 1) {
      lines.push(`Also: ${problems.length - 1} more issue(s)`)
    }

    lines.push(
      stdoutColor(
        `NEXT: ${problems[0].nextStep ?? 'agentplan skills generate'}`,
        'bold',
      ),
    )
  }

  return lines.join('\n')
}
