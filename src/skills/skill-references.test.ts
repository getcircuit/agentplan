import { expect, test } from 'vitest'

import {
  skillReferenceAliases,
  skillReferenceMatchesPattern,
  skillReferencePattern,
  skillReferencePatternSpecificity,
} from './skill-references.ts'

test('reference patterns match exact repo and skill names', () => {
  expect(
    skillReferenceMatchesPattern(
      'frontend:vercel-react-best-practices',
      'frontend:vercel-react-best-practices',
    ),
  ).toBe(true)
  expect(
    skillReferenceMatchesPattern(
      'frontend:vercel-react-best-practices',
      'frontend:other',
    ),
  ).toBe(false)
})

test('reference patterns support wildcard repo and skill sides', () => {
  expect(skillReferenceMatchesPattern('frontend:project-router', '*:*')).toBe(
    true,
  )
  expect(
    skillReferenceMatchesPattern('frontend:project-router', '*:project-router'),
  ).toBe(true)
  expect(
    skillReferenceMatchesPattern('frontend:project-router', 'frontend:*'),
  ).toBe(true)
  expect(
    skillReferenceMatchesPattern(
      'frontend:project-router',
      'frontend:project-*',
    ),
  ).toBe(true)
  expect(
    skillReferenceMatchesPattern('frontend:sweet-potato', 'frontend:*-potato'),
  ).toBe(true)
  expect(
    skillReferenceMatchesPattern(
      'frontend:project-router',
      'front*:project-router',
    ),
  ).toBe(true)
  expect(
    skillReferenceMatchesPattern(
      'admin-console:project-router',
      'front*:project-router',
    ),
  ).toBe(false)
})

test('reference patterns support source path aliases with or without leading dot slash', () => {
  const sourcePath = 'frontend:.agents/skills/internal-router'
  const dottedSourcePath = 'frontend:./.agents/skills/internal-router'

  expect(
    skillReferenceMatchesPattern(sourcePath, 'frontend:.agents/skills/*'),
  ).toBe(true)
  expect(
    skillReferenceMatchesPattern(sourcePath, 'frontend:./.agents/skills/*'),
  ).toBe(true)
  expect(
    skillReferenceMatchesPattern(dottedSourcePath, 'frontend:.agents/skills/*'),
  ).toBe(true)
  expect(
    skillReferenceMatchesPattern(
      dottedSourcePath,
      'frontend:./.agents/skills/internal-*',
    ),
  ).toBe(true)
  expect(
    skillReferenceMatchesPattern(sourcePath, 'frontend:./agents/skills/*'),
  ).toBe(false)
})

test('reference aliases include short skill name and both source path forms', () => {
  expect(
    skillReferenceAliases({
      relativePath: '.agents/skills/internal-router',
      repoName: 'frontend',
      skillName: 'router',
    }),
  ).toEqual([
    'frontend:router',
    'frontend:.agents/skills/internal-router',
    'frontend:./.agents/skills/internal-router',
  ])
})

test('reference key schema requires a repo and value separated by colon', () => {
  expect(skillReferencePattern.test('*:*')).toBe(true)
  expect(skillReferencePattern.test('frontend:project-*')).toBe(true)
  expect(skillReferencePattern.test('frontend')).toBe(false)
  expect(skillReferencePattern.test('frontend:')).toBe(false)
  expect(skillReferencePattern.test(':project-router')).toBe(false)
})

test('reference specificity prefers more concrete patterns', () => {
  expect(
    skillReferencePatternSpecificity('frontend:project-router'),
  ).toBeGreaterThan(skillReferencePatternSpecificity('frontend:*'))
  expect(skillReferencePatternSpecificity('frontend:*-potato')).toBeGreaterThan(
    skillReferencePatternSpecificity('*:sweet-potato'),
  )
})
