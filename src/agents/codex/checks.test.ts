import os from 'node:os'

import { expect, test } from 'vitest'

import {
  checkCodexConfig,
  codexUntrustedDiagnostic,
  collectCodexSecretDiagnostics,
  isSecretLiteral,
  resolveCodexProjectTrust,
} from './checks.ts'

const CONFIG_PATH = '.codex/config.toml'

// Trust.

test('resolveCodexProjectTrust: trusted when [projects."<dir>"] is trusted', () => {
  const config = '[projects."/home/me/repo"]\ntrust_level = "trusted"\n'
  const trust = resolveCodexProjectTrust(config, '/home/me/repo')
  expect(trust.trusted).toBe(true)
  expect(trust.trustLevel).toBe('trusted')
})

test('resolveCodexProjectTrust: not trusted for another project or another level', () => {
  const config =
    '[projects."/home/me/repo"]\ntrust_level = "trusted"\n[projects."/home/me/other"]\ntrust_level = "untrusted"\n'
  expect(resolveCodexProjectTrust(config, '/home/me/other').trusted).toBe(false)
  expect(resolveCodexProjectTrust(config, '/home/me/absent').trusted).toBe(
    false,
  )
})

test('resolveCodexProjectTrust: absent or unparseable config is not trusted', () => {
  expect(resolveCodexProjectTrust(undefined, '/x').trusted).toBe(false)
  expect(resolveCodexProjectTrust('not = [valid', '/x').trusted).toBe(false)
})

test('codexUntrustedDiagnostic: warns for an untrusted project, silent when trusted', () => {
  expect(
    codexUntrustedDiagnostic(
      { trusted: false, trustLevel: undefined },
      CONFIG_PATH,
    ),
  ).toMatchObject({ severity: 'warning', code: 'codex-project-untrusted' })
  expect(
    codexUntrustedDiagnostic(
      { trusted: true, trustLevel: 'trusted' },
      CONFIG_PATH,
    ),
  ).toBeNull()
})

// Secrets.

test('isSecretLiteral: credential-named key or secret-looking value', () => {
  expect(isSecretLiteral('API_TOKEN', 'short')).toBe(true) // key names a secret
  expect(isSecretLiteral('GITHUB_TOKEN', 'x')).toBe(true)
  expect(isSecretLiteral('REGION', 'ghp_0123456789abcdefABCDEF012345')).toBe(
    true,
  ) // value looks like a secret
  expect(isSecretLiteral('REGION', 'us-east-1')).toBe(false)
  expect(isSecretLiteral('MODE', 'production')).toBe(false)
})

test('collectCodexSecretDiagnostics: errors on a literal secret in a committed file', () => {
  const managed = {
    linear: {
      url: 'https://x',
      http_headers: {
        Authorization: 'Bearer ghp_0123456789abcdefABCDEF012345',
      },
    },
    gh: {
      command: 'gh',
      env: { GITHUB_TOKEN: 'ghp_abcdef0123456789ABCDEF01234' },
    },
  }
  const diagnostics = collectCodexSecretDiagnostics(managed, true, CONFIG_PATH)
  expect(diagnostics).toHaveLength(2)
  expect(diagnostics.every((d) => d.code === 'codex-secret-literal')).toBe(true)
  // The value is never echoed.
  expect(diagnostics.every((d) => !JSON.stringify(d).includes('ghp_'))).toBe(
    true,
  )
})

test('collectCodexSecretDiagnostics: silent when the file is not git-tracked', () => {
  const managed = {
    gh: { env: { GITHUB_TOKEN: 'ghp_0123456789abcdefABCDEF01' } },
  }
  expect(collectCodexSecretDiagnostics(managed, false, CONFIG_PATH)).toEqual([])
})

test('collectCodexSecretDiagnostics: a plain non-secret env value is fine', () => {
  const managed = { gh: { env: { LOG_LEVEL: 'debug', REGION: 'us-east-1' } } }
  expect(collectCodexSecretDiagnostics(managed, true, CONFIG_PATH)).toEqual([])
})

test('collectCodexSecretDiagnostics: errors on a credential flag/value pair in args', () => {
  // The paired signal: a credential-named flag marks its value regardless of the
  // value's entropy (like a credential-named env key), in both arg forms.
  const managed = {
    a: { command: 'run', args: ['--api-key', 'hunter2'] },
    b: { command: 'run', args: ['--token=hunter2'] },
    c: { command: 'run', args: ['serve', 'ghp_0123456789abcdefABCDEF012345'] },
  }
  const diagnostics = collectCodexSecretDiagnostics(managed, true, CONFIG_PATH)

  expect(diagnostics.map((d) => d.summary)).toEqual([
    expect.stringContaining('a.args[1]'),
    expect.stringContaining('b.args[0]'),
    expect.stringContaining('c.args[1]'),
  ])
  // Values are never echoed.
  expect(JSON.stringify(diagnostics)).not.toContain('hunter2')
  expect(JSON.stringify(diagnostics)).not.toContain('ghp_')
})

test('collectCodexSecretDiagnostics: benign args do not trip the gate', () => {
  const managed = {
    a: {
      command: 'run',
      args: [
        '-y',
        '@modelcontextprotocol/server-github',
        '--port',
        '8080',
        '--workspace',
        // A UUID is high-entropy-shaped but an identifier, not a secret.
        '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
        './scripts/mcp/docs.js',
      ],
    },
  }
  expect(collectCodexSecretDiagnostics(managed, true, CONFIG_PATH)).toEqual([])
})

test('collectCodexSecretDiagnostics: args are ignored when the file is untracked', () => {
  const managed = { a: { command: 'run', args: ['--api-key', 'hunter2'] } }
  expect(collectCodexSecretDiagnostics(managed, false, CONFIG_PATH)).toEqual([])
})

test('checkCodexConfig skips the project trust check for a home config', () => {
  const diagnostics = checkCodexConfig({
    rootDir: os.homedir(),
    artifactPath: '.codex/config.toml',
    managedEntries: {},
    gitTracked: false,
    readHomeFile: () => 'model = "x"\n',
  })

  expect(diagnostics.map((diagnostic) => diagnostic.code)).not.toContain(
    'codex-project-untrusted',
  )
})

test('checkCodexConfig uses the adapter-declared artifact path', () => {
  const reads: string[] = []
  const artifactPath = '.custom/codex.toml'
  const diagnostics = checkCodexConfig({
    rootDir: '/repo',
    artifactPath,
    managedEntries: {
      gh: { env: { GITHUB_TOKEN: 'literal' } },
    },
    gitTracked: true,
    readHomeFile: (homeRelativePath) => {
      reads.push(homeRelativePath)
      return undefined
    },
  })

  expect(reads).toEqual([artifactPath])
  expect(diagnostics).toHaveLength(2)
  expect(
    diagnostics.every((diagnostic) => diagnostic.source === artifactPath),
  ).toBe(true)
  expect(diagnostics.map((diagnostic) => diagnostic.summary)).toEqual([
    expect.stringContaining(artifactPath),
    expect.stringContaining(artifactPath),
  ])
  expect(diagnostics[0]?.detail).toContain(`~/${artifactPath}`)
})
