import { escapeRegExp } from '../validation.ts'
import { parseSkillFile } from './skill-helpers.ts'

function yamlString(value: string): string {
  return JSON.stringify(value)
}

function generatedProxyPointer(sourcePath: string): string {
  return `${sourcePath}/SKILL.md`
}

function generatedProxySkillFile({
  description,
  name,
  scope,
  sourcePath,
}: {
  description: string
  name: string
  scope: string
  sourcePath: string
}): string {
  return [
    '---',
    `name: ${yamlString(name)}`,
    `description: ${yamlString(`Applicable when working in \`${scope}\`. ${description}`)}`,
    '---',
    '',
    `Scoped skill. Read \`${generatedProxyPointer(sourcePath)}\` and continue from there.`,
  ].join('\n')
}

function generatedProxyShapeMatches({
  content,
  expectedName,
  expectedScope,
  expectedSourcePath,
}: {
  content: string
  expectedName: string
  expectedScope: string
  expectedSourcePath?: string
}): boolean {
  const parsed = parseSkillFile(content)

  if (parsed.name !== expectedName || typeof parsed.description !== 'string') {
    return false
  }

  if (
    !parsed.description.startsWith(
      `Applicable when working in \`${expectedScope}\`.`,
    )
  ) {
    return false
  }

  const body = parsed.body.trimStart()

  if (expectedSourcePath) {
    const expectedBodyPattern = new RegExp(
      `^Scoped skill\\. Read \`${escapeRegExp(generatedProxyPointer(expectedSourcePath))}\` and continue from there\\.$`,
    )

    return expectedBodyPattern.test(body)
  }

  return /^Scoped skill\. Read `[^`]+\/SKILL\.md` and continue from there\.$/.test(
    body,
  )
}

export {
  generatedProxyPointer,
  generatedProxyShapeMatches,
  generatedProxySkillFile,
}
