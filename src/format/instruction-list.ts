import type { ListResult } from '../list.ts'
import type { ListSkillsResult } from '../skills/index.ts'
import { stdoutColor } from './colors.ts'
import {
  appendHarnessesSection,
  appendMcpSectionText,
  appendNativeFilesSection,
  appendSkillsSection,
  appendSourcesSection,
  appendStatusFooter,
} from './sections.ts'

/** True when the workspace was invoked through its `make` wrapper, where `make skills` exists. */
function isWorkspaceMakeWrapped(): boolean {
  // make exports MAKELEVEL to every recipe it runs, so its presence means the
  // CLI was launched via `make agentplan`/`make skills` rather than a bare
  // `node cli.ts`. The wrapper-only `make skills` hint is safe only then.
  return Boolean(process.env.MAKELEVEL)
}

/** The command that opens the full skills tree, adapted to how the CLI was launched. */
function skillsTreeHintCommand(): string {
  return isWorkspaceMakeWrapped() ? 'make skills' : 'agentplan skills list'
}

/** Renders the full `list` text overview: sources, agents, MCP, native files, skills, and the status footer. */
export function formatInstructionListText(
  result: ListResult,
  skillsDetail: ListSkillsResult | null,
): string {
  const lines = [`${stdoutColor('Config:', 'bold')} ${result.configPath}`, '']

  appendSourcesSection(lines, result)
  lines.push('')
  appendHarnessesSection(lines, result)
  appendMcpSectionText(lines, result)
  appendNativeFilesSection(lines, result)
  appendSkillsSection(lines, result, skillsDetail)
  appendStatusFooter(lines, result)

  // This formatter is the text path only, so the make-skills hint always
  // prints here; JSON output never reaches this function.
  lines.push(
    '',
    stdoutColor(`Full skills tree: ${skillsTreeHintCommand()}`, 'dim'),
  )

  return lines.join('\n')
}
