import fs from 'node:fs'
import { vol } from 'memfs'
import { beforeEach, expect, test, vi } from 'vitest'

vi.mock('node:fs', async () => {
  const { fs: memfs } = await import('memfs')

  return {
    default: memfs,
    ...memfs,
  }
})

beforeEach(() => {
  vol.reset()
})

import {
  RESERVED_HARNESS_INSTRUCTION_FILES,
  reservedInstructionFileDiagnostics,
  reservedInstructionFilesInPackage,
} from './reserved-files.ts'

test('detects a reserved instruction file at the package root', () => {
  fs.mkdirSync('/pkg', { recursive: true })
  fs.writeFileSync('/pkg/SKILL.md', 'x')
  fs.writeFileSync('/pkg/AGENTS.md', 'x')
  fs.writeFileSync('/pkg/README.md', 'x')

  expect(reservedInstructionFilesInPackage('/pkg')).toEqual(['AGENTS.md'])
})

test('detects every reserved name in sorted order', () => {
  // Iterate a literal list, not the derived RESERVED_HARNESS_INSTRUCTION_FILES:
  // if the derivation silently collapsed to [], writing from the constant would
  // write nothing and the assertion would tautologically pass. The literal pins
  // the concrete expectation independently of the production logic.
  const reservedNames = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']

  fs.mkdirSync('/pkg', { recursive: true })
  fs.writeFileSync('/pkg/SKILL.md', 'x')
  for (const name of reservedNames) {
    fs.writeFileSync(`/pkg/${name}`, 'x')
  }

  expect(reservedInstructionFilesInPackage('/pkg')).toEqual(reservedNames)
})

test('the reserved set covers the AGENTS-convention basenames', () => {
  expect([...RESERVED_HARNESS_INSTRUCTION_FILES]).toEqual([
    'AGENTS.md',
    'CLAUDE.md',
    'GEMINI.md',
  ])
})

test('a package defined only by SKILL.md is clean', () => {
  fs.mkdirSync('/pkg/rules', { recursive: true })
  fs.writeFileSync('/pkg/SKILL.md', 'x')
  fs.writeFileSync('/pkg/rules/async-parallel.md', 'x')

  expect(reservedInstructionFilesInPackage('/pkg')).toEqual([])
})

test('builds one warning per reserved file with a delete fix', () => {
  const diagnostics = reservedInstructionFileDiagnostics({
    code: 'skill-reserved-instruction-file',
    packagePath: 'frontend/.agents/skills/vercel-react-best-practices',
    reservedFiles: ['AGENTS.md'],
  })

  expect(diagnostics).toHaveLength(1)
  expect(diagnostics[0]).toMatchObject({
    severity: 'warning',
    code: 'skill-reserved-instruction-file',
    source: 'frontend/.agents/skills/vercel-react-best-practices/AGENTS.md',
    fix: {
      kind: 'edit',
      path: 'frontend/.agents/skills/vercel-react-best-practices/AGENTS.md',
    },
  })
})
