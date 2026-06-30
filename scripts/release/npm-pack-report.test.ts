import { expect, test } from 'vitest'
import { parseNpmPackReport } from './npm-pack-report.ts'

const validReport = JSON.stringify([
  {
    filename: 'agentplan-0.1.0.tgz',
    files: [{ path: 'package/dist/cli.mjs' }, { path: 'package/package.json' }],
  },
])

test('parses a well-formed npm pack JSON report', () => {
  const report = parseNpmPackReport(validReport)

  expect(report).toHaveLength(1)
  expect(report[0]?.filename).toBe('agentplan-0.1.0.tgz')
  expect(report[0]?.files[0]?.path).toBe('package/dist/cli.mjs')
})

test('skips ANSI escape codes and npm progress lines before the JSON', () => {
  const esc = String.fromCharCode(27)
  const noisy = `npm notice\n${esc}[32mcreated a tarball${esc}[0m\n${validReport}`
  const report = parseNpmPackReport(noisy)

  expect(report[0]?.filename).toBe('agentplan-0.1.0.tgz')
})

test('throws when the output contains no parseable JSON array', () => {
  expect(() => parseNpmPackReport('npm notice\nnot json here')).toThrow(
    /JSON package report/,
  )
})

test('throws when a pack entry is missing filename', () => {
  const broken = JSON.stringify([{ files: [] }])

  expect(() => parseNpmPackReport(broken)).toThrow(/filename/)
})

test('assembles files list correctly', () => {
  const report = parseNpmPackReport(validReport)
  const paths = (report[0]?.files ?? []).map((f) => f.path)

  expect(paths).toContain('package/dist/cli.mjs')
})
