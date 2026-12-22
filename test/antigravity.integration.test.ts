import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

import {
  makeHome,
  runDiscovering,
  writeHomeConfig,
} from './utils/home-fixtures.ts'

const instructions = '.gemini/GEMINI.md'
const skills = '.gemini/config/skills'
const mcp = '.gemini/config/mcp_config.json'
const remote = { url: 'https://example.com/mcp', headers: { 'X-Team': 'demo' } }

function configure(root: string) {
  fs.mkdirSync(path.join(root, 'skills/demo'), { recursive: true })
  fs.writeFileSync(
    path.join(root, 'skills/demo/SKILL.md'),
    '---\nname: demo\ndescription: Demo skill\n---\nDemo.\n',
  )
  fs.writeFileSync(path.join(root, 'rules.md'), 'Shared rule.\n')
  writeHomeConfig(root, {
    sources: { instructions: ['rules.md'], skills: { global: ['skills'] } },
    skills: { '*': 'enabled' },
    harnesses: { gemini: 'disabled', antigravity: 'enabled' },
    mcp: { remote, disabled: { enabled: false, command: 'ignored' } },
  })
}

function run(command: string, home: string, root = home) {
  const result = runDiscovering([command, '--json'], root, home)
  expect(result.status, result.stdout + result.stderr).toBe(0)
  return JSON.parse(result.stdout)
}

test('Antigravity uses the canonical project files without home bridges or MCP entries', () => {
  const home = makeHome()
  const project = path.join(home, 'project')
  configure(project)
  run('generate', home, project)

  expect(fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8')).toContain(
    'Shared rule.',
  )
  expect(
    fs.existsSync(path.join(project, '.agents/skills/demo/SKILL.md')),
  ).toBe(true)
  expect(fs.existsSync(path.join(project, 'GEMINI.md'))).toBe(false)
  expect(fs.existsSync(path.join(project, '.gemini'))).toBe(false)

  const listed = run('list', home, project)
  expect(listed.harnesses).toContainEqual(
    expect.objectContaining({
      id: 'antigravity',
      enabled: true,
      bridge: 'none',
      homeInstructions: null,
    }),
  )
  expect(listed.mcp.desiredHarnesses).not.toContain('antigravity')
  expect(run('doctor', home, project).diagnostics).toEqual([])

  // A matching user link in a project is outside the home config's ownership.
  fs.mkdirSync(path.join(project, '.gemini/config'), { recursive: true })
  fs.symlinkSync('../../.agents/skills', path.join(project, skills))
  run('generate', home, project)
  expect(fs.readlinkSync(path.join(project, skills))).toBe(
    '../../.agents/skills',
  )
})

test.each(['.gemini/config', '.gemini/antigravity'])(
  'detects only Antigravity from %s and doctor accepts the directory on its own',
  (directory) => {
    const home = makeHome()
    fs.mkdirSync(path.join(home, directory), { recursive: true })
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    fs.writeFileSync(path.join(project, 'rules.md'), 'Project rule.')
    writeHomeConfig(project, {
      sources: { instructions: ['rules.md'] },
      mcp: { remote },
    })

    run('generate', home, project)
    const { harnesses } = run('list', home, project)
    expect(
      harnesses.filter((entry: { detected: boolean }) => entry.detected),
    ).toEqual([expect.objectContaining({ id: 'antigravity', enabled: true })])
    expect(harnesses).toContainEqual(
      expect.objectContaining({ id: 'gemini', enabled: false }),
    )
    expect(fs.existsSync(path.join(project, 'GEMINI.md'))).toBe(false)
    expect(fs.existsSync(path.join(project, '.gemini/settings.json'))).toBe(
      false,
    )
    expect(run('doctor', home, project).diagnostics).toEqual([])
  },
)

test.each([undefined, '', ' \n\t'])(
  'initializes the Antigravity MCP file from %j when adding a server',
  (initial) => {
    const home = makeHome()
    configure(home)
    const file = path.join(home, mcp)
    if (initial !== undefined) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, initial)
    }

    run('generate', home)
    expect(fs.readFileSync(file, 'utf8')).toBe(
      JSON.stringify({ mcpServers: { remote } }, null, 2) + '\n',
    )
  },
)

test('leaves a blank Antigravity MCP file alone without servers to add', () => {
  const home = makeHome()
  const file = path.join(home, mcp)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, ' \n')
  writeHomeConfig(home, { sources: { instructions: [] } })

  run('generate', home)
  expect(fs.readFileSync(file, 'utf8')).toBe(' \n')
})

test('declines malformed non-empty Antigravity MCP files without changing them', () => {
  const home = makeHome()
  configure(home)
  const file = path.join(home, mcp)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const malformed = '{"mcpServers":'
  fs.writeFileSync(file, malformed)

  const result = runDiscovering(['generate', '--text'], home, home)
  expect(result.status, result.stderr).toBe(0)
  expect(result.stderr).toContain('mcp-owned-entry-write-declined')
  expect(fs.readFileSync(file, 'utf8')).toBe(malformed)
})

test('Antigravity alone reads home skills and shares the instruction claim while MCP edits preserve user entries', () => {
  const home = makeHome()
  configure(home)
  const userConfig = { mcpServers: { mine: { command: 'mine' } } }
  const configPath = path.join(home, mcp)
  fs.mkdirSync(path.dirname(configPath), { recursive: true })
  fs.writeFileSync(configPath, JSON.stringify(userConfig))

  run('generate', home)
  expect(fs.readFileSync(path.join(home, instructions), 'utf8')).toContain(
    'Shared rule.',
  )
  expect(fs.readlinkSync(path.join(home, skills))).toBe('../../.agents/skills')
  expect(fs.existsSync(path.join(home, skills, 'demo/SKILL.md'))).toBe(true)
  expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual({
    mcpServers: { ...userConfig.mcpServers, remote },
  })
  expect(fs.existsSync(path.join(home, '.gemini/settings.json'))).toBe(false)

  const listed = run('list', home)
  expect(listed.harnesses).toContainEqual(
    expect.objectContaining({
      id: 'antigravity',
      enabled: true,
      bridge: 'written',
      homeInstructions: 'written',
    }),
  )
  expect(listed.harnesses).toContainEqual(
    expect.objectContaining({
      id: 'gemini',
      enabled: false,
      homeInstructions: 'written',
    }),
  )
  expect(listed.mcp.materializedHarnesses).toEqual(['antigravity'])
  expect(run('doctor', home).diagnostics).toEqual([])
  run('clean', home)
  expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual(userConfig)
})

test('a user skills directory stays intact and generates a warning', () => {
  const home = makeHome()
  configure(home)
  fs.mkdirSync(path.join(home, skills), { recursive: true })
  fs.writeFileSync(path.join(home, skills, 'mine'), 'keep')
  const result = runDiscovering(['generate', '--text'], home, home)
  expect(result.status, result.stderr).toBe(0)
  expect(result.stderr).toContain(`${skills} is not agentplan's link`)
  expect(fs.readFileSync(path.join(home, skills, 'mine'), 'utf8')).toBe('keep')
})

test('a Gemini-only home source explains why the shared file cannot carry separate instructions', () => {
  const home = makeHome()
  fs.writeFileSync(path.join(home, 'rules.md'), 'Private rule.')
  writeHomeConfig(home, {
    harnesses: { gemini: 'enabled', antigravity: 'disabled' },
    sources: { instructions: [{ include: 'rules.md', harnesses: ['gemini'] }] },
  })

  const result = runDiscovering(['generate', '--text'], home, home)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain(
    'gemini shares .gemini/GEMINI.md with another harness, so this config cannot give gemini separate instructions.',
  )
  expect(result.stderr).toContain(
    'Harnesses you can name here: claude-code, copilot.',
  )
})

test('a home link keeps the shared instruction file after both harnesses are disabled', () => {
  const home = makeHome()
  fs.mkdirSync(path.join(home, '.codex'))
  fs.symlinkSync('../.gemini/GEMINI.md', path.join(home, '.codex/AGENTS.md'))
  fs.writeFileSync(path.join(home, 'rules.md'), 'Linked rule.')
  writeHomeConfig(home, {
    sources: { instructions: ['rules.md'] },
    harnesses: {
      codex: 'enabled',
      gemini: 'disabled',
      antigravity: 'disabled',
    },
  })

  run('generate', home)
  expect(
    fs.readFileSync(path.join(home, '.codex/AGENTS.md'), 'utf8'),
  ).toContain('Linked rule.')
})

test('the Gemini home file keeps one claim until its last reader is disabled', () => {
  const home = makeHome()
  for (const [gemini, antigravity] of [
    ['enabled', 'disabled'],
    ['disabled', 'enabled'],
    ['enabled', 'enabled'],
    ['disabled', 'disabled'],
  ]) {
    const rule = `Gemini ${gemini}, Antigravity ${antigravity}.`
    fs.writeFileSync(path.join(home, 'rules.md'), rule)
    writeHomeConfig(home, {
      sources: { instructions: ['rules.md'] },
      harnesses: { gemini, antigravity },
    })
    const result = runDiscovering(['generate', '--text'], home, home)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toBe('')
    const lock = JSON.parse(
      fs.readFileSync(path.join(home, 'agentplan.lock.json'), 'utf8'),
    )
    const claims = lock.artifacts.filter(
      (record: { path: string }) => record.path === instructions,
    )
    if (gemini === 'disabled' && antigravity === 'disabled') {
      expect(claims).toEqual([])
      expect(fs.existsSync(path.join(home, instructions))).toBe(false)
    } else {
      expect(claims).toEqual([
        expect.objectContaining({ id: 'instructions-home:gemini' }),
      ])
      expect(fs.readFileSync(path.join(home, instructions), 'utf8')).toContain(
        rule,
      )
    }
  }
})

test('disabling Antigravity removes only the skills link the lock recorded', () => {
  const setAntigravity = (home: string, antigravity: string) => {
    const configPath = path.join(home, 'agentplan.jsonc')
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    config.harnesses.antigravity = antigravity
    writeHomeConfig(home, config)
  }
  const skillsLink = (home: string) =>
    fs
      .lstatSync(path.join(home, skills), { throwIfNoEntry: false })
      ?.isSymbolicLink() ?? false

  const unclaimed = makeHome()
  configure(unclaimed)
  setAntigravity(unclaimed, 'disabled')
  fs.mkdirSync(path.join(unclaimed, '.gemini/config'), { recursive: true })
  fs.symlinkSync('../../.agents/skills', path.join(unclaimed, skills))
  run('generate', unclaimed)
  expect(fs.readlinkSync(path.join(unclaimed, skills))).toBe(
    '../../.agents/skills',
  )

  const claimed = makeHome()
  configure(claimed)
  run('generate', claimed)
  expect(skillsLink(claimed)).toBe(true)
  setAntigravity(claimed, 'disabled')
  run('generate', claimed)
  expect(skillsLink(claimed)).toBe(false)

  const retargeted = makeHome()
  configure(retargeted)
  run('generate', retargeted)
  fs.unlinkSync(path.join(retargeted, skills))
  fs.symlinkSync('../../my-skills', path.join(retargeted, skills))
  setAntigravity(retargeted, 'disabled')
  run('generate', retargeted)
  expect(fs.readlinkSync(path.join(retargeted, skills))).toBe('../../my-skills')
})

test('a link that both Gemini and Antigravity read is reported once', () => {
  const home = makeHome()
  fs.mkdirSync(path.join(home, '.gemini'))
  fs.symlinkSync('../AGENTS.md', path.join(home, instructions))
  fs.writeFileSync(path.join(home, 'rules.md'), 'Linked rule.')
  writeHomeConfig(home, {
    sources: { instructions: ['rules.md'] },
    harnesses: { gemini: 'enabled', antigravity: 'enabled' },
  })

  const result = runDiscovering(['generate', '--text'], home, home)
  expect(result.status, result.stderr).toBe(0)
  expect(
    (result.stdout + result.stderr).split(
      '.gemini/GEMINI.md links to AGENTS.md',
    ),
  ).toHaveLength(2)
  expect(fs.readFileSync(path.join(home, instructions), 'utf8')).toContain(
    'Linked rule.',
  )
})
