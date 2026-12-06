import type { ListResult } from '../../list.ts'
import type { ListSkillsResult } from '../../skills/list-skills.ts'
import { stdoutColor } from './colors.ts'
import {
  appendHarnessesSection,
  appendMcpSectionText,
  appendHarnessFilesSection,
  appendSkillsSection,
  appendSourcesSection,
  appendStatusFooter,
} from './sections.ts'

/** Renders the full `list` text overview: sources, agents, MCP, harness files, skills, and the status footer. */
export function formatInstructionListText(
  result: ListResult,
  skillsDetail: ListSkillsResult | null,
): string {
  const lines = [`${stdoutColor('Config:', 'bold')} ${result.configPath}`, '']

  appendSourcesSection(lines, result)
  lines.push('')
  appendHarnessesSection(lines, result)
  appendMcpSectionText(lines, result)
  appendHarnessFilesSection(lines, result)
  appendSkillsSection(lines, result, skillsDetail)
  appendStatusFooter(lines, result)

  // This formatter is the text path only, so the make-skills hint always
  // prints here; JSON output never reaches this function.
  lines.push('', stdoutColor('Full skills tree: agentplan skills list', 'dim'))

  return lines.join('\n')
}
