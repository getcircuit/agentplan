import { afterEach, expect, test, vi } from 'vitest'

/**
 * The messages core validation gives for each kind of 1.x input. Imported
 * fresh so a test can stub the hint module first.
 */
async function rejectionMessages(): Promise<string[]> {
  const { parseUserConfig } = await import('../config-shape.ts')
  const { validateRootHarnesses } = await import('../gate-config.ts')
  const { unknownPrefixKeyMessage } =
    await import('../skills/skill-preferences.ts')
  const { parseCanonicalAgent } = await import('../custom-agents/parse.ts')

  const config = parseUserConfig({
    targets: {},
    sources: { files: [], instructions: [{ include: 'a.md', targets: [] }] },
  })
  const harnessErrors: Array<{ path: string; message: string }> = []

  validateRootHarnesses(
    { claudeCode: 'enabled' },
    ['claude-code'],
    harnessErrors,
  )

  const agent = parseCanonicalAgent(
    '---\nname: rev\ndescription: Reviewer\nsurface: primary\n---\nBody.',
    'rev.md',
  )

  expect(config.config).toBeNull()
  expect(agent.ok).toBe(false)

  return [
    ...config.diagnostics.map((diagnostic) => diagnostic.summary),
    ...harnessErrors.map((error) => error.message),
    unknownPrefixKeyMessage('shared:*'),
    ...(agent.ok ? [] : agent.diagnostics.map((d) => d.summary)),
  ]
}

afterEach(() => {
  vi.doUnmock('./index.ts')
  vi.resetModules()
})

test('without the upgrade hints, 1.x input is still rejected and only the hint sentence is gone', async () => {
  const withHints = await rejectionMessages()

  vi.resetModules()
  vi.doMock('./index.ts', () => ({
    upgradeHint: () => null,
    withUpgradeHint: (message: string) => message,
  }))

  const withoutHints = await rejectionMessages()

  expect(withoutHints).toHaveLength(withHints.length)
  for (const [index, message] of withoutHints.entries()) {
    expect(message).not.toContain('agentplan 2.0')
    expect(withHints[index]).toMatch(/\. agentplan 2\.0 /)
    expect(withHints[index].startsWith(`${message}. agentplan 2.0 `)).toBe(true)
  }
})
