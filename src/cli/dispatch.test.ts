import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { run } from './dispatch.ts'
import { renderHelp } from './render-help.ts'
import { COMMANDS } from './registry.ts'
import { parseCommand } from './parse-args.ts'
import { doctorCommand } from './commands/doctor.ts'
import { maybeStartBackgroundCheck } from '../update/update-notifier.ts'

vi.mock('../update/update-notifier.ts', () => ({
  notifierEnabled: () => true,
  getUpdateNotice: () => null,
  maybeStartBackgroundCheck: vi.fn(),
}))

type Captured = { stdout: string[]; stderr: string[] }

const captured: Captured = { stdout: [], stderr: [] }
const original = { log: console.log, error: console.error }
const savedEnv = process.env.NO_COLOR

beforeEach(() => {
  captured.stdout = []
  captured.stderr = []
  // NO_COLOR keeps the rendered help free of the TTY badge so substring
  // assertions are stable regardless of the test runner's stdout.
  process.env.NO_COLOR = '1'

  console.log = (msg: string) => {
    captured.stdout.push(msg)
  }

  console.error = (msg: string) => {
    captured.stderr.push(msg)
  }
})

afterEach(() => {
  console.log = original.log
  console.error = original.error

  if (savedEnv === undefined) {
    delete process.env.NO_COLOR
  } else {
    process.env.NO_COLOR = savedEnv
  }
})

test('unknown command suggests the closest name and exits 1', async () => {
  const code = await run(['doctr'])

  expect(code).toBe(1)
  expect(captured.stderr.join('\n')).toContain(
    "Unknown command 'doctr'. Did you mean 'doctor'?",
  )
  expect(captured.stdout.join('\n')).toContain(
    'Usage: agentplan <command> [options]',
  )
})

test('rendered help lists commands in registry order', () => {
  const help = renderHelp(COMMANDS)
  const visibleNames = COMMANDS.filter((command) => !command.hidden).map(
    (command) => command.name,
  )

  // Each visible command name appears, and their first occurrences follow the
  // registry order; hidden commands (install-self) never appear.
  const indices = visibleNames.map((name) => help.indexOf(`  ${name}`))

  expect(indices.every((index) => index >= 0)).toBe(true)

  for (let i = 1; i < indices.length; i++) {
    expect(indices[i]).toBeGreaterThan(indices[i - 1])
  }

  expect(help).not.toContain('install-self')
})

test('an unknown skills subcommand suggests the closest name and exits 1', async () => {
  const code = await run(['skills', 'disabl'])

  expect(code).toBe(1)
  expect(captured.stderr.join('\n')).toContain(
    "Unknown skills subcommand 'disabl'. Did you mean 'disable'?",
  )
  expect(captured.stdout.join('\n')).toContain(
    'Usage: agentplan skills <subcommand> [options]',
  )
})

test('an unknown flag for a command is a parse error and exits 1', async () => {
  const code = await run(['doctor', '--nonsense'])

  expect(code).toBe(1)
  // parseArgs rejects the unknown flag; its message reaches stderr.
  expect(captured.stderr.join('\n')).toMatch(/nonsense/)
})

test('doctor accepts --json and --text without an unknown-option error', () => {
  // --json selects the machine-readable object; --text forces the diagnostics
  // view. Asserted at the parse boundary so the test never runs the real doctor
  // pipeline against the host workspace.
  expect(() =>
    parseCommand(['agentplan', 'doctor', '--json'], doctorCommand.flags),
  ).not.toThrow()

  const parsed = parseCommand(
    ['agentplan', 'doctor', '--text'],
    doctorCommand.flags,
  )

  expect(parsed.values.text).toBe(true)
})

test('--version with a trailing unknown option exits 1', async () => {
  const code = await run(['--version', '--badflag'])

  expect(code).toBe(1)
  expect(captured.stderr.join('\n')).toMatch(/badflag/)
})

test('--help with a trailing unknown option exits 1', async () => {
  const code = await run(['--help', '--garbage'])

  expect(code).toBe(1)
  expect(captured.stderr.join('\n')).toMatch(/garbage/)
})

test('plain --version and --help still short-circuit with exit 0', async () => {
  expect(await run(['--version'])).toBe(0)
  expect(await run(['--help'])).toBe(0)
})

test('help after a command describes that command and accepts its flags', async () => {
  expect(await run(['generate', '--dry-run', '--help'])).toBe(0)

  const help = captured.stdout.join('\n')

  expect(help).toMatch(/^Usage: agentplan generate \[options\]/)
  expect(help).toContain('--dry-run')
  expect(help).not.toContain('--force')
})

test('help before a command shows the full help', async () => {
  expect(await run(['--help', 'generate'])).toBe(0)
  expect(captured.stdout.join('\n')).toMatch(/^Usage: agentplan <command>/)
})

test('help after a skills subcommand describes the subcommand', async () => {
  expect(await run(['skills', 'repair', '--help'])).toBe(0)
  expect(captured.stdout.join('\n')).toMatch(
    /^Usage: agentplan skills repair <name>/,
  )
})

test('help after a command still rejects a flag the command does not take', async () => {
  expect(await run(['clean', '--force', '--help'])).toBe(1)
  expect(captured.stderr.join('\n')).toMatch(/force/)
})

test.each([
  ['clean', './x'],
  ['update', '1.0.0', '2.0.0'],
  ['skills', 'enable', 'a', 'b'],
])(
  '%s with an extra argument exits 1 and prints the usage',
  async (...argv) => {
    expect(await run(argv)).toBe(1)
    expect(captured.stderr.join('\n')).toMatch(
      /^Unexpected argument '.+'\. Usage: agentplan /,
    )
  },
)

test.each([['--target', '1.2.0'], ['--target=1.2.0']])(
  'update rejects the 1.x %s flag and names the version argument',
  async (...flag) => {
    const code = await run(['update', ...flag])

    expect(code).toBe(1)
    expect(captured.stderr.join('\n')).toMatch(
      /^Unknown option '--target'.*agentplan 2\.0 removed --target; pass the version as an argument: agentplan update <version>\. To upgrade the whole project, run agentplan docs migrating-to-2\.0 and follow its steps\. Commit first: the first generate overwrites hand edits to generated files$/,
    )
  },
)

test('an unknown short flag before --target gets no --target hint', async () => {
  const code = await run(['update', '-x', '--target', '1.2.0'])
  const stderr = captured.stderr.join('\n')

  expect(code).toBe(1)
  expect(stderr).toMatch(/^Unknown option '-x'/)
  expect(stderr).not.toContain('agentplan 2.0')
})

test.each(['doctor', 'skills doctor'])(
  '%s runs the update notifier on an interactive terminal',
  async (command) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentplan-dispatch-'))
    const savedTty = process.stderr.isTTY

    process.stderr.isTTY = true
    vi.mocked(maybeStartBackgroundCheck).mockClear()

    try {
      await run([
        ...command.split(' '),
        '--config',
        path.join(root, 'agentplan.jsonc'),
      ])
    } finally {
      process.stderr.isTTY = savedTty
      fs.rmSync(root, { recursive: true, force: true })
    }

    expect(maybeStartBackgroundCheck).toHaveBeenCalledOnce()
  },
)
