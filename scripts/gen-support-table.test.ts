import { readFileSync } from 'node:fs'

import { expect, test } from 'vitest'
import type { Harness } from '../src/agents/contract.ts'
import {
  CUSTOM_AGENTS_PATH,
  USAGE_PATH,
  markedBlock,
  markedCustomAgentSupportBlock,
  markedHomeInstructionsBlock,
  renderCustomAgentSupportTable,
  renderHomeInstructionsTable,
  renderSupportTable,
} from './gen-support-table.ts'

test("the guides' support tables match the registry-rendered tables", () => {
  const block = markedBlock(readFileSync(USAGE_PATH, 'utf8'))
  const customAgentBlock = markedCustomAgentSupportBlock(
    readFileSync(CUSTOM_AGENTS_PATH, 'utf8'),
  )

  // A missing marker means the block was hand-removed; surface that distinctly
  // from a drifted table so the fix is obvious.
  expect(
    block,
    'Support-table markers are missing; run `yarn gen:support-table`.',
  ).not.toBeNull()

  expect(
    customAgentBlock,
    'Custom-agent support-table markers are missing; run `yarn gen:support-table`.',
  ).not.toBeNull()

  expect(
    block,
    'Support table is out of date; run `yarn gen:support-table`.',
  ).toBe(renderSupportTable())

  expect(
    customAgentBlock,
    'Custom-agent support table is out of date; run `yarn gen:support-table`.',
  ).toBe(renderCustomAgentSupportTable())

  expect(
    markedHomeInstructionsBlock(readFileSync(USAGE_PATH, 'utf8')),
    'User-level instruction file table is out of date; run `yarn gen:support-table`.',
  ).toBe(renderHomeInstructionsTable())
})

test('the support table renders every same-kind surface instead of selecting the first', () => {
  const synthetic: Harness = {
    id: 'pi',
    label: 'Synthetic',
    detection: null,
    surfaces: [
      {
        kind: 'instruction',
        surfaceId: 'pi.instructions.one',
        path: 'ONE.md',
        ambient: false,
        homePath: null,
      },
      {
        kind: 'instruction',
        surfaceId: 'pi.instructions.two',
        path: 'TWO.md',
        ambient: false,
        homePath: null,
      },
      {
        kind: 'skills',
        homeOnly: false,
        surfaceId: 'pi.skills.one',
        path: '.pi/skills-one',
        target: '../.agents/skills',
      },
      {
        kind: 'skills',
        homeOnly: false,
        surfaceId: 'pi.skills.two',
        path: '.pi/skills-two',
        target: '../.agents/skills',
      },
      {
        kind: 'mcp',
        homeOnly: false,
        surfaceId: 'pi.mcp.one',
        artifactPath: '.pi/mcp-one.json',
        entryLocation: { containerPath: ['mcp'], format: 'json' },
        mapServer: () => ({}),
      },
      {
        kind: 'mcp',
        homeOnly: false,
        surfaceId: 'pi.mcp.two',
        artifactPath: '.pi/mcp-two.json',
        entryLocation: { containerPath: ['mcp'], format: 'json' },
        mapServer: () => ({}),
      },
      {
        kind: 'settings',
        surfaceId: 'pi.settings.one',
        artifactPath: '.pi/settings-one.json',
        format: 'json',
      },
      {
        kind: 'settings',
        surfaceId: 'pi.settings.two',
        artifactPath: '.pi/settings-two.json',
        format: 'json',
      },
    ],
  }

  const table = renderSupportTable([synthetic])

  for (const expected of [
    'ONE.md',
    'TWO.md',
    '.pi/skills-one',
    '.pi/skills-two',
    '.pi/mcp-one.json',
    '.pi/mcp-two.json',
    '.pi/settings-one.json',
    '.pi/settings-two.json',
  ]) {
    expect(table).toContain(expected)
  }
})

test('the Bridge column says home only when a harness has just home skills links', () => {
  const homeSkills = {
    kind: 'skills',
    homeOnly: true,
    surfaceId: 'pi.skills.home',
    path: '.pi/skills',
    target: '../.agents/skills',
  } as const
  const bridgeColumn = (surfaces: Harness['surfaces']) =>
    renderSupportTable([
      { id: 'pi', label: 'Synthetic', detection: null, surfaces },
    ])
      .split('\n')[2]
      .split('|')[2]
      .trim()

  expect(bridgeColumn([homeSkills])).toBe('home only')
  expect(bridgeColumn([{ ...homeSkills, homeOnly: false }])).toBe('yes')
  expect(
    bridgeColumn([
      homeSkills,
      {
        kind: 'instruction',
        surfaceId: 'pi.instructions',
        path: 'PI.md',
        ambient: false,
        homePath: null,
      },
    ]),
  ).toBe('yes')
  expect(bridgeColumn([])).toBe('no')
})
