import { expect, test } from 'vitest'

import { error, hasErrors, warning } from '../../diagnostics.ts'
import type { Diagnostic } from '../../diagnostics.ts'
import { makeStyler } from '../tui/style.ts'
import { formatDiagnostics, formatVerdict } from './diagnostics.ts'

// A no-color styler resolves to identity, so the footer asserts as plain text;
// a color-on styler proves severity drives the ANSI color the operator sees.
const plain = makeStyler({
  isTty: false,
  color: false,
  interactive: false,
  columns: 80,
})

const colored = makeStyler({
  isTty: true,
  color: true,
  interactive: true,
  columns: 80,
})

test('a clean run reports the green all-passed verdict', () => {
  const diagnostics: Diagnostic[] = []

  expect(formatVerdict(diagnostics, plain)).toBe('✓ All checks passed')
  expect(formatVerdict(diagnostics, colored)).toContain('All checks passed')
  // 32 is the SGR code for green.
  expect(formatVerdict(diagnostics, colored)).toContain('[32m')
})

test('errors drive a red count footer and leave the exit code at 1', () => {
  const diagnostics = [
    error('agents-md-missing', 'missing AGENTS.md'),
    error('config-missing-file', 'missing config'),
    warning('lock-not-loaded', 'missing lock'),
  ]

  expect(formatVerdict(diagnostics, plain)).toBe('✗ 2 errors, 1 warning')
  // 31 is the SGR code for red; errors win the color even with warnings present.
  expect(formatVerdict(diagnostics, colored)).toContain('[31m')
  expect(hasErrors(diagnostics)).toBe(true)
})

test('warnings alone report a yellow footer without an error count', () => {
  const diagnostics = [warning('lock-not-loaded', 'missing lock')]

  expect(formatVerdict(diagnostics, plain)).toBe('✗ 1 warning')
  // 33 is the SGR code for yellow.
  expect(formatVerdict(diagnostics, colored)).toContain('[33m')
  // Warnings never flip the exit code; the verdict is informational only.
  expect(hasErrors(diagnostics)).toBe(false)
})

test('repeated diagnostics with different sources render as one affected list', () => {
  const diagnostics = [
    warning(
      'skills-schema-missing-skill-autocomplete',
      'agentplan.schema.json is missing skill preference autocomplete',
      {
        source: 'architectural-governor',
        fix: { kind: 'run', command: 'agentplan skills generate' },
      },
    ),
    warning(
      'skills-schema-missing-preference-autocomplete',
      'agentplan.schema.json is missing scoped preference autocomplete',
      {
        source: 'skills:architectural-governor',
        fix: { kind: 'run', command: 'agentplan skills generate' },
      },
    ),
    warning(
      'skills-schema-missing-skill-autocomplete',
      'agentplan.schema.json is missing skill preference autocomplete',
      {
        source: 'project-pickup-task',
        fix: { kind: 'run', command: 'agentplan skills generate' },
      },
    ),
  ]

  expect(formatDiagnostics(diagnostics)).toEqual([
    [
      'Warning: agentplan.schema.json is missing skill preference autocomplete',
      '  Affected:',
      '  - architectural-governor',
      '  - project-pickup-task',
      '  Fix: agentplan skills generate',
      '  Code: skills-schema-missing-skill-autocomplete',
    ].join('\n'),
    [
      'Warning: agentplan.schema.json is missing scoped preference autocomplete (skills:architectural-governor)',
      '  Fix: agentplan skills generate',
      '  Code: skills-schema-missing-preference-autocomplete',
    ].join('\n'),
  ])
})
