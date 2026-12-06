// Parses a canonical custom-agent file (markdown + YAML frontmatter) into a
// typed manifest. Required `name` + `description`; the body is the system
// prompt. Optional canonical fields are narrowed at the boundary, never cast.
// The renderers consume CanonicalAgent and emit each registered harness's
// allowlisted subset; this module never knows about any specific harness.

import path from 'node:path'

import * as v from '../vendor/valibot.mjs'

import { error as diagError } from '../diagnostics.ts'
import type { Diagnostic } from '../diagnostics.ts'
import { closedObject, isUnknownKeyIssue, issueKeys } from '../json-shapes.ts'
import { withUpgradeHint } from '../upgrade-from-1x/index.ts'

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
 * abstraction and tool/server namespace maps), not a verbatim copy.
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
   * Whether a session can also start with this agent as its main agent. The
   * agent stays available for delegation either way. Omitted is treated as
   * `false`. Not capability-restricting: a harness that cannot launch a custom
   * agent drops the trait and still writes the agent for delegation.
   */
  launchable?: boolean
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
 * abstraction plus tool/server namespace maps).
 *
 * `readonly` stays: it is a plain bool, not a namespaced token, so it is portable
 * and is the one capability-restricting member in the canonical trait table.
 */
const canonicalScalarsSchema = closedObject({
  name: v.pipe(v.string(), v.minLength(1)),
  description: v.pipe(v.string(), v.minLength(1)),
  readonly: v.optional(v.picklist(['true', 'false'])),
  launchable: v.optional(v.picklist(['true', 'false'])),
})

/**
 * The frontmatter of a canonical agent file, as read by `splitFrontmatter`:
 * scalar fields and list fields. Every canonical field is a scalar, so every
 * list field is reported, as unsupported or as the wrong shape.
 */
const canonicalFrontmatterSchema = v.object({
  scalars: canonicalScalarsSchema,
  lists: closedObject({}),
})

const CANONICAL_FRONTMATTER_KEYS: ReadonlySet<string> = new Set(
  Object.keys(canonicalScalarsSchema.entries),
)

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
  const result = v.safeParse(canonicalFrontmatterSchema, {
    scalars: Object.fromEntries(raw.scalars),
    lists: Object.fromEntries(raw.lists),
  })
  const scalars = raw.scalars
  const name = scalars.get('name')
  const readonlyRaw = scalars.get('readonly')
  const launchableRaw = scalars.get('launchable')
  const ranked: Array<{ rank: number; diagnostic: Diagnostic }> = []

  // Diagnostics are reported in this order: unsupported fields, list-shaped
  // canonical fields, the missing name and description, the empty body, the
  // filename mismatch, then invalid readonly and launchable values.

  for (const issue of result.issues ?? []) {
    const [section, key] = issueKeys(issue)
    const field = String(key)

    if (isUnknownKeyIssue(issue)) {
      ranked.push(
        section === 'lists' && CANONICAL_FRONTMATTER_KEYS.has(field)
          ? {
              rank: 1,
              diagnostic: listShapedFieldDiagnostic(sourcePath, field),
            }
          : { rank: 0, diagnostic: unknownFieldDiagnostic(sourcePath, field) },
      )
    } else if (field === 'name') {
      ranked.push({
        rank: 2,
        diagnostic: diagError(
          'custom-agent-missing-name',
          `Custom agent ${sourcePath} is missing a name`,
          { source: sourcePath },
        ),
      })
    } else if (field === 'description') {
      ranked.push({
        rank: 3,
        diagnostic: diagError(
          'custom-agent-missing-description',
          `Custom agent ${sourcePath} is missing a description`,
          { source: sourcePath },
        ),
      })
    } else if (field === 'readonly') {
      ranked.push({
        rank: 6,
        diagnostic: invalidReadonlyDiagnostic(sourcePath, String(readonlyRaw)),
      })
    } else {
      ranked.push({
        rank: 7,
        diagnostic: invalidLaunchableDiagnostic(
          sourcePath,
          String(launchableRaw),
        ),
      })
    }
  }

  if (body.trim().length === 0) {
    ranked.push({
      rank: 4,
      diagnostic: diagError(
        'custom-agent-missing-body',
        `Custom agent ${sourcePath} has an empty system prompt body`,
        { source: sourcePath },
      ),
    })
  }

  // The filename stem is the identity for filename-based harnesses (opencode,
  // Pi); the frontmatter `name` is the identity for name-based ones
  // (Claude, Cursor, Junie, Gemini, Codex, Copilot). A mismatch would give one agent two
  // different identities across harnesses, so it is a hard error (clean break:
  // no mismatch is tolerated). Only checked once a `name` is present.
  const stem = filenameStem(sourcePath)

  if (name && stem !== name) {
    ranked.push({
      rank: 5,
      diagnostic: diagError(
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
    })
  }

  if (!result.success || ranked.length > 0) {
    // Array.prototype.sort is stable, so equal ranks keep their order.
    ranked.sort((left, right) => left.rank - right.rank)

    return {
      ok: false,
      diagnostics: ranked.map(({ diagnostic }) => diagnostic),
    }
  }

  const frontmatter = result.output.scalars
  const agent: CanonicalAgent = {
    name: frontmatter.name,
    description: frontmatter.description,
    body,
    sourcePath,
  }

  if (frontmatter.readonly === 'true') agent.readonly = true
  if (frontmatter.readonly === 'false') agent.readonly = false
  if (frontmatter.launchable === 'true') agent.launchable = true
  if (frontmatter.launchable === 'false') agent.launchable = false

  return { ok: true, agent }
}

/**
 * A frontmatter key outside the canonical portable core. It is rejected before
 * values are read, so a dropped restricting field can never broaden the agent.
 */
function unknownFieldDiagnostic(sourcePath: string, key: string): Diagnostic {
  return diagError(
    'custom-agent-unknown-field',
    withUpgradeHint(
      `Custom agent ${sourcePath} declares an unsupported field "${key}"`,
      { kind: 'custom-agent-field', field: key },
    ),
    {
      source: sourcePath,
      detail:
        `Only ${[...CANONICAL_FRONTMATTER_KEYS].join(', ')} are supported. ` +
        `"${key}" is rejected rather than dropped: a silently dropped ` +
        'capability-restricting field would render a more-capable agent than declared.',
    },
  )
}

/**
 * A canonical field written as a list. Every canonical field is a scalar, and
 * a list value would be read as unset: a list-valued `readonly` would render an
 * unrestricted agent the author declared read-only, and a list-valued
 * `launchable` would quietly drop the launch request. The shape is rejected instead.
 */
function listShapedFieldDiagnostic(
  sourcePath: string,
  key: string,
): Diagnostic {
  return diagError(
    'custom-agent-invalid-field-shape',
    `Custom agent ${sourcePath} field "${key}" must be a scalar value, not a list`,
    {
      source: sourcePath,
      detail:
        `"${key}" is a scalar field. A list value is read as unset and would ` +
        'silently drop the field, broadening the agent beyond what was ' +
        'declared, so the list shape is rejected rather than ignored.',
    },
  )
}

/**
 * `readonly` is the only capability restriction, so an unrecognized value is a
 * hard error: silently leaving it unset would emit an unrestricted agent the
 * author believed was restricted. Only exact true/false are valid.
 */
function invalidReadonlyDiagnostic(
  sourcePath: string,
  value: string,
): Diagnostic {
  return diagError(
    'custom-agent-invalid-readonly',
    `Custom agent ${sourcePath} has an invalid readonly value "${value}"`,
    {
      source: sourcePath,
      detail:
        'readonly must be exactly true or false. An unrecognized value is ' +
        'rejected rather than ignored, because a dropped restriction would ' +
        'render a more-capable agent than declared.',
    },
  )
}

/**
 * A `launchable` value other than exact `true` or `false`. It is rejected so a
 * typo cannot quietly turn the launch request off. Omitted leaves it undefined
 * (treated as `false`).
 */
function invalidLaunchableDiagnostic(
  sourcePath: string,
  value: string,
): Diagnostic {
  return diagError(
    'custom-agent-invalid-launchable',
    `Custom agent ${sourcePath} has an invalid launchable value "${value}"`,
    {
      source: sourcePath,
      detail:
        'launchable must be exactly true or false. An unrecognized value is ' +
        'rejected rather than ignored, so a typo cannot drop the launch request.',
    },
  )
}

export { parseCanonicalAgent, splitFrontmatter }
export type { CanonicalAgent, ParseAgentResult }
