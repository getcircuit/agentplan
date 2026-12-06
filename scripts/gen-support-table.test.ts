import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { expect, test } from 'vitest'
import type { Harness } from '../src/agents/contract.ts'
import {
  markedBlock,
  markedCustomAgentSupportBlock,
  renderCustomAgentSupportTable,
  renderSupportTable,
} from './gen-support-table.ts'

const README_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'README.md',
)

test('README support tables match the registry-rendered tables', () => {
  const readme = readFileSync(README_PATH, 'utf8')
  const block = markedBlock(readme)
  const customAgentBlock = markedCustomAgentSupportBlock(readme)

  // A missing marker means the block was hand-removed; surface that distinctly
  // from a drifted table so the fix is obvious.
  expect(
    block,
    'README support-table markers are missing; run `yarn gen:support-table`.',
  ).not.toBeNull()

  expect(
    customAgentBlock,
    'README custom-agent support-table markers are missing; run `yarn gen:support-table`.',
  ).not.toBeNull()

  expect(
    block,
    'README support-table is out of date; run `yarn gen:support-table`.',
  ).toBe(renderSupportTable())

  expect(
    customAgentBlock,
    'README custom-agent support-table is out of date; run `yarn gen:support-table`.',
  ).toBe(renderCustomAgentSupportTable())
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
      },
      {
        kind: 'instruction',
        surfaceId: 'pi.instructions.two',
        path: 'TWO.md',
        ambient: false,
      },
      {
        kind: 'skills',
        surfaceId: 'pi.skills.one',
        path: '.pi/skills-one',
        target: '../.agents/skills',
      },
      {
        kind: 'skills',
        surfaceId: 'pi.skills.two',
        path: '.pi/skills-two',
        target: '../.agents/skills',
      },
      {
        kind: 'mcp',
        surfaceId: 'pi.mcp.one',
        artifactPath: '.pi/mcp-one.json',
        entryLocation: { containerPath: ['mcp'], format: 'json' },
        mapServer: () => ({}),
      },
      {
        kind: 'mcp',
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
