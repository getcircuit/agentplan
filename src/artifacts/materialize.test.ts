import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { emptyOperations, materializeArtifacts } from './materialize.ts'
import { hashText } from '../validation.ts'

let rootDir = ''

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-artifacts-'))
})

afterEach(() => {
  fs.rmSync(rootDir, { force: true, recursive: true })
})

test('reports a byte-identical file write as unchanged and leaves its mtime alone', () => {
  const content = 'managed instructions\n'
  const filePath = path.join(rootDir, '.junie/guidelines.md')
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
  const originalMtime = fs.statSync(filePath).mtimeMs

  const operations = emptyOperations()
  operations.writes.push({
    rootRelativePath: '.junie/guidelines.md',
    content,
    previousContentHash: hashText(content),
  })

  const outcomes = materializeArtifacts({ operations, rootDir })

  expect(outcomes).toEqual([
    {
      rootRelativePath: '.junie/guidelines.md',
      operation: 'write',
      result: 'unchanged',
    },
  ])
  // The skipped write preserves the file's mtime, proving nothing was written.
  expect(fs.statSync(filePath).mtimeMs).toBe(originalMtime)
})

test('declines an operation whose path escapes the root, leaving the outside file untouched', () => {
  // Defense in depth: artifacts are parsed with a containment guard, but if an
  // escaping path ever reaches the executor (a regressed caller, a hand-edited
  // or corrupt lock), it must never write or unlink outside the workspace root.
  const outsideDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-outside-'),
  )
  const victimPath = path.join(outsideDir, 'victim.txt')
  const victimContent = 'do not touch\n'
  fs.writeFileSync(victimPath, victimContent)
  const escape = path.join('..', path.basename(outsideDir), 'victim.txt')

  try {
    const operations = emptyOperations()
    operations.removals.push({
      rootRelativePath: escape,
      previousContentHash: hashText(victimContent),
      prune: false,
    })
    operations.writes.push({
      rootRelativePath: escape,
      content: 'overwritten\n',
      previousContentHash: hashText(victimContent),
    })

    const outcomes = materializeArtifacts({ operations, rootDir })

    expect(outcomes.every((o) => o.result === 'declined')).toBe(true)
    // The file outside the root survives both the removal and the write.
    expect(fs.existsSync(victimPath)).toBe(true)
    expect(fs.readFileSync(victimPath, 'utf8')).toBe(victimContent)
  } finally {
    fs.rmSync(outsideDir, { force: true, recursive: true })
  }
})

test('writes a file whose content drifted from the desired bytes', () => {
  const previousContent = 'old instructions\n'
  const desiredContent = 'new instructions\n'
  const filePath = path.join(rootDir, 'AGENTS-copy.md')
  fs.writeFileSync(filePath, previousContent)

  const operations = emptyOperations()
  operations.writes.push({
    rootRelativePath: 'AGENTS-copy.md',
    content: desiredContent,
    previousContentHash: hashText(previousContent),
  })

  const outcomes = materializeArtifacts({ operations, rootDir })

  expect(outcomes).toEqual([
    {
      rootRelativePath: 'AGENTS-copy.md',
      operation: 'write',
      result: 'applied',
    },
  ])
  expect(fs.readFileSync(filePath, 'utf8')).toBe(desiredContent)
})

test('an applied write leaves no temp file behind', () => {
  // executeWrite goes through writeAtomic (temp file + rename). After a
  // successful write the temp sibling must be gone: a leftover .tmp-* file
  // would mean the rename never ran, i.e. the write was not atomic.
  const filePath = path.join(rootDir, 'managed.json')
  const operations = emptyOperations()
  operations.writes.push({
    rootRelativePath: 'managed.json',
    content: '{"ok":true}\n',
  })

  materializeArtifacts({ operations, rootDir })

  expect(fs.readFileSync(filePath, 'utf8')).toBe('{"ok":true}\n')
  const leftovers = fs
    .readdirSync(rootDir)
    .filter((name) => name.startsWith('managed.json.tmp-'))
  expect(leftovers).toEqual([])
})

test('reports a symlink already pointing at the desired target as unchanged', () => {
  const linkPath = path.join(rootDir, '.claude/skills/example')
  fs.mkdirSync(path.dirname(linkPath), { recursive: true })
  fs.symlinkSync('../../sources/example', linkPath)

  const operations = emptyOperations()
  operations.linkWrites.push({
    rootRelativePath: '.claude/skills/example',
    target: '../../sources/example',
    acceptedTargets: [],
  })

  const outcomes = materializeArtifacts({ operations, rootDir })

  expect(outcomes).toEqual([
    {
      rootRelativePath: '.claude/skills/example',
      operation: 'link',
      result: 'unchanged',
    },
  ])
  expect(fs.readlinkSync(linkPath)).toBe('../../sources/example')
})

test('declines a write whose file drifted from the proof since planning', () => {
  // The proof captured at plan time no longer matches the on-disk content (a
  // user edit landed between planning and materialization). The executor
  // leaves the file untouched and reports the decline, which the generate
  // report renders as a 'preserved' row.
  const plannedProof = hashText('content the planner saw\n')
  const driftedContent = 'content the user wrote afterward\n'
  const filePath = path.join(rootDir, 'CLAUDE.md')
  fs.writeFileSync(filePath, driftedContent)

  const operations = emptyOperations()
  operations.writes.push({
    rootRelativePath: 'CLAUDE.md',
    content: 'content the generator wants\n',
    previousContentHash: plannedProof,
  })

  const outcomes = materializeArtifacts({ operations, rootDir })

  expect(outcomes).toEqual([
    {
      rootRelativePath: 'CLAUDE.md',
      operation: 'write',
      result: 'declined',
    },
  ])
  expect(fs.readFileSync(filePath, 'utf8')).toBe(driftedContent)
})

test('declines a write whose ancestor is a symlink escaping the root', () => {
  // A workspace where a managed artifact's home directory is a symlink pointing
  // OUTSIDE the root (e.g. `.claude -> ~/.claude`). The path is lexically under
  // the root, so the lexical guard passes, but writing through the link would
  // land bytes outside the workspace. The write must be declined and the outside
  // directory left untouched.
  const outsideDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-escape-target-'),
  )
  try {
    fs.symlinkSync(outsideDir, path.join(rootDir, '.claude'))

    const operations = emptyOperations()
    operations.writes.push({
      rootRelativePath: '.claude/settings.json',
      content: '{"managed":true}\n',
    })

    const outcomes = materializeArtifacts({ operations, rootDir })

    expect(outcomes).toEqual([
      {
        rootRelativePath: '.claude/settings.json',
        operation: 'write',
        result: 'declined',
      },
    ])
    // Nothing was written through the link into the outside directory.
    expect(fs.existsSync(path.join(outsideDir, 'settings.json'))).toBe(false)
  } finally {
    fs.rmSync(outsideDir, { force: true, recursive: true })
  }
})

test('declines a managed symlink write whose ancestor escapes the root', () => {
  // Same escape, but for a managed symlink (the skills runtime case): a skills
  // home whose parent links outside the workspace must not get a link written
  // through it.
  const outsideDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-escape-link-'),
  )
  try {
    fs.symlinkSync(outsideDir, path.join(rootDir, '.agents'))

    const operations = emptyOperations()
    operations.linkWrites.push({
      rootRelativePath: '.agents/skills/example',
      target: '../../sources/example',
      acceptedTargets: [],
    })

    const outcomes = materializeArtifacts({ operations, rootDir })

    expect(outcomes).toEqual([
      {
        rootRelativePath: '.agents/skills/example',
        operation: 'link',
        result: 'declined',
      },
    ])
    expect(fs.existsSync(path.join(outsideDir, 'skills'))).toBe(false)
  } finally {
    fs.rmSync(outsideDir, { force: true, recursive: true })
  }
})

test('declines a write to a path the user replaced with a symlink', () => {
  // A managed file the user swapped for a symlink (even one whose target bytes
  // match the recorded hash) stays theirs: the write follows the removal path's
  // lstat reasoning and declines rather than clobbering the link.
  const targetFile = path.join(rootDir, 'real-target.md')
  const content = 'managed bytes\n'
  fs.writeFileSync(targetFile, content)
  const linkPath = path.join(rootDir, 'AGENTS.md')
  fs.symlinkSync('real-target.md', linkPath)

  const operations = emptyOperations()
  operations.writes.push({
    rootRelativePath: 'AGENTS.md',
    content: 'new managed bytes\n',
    previousContentHash: hashText(content),
  })

  const outcomes = materializeArtifacts({ operations, rootDir })

  expect(outcomes).toEqual([
    {
      rootRelativePath: 'AGENTS.md',
      operation: 'write',
      result: 'declined',
    },
  ])
  // The symlink and its target are both untouched.
  expect(fs.lstatSync(linkPath).isSymbolicLink()).toBe(true)
  expect(fs.readFileSync(targetFile, 'utf8')).toBe(content)
})

test('writes normally through a contained (within-root) symlinked ancestor', () => {
  // A symlinked ancestor that resolves to a real directory INSIDE the root is
  // fine: the realpath guard only rejects ancestors that escape the root.
  const realHome = path.join(rootDir, 'real-home')
  fs.mkdirSync(realHome, { recursive: true })
  fs.symlinkSync('real-home', path.join(rootDir, '.linked-home'))

  const operations = emptyOperations()
  operations.writes.push({
    rootRelativePath: '.linked-home/note.md',
    content: 'ok\n',
  })

  const outcomes = materializeArtifacts({ operations, rootDir })

  expect(outcomes).toEqual([
    {
      rootRelativePath: '.linked-home/note.md',
      operation: 'write',
      result: 'applied',
    },
  ])
  expect(fs.readFileSync(path.join(realHome, 'note.md'), 'utf8')).toBe('ok\n')
})

test('a linked→proxied flip never writes through a declined foreign symlink', () => {
  // The flip plan removes the old skill symlink, then writes the proxy package
  // files under that same path. Here the symlink is FOREIGN — the user pointed
  // it at another in-root directory — so the removal declines and the symlink
  // survives. Without the gate, the nested writes would land THROUGH the surviving
  // symlink into the user's target (parentRealpathWithinRoot lets an in-root
  // symlink pass). The writes must be declined and the user's directory untouched.
  const userTarget = path.join(rootDir, 'user-target')
  fs.mkdirSync(userTarget, { recursive: true })
  fs.writeFileSync(path.join(userTarget, 'keep.md'), 'user file\n')

  const skillDir = path.join(rootDir, '.agents/skills')
  fs.mkdirSync(skillDir, { recursive: true })
  // Foreign symlink: points at the user's in-root directory, not a managed target.
  fs.symlinkSync('../../user-target', path.join(skillDir, 'foo'))

  const operations = emptyOperations()
  operations.ensureDirs.push('.agents/skills/foo')
  operations.linkRemovals.push({
    rootRelativePath: '.agents/skills/foo',
    // The managed spelling we would have written; the foreign target is not here,
    // so the removal declines and the symlink stays the user's.
    acceptedTargets: ['../../sources/foo'],
  })
  operations.writes.push({
    rootRelativePath: '.agents/skills/foo/SKILL.md',
    content: 'proxy package\n',
  })

  const outcomes = materializeArtifacts({ operations, rootDir })

  const unlink = outcomes.find((o) => o.operation === 'unlink')
  const write = outcomes.find((o) => o.operation === 'write')
  expect(unlink?.result).toBe('declined')
  expect(write?.result).toBe('declined')

  // Nothing was written through the surviving symlink into the user's directory.
  expect(fs.existsSync(path.join(userTarget, 'SKILL.md'))).toBe(false)
  expect(fs.readdirSync(userTarget)).toEqual(['keep.md'])

  // The foreign symlink is left exactly as the user had it.
  expect(fs.readlinkSync(path.join(skillDir, 'foo'))).toBe('../../user-target')
})

test('declines a removal whose artifact ancestor is a symlink escaping the root, leaving the outside file untouched', () => {
  // A managed artifact whose HOME directory is a symlink pointing outside the
  // root (e.g. `.claude -> ~/.claude`). The artifact path is lexically under the
  // root, and the outside file's bytes match the recorded ledger hash, so the
  // lexical guard and the content proof both pass. lstat at the artifact path
  // would follow the symlinked ANCESTOR and resolve the outside file as a real
  // regular file, which without the ancestor guard would unlink it. The removal
  // must be declined and the outside file preserved.
  const outsideDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-rm-ancestor-'),
  )
  const victimPath = path.join(outsideDir, 'victim.txt')
  const victimContent = 'do not delete\n'
  fs.writeFileSync(victimPath, victimContent)
  try {
    fs.symlinkSync(outsideDir, path.join(rootDir, '.claude'))

    const operations = emptyOperations()
    operations.removals.push({
      rootRelativePath: '.claude/victim.txt',
      previousContentHash: hashText(victimContent),
      prune: false,
    })

    const outcomes = materializeArtifacts({ operations, rootDir })

    expect(outcomes).toEqual([
      {
        rootRelativePath: '.claude/victim.txt',
        operation: 'remove',
        result: 'declined',
      },
    ])
    // The file outside the root survives the would-be unlink.
    expect(fs.existsSync(victimPath)).toBe(true)
    expect(fs.readFileSync(victimPath, 'utf8')).toBe(victimContent)
  } finally {
    fs.rmSync(outsideDir, { force: true, recursive: true })
  }
})

test('declines a link removal whose ancestor is a symlink escaping the root, leaving the outside symlink untouched', () => {
  // The link-removal twin of the file-removal ancestor guard. A managed skill
  // link home (`.agents/skills`) is a symlink pointing OUTSIDE the root. A
  // planned unlink of `.agents/skills/victim` is lexically under root and the
  // outside symlink's target matches an accepted managed spelling, so both the
  // lexical guard and the target proof pass. readlink at the artifact path
  // follows the symlinked ANCESTOR and resolves an outside symlink that, without
  // the ancestor guard, would be unlinked. The removal must be declined and the
  // outside symlink preserved.
  const outsideDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-linkrm-ancestor-'),
  )
  const outsideSkillsDir = path.join(outsideDir, 'skills')
  fs.mkdirSync(outsideSkillsDir, { recursive: true })
  const victimLink = path.join(outsideSkillsDir, 'victim')
  const managedTarget = '../../sources/victim'
  fs.symlinkSync(managedTarget, victimLink)
  try {
    fs.mkdirSync(path.join(rootDir, '.agents'), { recursive: true })
    fs.symlinkSync(outsideSkillsDir, path.join(rootDir, '.agents/skills'))

    const operations = emptyOperations()
    operations.linkRemovals.push({
      rootRelativePath: '.agents/skills/victim',
      acceptedTargets: [managedTarget],
    })

    const outcomes = materializeArtifacts({ operations, rootDir })

    expect(outcomes).toEqual([
      {
        rootRelativePath: '.agents/skills/victim',
        operation: 'unlink',
        result: 'declined',
      },
    ])
    // The symlink outside the root survives the would-be unlink.
    expect(fs.lstatSync(victimLink).isSymbolicLink()).toBe(true)
    expect(fs.readlinkSync(victimLink)).toBe(managedTarget)
  } finally {
    fs.rmSync(outsideDir, { force: true, recursive: true })
  }
})

test('declines an ensureDirs entry under a symlinked ancestor escaping the root, creating nothing outside', () => {
  // `.agents -> /outside` makes ensureDirs(['.agents/skills']) lexically land
  // under the root while physically creating `/outside/skills`. The realpath
  // guard must refuse it so no directory is created outside the workspace.
  const outsideDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'agentplan-mkdir-ancestor-'),
  )
  try {
    fs.symlinkSync(outsideDir, path.join(rootDir, '.agents'))

    const operations = emptyOperations()
    operations.ensureDirs.push('.agents/skills')

    materializeArtifacts({ operations, rootDir })

    // Nothing was created through the link into the outside directory.
    expect(fs.existsSync(path.join(outsideDir, 'skills'))).toBe(false)
    expect(fs.readdirSync(outsideDir)).toEqual([])
  } finally {
    fs.rmSync(outsideDir, { force: true, recursive: true })
  }
})

test('retargets a managed symlink and reports it applied', () => {
  const linkPath = path.join(rootDir, '.claude/skills/example')
  fs.mkdirSync(path.dirname(linkPath), { recursive: true })
  fs.symlinkSync('../../old-sources/example', linkPath)

  const operations = emptyOperations()
  operations.linkWrites.push({
    rootRelativePath: '.claude/skills/example',
    target: '../../sources/example',
    acceptedTargets: ['../../old-sources/example'],
  })

  const outcomes = materializeArtifacts({ operations, rootDir })

  expect(outcomes).toEqual([
    {
      rootRelativePath: '.claude/skills/example',
      operation: 'link',
      result: 'applied',
    },
  ])
  expect(fs.readlinkSync(linkPath)).toBe('../../sources/example')
})

test('lands an executable write with the exec bits set', () => {
  const content = '#!/bin/sh\necho hi\n'
  const operations = emptyOperations()
  operations.writes.push({
    rootRelativePath: '.claude/statusline.sh',
    content,
    executable: true,
  })

  const outcomes = materializeArtifacts({ operations, rootDir })

  expect(outcomes).toEqual([
    {
      rootRelativePath: '.claude/statusline.sh',
      operation: 'write',
      result: 'applied',
    },
  ])
  const filePath = path.join(rootDir, '.claude/statusline.sh')
  expect(fs.statSync(filePath).mode & 0o111).toBe(0o111)
  // Only the exec bits ride along; the source's read/write bits are never
  // leaked, so the file lands at the fixed 0o755, not some copied mode.
  expect(fs.statSync(filePath).mode & 0o777).toBe(0o755)
})

test('reconciles a non-exec file with identical bytes back to executable and reports applied', () => {
  const content = '#!/bin/sh\necho hi\n'
  const filePath = path.join(rootDir, '.claude/statusline.sh')
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
  // The exec bit was lost (e.g. a core.fileMode=false checkout), but the bytes
  // are already correct — the unchanged short-circuit must still fix the mode.
  fs.chmodSync(filePath, 0o644)

  const operations = emptyOperations()
  operations.writes.push({
    rootRelativePath: '.claude/statusline.sh',
    content,
    executable: true,
    previousContentHash: hashText(content),
  })

  const outcomes = materializeArtifacts({ operations, rootDir })

  expect(outcomes).toEqual([
    {
      rootRelativePath: '.claude/statusline.sh',
      operation: 'write',
      result: 'applied',
    },
  ])
  expect(fs.statSync(filePath).mode & 0o111).toBe(0o111)
})

test('reports unchanged when identical bytes already carry the desired exec bits', () => {
  const content = '#!/bin/sh\necho hi\n'
  const filePath = path.join(rootDir, '.claude/statusline.sh')
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
  fs.chmodSync(filePath, 0o755)
  const originalMtime = fs.statSync(filePath).mtimeMs

  const operations = emptyOperations()
  operations.writes.push({
    rootRelativePath: '.claude/statusline.sh',
    content,
    executable: true,
    previousContentHash: hashText(content),
  })

  const outcomes = materializeArtifacts({ operations, rootDir })

  expect(outcomes).toEqual([
    {
      rootRelativePath: '.claude/statusline.sh',
      operation: 'write',
      result: 'unchanged',
    },
  ])
  // Nothing was touched, not even a chmod, so the mtime is preserved.
  expect(fs.statSync(filePath).mtimeMs).toBe(originalMtime)
})

test('leaves the mode at the default and never chmods when executable is undefined', () => {
  const content = 'managed instructions\n'
  const operations = emptyOperations()
  operations.writes.push({ rootRelativePath: 'AGENTS.md', content })

  const outcomes = materializeArtifacts({ operations, rootDir })

  expect(outcomes).toEqual([
    { rootRelativePath: 'AGENTS.md', operation: 'write', result: 'applied' },
  ])
  const filePath = path.join(rootDir, 'AGENTS.md')
  // No exec bit is ever introduced for the ordinary write path.
  expect(fs.statSync(filePath).mode & 0o111).toBe(0)

  // A second identical run still short-circuits to unchanged, exactly as before.
  const rerun = materializeArtifacts({
    operations: (() => {
      const ops = emptyOperations()
      ops.writes.push({
        rootRelativePath: 'AGENTS.md',
        content,
        previousContentHash: hashText(content),
      })
      return ops
    })(),
    rootDir,
  })
  expect(rerun[0].result).toBe('unchanged')
})

test('declines a write whose grandparent is a regular file instead of throwing', () => {
  // `.claude` is the user's regular file, so `.claude/hooks/x.sh` can have no home.
  fs.writeFileSync(path.join(rootDir, '.claude'), 'not a directory\n')
  const operations = emptyOperations()
  operations.ensureDirs.push('.claude/hooks')
  operations.writes.push({
    rootRelativePath: '.claude/hooks/x.sh',
    content: 'x\n',
  })
  operations.linkWrites.push({
    rootRelativePath: '.claude/skills/demo',
    target: '../../.agents/skills/demo',
    acceptedTargets: [],
  })

  expect(materializeArtifacts({ operations, rootDir })).toEqual([
    {
      rootRelativePath: '.claude/hooks/x.sh',
      operation: 'write',
      result: 'declined',
    },
    {
      rootRelativePath: '.claude/skills/demo',
      operation: 'link',
      result: 'declined',
    },
  ])
  expect(fs.readFileSync(path.join(rootDir, '.claude'), 'utf8')).toBe(
    'not a directory\n',
  )
})

test('declines a write under a dangling symlinked ancestor instead of throwing', () => {
  fs.symlinkSync('missing-target', path.join(rootDir, '.claude'))
  const operations = emptyOperations()
  operations.ensureDirs.push('.claude/hooks')
  operations.writes.push({
    rootRelativePath: '.claude/hooks/x.sh',
    content: 'x\n',
  })

  expect(materializeArtifacts({ operations, rootDir })).toEqual([
    {
      rootRelativePath: '.claude/hooks/x.sh',
      operation: 'write',
      result: 'declined',
    },
  ])
  expect(fs.readlinkSync(path.join(rootDir, '.claude'))).toBe('missing-target')
})
