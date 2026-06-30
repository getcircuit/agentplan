// Behavior tests for the managed `.gitignore` block. Every case runs in a temp
// dir so the real repo `.gitignore` is never touched. The throughline: the
// block is computed from what a run owns (collapsed to a stable ~20-30 entry
// set, every entry ROOT-ANCHORED), reconciling is idempotent, everything
// outside the markers survives byte-for-byte, and ANY ambiguous marker shape is
// left untouched (fail closed) rather than risk eating user content.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import {
  BEGIN_MARKER,
  END_MARKER,
  computeManagedGitignoreEntries,
  reconcileManagedGitignore,
  scanGitignoreBlock,
  stripManagedGitignore,
} from './gitignore-block.ts'

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-gitignore-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

function gitignorePath(): string {
  return path.join(rootDir, '.gitignore')
}

function gitignore(): string {
  return fs.readFileSync(gitignorePath(), 'utf8')
}

function writeGitignore(content: string): void {
  fs.writeFileSync(gitignorePath(), content)
}

/**
 * A representative owned-path set mirroring a real run: many skill leaves under
 * the runtime root, per-harness custom-agent files, and the standalone bridge,
 * MCP, lock, schema, and AGENTS.md lines.
 */
function realisticOwnedPaths(): string[] {
  return [
    // Skills runtime: ~82 of these in a real lock; a handful is enough to prove
    // the collapse to one `.agents/` line.
    '.agents/skills/agentplan-meta',
    '.agents/skills/blanc/SKILL.md',
    '.agents/skills/acme-pr/SKILL.md',
    // Custom-agent files, one per harness dir.
    '.opencode/agents/reviewbot.md',
    '.claude/agents/reviewbot.md',
    '.codex/agents/reviewbot.toml',
    '.github/agents/reviewbot.agent.md',
    // Standalone lines (stay verbatim apart from the anchor).
    'CLAUDE.md',
    '.claude/skills',
    '.codex/config.toml',
    '.mcp.json',
    '.vscode/mcp.json',
    'opencode.json',
    // The always-written trio the caller folds in.
    'AGENTS.md',
    'agentplan.lock.json',
    'agentplan.schema.json',
  ]
}

test('collapses skills to /.agents/ and custom-agent files to their dirs', () => {
  const entries = computeManagedGitignoreEntries(realisticOwnedPaths())

  // Skills runtime collapsed to a single directory line, no individual leaves.
  expect(entries).toContain('/.agents/')
  expect(entries.some((e) => e.includes('.agents/skills/'))).toBe(false)

  // Custom-agent files collapsed to their harness dirs, no per-file leaves.
  expect(entries).toContain('/.opencode/agents/')
  expect(entries).toContain('/.claude/agents/')
  expect(entries).toContain('/.codex/agents/')
  expect(entries).toContain('/.github/agents/')
  expect(entries.some((e) => e.endsWith('reviewbot.md'))).toBe(false)
  expect(entries.some((e) => e.endsWith('reviewbot.agent.md'))).toBe(false)
  expect(entries.some((e) => e.endsWith('reviewbot.toml'))).toBe(false)

  // Standalone lines stay verbatim apart from the leading anchor.
  for (const line of [
    '/CLAUDE.md',
    '/.claude/skills',
    '/.codex/config.toml',
    '/.mcp.json',
    '/.vscode/mcp.json',
    '/opencode.json',
    '/AGENTS.md',
    '/agentplan.lock.json',
    '/agentplan.schema.json',
  ]) {
    expect(entries).toContain(line)
  }

  // The whole set stays small and stable, not 80+ leaves.
  expect(entries.length).toBeLessThan(30)
})

test('every emitted entry is root-anchored with a leading slash', () => {
  // Root-anchoring is the over-ignore fix: a slashless `AGENTS.md` matches at any
  // depth (it would also ignore `.acme-workspace/AGENTS.md`), and a slashless
  // `.agents/` ignores every nested `.agents` dir. A leading `/` pins each
  // pattern to the repo root, the only thing this block owns.
  const entries = computeManagedGitignoreEntries(realisticOwnedPaths())

  expect(entries.length).toBeGreaterThan(0)
  for (const entry of entries) {
    expect(entry.startsWith('/')).toBe(true)
  }
})

test('a nested path with an ignored basename is not matched by the block', () => {
  // Concrete proof of the anchoring: the entries that would match a top-level
  // AGENTS.md or .agents/ must NOT match the same names nested under a
  // subdirectory. We assert on pattern shape (the entries are anchored), which
  // is exactly what git's pathspec semantics turn into "root-only".
  const entries = computeManagedGitignoreEntries(realisticOwnedPaths())

  const matchesAtAnyDepth = (entry: string): boolean => !entry.startsWith('/')
  const nestedAgentsMd = entries.filter(
    (e) => e.endsWith('AGENTS.md') && matchesAtAnyDepth(e),
  )

  const nestedAgentsDir = entries.filter(
    (e) => e.endsWith('.agents/') && matchesAtAnyDepth(e),
  )

  expect(nestedAgentsMd).toEqual([])
  expect(nestedAgentsDir).toEqual([])

  // And the anchored forms are present, so the root paths are still ignored.
  expect(entries).toContain('/AGENTS.md')
  expect(entries).toContain('/.agents/')
})

test('entries are sorted and de-duplicated', () => {
  const entries = computeManagedGitignoreEntries([
    '.agents/skills/b/SKILL.md',
    '.agents/skills/a/SKILL.md',
    '.claude/agents/two.md',
    '.claude/agents/one.md',
    'CLAUDE.md',
    'CLAUDE.md',
  ])

  expect(entries).toEqual([...entries].sort())
  expect(new Set(entries).size).toBe(entries.length)
  // The two skill leaves and the two custom-agent files each fold to one line.
  expect(entries.filter((e) => e === '/.agents/').length).toBe(1)
  expect(entries.filter((e) => e === '/.claude/agents/').length).toBe(1)
})

test('reconcile creates the block when .gitignore is absent', () => {
  expect(fs.existsSync(gitignorePath())).toBe(false)

  const result = reconcileManagedGitignore(rootDir, ['/.agents/', '/CLAUDE.md'])

  expect(result).toBe('reconciled')
  const content = gitignore()

  expect(content).toContain(BEGIN_MARKER)
  expect(content).toContain(END_MARKER)
  expect(content).toContain('/.agents/')
  expect(content).toContain('/CLAUDE.md')
})

test('the block includes /.github/agents/ (the exposure case)', () => {
  // .github/ is commonly un-ignored, so the Copilot custom-agent dir is the
  // path most at risk of being silently committed. It must be in the block,
  // root-anchored.
  const entries = computeManagedGitignoreEntries(realisticOwnedPaths())

  reconcileManagedGitignore(rootDir, entries)

  expect(gitignore()).toContain('/.github/agents/')
})

test('reconciling the same entries twice is byte-identical (idempotent)', () => {
  const entries = computeManagedGitignoreEntries(realisticOwnedPaths())

  reconcileManagedGitignore(rootDir, entries)
  const first = gitignore()

  reconcileManagedGitignore(rootDir, entries)
  const second = gitignore()

  expect(second).toBe(first)
})

test('content outside the markers is preserved verbatim', () => {
  const userLines = ['node_modules/', '*.log', '# my own comment']

  writeGitignore(`${userLines.join('\n')}\n`)

  reconcileManagedGitignore(rootDir, ['/.agents/', '/CLAUDE.md'])

  const content = gitignore()

  for (const line of userLines) {
    expect(content).toContain(line)
  }

  expect(content).toContain(BEGIN_MARKER)

  // A second reconcile still preserves the user lines and stays byte-stable.
  const firstPass = content

  reconcileManagedGitignore(rootDir, ['/.agents/', '/CLAUDE.md'])
  expect(gitignore()).toBe(firstPass)
})

test('an updated entry set replaces the block without touching user lines', () => {
  writeGitignore('node_modules/\n')

  reconcileManagedGitignore(rootDir, ['/.agents/', '/old-line'])
  expect(gitignore()).toContain('/old-line')

  reconcileManagedGitignore(rootDir, ['/.agents/', '/new-line'])
  const content = gitignore()

  expect(content).toContain('/new-line')
  expect(content).not.toContain('/old-line')
  expect(content).toContain('node_modules/')
})

test('reconcile with no entries strips the block', () => {
  writeGitignore('node_modules/\n')
  reconcileManagedGitignore(rootDir, ['/.agents/'])
  expect(gitignore()).toContain(BEGIN_MARKER)

  const result = reconcileManagedGitignore(rootDir, [])

  expect(result).toBe('stripped')
  const content = gitignore()

  expect(content).not.toContain(BEGIN_MARKER)
  expect(content).not.toContain(END_MARKER)
  expect(content).toContain('node_modules/')
})

test('strip removes the block and preserves user lines', () => {
  writeGitignore('node_modules/\n*.log\n')
  reconcileManagedGitignore(rootDir, ['/.agents/', '/CLAUDE.md'])

  const result = stripManagedGitignore(rootDir)

  expect(result).toBe('stripped')
  const content = gitignore()

  expect(content).not.toContain(BEGIN_MARKER)
  expect(content).not.toContain('/.agents/')
  expect(content).toContain('node_modules/')
  expect(content).toContain('*.log')
})

test('strip leaves an emptied .gitignore in place when only the block existed', () => {
  reconcileManagedGitignore(rootDir, ['/.agents/'])
  expect(fs.existsSync(gitignorePath())).toBe(true)

  stripManagedGitignore(rootDir)

  // The file is kept (clean owns file lifecycle); it is just emptied.
  expect(fs.existsSync(gitignorePath())).toBe(true)
  expect(gitignore().trim()).toBe('')
})

test('strip is a no-op when there is no managed block', () => {
  writeGitignore('node_modules/\n')
  const before = gitignore()
  const beforeMtime = fs.statSync(gitignorePath()).mtimeMs

  const result = stripManagedGitignore(rootDir)

  expect(result).toBe('unchanged')
  expect(gitignore()).toBe(before)
  // writeIfChanged skips the no-op, so the mtime is untouched.
  expect(fs.statSync(gitignorePath()).mtimeMs).toBe(beforeMtime)
})

test('strip is a no-op when there is no .gitignore at all', () => {
  expect(fs.existsSync(gitignorePath())).toBe(false)
  expect(stripManagedGitignore(rootDir)).toBe('unchanged')
  // No file is created by a strip that had nothing to do.
  expect(fs.existsSync(gitignorePath())).toBe(false)
})

// Fail-closed cases. These FAIL against the old first-BEGIN..first-END
// substring logic (which would delete content between a stray marker and the
// real one) and PASS against the line-based, exactly-one-pair parser.

test('a stray BEGIN above a real block: reconcile and strip leave the file untouched', () => {
  const userSecret = 'secrets.env'
  // A stray BEGIN (e.g. left by a merge) sits above the real well-formed block.
  // A user line lives BETWEEN the stray BEGIN and the real BEGIN: the substring
  // parser would treat [stray BEGIN .. real END] as one block and delete it.
  const content = [
    'node_modules/',
    BEGIN_MARKER, // stray, unpaired
    userSecret, // the line at risk
    BEGIN_MARKER, // real block start
    '/AGENTS.md',
    END_MARKER, // real block end
    '*.log',
    '',
  ].join('\n')

  writeGitignore(content)

  // Reconcile must refuse to touch the file and report malformed.
  const reconcileResult = reconcileManagedGitignore(rootDir, [
    '/AGENTS.md',
    '/CLAUDE.md',
  ])

  expect(reconcileResult).toBe('malformed')
  expect(gitignore()).toBe(content)
  // The user line between the markers survives byte-for-byte.
  expect(gitignore()).toContain(userSecret)

  // Strip must also refuse and report malformed; the file is unchanged.
  const stripResult = stripManagedGitignore(rootDir)

  expect(stripResult).toBe('malformed')
  expect(gitignore()).toBe(content)

  // And the shared scanner agrees it is malformed.
  expect(scanGitignoreBlock(rootDir)).toBe('malformed')
})

test('two well-formed blocks: fail closed, untouched, malformed', () => {
  const content = [
    BEGIN_MARKER,
    '/AGENTS.md',
    END_MARKER,
    'user-line-in-between',
    BEGIN_MARKER,
    '/CLAUDE.md',
    END_MARKER,
    '',
  ].join('\n')

  writeGitignore(content)

  expect(reconcileManagedGitignore(rootDir, ['/AGENTS.md'])).toBe('malformed')
  expect(stripManagedGitignore(rootDir)).toBe('malformed')
  expect(gitignore()).toBe(content)
  expect(gitignore()).toContain('user-line-in-between')
  expect(scanGitignoreBlock(rootDir)).toBe('malformed')
})

test('lone BEGIN (no END): fail closed, untouched', () => {
  const content = ['node_modules/', BEGIN_MARKER, '/AGENTS.md', ''].join('\n')

  writeGitignore(content)

  expect(reconcileManagedGitignore(rootDir, ['/AGENTS.md'])).toBe('malformed')
  expect(stripManagedGitignore(rootDir)).toBe('malformed')
  expect(gitignore()).toBe(content)
  expect(scanGitignoreBlock(rootDir)).toBe('malformed')
})

test('lone END (no BEGIN): fail closed, untouched', () => {
  const content = ['node_modules/', END_MARKER, '*.log', ''].join('\n')

  writeGitignore(content)

  expect(reconcileManagedGitignore(rootDir, ['/AGENTS.md'])).toBe('malformed')
  expect(stripManagedGitignore(rootDir)).toBe('malformed')
  expect(gitignore()).toBe(content)
  expect(scanGitignoreBlock(rootDir)).toBe('malformed')
})

test('END before BEGIN: fail closed, untouched', () => {
  const content = [
    'node_modules/',
    END_MARKER,
    'user-line',
    BEGIN_MARKER,
    '',
  ].join('\n')

  writeGitignore(content)

  expect(reconcileManagedGitignore(rootDir, ['/AGENTS.md'])).toBe('malformed')
  expect(stripManagedGitignore(rootDir)).toBe('malformed')
  expect(gitignore()).toBe(content)
  expect(gitignore()).toContain('user-line')
  expect(scanGitignoreBlock(rootDir)).toBe('malformed')
})

// Marker-as-text cases. A marker string embedded in a comment or a path line is
// NOT a managed marker; only a whole line equal to the marker counts.

test('marker text inside a longer comment is not treated as a marker', () => {
  // The user wrote a comment that happens to mention the marker text. With no
  // real block present, this is "absent": reconcile APPENDS a fresh block and
  // leaves the comment intact; nothing is mistaken for a boundary.
  const note = `# note: ${BEGIN_MARKER} is what agentplan writes`

  writeGitignore(`node_modules/\n${note}\n`)

  expect(scanGitignoreBlock(rootDir)).toBe('absent')
  const result = reconcileManagedGitignore(rootDir, ['/AGENTS.md'])

  expect(result).toBe('reconciled')

  const content = gitignore()

  // The user's comment survives verbatim and a real block was added below it.
  expect(content).toContain(note)
  expect(content).toContain(`${BEGIN_MARKER}\n/AGENTS.md\n${END_MARKER}`)
  // strip then removes only the real block, leaving the comment line.
  expect(stripManagedGitignore(rootDir)).toBe('stripped')
  expect(gitignore()).toContain(note)
  expect(gitignore()).not.toContain('/AGENTS.md')
})

test('a marker as a path line (indented or with trailing text) is not a marker', () => {
  // A line that merely contains the marker text but is not equal to it (leading
  // space, trailing content) is a normal ignore line, not a boundary.
  const indented = `  ${BEGIN_MARKER}`
  const withTrailing = `${END_MARKER} extra`

  writeGitignore(`${indented}\n${withTrailing}\n`)

  // Neither counts, so there is no managed block at all.
  expect(scanGitignoreBlock(rootDir)).toBe('absent')
  expect(stripManagedGitignore(rootDir)).toBe('unchanged')
  expect(gitignore()).toBe(`${indented}\n${withTrailing}\n`)
})

test('the real block is still handled when an unrelated marker-like comment exists elsewhere', () => {
  // A comment that mentions a marker as substring must not break handling of the
  // one real well-formed block.
  reconcileManagedGitignore(rootDir, ['/AGENTS.md', '/CLAUDE.md'])
  const withBlock = gitignore()

  // Prepend a comment that contains the END marker text as a substring.
  writeGitignore(`# see ${END_MARKER} below\n${withBlock}`)

  expect(scanGitignoreBlock(rootDir)).toBe('present')
  // Reconcile replaces the real block; the comment is preserved.
  reconcileManagedGitignore(rootDir, ['/new-only'])
  expect(gitignore()).toContain(`# see ${END_MARKER} below`)
  expect(gitignore()).toContain('/new-only')
  expect(gitignore()).not.toContain('/AGENTS.md')
})

// Byte-exact preservation: CRLF and missing trailing newline.

test('CRLF line endings outside the block are preserved byte-for-byte', () => {
  // A CRLF file with user lines above and below. The markers are written on CRLF
  // lines too (the user's editor uses CRLF), and the surrounding bytes must come
  // back exactly, with no LF normalization.
  const userAbove = 'node_modules/\r\n*.log\r\n'
  const userBelow = '# trailing user note\r\n.cache/\r\n'

  writeGitignore(userAbove + userBelow)

  reconcileManagedGitignore(rootDir, ['/AGENTS.md', '/CLAUDE.md'])

  const afterReconcile = gitignore()

  // Every original CRLF user line is still present verbatim.
  expect(afterReconcile).toContain('node_modules/\r\n*.log\r\n')
  expect(afterReconcile).toContain('# trailing user note\r\n.cache/\r\n')

  // Stripping restores the user's exact bytes (the block is removed cleanly).
  expect(stripManagedGitignore(rootDir)).toBe('stripped')
  const afterStrip = gitignore()

  expect(afterStrip).toContain('node_modules/\r\n*.log\r\n')
  expect(afterStrip).toContain('# trailing user note\r\n.cache/\r\n')
  // No stray LF-only line ending was introduced into the preserved content.
  expect(afterStrip).not.toMatch(/[^\r]\n\.cache\//)
})

test('a CRLF-terminated marker line is recognized (block round-trips)', () => {
  // The managed block itself written with CRLF terminators must be detected as a
  // well-formed block and strippable, so a CRLF repo is not seen as malformed.
  const block = [BEGIN_MARKER, '/AGENTS.md', END_MARKER].join('\r\n')

  writeGitignore(`node_modules/\r\n${block}\r\n`)

  expect(scanGitignoreBlock(rootDir)).toBe('present')
  expect(stripManagedGitignore(rootDir)).toBe('stripped')
  expect(gitignore()).toContain('node_modules/\r\n')
  expect(gitignore()).not.toContain('# BEGIN agentplan')
})

test('appending a block to a newline-terminated file keeps the final newline and stays idempotent', () => {
  // The real-repo case: a hand-maintained .gitignore that ends in a newline gets
  // the block appended. The result keeps a trailing newline (no churn, no noisy
  // "no newline at end of file" diff), and a second reconcile is byte-identical.
  writeGitignore('node_modules/\n/.agents/\n')

  reconcileManagedGitignore(rootDir, ['/AGENTS.md', '/CLAUDE.md'])
  const first = gitignore()

  expect(first.endsWith(`${END_MARKER}\n`)).toBe(true)
  expect(first).toBe(
    `node_modules/\n/.agents/\n\n${BEGIN_MARKER}\n/AGENTS.md\n/CLAUDE.md\n${END_MARKER}\n`,
  )

  reconcileManagedGitignore(rootDir, ['/AGENTS.md', '/CLAUDE.md'])
  expect(gitignore()).toBe(first)
})

test('reconcile on a no-trailing-newline file appends the block without a spurious final newline', () => {
  // The user's last line has NO trailing newline. The block is appended after a
  // single blank-line separator, and because the original lacked a final newline
  // the result also ends exactly at the END marker with none tacked on (the old
  // code always appended a final LF).
  writeGitignore('node_modules/\n*.log')

  reconcileManagedGitignore(rootDir, ['/AGENTS.md'])
  const content = gitignore()

  expect(content).toBe(
    `node_modules/\n*.log\n\n${BEGIN_MARKER}\n/AGENTS.md\n${END_MARKER}`,
  )
})

test('strip preserves a no-trailing-newline tail outside the block byte-for-byte', () => {
  // Block in the middle of a file whose last user line has NO trailing newline.
  // Strip must leave the suffix exactly, including the missing final newline.
  const content = `node_modules/\n${BEGIN_MARKER}\n/AGENTS.md\n${END_MARKER}\n*.log`

  writeGitignore(content)

  expect(stripManagedGitignore(rootDir)).toBe('stripped')
  // The END line's own terminator is consumed with the block (no stray blank),
  // and the trailing `*.log` keeps its missing final newline.
  expect(gitignore()).toBe('node_modules/\n*.log')
})

test('strip of a middle block does not leave a stray blank line where it sat', () => {
  // Regression for the END-terminator boundary: removing the block must not turn
  // the END line's newline into a blank line between the surrounding user lines.
  const content = `node_modules/\n${BEGIN_MARKER}\n/AGENTS.md\n${END_MARKER}\n*.log\n`

  writeGitignore(content)

  expect(stripManagedGitignore(rootDir)).toBe('stripped')
  expect(gitignore()).toBe('node_modules/\n*.log\n')
})

test('a block written at the very top (no prefix) strips back to clean content', () => {
  // Block at the start of the file, the user's content after a separating blank
  // line. Stripping consumes the block and its single separator blank, so the
  // file does not begin with a stray blank line, and the user content survives.
  const content = `${BEGIN_MARKER}\n/AGENTS.md\n${END_MARKER}\n\nnode_modules/\n`

  writeGitignore(content)

  expect(scanGitignoreBlock(rootDir)).toBe('present')
  expect(stripManagedGitignore(rootDir)).toBe('stripped')
  expect(gitignore()).toBe('node_modules/\n')
})
