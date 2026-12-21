import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, test } from 'vitest'

import { GENERATED_HEADER } from '../src/instructions.ts'
import { isCaseInsensitiveFilesystem } from '../src/paths.ts'
import {
  makeHome,
  runDiscovering,
  writeHomeConfig,
} from './utils/home-fixtures.ts'

// A config in the home folder writes each agent's user-level instruction file.
// Each test runs the real CLI with HOME pointed at a fresh temporary folder.
describe('home placement', () => {
  test("a home config writes each agent's own home instruction file and no shared one", () => {
    const home = makeHome()

    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    writeHomeConfig(home, {
      sources: { instructions: ['rules.md'] },
      harnesses: {
        'claude-code': 'enabled',
        codex: 'enabled',
        gemini: 'enabled',
        opencode: 'enabled',
        junie: 'enabled',
        cursor: 'enabled',
        copilot: 'enabled',
        pi: 'enabled',
      },
    })

    const result = runDiscovering(['generate', '--text'], home, home)
    const userLevelSection = result.stdout
      .split('User-level instruction files:')[1]
      ?.split('\n\n')[0]

    expect(result.status, result.stderr).toBe(0)
    expect(userLevelSection).toContain('.codex/AGENTS.md')
    expect(result.stdout.split('Bridges:')[1] ?? '').not.toContain(
      '.codex/AGENTS.md',
    )
    for (const homeFile of [
      '.claude/CLAUDE.md',
      '.codex/AGENTS.md',
      '.gemini/GEMINI.md',
      '.config/opencode/AGENTS.md',
      '.junie/AGENTS.md',
      '.copilot/copilot-instructions.md',
      '.pi/agent/AGENTS.md',
    ]) {
      expect(
        fs.readFileSync(path.join(home, homeFile), 'utf8'),
        homeFile,
      ).toContain('Home rule.')
    }
    for (const projectFile of [
      'AGENTS.md',
      'CLAUDE.md',
      'GEMINI.md',
      '.junie/guidelines.md',
    ]) {
      expect(fs.existsSync(path.join(home, projectFile)), projectFile).toBe(
        false,
      )
    }
    expect(result.stderr).toMatch(
      /^Note: Cursor has no user-level instruction file on disk, so this config writes no instructions for it\.$/m,
    )

    const doctor = runDiscovering(['doctor', '--text'], home, home)

    expect(doctor.status, doctor.stdout + doctor.stderr).toBe(0)
  })

  test('a home config removes the shared home files agentplan wrote before and keeps a hand-written one', () => {
    const home = makeHome()
    const elsewhere = path.join(path.dirname(home), 'elsewhere')

    fs.mkdirSync(elsewhere)
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(path.join(home, 'GEMINI.md'), 'My own Gemini notes.\n')
    writeHomeConfig(home, {
      sources: { instructions: ['rules.md'] },
      harnesses: { 'claude-code': 'enabled', gemini: 'enabled' },
    })

    // With HOME pointed elsewhere, the same folder is an ordinary project, so
    // this run writes the shared ~/AGENTS.md and ~/CLAUDE.md.
    expect(runDiscovering(['generate', '--text'], home, elsewhere).status).toBe(
      0,
    )
    expect(fs.existsSync(path.join(home, 'CLAUDE.md'))).toBe(true)

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(fs.existsSync(path.join(home, 'AGENTS.md'))).toBe(false)
    expect(fs.existsSync(path.join(home, 'CLAUDE.md'))).toBe(false)
    expect(fs.readFileSync(path.join(home, 'GEMINI.md'), 'utf8')).toBe(
      'My own Gemini notes.\n',
    )
    expect(
      fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8'),
    ).toContain('Home rule.')
    expect(
      fs.readFileSync(path.join(home, '.gemini', 'GEMINI.md'), 'utf8'),
    ).toContain('Home rule.')
  })

  test('a home config keeps a shared file that your own home link reads', () => {
    const home = makeHome()
    const elsewhere = path.join(path.dirname(home), 'elsewhere')

    fs.mkdirSync(elsewhere)
    fs.mkdirSync(path.join(home, '.claude'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    writeHomeConfig(home, {
      sources: { instructions: ['rules.md'] },
      harnesses: { 'claude-code': 'enabled' },
    })
    // An earlier setup: agentplan wrote ~/CLAUDE.md, and the user linked
    // ~/.claude/CLAUDE.md to it.
    expect(runDiscovering(['generate', '--text'], home, elsewhere).status).toBe(
      0,
    )
    fs.symlinkSync('../CLAUDE.md', path.join(home, '.claude', 'CLAUDE.md'))

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toMatch(
      /^Note: \S*\.claude\/CLAUDE\.md links to CLAUDE\.md, so agentplan keeps CLAUDE\.md instead of removing it\. To have agentplan write \S*\.claude\/CLAUDE\.md itself, remove the link and run agentplan generate\.$/m,
    )
    expect(
      fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8'),
    ).toContain('Home rule.')
    expect(
      fs.lstatSync(path.join(home, '.claude', 'CLAUDE.md')).isSymbolicLink(),
    ).toBe(true)
    expect(fs.existsSync(path.join(home, 'AGENTS.md'))).toBe(false)
  })

  test("a home config keeps another agent's file that a link reads, and warns when its text differs", () => {
    const home = makeHome()
    const writeConfig = (claude: string) => {
      writeHomeConfig(home, {
        sources: {
          instructions: [
            'rules.md',
            { include: 'claude-rules.md', harnesses: ['claude-code'] },
          ],
        },
        harnesses: { 'claude-code': claude, codex: 'enabled' },
      })
    }

    fs.mkdirSync(path.join(home, '.claude'))
    fs.mkdirSync(path.join(home, '.codex'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(path.join(home, 'claude-rules.md'), 'Claude-only rule.\n')
    fs.symlinkSync(
      '../.claude/CLAUDE.md',
      path.join(home, '.codex', 'AGENTS.md'),
    )
    writeConfig('enabled')

    const shared = runDiscovering(['generate', '--text'], home, home)

    expect(shared.status, shared.stderr).toBe(0)
    expect(shared.stderr).toContain(
      "Codex reads .claude/CLAUDE.md through the link at .codex/AGENTS.md, but that file holds Claude Code's instructions, not Codex's.",
    )

    const doctor = runDiscovering(['doctor', '--json'], home, home)

    expect(
      (
        JSON.parse(doctor.stdout) as { diagnostics: { code: string }[] }
      ).diagnostics.map((diagnostic) => diagnostic.code),
    ).toContain('home-instructions-link-mismatch')

    writeConfig('disabled')

    const codexOnly = runDiscovering(['generate', '--text'], home, home)
    const codexReads = fs.readFileSync(
      path.join(home, '.codex', 'AGENTS.md'),
      'utf8',
    )

    expect(codexOnly.status, codexOnly.stderr).toBe(0)
    expect(codexReads).toContain('Home rule.')
    expect(codexReads).not.toContain('Claude-only rule.')
    expect(codexOnly.stderr).not.toContain('Codex reads')
  })

  test('doctor at home does not call an AGENTS.md stale that generate leaves alone', () => {
    const home = makeHome()

    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    writeHomeConfig(home, {
      sources: { instructions: ['rules.md'] },
      harnesses: { codex: 'enabled' },
    })
    expect(runDiscovering(['generate', '--text'], home, home).status).toBe(0)
    // Left from another setup: generated-looking, but this lock has no claim.
    fs.writeFileSync(
      path.join(home, 'AGENTS.md'),
      `${GENERATED_HEADER}\n\nOld rule.\n`,
    )

    const generate = runDiscovering(['generate', '--text'], home, home)
    const doctor = runDiscovering(['doctor', '--text'], home, home)

    expect(generate.status, generate.stderr).toBe(0)
    expect(fs.readFileSync(path.join(home, 'AGENTS.md'), 'utf8')).toContain(
      'Old rule.',
    )
    expect(doctor.stdout + doctor.stderr).not.toContain('out of sync')
    expect(doctor.status, doctor.stdout + doctor.stderr).toBe(0)
  })

  test('doctor at home accepts an AGENTS.md that a link keeps with its reader text', () => {
    const home = makeHome()

    fs.mkdirSync(path.join(home, '.copilot'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(path.join(home, 'copilot-rules.md'), 'Copilot rule.\n')
    fs.symlinkSync(
      '../AGENTS.md',
      path.join(home, '.copilot', 'copilot-instructions.md'),
    )
    writeHomeConfig(home, {
      sources: {
        instructions: [
          'rules.md',
          { include: 'copilot-rules.md', harnesses: ['copilot'] },
        ],
      },
      harnesses: { copilot: 'enabled' },
    })
    expect(runDiscovering(['generate', '--text'], home, home).status).toBe(0)

    const doctor = runDiscovering(['doctor', '--text'], home, home)

    expect(doctor.stdout + doctor.stderr).not.toContain('out of sync')
    expect(doctor.status, doctor.stdout + doctor.stderr).toBe(0)
  })

  test('a home file linked to the shared AGENTS.md gets the text meant for its agent', () => {
    const home = makeHome()

    fs.mkdirSync(path.join(home, '.copilot'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(path.join(home, 'copilot-rules.md'), 'Copilot rule.\n')
    fs.symlinkSync(
      '../AGENTS.md',
      path.join(home, '.copilot', 'copilot-instructions.md'),
    )
    writeHomeConfig(home, {
      sources: {
        instructions: [
          'rules.md',
          { include: 'copilot-rules.md', harnesses: ['copilot'] },
        ],
      },
      harnesses: { copilot: 'enabled' },
    })

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(fs.readFileSync(path.join(home, 'AGENTS.md'), 'utf8')).toContain(
      'Copilot rule.',
    )
    expect(result.stderr).not.toContain('Copilot reads')
  })

  test('two agents linked to one home file with different text get only the shared text and a warning', () => {
    const home = makeHome()

    fs.mkdirSync(path.join(home, '.copilot'))
    fs.mkdirSync(path.join(home, '.codex'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(path.join(home, 'copilot-rules.md'), 'Copilot rule.\n')
    fs.symlinkSync(
      '../AGENTS.md',
      path.join(home, '.copilot', 'copilot-instructions.md'),
    )
    fs.symlinkSync('../AGENTS.md', path.join(home, '.codex', 'AGENTS.md'))
    writeHomeConfig(home, {
      sources: {
        instructions: [
          'rules.md',
          { include: 'copilot-rules.md', harnesses: ['copilot'] },
        ],
      },
      harnesses: { copilot: 'enabled', codex: 'enabled' },
    })

    const result = runDiscovering(['generate', '--text'], home, home)
    const agentsMd = fs.readFileSync(path.join(home, 'AGENTS.md'), 'utf8')

    expect(result.status, result.stderr).toBe(0)
    expect(agentsMd).toContain('Home rule.')
    expect(agentsMd).not.toContain('Copilot rule.')
    expect(result.stderr).toContain(
      "GitHub Copilot reads AGENTS.md through the link at .copilot/copilot-instructions.md, but that file holds only the text every agent gets, not GitHub Copilot's.",
    )
    expect(result.stderr).not.toContain('Codex reads')
  })

  test('a home config keeps a shared AGENTS.md that home links reach through another link', () => {
    const home = makeHome()
    const elsewhere = path.join(path.dirname(home), 'elsewhere')

    fs.mkdirSync(elsewhere)
    fs.mkdirSync(path.join(home, '.agents'))
    fs.mkdirSync(path.join(home, '.codex'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    writeHomeConfig(home, {
      sources: { instructions: ['rules.md'] },
      harnesses: { codex: 'enabled' },
    })
    expect(runDiscovering(['generate', '--text'], home, elsewhere).status).toBe(
      0,
    )
    // ~/.codex/AGENTS.md -> ~/.agents/AGENTS.md -> ~/AGENTS.md
    fs.symlinkSync('../AGENTS.md', path.join(home, '.agents', 'AGENTS.md'))
    fs.symlinkSync(
      '../.agents/AGENTS.md',
      path.join(home, '.codex', 'AGENTS.md'),
    )

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(
      fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'),
    ).toContain('Home rule.')
  })

  test('a home config cannot read a home instruction file it writes as a source', () => {
    const home = makeHome()

    fs.mkdirSync(path.join(home, '.codex'))
    fs.writeFileSync(path.join(home, '.codex', 'AGENTS.md'), 'Old notes.\n')
    writeHomeConfig(home, {
      sources: { instructions: ['.codex/AGENTS.md'] },
      harnesses: { codex: 'enabled' },
    })

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status).not.toBe(0)
    expect(result.stdout + result.stderr).toContain('.codex/AGENTS.md')
    expect(
      fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'),
    ).toBe('Old notes.\n')
  })

  test('a home config takes over a home file it copied there through harnessFiles', () => {
    const home = makeHome()
    const elsewhere = path.join(path.dirname(home), 'elsewhere')
    const writeConfig = (harnessFiles: unknown[]) => {
      writeHomeConfig(home, {
        sources: { instructions: ['rules.md'], harnessFiles },
        harnesses: { codex: 'enabled' },
      })
    }

    fs.mkdirSync(elsewhere)
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    fs.writeFileSync(path.join(home, 'codex-notes.md'), 'Copied notes.\n')
    writeConfig([{ from: 'codex-notes.md', to: '.codex/AGENTS.md' }])
    // The documented recipe before home placement existed.
    expect(runDiscovering(['generate', '--text'], home, elsewhere).status).toBe(
      0,
    )
    writeConfig([])

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(result.stdout + result.stderr).not.toContain(
      'was not written by agentplan',
    )
    expect(
      fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'),
    ).toContain('Home rule.')
    expect(runDiscovering(['generate', '--text'], home, home).stdout).toContain(
      'No changes.',
    )

    const lock = JSON.parse(
      fs.readFileSync(path.join(home, 'agentplan.lock.json'), 'utf8'),
    ) as { artifacts: { id: string; path: string }[] }

    expect(
      lock.artifacts
        .filter((record) => record.path === '.codex/AGENTS.md')
        .map((record) => record.id),
    ).toEqual(['instructions-home:codex'])
    expect(runDiscovering(['doctor', '--text'], home, home).status).toBe(0)
  })

  test.runIf(isCaseInsensitiveFilesystem(os.tmpdir()))(
    'a home config takes over a copy it made under another letter case of a home file',
    () => {
      const home = makeHome()
      const elsewhere = path.join(path.dirname(home), 'elsewhere')
      const writeConfig = (harnessFiles: unknown[]) => {
        writeHomeConfig(home, {
          sources: { instructions: ['rules.md'], harnessFiles },
          harnesses: { codex: 'enabled' },
        })
      }

      fs.mkdirSync(elsewhere)
      fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
      fs.writeFileSync(path.join(home, 'codex-notes.md'), 'Copied notes.\n')
      writeConfig([{ from: 'codex-notes.md', to: '.codex/agents.md' }])
      expect(
        runDiscovering(['generate', '--text'], home, elsewhere).status,
      ).toBe(0)
      writeConfig([])

      const result = runDiscovering(['generate', '--text'], home, home)

      expect(result.status, result.stdout + result.stderr).toBe(0)
      expect(
        fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'),
      ).toContain('Home rule.')

      const lock = JSON.parse(
        fs.readFileSync(path.join(home, 'agentplan.lock.json'), 'utf8'),
      ) as { artifacts: { id: string; path: string }[] }

      expect(
        lock.artifacts
          .filter((record) => record.path.toLowerCase() === '.codex/agents.md')
          .map((record) => record.id),
      ).toEqual(['instructions-home:codex'])
    },
  )

  test("list reports a home config's user-level instruction files apart from bridges", () => {
    const home = makeHome()

    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    writeHomeConfig(home, {
      sources: { instructions: ['rules.md'] },
      harnesses: { 'claude-code': 'enabled', codex: 'enabled' },
    })
    expect(runDiscovering(['generate', '--text'], home, home).status).toBe(0)

    const listed = JSON.parse(
      runDiscovering(['list', '--json'], home, home).stdout,
    ) as {
      harnesses: {
        id: string
        bridge: string
        homeInstructions: string | null
      }[]
    }
    const entryOf = (id: string) =>
      listed.harnesses.find((entry) => entry.id === id)

    expect(entryOf('claude-code')?.homeInstructions).toBe('written')
    expect(entryOf('codex')).toMatchObject({
      bridge: 'none',
      homeInstructions: 'written',
    })
    expect(entryOf('cursor')?.homeInstructions).toBe('none')
  })

  test('a project may keep copying a file to a path that is a home instruction path at home', () => {
    const home = makeHome()
    const project = path.join(home, 'projects', 'app')

    fs.mkdirSync(project, { recursive: true })
    fs.writeFileSync(path.join(project, 'rules.md'), 'Project rule.\n')
    fs.writeFileSync(path.join(project, 'codex-notes.md'), 'Codex notes.\n')
    fs.writeFileSync(
      path.join(project, 'agentplan.jsonc'),
      JSON.stringify({
        sources: {
          instructions: ['rules.md'],
          harnessFiles: [{ from: 'codex-notes.md', to: '.codex/AGENTS.md' }],
        },
        harnesses: { codex: 'enabled' },
      }),
    )

    expect(runDiscovering(['generate', '--text'], project, home).status).toBe(0)

    const second = runDiscovering(['generate', '--text'], project, home)

    expect(second.status, second.stdout + second.stderr).toBe(0)
    expect(second.stdout).toContain('No changes.')
    expect(
      fs.readFileSync(path.join(project, '.codex', 'AGENTS.md'), 'utf8'),
    ).toBe('Codex notes.\n')
  })

  test("a home config keeps a disabled agent's shared file that an enabled agent's link reads", () => {
    const home = makeHome()
    const elsewhere = path.join(path.dirname(home), 'elsewhere')
    const writeConfig = (claude: string) => {
      writeHomeConfig(home, {
        sources: { instructions: ['rules.md'] },
        harnesses: { 'claude-code': claude, codex: 'enabled' },
      })
    }

    fs.mkdirSync(elsewhere)
    fs.mkdirSync(path.join(home, '.codex'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    writeConfig('enabled')
    expect(runDiscovering(['generate', '--text'], home, elsewhere).status).toBe(
      0,
    )
    fs.symlinkSync('../CLAUDE.md', path.join(home, '.codex', 'AGENTS.md'))
    writeConfig('disabled')
    fs.writeFileSync(path.join(home, 'rules.md'), 'Updated rule.\n')

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(
      fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'),
    ).toContain('Updated rule.')
  })

  test('a home config recreates a shared file that a home link chain reads after it went missing', () => {
    const home = makeHome()
    const elsewhere = path.join(path.dirname(home), 'elsewhere')

    fs.mkdirSync(elsewhere)
    fs.mkdirSync(path.join(home, '.agents'))
    fs.mkdirSync(path.join(home, '.codex'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    writeHomeConfig(home, {
      sources: { instructions: ['rules.md'] },
      harnesses: { codex: 'enabled' },
    })
    expect(runDiscovering(['generate', '--text'], home, elsewhere).status).toBe(
      0,
    )
    fs.symlinkSync('../AGENTS.md', path.join(home, '.agents', 'AGENTS.md'))
    fs.symlinkSync(
      '../.agents/AGENTS.md',
      path.join(home, '.codex', 'AGENTS.md'),
    )
    fs.rmSync(path.join(home, 'AGENTS.md'))

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(
      fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'),
    ).toContain('Home rule.')
  })

  test.runIf(isCaseInsensitiveFilesystem(os.tmpdir()))(
    'a home link that spells the shared file in other letter case still keeps it',
    () => {
      const home = makeHome()
      const elsewhere = path.join(path.dirname(home), 'elsewhere')

      fs.mkdirSync(elsewhere)
      fs.mkdirSync(path.join(home, '.codex'))
      fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
      writeHomeConfig(home, {
        sources: { instructions: ['rules.md'] },
        harnesses: { codex: 'enabled' },
      })
      expect(
        runDiscovering(['generate', '--text'], home, elsewhere).status,
      ).toBe(0)
      fs.symlinkSync('../agents.md', path.join(home, '.codex', 'AGENTS.md'))

      const result = runDiscovering(['generate', '--text'], home, home)

      expect(result.status, result.stderr).toBe(0)
      expect(
        fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'),
      ).toContain('Home rule.')
    },
  )

  test('a home config sends a scoped source only to the agents with their own user-level file', () => {
    const home = makeHome()

    fs.writeFileSync(path.join(home, 'rules.md'), 'Shared rule.\n')
    fs.writeFileSync(path.join(home, 'copilot.md'), 'Copilot only.\n')
    writeHomeConfig(home, {
      sources: {
        instructions: [
          'rules.md',
          { include: 'copilot.md', harnesses: ['copilot'] },
        ],
      },
      harnesses: { copilot: 'enabled', codex: 'enabled' },
    })

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(
      fs.readFileSync(
        path.join(home, '.copilot', 'copilot-instructions.md'),
        'utf8',
      ),
    ).toContain('Copilot only.')
    expect(
      fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8'),
    ).not.toContain('Copilot only.')
  })

  test('a scoped source for an agent whose file is an AGENTS.md fails at home and in a project', () => {
    const home = makeHome()
    const project = path.join(home, 'projects', 'app')
    const writeConfig = (dir: string, harnessId: string) => {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'rules.md'), 'Rule.\n')
      fs.writeFileSync(
        path.join(dir, 'agentplan.jsonc'),
        JSON.stringify({
          sources: {
            instructions: [{ include: 'rules.md', harnesses: [harnessId] }],
          },
        }),
      )
    }

    writeConfig(home, 'junie')
    writeConfig(project, 'copilot')

    const atHome = runDiscovering(['generate', '--text'], home, home)
    const inProject = runDiscovering(['generate', '--text'], project, home)

    expect(atHome.status).toBe(1)
    expect(atHome.stderr).toContain(
      'junie reads an AGENTS.md in the home folder, which other agents share or link to',
    )
    expect(inProject.status).toBe(1)
    expect(inProject.stderr).toContain(
      'copilot reads an AGENTS.md in a project, which other agents share or link to',
    )
  })

  test('a home config with only scoped sources warns about the shared text, not AGENTS.md', () => {
    const home = makeHome()

    fs.writeFileSync(path.join(home, 'claude-rules.md'), 'Claude rule.\n')
    writeHomeConfig(home, {
      sources: {
        instructions: [
          { include: 'claude-rules.md', harnesses: ['claude-code'] },
        ],
      },
      harnesses: { 'claude-code': 'enabled', codex: 'enabled' },
    })

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toContain(
      'The shared instructions will be empty; agents without a source of their own will have no user-level instructions',
    )
    expect(result.stderr).not.toContain('AGENTS.md will be empty')
  })

  test('a scoped source from an extends base is blamed on that base', () => {
    const home = makeHome()

    fs.writeFileSync(path.join(home, 'rules.md'), 'Rule.\n')
    fs.writeFileSync(
      path.join(home, 'base.jsonc'),
      JSON.stringify({
        sources: {
          instructions: [{ include: 'rules.md', harnesses: ['junie'] }],
        },
      }),
    )
    writeHomeConfig(home, { extends: './base.jsonc' })

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      `invalid sources.instructions in ${path.join(home, 'base.jsonc')}`,
    )
    expect(result.stderr).toContain(
      'rules.md: junie reads an AGENTS.md in the home folder, which other agents share or link to',
    )
  })

  test.for(['.codex/AGENTS.md', './.codex/agents.md'])(
    'a home config cannot copy a harness file over a home instruction file spelled %s',
    (target) => {
      const home = makeHome()

      fs.writeFileSync(path.join(home, 'codex-notes.md'), 'Notes.\n')
      writeHomeConfig(home, {
        sources: {
          instructions: [],
          harnessFiles: [{ from: 'codex-notes.md', to: target }],
        },
        harnesses: { codex: 'enabled' },
      })

      const result = runDiscovering(['generate', '--text'], home, home)

      expect(result.status).not.toBe(0)
      expect(result.stdout + result.stderr).toContain(
        'is a reserved agentplan output',
      )
    },
  )

  test('a home link that loops back on itself leaves generate finishing and the links alone', () => {
    const home = makeHome()

    fs.mkdirSync(path.join(home, '.codex'))
    fs.mkdirSync(path.join(home, '.agents'))
    fs.writeFileSync(path.join(home, 'rules.md'), 'Home rule.\n')
    // ~/.codex/AGENTS.md -> ~/.agents/AGENTS.md -> ~/.codex/AGENTS.md
    fs.symlinkSync(
      '../.agents/AGENTS.md',
      path.join(home, '.codex', 'AGENTS.md'),
    )
    fs.symlinkSync(
      '../.codex/AGENTS.md',
      path.join(home, '.agents', 'AGENTS.md'),
    )
    writeHomeConfig(home, {
      sources: { instructions: ['rules.md'] },
      harnesses: { codex: 'enabled' },
    })

    const result = runDiscovering(['generate', '--text'], home, home)

    expect(result.status, result.stderr).toBe(0)
    expect(fs.readlinkSync(path.join(home, '.codex', 'AGENTS.md'))).toBe(
      '../.agents/AGENTS.md',
    )
    expect(fs.readlinkSync(path.join(home, '.agents', 'AGENTS.md'))).toBe(
      '../.codex/AGENTS.md',
    )
  })
})
