import { parseSkillFile } from './skill-helpers.ts'

function yamlString(value: string): string {
  return JSON.stringify(value)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function generatedProxyPointer(sourcePath: string): string {
  return `${sourcePath}/SKILL.md`
}

function generatedProxySkillFile({
  description,
  name,
  namespace,
  sourcePath,
}: {
  description: string
  name: string
  namespace: string
  sourcePath: string
}): string {
  return [
    '---',
    `name: ${yamlString(name)}`,
    `description: ${yamlString(`Applicable when working in \`${namespace}\`. ${description}`)}`,
    '---',
    '',
    `Scoped skill. Read \`${generatedProxyPointer(sourcePath)}\` and continue from there.`,
  ].join('\n')
}

function generatedProxyShapeMatches({
  content,
  expectedName,
  expectedNamespace,
  expectedSourcePath,
}: {
  content: string
  expectedName: string
  expectedNamespace: string
  expectedSourcePath?: string
}): boolean {
  const parsed = parseSkillFile(content)
  if (parsed.name !== expectedName || typeof parsed.description !== 'string') {
    return false
  }

  if (
    !parsed.description.startsWith(
      `Applicable when working in \`${expectedNamespace}\`.`,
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

function generatedProxySourcePathMatches({
  content,
  expectedSourcePath,
}: {
  content: string
  expectedSourcePath: string
}): boolean {
  const parsed = parseSkillFile(content)
  const expectedBodyPattern = new RegExp(
    `^Scoped skill\\. Read \`${escapeRegExp(generatedProxyPointer(expectedSourcePath))}\` and continue from there\\.$`,
  )
  return expectedBodyPattern.test(parsed.body.trimStart())
}

export {
  generatedProxyPointer,
  generatedProxyShapeMatches,
  generatedProxySkillFile,
  generatedProxySourcePathMatches,
}
