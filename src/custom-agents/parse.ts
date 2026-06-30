// Parses a canonical custom-agent file (markdown + YAML frontmatter) into a
// typed manifest. Required `name` + `description`; the body is the system
// prompt. Optional canonical fields are narrowed at the boundary, never cast.
// The renderers consume CanonicalAgent and emit each registered harness's
// allowlisted subset; this module never knows about any specific harness.

import path from 'node:path'

import { error as diagError } from '../diagnostics.ts'
import type { Diagnostic } from '../diagnostics.ts'

/**
 * The typed canonical manifest for one agent, resolved once from a source file
 * and fanned out to every enabled harness. Optional fields are present only
 * when the source declared them, so a renderer can tell "unset" from "set".
 *
 * The canonical shape is the PORTABLE core only: identity, matching text, the
 * body, and the one portable restriction (`readonly`, a plain bool). The
 * namespaced-token fields `model`, `tools`, and `mcpServers` are intentionally
 * NOT accepted: their values are harness-specific (a Claude `model: sonnet` is
 * meaningless to opencode, which wants a provider id; Gemini/Copilot/Codex name
 * models differently; tool names and MCP server ids differ per harness too), so
 * raw-copying them verbatim across harnesses materializes invalid config.
 * Re-adding any of them requires a real per-harness mapping (a `modelTier`
 * abstraction and tool/server namespace maps), tracked as a separate future
 * bead, not a verbatim copy.
 */
type CanonicalAgent = {
  /** Identity. Required everywhere; duplicate across files is a hard error. */
  name: string
  /** Matching/delegation text. Required everywhere. */
  description: string
  /** The system prompt; the markdown body verbatim. */
  body: string
  /** Read-only restriction (Cursor). Portable bool; capability-restricting. */
  readonly?: boolean
  /**
   * Subagent surfacing intent. `primary` exposes the agent on a harness's
   * primary surface; `delegate` keeps it a delegation-only subagent. Omitted
   * leaves it undefined and is treated as `delegate` downstream, so the absence
   * of the key renders identically to `delegate`. Not capability-restricting: a
   * surface that cannot express surfacing drops the trait, never skips.
   */
  surface?: 'delegate' | 'primary'
  /** Source file path, root-relative, for diagnostics and ownership. */
  sourcePath: string
}

/** One parsed file: either a valid agent or the diagnostics explaining why not. */
type ParseAgentResult =
  | { ok: true; agent: CanonicalAgent }
  | { ok: false; diagnostics: Diagnostic[] }

/**
 * The closed set of canonical frontmatter keys: the PORTABLE core only. Anything
 * outside it is rejected (fix #3): a silently-dropped key is dangerous when it is
 * a capability RESTRICTING field a renderer would otherwise have honored.
 * Concretely, Junie `disallowedTools`, opencode `permission`, Pi
 * `inheritProjectContext` / `inheritSkills`, and Copilot `agents` all narrow what
 * a subagent may do; if the parser dropped them, the rendered agent would be MORE
 * capable than the author declared. Rejecting unknown keys forces the author to
 * either model the restriction through a supported field or remove it, never to
 * have it quietly vanish.
 *
 * `model`, `tools`, and `mcpServers` are deliberately NOT in this set: they carry
 * harness-specific namespaced tokens (model ids, tool names, MCP server ids) that
 * differ per harness, so accepting them in the canonical source and raw-copying
 * them across harnesses would materialize invalid config. They now yield
 * `custom-agent-unknown-field` like any other unsupported key (the intended clean
 * break). Re-adding them needs a real per-harness mapping (a `modelTier`
 * abstraction plus tool/server namespace maps), a separate future bead.
 *
 * `readonly` stays: it is a plain bool, not a namespaced token, so it is portable
 * and is the one capability-restricting member (see CAPABILITY_RESTRICTING_FIELDS
 * in the registry).
 */
const CANONICAL_FRONTMATTER_KEYS: ReadonlySet<string> = new Set([
  'name',
  'description',
  'readonly',
  'surface',
])

function stripQuotes(value: string): string {
  return value.replace(/^['"]|['"]$/g, '').trim()
}

/**
 * The canonical identity stem of a source file path: the basename with `.md`
 * stripped, and a trailing `.agent` segment stripped too (Copilot-style
 * `<name>.agent.md` sources). This stem MUST equal the frontmatter `name` so
 * that filename-based harnesses (opencode, Pi) and name-based harnesses
 * (Claude, Cursor, Junie, Gemini, Codex, Copilot) resolve the SAME identity.
 */
function filenameStem(sourcePath: string): string {
  const base = path.basename(sourcePath)
  const withoutMd = base.endsWith('.md') ? base.slice(0, -'.md'.length) : base

  return withoutMd.endsWith('.agent')
    ? withoutMd.slice(0, -'.agent'.length)
    : withoutMd
}

/** Parses an inline YAML list `[a, b]` or a single scalar into a string array. */
function parseInlineList(raw: string): string[] {
  const trimmed = raw.trim()
  const inner =
    trimmed.startsWith('[') && trimmed.endsWith(']')
      ? trimmed.slice(1, -1)
      : trimmed

  return inner
    .split(',')
    .map((item) => stripQuotes(item.trim()))
    .filter((item) => item.length > 0)
}

/** A minimal frontmatter reader: scalar `key: value` and one-level `- item` lists. */
type RawFrontmatter = {
  scalars: Map<string, string>
  lists: Map<string, string[]>
}

/**
 * Splits a markdown file into raw frontmatter and body. Returns null when there
 * is no `--- ... ---` frontmatter block (the agent file format requires one).
 */
function splitFrontmatter(
  content: string,
): { raw: RawFrontmatter; body: string } | null {
  const match = content.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)

  if (!match) return null

  const lines = match[1].split('\n')
  const scalars = new Map<string, string>()
  const lists = new Map<string, string[]>()

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]

    if (!line.trim() || line.trimStart().startsWith('#')) continue

    const keyMatch = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/)

    if (!keyMatch) continue
    const key = keyMatch[1]
    const value = keyMatch[2]

    if (value.trim() === '') {
      // A block list: subsequent indented `- item` lines belong to this key.
      const items: string[] = []
      let j = i + 1

      for (; j < lines.length; j += 1) {
        const itemMatch = lines[j].match(/^\s*-\s*(.+)$/)

        if (!itemMatch) break
        const item = stripQuotes(itemMatch[1].trim())

        if (item) items.push(item)
      }

      if (j > i + 1) {
        lists.set(key, items)
        i = j - 1
        continue
      }

      scalars.set(key, '')
      continue
    }

    if (value.trim().startsWith('[')) {
      lists.set(key, parseInlineList(value))
      continue
    }

    scalars.set(key, stripQuotes(value))
  }

  return { raw: { scalars, lists }, body: match[2] }
}

/**
 * Parses one canonical agent file. `name` and `description` are required; the
 * body must be non-empty (it is the system prompt). Optional fields are
 * narrowed structurally. Returns typed diagnostics on any violation so the
 * generator can surface them without throwing.
 */
function parseCanonicalAgent(
  content: string,
  sourcePath: string,
): ParseAgentResult {
  const diagnostics: Diagnostic[] = []
  const split = splitFrontmatter(content)

  if (!split) {
    return {
      ok: false,
      diagnostics: [
        diagError(
          'custom-agent-invalid-frontmatter',
          `Custom agent ${sourcePath} has no YAML frontmatter`,
          {
            source: sourcePath,
            detail:
              'A canonical agent file must start with a --- delimited YAML frontmatter block carrying name and description.',
          },
        ),
      ],
    }
  }

  const { raw, body } = split

  // Reject any frontmatter key outside the canonical portable core before reading
  // values, so a dropped restricting field can never broaden the agent (fix #3).
  for (const key of [...raw.scalars.keys(), ...raw.lists.keys()]) {
    if (CANONICAL_FRONTMATTER_KEYS.has(key)) continue
    diagnostics.push(
      diagError(
        'custom-agent-unknown-field',
        `Custom agent ${sourcePath} declares an unsupported field "${key}"`,
        {
          source: sourcePath,
          detail:
            `Only ${[...CANONICAL_FRONTMATTER_KEYS].join(', ')} are supported. ` +
            `"${key}" is rejected rather than dropped: a silently dropped ` +
            'capability-restricting field would render a more-capable agent than declared.',
        },
      ),
    )
  }

  // Every canonical field is a scalar, and the canonical reads below only look in
  // `raw.scalars`. A canonical key whose value is list-shaped lands in `raw.lists`,
  // so it would be read as undefined and silently dropped. That is a capability
  // hole: a list-valued `readonly` would render an unrestricted agent the author
  // declared read-only, and a list-valued `surface` would downgrade primary intent
  // to delegate. Reject the malformed shape rather than let it vanish.
  for (const key of raw.lists.keys()) {
    if (!CANONICAL_FRONTMATTER_KEYS.has(key)) continue
    diagnostics.push(
      diagError(
        'custom-agent-invalid-field-shape',
        `Custom agent ${sourcePath} field "${key}" must be a scalar value, not a list`,
        {
          source: sourcePath,
          detail:
            `"${key}" is a scalar field. A list value is read as unset and would ` +
            'silently drop the field, broadening the agent beyond what was ' +
            'declared, so the list shape is rejected rather than ignored.',
        },
      ),
    )
  }

  const name = raw.scalars.get('name')?.trim()
  const description = raw.scalars.get('description')?.trim()

  if (!name) {
    diagnostics.push(
      diagError(
        'custom-agent-missing-name',
        `Custom agent ${sourcePath} is missing a name`,
        { source: sourcePath },
      ),
    )
  }

  if (!description) {
    diagnostics.push(
      diagError(
        'custom-agent-missing-description',
        `Custom agent ${sourcePath} is missing a description`,
        { source: sourcePath },
      ),
    )
  }

  if (body.trim().length === 0) {
    diagnostics.push(
      diagError(
        'custom-agent-missing-body',
        `Custom agent ${sourcePath} has an empty system prompt body`,
        { source: sourcePath },
      ),
    )
  }

  // The filename stem is the identity for filename-based harnesses (opencode,
  // Pi); the frontmatter `name` is the identity for name-based ones
  // (Claude, Cursor, Junie, Gemini, Codex, Copilot). A mismatch would give one agent two
  // different identities across harnesses, so it is a hard error (clean break:
  // no mismatch is tolerated). Only checked once a `name` is present.
  if (name) {
    const stem = filenameStem(sourcePath)

    if (stem !== name) {
      diagnostics.push(
        diagError(
          'custom-agent-name-filename-mismatch',
          `Custom agent ${sourcePath} frontmatter name "${name}" does not match its filename stem "${stem}"`,
          {
            source: sourcePath,
            detail:
              `The source file must be named "${name}.md" so name-based and ` +
              'filename-based harnesses resolve the same identity. Rename the ' +
              `file to "${name}.md" or change the frontmatter name to "${stem}".`,
          },
        ),
      )
    }
  }

  // `readonly` is the only capability restriction, so an unrecognized value
  // must be a hard error: silently leaving it unset would emit an unrestricted
  // agent the author believed was restricted. Only exact true/false are valid.
  const readonlyRaw = raw.scalars.get('readonly')?.trim()

  if (
    readonlyRaw !== undefined &&
    readonlyRaw !== 'true' &&
    readonlyRaw !== 'false'
  ) {
    diagnostics.push(
      diagError(
        'custom-agent-invalid-readonly',
        `Custom agent ${sourcePath} has an invalid readonly value "${readonlyRaw}"`,
        {
          source: sourcePath,
          detail:
            'readonly must be exactly true or false. An unrecognized value is ' +
            'rejected rather than ignored, because a dropped restriction would ' +
            'render a more-capable agent than declared.',
        },
      ),
    )
  }

  // `surface` selects where a harness exposes the agent. Only the exact tokens
  // `delegate` and `primary` are valid; an unrecognized value is rejected rather
  // than ignored so a typo cannot silently fall back to the default surfacing the
  // author did not intend. Omitted leaves it undefined (treated as `delegate`).
  const surfaceRaw = raw.scalars.get('surface')?.trim()

  if (
    surfaceRaw !== undefined &&
    surfaceRaw !== 'delegate' &&
    surfaceRaw !== 'primary'
  ) {
    diagnostics.push(
      diagError(
        'custom-agent-invalid-surface',
        `Custom agent ${sourcePath} has an invalid surface value "${surfaceRaw}"`,
        {
          source: sourcePath,
          detail:
            'surface must be exactly delegate or primary. An unrecognized value ' +
            'is rejected rather than ignored, because falling back to a default ' +
            'surfacing the author did not declare would surface the agent wrongly.',
        },
      ),
    )
  }

  if (diagnostics.length > 0 || !name || !description) {
    return { ok: false, diagnostics }
  }

  const agent: CanonicalAgent = {
    name,
    description,
    body,
    sourcePath,
  }

  if (readonlyRaw === 'true') agent.readonly = true
  if (readonlyRaw === 'false') agent.readonly = false
  if (surfaceRaw === 'delegate') agent.surface = 'delegate'
  if (surfaceRaw === 'primary') agent.surface = 'primary'

  return { ok: true, agent }
}

export { parseCanonicalAgent, splitFrontmatter }
export type { CanonicalAgent, ParseAgentResult }
