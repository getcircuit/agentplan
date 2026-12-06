import { expect, test } from 'vitest'

import type { CustomAgentRow } from './custom-agents/list-custom-agents.ts'
import type { Diagnostic } from './diagnostics.ts'
import { projectIssues } from './issues.ts'

function agent(
  name: string,
  harnesses: CustomAgentRow['harnesses'],
): CustomAgentRow {
  return {
    name,
    description: '',
    launchable: false,
    sourcePath: `${name}.md`,
    harnesses,
  }
}

test('an external-staleness skills problem reads as an actionable regenerate warning', () => {
  const issues = projectIssues({
    configDiagnostics: [],
    lockRefusal: null,
    skillProblems: [
      {
        code: 'external-staleness',
        message: 'agentplan.jsonc changed after agentplan.lock.json',
      },
    ],
    mcp: null,
    servers: [],
    customAgents: [],
  })

  expect(issues).toEqual([
    {
      id: 'skill-problem-0',
      section: 'skills',
      severity: 'warning',
      entity: 'Skills plan',
      message: 'Config was edited outside the dashboard. Regenerate to resync.',
      anchorKey: null,
      action: 'regenerate',
    },
  ])
})

test('classification keys off the code, not the message wording', () => {
  // Reword the staleness message to something with no "changed after" substring:
  // the old prose match would have misfiled this as a hard error. Keying off the
  // code keeps it an actionable regenerate warning.
  const issues = projectIssues({
    configDiagnostics: [],
    lockRefusal: null,
    skillProblems: [
      { code: 'external-staleness', message: 'lock is behind the user config' },
    ],
    mcp: null,
    servers: [],
    customAgents: [],
  })

  expect(issues[0]).toMatchObject({
    severity: 'warning',
    action: 'regenerate',
    message: 'Config was edited outside the dashboard. Regenerate to resync.',
  })
})

test('any other skills problem stays a hard error verbatim with no action', () => {
  const issues = projectIssues({
    configDiagnostics: [],
    lockRefusal: null,
    skillProblems: [{ code: 'error', message: 'lock is corrupt' }],
    mcp: null,
    servers: [],
    customAgents: [],
  })

  expect(issues[0]).toEqual({
    id: 'skill-problem-0',
    section: 'skills',
    severity: 'error',
    entity: 'Skills plan',
    message: 'lock is corrupt',
    anchorKey: null,
  })
})

test('a preserved skill shows its repair command in the dashboard issue', () => {
  const issues = projectIssues({
    configDiagnostics: [],
    lockRefusal: null,
    skillProblems: [
      {
        code: 'error',
        message:
          'The runtime is preserved. Re-running generate will leave it unchanged.',
        nextStep: 'agentplan skills repair demo',
      },
    ],
    mcp: null,
    servers: [],
    customAgents: [],
  })

  expect(issues[0]).toMatchObject({
    severity: 'error',
    message:
      'The runtime is preserved. Re-running generate will leave it unchanged. Fix: agentplan skills repair demo',
  })
  expect(issues[0]).not.toHaveProperty('action')
})

test('a notice-severity mcp diagnostic is dropped; an error one is flattened with its fix', () => {
  const diagnostics: Diagnostic[] = [
    {
      severity: 'notice',
      code: 'mcp-pending-approval',
      summary: 'just a note',
    },
    {
      severity: 'error',
      code: 'mcp-config-invalid',
      summary: 'drift detected.',
      source: 'claude-code',
      fix: { kind: 'run', command: 'make generate' },
    },
  ]

  const issues = projectIssues({
    configDiagnostics: [],
    lockRefusal: null,
    skillProblems: [],
    mcp: { diagnostics },
    servers: [{ name: 'knip', materializedHarnesses: ['claude-code'] }],
    customAgents: [],
  })

  // Only the error survives; its message folds the run-fix into one line and it
  // anchors to the server that owns the diagnostic source.
  expect(issues).toEqual([
    {
      id: 'mcp-diag-1',
      section: 'mcp',
      severity: 'error',
      entity: 'claude-code',
      message: 'drift detected. Fix: make generate',
      anchorKey: 'knip',
    },
  ])
})

test('a reader-conflict is a custom-agents error, a capability skip a warning, others normal', () => {
  const issues = projectIssues({
    configDiagnostics: [],
    lockRefusal: null,
    skillProblems: [],
    mcp: null,
    servers: [],
    customAgents: [
      agent('scout', [
        {
          surfaceId: 'cursor',
          label: 'Cursor',
          status: 'reader-conflict',
          artifactPath: null,
        },
        {
          surfaceId: 'claude-code',
          label: 'Claude Code',
          status: 'skipped-capability',
          artifactPath: null,
        },
        {
          surfaceId: 'codex',
          label: 'Codex',
          status: 'written',
          artifactPath: '.x',
        },
        {
          surfaceId: 'pi',
          label: 'Pi',
          status: 'disabled',
          artifactPath: null,
        },
      ]),
    ],
  })

  const conflict = issues.find((issue) => issue.severity === 'error')
  const skip = issues.find((issue) => issue.severity === 'warning')

  expect(issues).toHaveLength(2)
  expect(conflict).toMatchObject({
    section: 'custom-agents',
    entity: 'scout',
    anchorKey: 'scout',
  })
  expect(skip).toMatchObject({
    section: 'custom-agents',
    entity: 'scout',
    anchorKey: 'scout',
  })
})

test('a missing extends base becomes one Instructions issue, not a repeated MCP one', () => {
  const base = {
    severity: 'warning' as const,
    code: 'config-base-not-found' as const,
    summary: 'extends base not found: ./base.json',
    source: './base.json',
  }

  const issues = projectIssues({
    configDiagnostics: [base],
    lockRefusal: null,
    skillProblems: [],
    mcp: { diagnostics: [base] },
    servers: [],
    customAgents: [],
  })

  expect(issues).toEqual([
    expect.objectContaining({
      section: 'instructions',
      severity: 'warning',
      entity: './base.json',
    }),
  ])
})

test('a lock the dashboard cannot write replaces the regenerate shortcut with the refusal', () => {
  const refusal =
    'agentplan.lock.json was written by agentplan 1.x. Run agentplan generate once before editing the config this way.'

  const issues = projectIssues({
    configDiagnostics: [],
    lockRefusal: { file: 'agentplan.lock.json', message: refusal },
    skillProblems: [
      {
        code: 'external-staleness',
        message: 'agentplan.jsonc changed after agentplan.lock.json',
      },
    ],
    mcp: null,
    servers: [],
    customAgents: [],
  })

  expect(issues).toEqual([
    {
      id: 'lock-refusal',
      section: 'instructions',
      severity: 'error',
      entity: 'agentplan.lock.json',
      message: refusal,
      anchorKey: null,
    },
  ])
})
