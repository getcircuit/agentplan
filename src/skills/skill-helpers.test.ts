import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'

import {
  classifyPreferenceKey,
  isMoreSpecific,
  listSkillDirectories,
  mergeSources,
  normalizeSources,
  parseSkillFile,
  preferenceKeyMatchesEntry,
  preferenceKeySpecificity,
  publicNameForFolderScopedSkill,
  resolveSourcePath,
  ruleKeyLabel,
  sourceKey,
  sourceOwner,
  wildcardMatches,
} from './skill-helpers.ts'

// FS-based test helpers

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { force: true, recursive: true })
  }
})

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-helpers-'))

  tempDirs.push(dir)

  return dir
}

// parseSkillFile

describe('parseSkillFile', () => {
  test('returns null fields when no frontmatter', () => {
    const result = parseSkillFile('Just a body')

    expect(result).toEqual({
      name: null,
      description: null,
      skillsets: [],
      body: 'Just a body',
    })
  })

  test('parses name and description from frontmatter', () => {
    const content = [
      '---',
      'name: my-skill',
      'description: A useful skill.',
      '---',
      '',
      'Body text here.',
    ].join('\n')

    const result = parseSkillFile(content)

    expect(result.name).toBe('my-skill')
    expect(result.description).toBe('A useful skill.')
    expect(result.body).toBe('\nBody text here.')
  })

  test('strips quotes from name and description', () => {
    const content = [
      '---',
      'name: "quoted-name"',
      "description: 'quoted desc'",
      '---',
      '',
      'Body.',
    ].join('\n')

    const result = parseSkillFile(content)

    expect(result.name).toBe('quoted-name')
    expect(result.description).toBe('quoted desc')
  })

  test('parses inline skillsets list', () => {
    const content = [
      '---',
      'name: test',
      'skillsets: [product-web, linear]',
      'description: desc',
      '---',
      '',
      'Body.',
    ].join('\n')

    const result = parseSkillFile(content)

    expect(result.skillsets).toEqual(['product-web', 'linear'])
  })

  test('parses block skillsets list', () => {
    const content = [
      '---',
      'name: test',
      'skillsets:',
      '  - product-web',
      '  - linear',
      'description: desc',
      '---',
      '',
      'Body.',
    ].join('\n')

    const result = parseSkillFile(content)

    expect(result.skillsets).toEqual(['product-web', 'linear'])
  })

  test('parses multiline description', () => {
    const content = [
      '---',
      'name: test',
      'description:',
      '  First line.',
      '  Second line.',
      '---',
      '',
      'Body.',
    ].join('\n')

    const result = parseSkillFile(content)

    expect(result.description).toBe('First line. Second line.')
  })
})

// normalizeSources

describe('normalizeSources', () => {
  test('returns empty arrays for falsy input', () => {
    expect(normalizeSources(null)).toEqual({ global: [], scoped: [] })
    expect(normalizeSources(undefined)).toEqual({ global: [], scoped: [] })
  })

  test('returns empty arrays for array input', () => {
    expect(normalizeSources([])).toEqual({ global: [], scoped: [] })
  })

  test('normalizes flat { global, scoped } shape', () => {
    const result = normalizeSources({
      global: ['a', 'b'],
      scoped: ['c'],
    })

    expect(result).toEqual({ global: ['a', 'b'], scoped: ['c'] })
  })

  test('filters non-string entries', () => {
    const result = normalizeSources({
      global: ['valid', 42, null, 'also-valid'],
      scoped: [true, 'ok'],
    })

    expect(result).toEqual({ global: ['valid', 'also-valid'], scoped: ['ok'] })
  })

  test('unwraps nested { skills: { global, scoped } } shape', () => {
    const result = normalizeSources({
      skills: { global: ['g1'], scoped: ['s1'] },
    })

    expect(result).toEqual({ global: ['g1'], scoped: ['s1'] })
  })

  test('unwraps nested { skills: { global, scoped } } and ignores sibling keys', () => {
    const result = normalizeSources({
      instructions: ['ignored'],
      skills: { global: ['g1'] },
    })

    expect(result).toEqual({ global: ['g1'], scoped: [] })
  })
})

// mergeSources

describe('mergeSources', () => {
  test('merges and deduplicates', () => {
    const left = { global: ['a', 'b'], scoped: ['c'] }
    const result = mergeSources(left, {
      global: ['b', 'd'],
      scoped: ['c', 'e'],
    })

    expect(result).toEqual({
      global: ['a', 'b', 'd'],
      scoped: ['c', 'e'],
    })
  })
})

// wildcardMatches

describe('wildcardMatches', () => {
  test('returns false for undefined skillName', () => {
    expect(wildcardMatches('*', undefined)).toBe(false)
    expect(wildcardMatches('prefix-*', undefined)).toBe(false)
  })

  test('* matches any defined name', () => {
    expect(wildcardMatches('*', 'anything')).toBe(true)
  })

  test('exact match without wildcard', () => {
    expect(wildcardMatches('my-skill', 'my-skill')).toBe(true)
    expect(wildcardMatches('my-skill', 'other')).toBe(false)
  })

  test('prefix wildcard', () => {
    expect(wildcardMatches('web-*', 'web-router')).toBe(true)
    expect(wildcardMatches('web-*', 'ios-router')).toBe(false)
  })
})

// isMoreSpecific

describe('isMoreSpecific', () => {
  test('any candidate beats null', () => {
    expect(isMoreSpecific('*', null)).toBe(true)
  })

  test('higher tier wins', () => {
    expect(isMoreSpecific('frontend:project-router', '*')).toBe(true)
    expect(isMoreSpecific('*', 'frontend:project-router')).toBe(false)
  })

  test('same tier uses pattern specificity', () => {
    expect(isMoreSpecific('frontend:project-*', 'frontend:*')).toBe(true)
    expect(isMoreSpecific('frontend:*', 'frontend:project-*')).toBe(false)
  })

  test('an exact skill key beats a whole-source disable regardless of length', () => {
    // The bulk "disable this source" writes source:<root>; re-enabling one skill
    // writes its exact namespace:path key. The exact key must always win, even
    // when the source string is longer (which would flip a naive char-count tie).
    const source = 'source:./skills/skills'
    const exact = 'frontend:demo'

    expect(source.length).toBeGreaterThan(exact.length)
    expect(isMoreSpecific(exact, source)).toBe(true)
    expect(isMoreSpecific(source, exact)).toBe(false)
  })

  test('a source disable still beats the global wildcard', () => {
    expect(isMoreSpecific('source:./skills/skills', '*')).toBe(true)
    expect(isMoreSpecific('*', 'source:./skills/skills')).toBe(false)
  })

  test('the cascade orders the layers: exact > skillset > name > namespace > source > *', () => {
    const ascending = [
      '*', // 0
      'source:./skills/skills', // 1
      'frontend:*', // 2  namespace default
      '*:.agents/skills/pr', // 3  cross-cutting name policy
      'skillset:product-web', // 4
      'frontend:demo', // 5  exact
    ]

    for (let i = 0; i < ascending.length - 1; i++) {
      const lower = ascending[i]
      const higher = ascending[i + 1]

      expect(isMoreSpecific(higher, lower)).toBe(true)
      expect(isMoreSpecific(lower, higher)).toBe(false)
    }
  })

  test('a cross-cutting name policy beats a namespace default (the pr case)', () => {
    // `*:.agents/skills/pr` (disable pr everywhere) must win over `libraries:*`
    // by layer, not by accident of string length.
    expect(isMoreSpecific('*:.agents/skills/pr', 'libraries:*')).toBe(true)
    expect(isMoreSpecific('libraries:*', '*:.agents/skills/pr')).toBe(false)
  })
})

// classifyPreferenceKey

describe('classifyPreferenceKey', () => {
  test('maps every key shape to its cascade kind', () => {
    expect(classifyPreferenceKey('*')).toBe('default')
    expect(classifyPreferenceKey('*:*')).toBe('default')
    expect(classifyPreferenceKey('source:x')).toBe('source')
    expect(classifyPreferenceKey('skillset:x')).toBe('skillset')
    expect(classifyPreferenceKey('frontend:*')).toBe('group')
    expect(classifyPreferenceKey('*:.agents/skills/pr')).toBe('cross-cutting')
    expect(classifyPreferenceKey('pr')).toBe('cross-cutting')
    expect(classifyPreferenceKey('frontend:pr')).toBe('exact')
  })

  test('the tier is derived from the kind, so `*` and `*:*` can never drift apart', () => {
    // The motivating bug: the old lossy UI copy mis-classified `*:*` as a
    // cross-cutting rule, disagreeing with the engine. Both are the default.
    expect(preferenceKeySpecificity('*:*')).toBe(0)
    expect(preferenceKeySpecificity('*:*')).toBe(preferenceKeySpecificity('*'))
  })

  test('ruleKeyLabel surfaces the salient token', () => {
    expect(ruleKeyLabel('frontend:*')).toBe('frontend')
    expect(ruleKeyLabel('*:.agents/skills/pr')).toBe('pr')
    expect(ruleKeyLabel('source:../skills')).toBe('skills')
  })
})

// publicNameForFolderScopedSkill

describe('publicNameForFolderScopedSkill', () => {
  test('prefixes when skill name differs from namespace', () => {
    expect(publicNameForFolderScopedSkill('frontend', 'router')).toBe(
      'frontend-router',
    )
  })

  test('keeps name when it equals namespace', () => {
    expect(publicNameForFolderScopedSkill('frontend', 'frontend')).toBe(
      'frontend',
    )
  })

  test('prefixes name when it already starts with namespace prefix', () => {
    expect(publicNameForFolderScopedSkill('frontend', 'frontend-router')).toBe(
      'frontend-frontend-router',
    )
  })
})

// sourceKey

describe('sourceKey', () => {
  test('formats as namespace:relativePath', () => {
    expect(sourceKey('frontend', 'skills/router')).toBe(
      'frontend:skills/router',
    )
  })
})

// sourceOwner

describe('sourceOwner', () => {
  test('global exposure uses first path segment as namespace', () => {
    const root = '/workspace'
    const result = sourceOwner(
      { rootDir: root },
      path.join(root, 'frontend', 'skills'),
      'global',
    )

    expect(result.namespace).toBe('frontend')
    expect(result.exposure).toBe('global')
  })

  test('global exposure uses "workspace" for dot-prefixed segments', () => {
    const root = '/workspace'
    const result = sourceOwner(
      { rootDir: root },
      path.join(root, '.workspace', 'skills'),
      'global',
    )

    expect(result.namespace).toBe('workspace')
  })

  test('scoped exposure uses first path segment as namespace', () => {
    const root = '/workspace'
    const result = sourceOwner(
      { rootDir: root },
      path.join(root, 'frontend', 'skills'),
      'scoped',
    )

    expect(result.namespace).toBe('frontend')
    expect(result.exposure).toBe('scoped')
  })

  test('scoped exposure falls back to "root" for flat paths', () => {
    const root = '/workspace'
    const result = sourceOwner({ rootDir: root }, root, 'scoped')

    expect(result.namespace).toBe('root')
  })

  test('global exposure falls back to basename for external dirs', () => {
    const root = '/workspace'
    const result = sourceOwner({ rootDir: root }, '/external/skills', 'global')

    expect(result.namespace).toBe('skills')
  })
})

// resolveSourcePath (FS-based)

describe('resolveSourcePath', () => {
  test('returns empty for non-existent path', () => {
    const root = makeTempDir()
    const result = resolveSourcePath({ rootDir: root }, 'nonexistent/path')

    expect(result).toEqual([])
  })

  test('returns directory when it exists', () => {
    const root = makeTempDir()
    const skillsDir = path.join(root, 'skills')

    fs.mkdirSync(skillsDir)
    const result = resolveSourcePath({ rootDir: root }, 'skills')

    expect(result).toEqual([skillsDir])
  })

  test('resolves single-segment glob', () => {
    const root = makeTempDir()

    fs.mkdirSync(path.join(root, 'frontend-client', 'skills'), {
      recursive: true,
    })
    fs.mkdirSync(path.join(root, 'ios-client', 'skills'), { recursive: true })
    fs.mkdirSync(path.join(root, 'docs'), { recursive: true })

    const result = resolveSourcePath({ rootDir: root }, '*-client/skills')

    expect(result).toEqual([
      path.join(root, 'frontend-client', 'skills'),
      path.join(root, 'ios-client', 'skills'),
    ])
  })

  test('skips dot-prefixed directories in glob', () => {
    const root = makeTempDir()

    fs.mkdirSync(path.join(root, '.hidden-client', 'skills'), {
      recursive: true,
    })
    fs.mkdirSync(path.join(root, 'frontend-client', 'skills'), {
      recursive: true,
    })

    const result = resolveSourcePath({ rootDir: root }, '*-client/skills')

    expect(result).toEqual([path.join(root, 'frontend-client', 'skills')])
  })

  test('skips symlinks', () => {
    const root = makeTempDir()
    const realDir = path.join(root, 'real-dir')

    fs.mkdirSync(realDir)
    fs.symlinkSync(realDir, path.join(root, 'linked-dir'))

    const result = resolveSourcePath({ rootDir: root }, 'linked-dir')

    expect(result).toEqual([])
  })

  test('includes dotted siblings and unrelated directories in sorted glob matches', () => {
    const root = makeTempDir()

    for (const name of ['app', 'app.docs', 'service', '.hidden']) {
      fs.mkdirSync(path.join(root, name, 'skills'), { recursive: true })
    }

    const result = resolveSourcePath({ rootDir: root }, '*/skills')

    expect(result).toEqual([
      path.join(root, 'app.docs', 'skills'),
      path.join(root, 'app', 'skills'),
      path.join(root, 'service', 'skills'),
    ])
    expect(resolveSourcePath({ rootDir: root }, 'app.docs/skills')).toEqual([
      path.join(root, 'app.docs', 'skills'),
    ])
  })

  test('includes a dotted directory when it has no matching sibling', () => {
    const root = makeTempDir()

    fs.mkdirSync(path.join(root, 'some.lib', 'skills'), { recursive: true })

    const result = resolveSourcePath({ rootDir: root }, '*/skills')

    expect(result).toEqual([path.join(root, 'some.lib', 'skills')])
  })
})

// listSkillDirectories (FS-based)

describe('listSkillDirectories', () => {
  test('returns empty for non-existent directory', () => {
    expect(listSkillDirectories('/nonexistent')).toEqual([])
  })

  test('finds directories containing SKILL.md', () => {
    const root = makeTempDir()
    const skillA = path.join(root, 'skill-a')
    const skillB = path.join(root, 'nested', 'skill-b')

    fs.mkdirSync(skillA)
    fs.writeFileSync(path.join(skillA, 'SKILL.md'), '---\nname: a\n---\nBody')
    fs.mkdirSync(skillB, { recursive: true })
    fs.writeFileSync(path.join(skillB, 'SKILL.md'), '---\nname: b\n---\nBody')

    const result = listSkillDirectories(root)

    expect(result.sort()).toEqual([skillA, skillB].sort())
  })

  test('stops recursion at SKILL.md boundaries', () => {
    const root = makeTempDir()
    const parent = path.join(root, 'parent')
    const child = path.join(parent, 'child')

    fs.mkdirSync(child, { recursive: true })
    fs.writeFileSync(path.join(parent, 'SKILL.md'), '---\nname: p\n---\nBody')
    fs.writeFileSync(path.join(child, 'SKILL.md'), '---\nname: c\n---\nBody')

    const result = listSkillDirectories(root)

    // Should find parent but NOT recurse into child
    expect(result).toEqual([parent])
  })
})

// preferenceKeyMatchesEntry

describe('preferenceKeyMatchesEntry', () => {
  test('matches skillset: keys', () => {
    expect(
      preferenceKeyMatchesEntry(
        'skillset:product-web',
        ['frontend:router'],
        ['product-web'],
        [],
      ),
    ).toBe(true)
  })

  test('does not match wrong skillset', () => {
    expect(
      preferenceKeyMatchesEntry(
        'skillset:product-ios',
        ['frontend:router'],
        ['product-web'],
        [],
      ),
    ).toBe(false)
  })

  test('matches source: prefix keys', () => {
    expect(
      preferenceKeyMatchesEntry(
        'source:frontend:skills',
        [],
        [],
        ['frontend:skills'],
      ),
    ).toBe(true)
  })

  test('matches namespace:skill pattern against sources', () => {
    expect(
      preferenceKeyMatchesEntry('frontend:router', ['frontend:router'], [], []),
    ).toBe(true)
  })
})
