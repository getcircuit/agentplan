import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'

import {
  bestPolicyMatch,
  classifyPreferenceKey,
  isMoreSpecific,
  listSkillDirectories,
  mergeSkillPreferences,
  mergeSources,
  normalizeSources,
  parseSkillFile,
  pathGlobKeyUnder,
  preferenceKeyMatches,
  publicNameForFolderScopedSkill,
  resolveSourcePath,
  ruleKeyLabel,
  scopeOfScopedSource,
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

// isMoreSpecific

describe('isMoreSpecific', () => {
  test('any candidate beats null', () => {
    expect(isMoreSpecific('*', null)).toBe(true)
  })

  test('same tier uses pattern specificity', () => {
    expect(isMoreSpecific('team-ask-*', 'team-*')).toBe(true)
    expect(isMoreSpecific('team-*', 'team-ask-*')).toBe(false)
  })

  test('an exact path key beats a name key, and a name key beats a path glob', () => {
    const exactPath = 'skills/skills/team-ask'
    const name = 'team-ask'
    const pathGlob = 'skills/skills/team-ask-extended/**'

    expect(isMoreSpecific(exactPath, name)).toBe(true)
    expect(isMoreSpecific(name, exactPath)).toBe(false)
    // The glob is longer, so only the tier keeps it below the name.
    expect(pathGlob.length).toBeGreaterThan(name.length)
    expect(isMoreSpecific(name, pathGlob)).toBe(true)
    expect(isMoreSpecific(pathGlob, name)).toBe(false)
  })

  test('the cascade orders the layers: path > skillset > name > path glob > *', () => {
    const ascending = [
      '*',
      'skills/skills/**',
      'team-ask',
      'skillset:product-web',
      'skills/skills/team-ask',
    ]

    for (let i = 0; i < ascending.length - 1; i++) {
      const lower = ascending[i]
      const higher = ascending[i + 1]

      expect(isMoreSpecific(higher, lower)).toBe(true)
      expect(isMoreSpecific(lower, higher)).toBe(false)
    }
  })
})

// classifyPreferenceKey

describe('classifyPreferenceKey', () => {
  test('maps every key shape to its cascade kind', () => {
    expect(classifyPreferenceKey('*')).toBe('default')
    expect(classifyPreferenceKey('shared/**')).toBe('path-glob')
    expect(classifyPreferenceKey('**')).toBe('path-glob')
    expect(classifyPreferenceKey('*/.agents/skills/pr')).toBe('path-glob')
    expect(classifyPreferenceKey('team-ask')).toBe('name')
    expect(classifyPreferenceKey('team-*')).toBe('name')
    expect(classifyPreferenceKey('skillset:x')).toBe('skillset')
    expect(classifyPreferenceKey('skills/skills/team-ask')).toBe('path')
  })

  test('ruleKeyLabel surfaces the salient token', () => {
    expect(ruleKeyLabel('*')).toBe('')
    expect(ruleKeyLabel('skillset:product-web')).toBe('product-web')
    expect(ruleKeyLabel('team-*')).toBe('team-*')
    expect(ruleKeyLabel('shared/**')).toBe('shared/**')
    expect(ruleKeyLabel('skills/skills/team-ask')).toBe('team-ask')
  })
})

// preferenceKeyMatches

describe('preferenceKeyMatches', () => {
  const skill = {
    name: 'team-ask',
    sourcePath: 'shared/skills/research/team-ask',
    skillsets: ['product-web'],
  }

  test('a path glob with ** reaches nested skill folders, * stays in one segment', () => {
    expect(preferenceKeyMatches('shared/**', skill)).toBe(true)
    expect(preferenceKeyMatches('shared/skills/**', skill)).toBe(true)
    expect(preferenceKeyMatches('shared/skills/*', skill)).toBe(false)
    expect(preferenceKeyMatches('shared/skills/*/team-ask', skill)).toBe(true)
  })

  test('a trailing /** selects the skill rooted at its base folder and the skills under it', () => {
    const atBase = { name: 'shared', sourcePath: 'shared', skillsets: [] }
    const below = { name: 'review', sourcePath: 'shared/review', skillsets: [] }
    const sibling = { name: 'other', sourcePath: 'sharedette', skillsets: [] }

    for (const key of ['shared/**', './shared/**']) {
      expect(preferenceKeyMatches(key, atBase)).toBe(true)
      expect(preferenceKeyMatches(key, below)).toBe(true)
      expect(preferenceKeyMatches(key, sibling)).toBe(false)
    }

    expect(preferenceKeyMatches('shared/*', atBase)).toBe(false)
  })

  test('an exact path key matches only that folder, ignoring a leading ./', () => {
    expect(preferenceKeyMatches('shared/skills/research/team-ask', skill)).toBe(
      true,
    )
    expect(
      preferenceKeyMatches('./shared/skills/research/team-ask', skill),
    ).toBe(true)
    expect(preferenceKeyMatches('shared/skills/research', skill)).toBe(false)
  })

  test('a path key with a leading ./ matches like the same key without it', () => {
    const pairs = [
      ['shared/skills/research/team-ask', './shared/skills/research/team-ask'],
      ['shared/**', './shared/**'],
      ['*/skills/research/team-ask', './*/skills/research/team-ask'],
    ]

    for (const [bare, dotted] of pairs) {
      expect(preferenceKeyMatches(dotted, skill)).toBe(
        preferenceKeyMatches(bare, skill),
      )
      expect(classifyPreferenceKey(dotted)).toBe(classifyPreferenceKey(bare))
      // Neither form outranks the other, so the first declared wins.
      expect(isMoreSpecific(dotted, bare)).toBe(false)
      expect(isMoreSpecific(bare, dotted)).toBe(false)
      expect(
        bestPolicyMatch({ [dotted]: 'disabled', [bare]: 'enabled' }, skill),
      ).toEqual({ pattern: dotted, enabled: 'disabled' })
    }
  })

  test('a name key matches the public name, with * globbing within it', () => {
    expect(preferenceKeyMatches('team-ask', skill)).toBe(true)
    expect(preferenceKeyMatches('team-*', skill)).toBe(true)
    expect(preferenceKeyMatches('*-ask', skill)).toBe(true)
    expect(preferenceKeyMatches('team', skill)).toBe(false)
  })

  test('a skillset key matches skills declaring that skillset', () => {
    expect(preferenceKeyMatches('skillset:product-web', skill)).toBe(true)
    expect(preferenceKeyMatches('skillset:product-ios', skill)).toBe(false)
  })

  test('a skill from a source outside the project root is matched by its ../ path', () => {
    const outside = {
      name: 'shared',
      sourcePath: '../shared/skills/shared',
      skillsets: [],
    }

    expect(preferenceKeyMatches('../shared/skills/shared', outside)).toBe(true)
    expect(preferenceKeyMatches('../shared/**', outside)).toBe(true)
    expect(preferenceKeyMatches('shared/**', outside)).toBe(false)
  })
})

describe('bestPolicyMatch', () => {
  const review = { name: 'review', sourcePath: 'shared/review', skillsets: [] }

  test('** is the broadest path glob, so a narrower path glob beats it', () => {
    expect(
      bestPolicyMatch({ 'shared/**': 'disabled', '**': 'enabled' }, review),
    ).toEqual({ pattern: 'shared/**', enabled: 'disabled' })
    expect(
      bestPolicyMatch({ '**': 'enabled', 'shared/**': 'disabled' }, review),
    ).toEqual({ pattern: 'shared/**', enabled: 'disabled' })
  })

  test('an exact name beats a name glob in either declaration order', () => {
    for (const preferences of [
      { 'review*': 'disabled', review: 'enabled' },
      { review: 'enabled', 'review*': 'disabled' },
    ]) {
      expect(bestPolicyMatch(preferences, review)).toEqual({
        pattern: 'review',
        enabled: 'enabled',
      })
    }
  })

  test('a one-folder path glob beats a ** glob with the same prefix in either order', () => {
    for (const preferences of [
      { 'shared/**': 'disabled', 'shared/*': 'enabled' },
      { 'shared/*': 'enabled', 'shared/**': 'disabled' },
    ]) {
      expect(bestPolicyMatch(preferences, review)).toEqual({
        pattern: 'shared/*',
        enabled: 'enabled',
      })
    }
  })

  test('./** and ** select a skill at the project root', () => {
    const atRoot = { name: 'root', sourcePath: '', skillsets: [] }

    expect(preferenceKeyMatches('./**', atRoot)).toBe(true)
    expect(preferenceKeyMatches('**', atRoot)).toBe(true)
    expect(preferenceKeyMatches(pathGlobKeyUnder(''), atRoot)).toBe(true)
  })
})

describe('mergeSkillPreferences', () => {
  test("the user's path key beats the base's in every ./ spelling combination", () => {
    const skill = {
      name: 'review',
      sourcePath: 'shared/review',
      skillsets: [],
    }
    const spellings = [
      ['./shared/**', 'shared/**'],
      ['shared/**', './shared/**'],
      ['./shared/**', './shared/**'],
      ['shared/**', 'shared/**'],
    ]

    for (const [baseKey, userKey] of spellings) {
      const merged = mergeSkillPreferences(
        { [baseKey]: 'disabled' },
        { [userKey]: 'enabled' },
      )

      expect(merged).toEqual({ [userKey]: 'enabled' })
      expect(bestPolicyMatch(merged, skill)).toEqual({
        pattern: userKey,
        enabled: 'enabled',
      })
    }
  })
})

describe('pathGlobKeyUnder', () => {
  test('selects everything under a folder, and ./** for the project root', () => {
    expect(pathGlobKeyUnder('skills/skills')).toBe('skills/skills/**')
    expect(pathGlobKeyUnder('')).toBe('./**')
  })
})

// publicNameForFolderScopedSkill

describe('publicNameForFolderScopedSkill', () => {
  test('prefixes when skill name differs from the scope', () => {
    expect(publicNameForFolderScopedSkill('frontend', 'router')).toBe(
      'frontend-router',
    )
  })

  test('keeps name when it equals the scope', () => {
    expect(publicNameForFolderScopedSkill('frontend', 'frontend')).toBe(
      'frontend',
    )
  })

  test('prefixes name when it already starts with the scope prefix', () => {
    expect(publicNameForFolderScopedSkill('frontend', 'frontend-router')).toBe(
      'frontend-frontend-router',
    )
  })
})

// scopeOfScopedSource

describe('scopeOfScopedSource', () => {
  test('a scoped source is scoped to the first folder of its path', () => {
    const root = '/workspace'

    expect(
      scopeOfScopedSource(
        { rootDir: root },
        path.join(root, 'frontend', '.agents', 'skills'),
      ),
    ).toBe('frontend')
  })

  test('a source directly under the root or a dot folder is scoped to root', () => {
    const root = '/workspace'

    expect(scopeOfScopedSource({ rootDir: root }, root)).toBe('root')
    expect(
      scopeOfScopedSource({ rootDir: root }, path.join(root, '.agents', 'x')),
    ).toBe('root')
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
