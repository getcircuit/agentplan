import { expect, test } from 'vitest'

import { HARNESSES } from './agents/index.ts'
import type { CustomAgentsSurface } from './agents/contract.ts'
import { markdownCustomAgentRenderer } from './custom-agents/renderers/markdown.ts'
import {
  attributeNativeTarget,
  crossReadAgentDirsFrom,
} from './native-target.ts'

test('the harnessFiles projection yields exactly the seven native roots (byte-identity oracle)', () => {
  // The seven adapter-declared native roots are the byte-identity oracle for the
  // promotion: `native-target` now PROJECTS these from the registry's
  // `kind: 'harnessFiles'` surfaces instead of deriving them from
  // customAgents/skills leading segments. If this set ever drifts from the seven
  // pairs below, attribution has changed — a regression, not a feature. Copilot
  // is absent on purpose (`.github` is shared infra, declared as no surface).
  const projected = HARNESSES.flatMap((harness) =>
    harness.surfaces.flatMap((surface) =>
      surface.kind === 'harnessFiles'
        ? [{ root: surface.root, owner: harness.id }]
        : [],
    ),
  )

  expect(new Set(projected)).toEqual(
    new Set([
      { root: '.opencode', owner: 'opencode' },
      { root: '.claude', owner: 'claude-code' },
      { root: '.codex', owner: 'codex' },
      { root: '.cursor', owner: 'cursor' },
      { root: '.junie', owner: 'junie' },
      { root: '.gemini', owner: 'gemini' },
      { root: '.pi', owner: 'pi' },
    ]),
  )
  expect(projected).toHaveLength(7)
})

test('the attribution battery is unchanged after the derived→declared promotion', () => {
  // Pins the representative battery the promotion must keep byte-identical: the
  // owner-attribution, owned-entry, cross-read, and not-a-harness-dir arms each
  // resolve exactly as they did when roots were DERIVED. This is the behavioral
  // half of the byte-identity oracle (the structural half is the seven-root
  // projection above).
  expect(attributeNativeTarget('.claude/statusline.sh')).toEqual({
    owner: 'claude-code',
    readers: [],
  })
  expect(attributeNativeTarget('.opencode/x')).toEqual({
    owner: 'opencode',
    readers: [],
  })
  expect(attributeNativeTarget('.codex/config.toml')).toEqual({
    rejected: 'owned-entry',
  })
  expect(attributeNativeTarget('.claude/agents/x.md')).toEqual({
    rejected: 'cross-read-agent-dir',
  })
  expect(attributeNativeTarget('.github/agents/x')).toEqual({
    rejected: 'not-a-harness-dir',
  })
  expect(attributeNativeTarget('.vscode/settings.json')).toEqual({
    rejected: 'owned-entry',
  })
  expect(attributeNativeTarget('README.md')).toEqual({
    rejected: 'not-a-harness-dir',
  })
})

test('a file under a harness dot-dir attributes to that harness with no readers', () => {
  expect(attributeNativeTarget('.cursor/sandbox.json')).toEqual({
    owner: 'cursor',
    readers: [],
  })
})

test('a statusline and a nested output style both attribute to Claude Code', () => {
  expect(attributeNativeTarget('.claude/statusline.sh')).toEqual({
    owner: 'claude-code',
    readers: [],
  })
  expect(attributeNativeTarget('.claude/output-styles/base.md')).toEqual({
    owner: 'claude-code',
    readers: [],
  })
})

test('.github is shared infra, not a harness root: a workflow rejects as not-a-harness-dir', () => {
  // Copilot nests its custom-agent dir at `.github/agents`, but `.github` is
  // shared repo-hosting infrastructure — attributing all of `.github/*`
  // (including executable CI workflows) to a native target would be a
  // dumping-ground hole. So `.github/*` is never attributable in v1.
  expect(attributeNativeTarget('.github/workflows/deploy.yml')).toEqual({
    rejected: 'not-a-harness-dir',
  })
  expect(attributeNativeTarget('.github/agents/x.md')).toEqual({
    rejected: 'not-a-harness-dir',
  })
})

test('entry-owned MCP config files are rejected as owned-entry', () => {
  expect(attributeNativeTarget('.gemini/config/mcp_config.json')).toEqual({
    rejected: 'owned-entry',
  })
  expect(attributeNativeTarget('.mcp.json')).toEqual({
    rejected: 'owned-entry',
  })
  expect(attributeNativeTarget('opencode.json')).toEqual({
    rejected: 'owned-entry',
  })
  expect(attributeNativeTarget('.codex/config.toml')).toEqual({
    rejected: 'owned-entry',
  })
})

test('files inside a cross-read custom-agent dir are rejected as cross-read-agent-dir', () => {
  expect(attributeNativeTarget('.claude/agents/Explore.md')).toEqual({
    rejected: 'cross-read-agent-dir',
  })
  expect(attributeNativeTarget('.codex/agents/x.toml')).toEqual({
    rejected: 'cross-read-agent-dir',
  })
})

test('paths under no known harness dot-dir are rejected as not-a-harness-dir', () => {
  expect(attributeNativeTarget('.prettierrc')).toEqual({
    rejected: 'not-a-harness-dir',
  })
  expect(attributeNativeTarget('.devcontainer/devcontainer.json')).toEqual({
    rejected: 'not-a-harness-dir',
  })
  expect(attributeNativeTarget('README.md')).toEqual({
    rejected: 'not-a-harness-dir',
  })
})

test('.vscode owned-entry files (mcp.json AND settings.json) are protected; other .vscode files are not attributable', () => {
  // No agent owns the `.vscode` dir as a native root. `.vscode/mcp.json` is an
  // MCP owned-entry file and `.vscode/settings.json` is a SETTINGS owned-entry
  // file, so both reject as `owned-entry` — a whole-file native copy
  // must never target a co-authored config the entry/key surfaces own. A truly
  // unowned `.vscode` file has no home and is `not-a-harness-dir`.
  expect(attributeNativeTarget('.vscode/mcp.json')).toEqual({
    rejected: 'owned-entry',
  })
  expect(attributeNativeTarget('.vscode/settings.json')).toEqual({
    rejected: 'owned-entry',
  })
  expect(attributeNativeTarget('.vscode/tasks.json')).toEqual({
    rejected: 'not-a-harness-dir',
  })
})

test('dot-dir matching respects segment boundaries, so a look-alike prefix is not a harness dir', () => {
  // `.clauderc` and `.claude-old` share a textual prefix with `.claude` but are
  // different top-level entries: a naive startsWith would misattribute them.
  expect(attributeNativeTarget('.clauderc')).toEqual({
    rejected: 'not-a-harness-dir',
  })
  expect(attributeNativeTarget('.claude-old/x')).toEqual({
    rejected: 'not-a-harness-dir',
  })
})

test('owned-entry outranks owner attribution for a harness path that is also entry-owned', () => {
  // `.cursor/mcp.json` sits under the Cursor dot-dir AND is an owned-entry MCP
  // file. Step order (owned-entry before owner attribution) must reject it.
  expect(attributeNativeTarget('.cursor/mcp.json')).toEqual({
    rejected: 'owned-entry',
  })
})

test('non-canonical aliases cannot bypass the owned-entry rejection', () => {
  // `.` segments and doubled slashes alias a protected owned-entry path; each
  // must canonicalize back to it and reject, not slip through to attribution.
  expect(attributeNativeTarget('.cursor/./mcp.json')).toEqual({
    rejected: 'owned-entry',
  })
  expect(attributeNativeTarget('.codex//config.toml')).toEqual({
    rejected: 'owned-entry',
  })
})

test('a non-canonical alias cannot bypass the cross-read-agent-dir rejection', () => {
  expect(attributeNativeTarget('.claude/./agents/Explore.md')).toEqual({
    rejected: 'cross-read-agent-dir',
  })
})

test('a case variant cannot bypass the owned-entry or cross-read-agent-dir rejection', () => {
  // macOS and Windows volumes are case-insensitive by default, so these name
  // the same files as their lowercase spellings.
  expect(attributeNativeTarget('.claude/Settings.json')).toEqual({
    rejected: 'owned-entry',
  })
  expect(attributeNativeTarget('.Cursor/MCP.json')).toEqual({
    rejected: 'owned-entry',
  })
  expect(attributeNativeTarget('.claude/Agents/foo.md')).toEqual({
    rejected: 'cross-read-agent-dir',
  })
})

test('a trailing slash and a leading ./ do not change attribution', () => {
  expect(attributeNativeTarget('./.claude/statusline.sh')).toEqual({
    owner: 'claude-code',
    readers: [],
  })
  expect(attributeNativeTarget('.claude/output-styles/')).toEqual({
    owner: 'claude-code',
    readers: [],
  })
})

test('an unresolved crossReadsSurfaceId fails loud rather than weakening the exclusion', () => {
  const surfaces: CustomAgentsSurface[] = [
    {
      kind: 'customAgents',
      surfaceId: 'cursor',
      dir: '.cursor/agents',
      fileSuffix: '.md',
      renderer: markdownCustomAgentRenderer,
      traits: {
        name: { kind: 'field', key: 'name' },
        description: { kind: 'field', key: 'description' },
        readonly: { kind: 'unsupported' },
        launchable: { kind: 'unsupported' },
      },
      // References a surfaceId that no surface in this list defines.
      crossReadsSurfaceIds: ['claude-code'],
      ownDirWins: true,
      extensionSignal: null,
    },
  ]

  expect(() => crossReadAgentDirsFrom(surfaces)).toThrow(
    /unknown customAgents surfaceId "claude-code"/,
  )
})
