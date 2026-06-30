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
    surface: 'delegate',
    sourcePath: `${name}.md`,
    harnesses,
  }
}

test('an external-staleness skills problem reads as an actionable regenerate warning', () => {
  const issues = projectIssues({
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

test('a diverged managed artifact is an mcp error keyed to its owning server', () => {
  const issues = projectIssues({
    skillProblems: [],
    mcp: {
      divergedManagedArtifacts: ['claudeCode'],
      staleManagedArtifacts: [],
      diagnostics: [],
    },
    // The server owns the artifact because one of its materialized target ids is
    // a substring of the diverged artifact id.
    servers: [{ name: 'knip', materializedTargets: ['claudeCode'] }],
    customAgents: [],
  })

  expect(issues).toEqual([
    {
      id: 'mcp-diverged-claudeCode',
      section: 'mcp',
      severity: 'error',
      entity: 'knip',
      message: 'Materialized config drifted from the plan at claudeCode.',
      anchorKey: 'knip',
    },
  ])
})

test('a diverged artifact with no owning server falls back to the artifact id, no anchor', () => {
  const issues = projectIssues({
    skillProblems: [],
    mcp: {
      divergedManagedArtifacts: ['orphan'],
      staleManagedArtifacts: [],
      diagnostics: [],
    },
    servers: [],
    customAgents: [],
  })

  expect(issues[0]).toMatchObject({ entity: 'orphan', anchorKey: null })
})

test('a stale managed artifact is an mcp warning naming the cleanup command', () => {
  const issues = projectIssues({
    skillProblems: [],
    mcp: {
      divergedManagedArtifacts: [],
      staleManagedArtifacts: ['old/path'],
      diagnostics: [],
    },
    servers: [],
    customAgents: [],
  })

  expect(issues[0]).toEqual({
    id: 'mcp-stale-old/path',
    section: 'mcp',
    severity: 'warning',
    entity: 'old/path',
    message:
      'Stale managed artifact left on disk: old/path. Run agentplan generate to clean it up.',
    anchorKey: null,
  })
})

test('a notice-severity mcp diagnostic is dropped; an error one is flattened with its fix', () => {
  const diagnostics: Diagnostic[] = [
    { severity: 'notice', code: 'mcp-artifact-stale', summary: 'just a note' },
    {
      severity: 'error',
      code: 'mcp-artifact-diverged',
      summary: 'drift detected.',
      source: 'claudeCode',
      fix: { kind: 'run', command: 'make generate' },
    },
  ]

  const issues = projectIssues({
    skillProblems: [],
    mcp: {
      divergedManagedArtifacts: [],
      staleManagedArtifacts: [],
      diagnostics,
    },
    servers: [{ name: 'knip', materializedTargets: ['claudeCode'] }],
    customAgents: [],
  })

  // Only the error survives; its message folds the run-fix into one line and it
  // anchors to the server that owns the diagnostic source.
  expect(issues).toEqual([
    {
      id: 'mcp-diag-1',
      section: 'mcp',
      severity: 'error',
      entity: 'claudeCode',
      message: 'drift detected. Fix: make generate',
      anchorKey: 'knip',
    },
  ])
})

test('a reader-conflict is a custom-agents error, a capability skip a warning, others normal', () => {
  const issues = projectIssues({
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
          surfaceId: 'claudeCode',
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
