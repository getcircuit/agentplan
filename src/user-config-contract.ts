import * as v from './vendor/valibot.mjs'

import { harnessPreferenceSchema } from './gate.ts'
import { rootHarnessesSchema } from './gate-config.ts'
import { instructionEntriesSchema } from './instruction-config.ts'
import { closedObject, jsonRecord, selectedUnion } from './json-shapes.ts'
import { mcpConfigSchema } from './mcp/validator.ts'
import { harnessFileEntriesSchema } from './harness-files-resolve.ts'
import { settingsEntriesSchema } from './settings/settings-resolve.ts'
import { skillPreferencesSchema } from './skills/skill-preferences.ts'

// The `agentplan.jsonc` contract. Every key, its nesting, and its editor
// description is declared once, in `userConfigSchema`. Some sections are judged
// by the module that resolves them (MCP servers, the harnesses gate, skill
// preferences, `sources.harnessFiles`, `sources.settings`), so the schema takes those
// sections as parts: the config boundary passes the lenient parts it checks on
// read, and the editor schema passes each owner's full schema.

/** Editor-facing schema path written into root `agentplan.jsonc`. */
const userConfigSchemaPath = './agentplan.schema.json'

const stringListSchema = v.array(v.string())

const extendsPathSchema = v.string()

/** `extends` is a single base path or a list of base paths. */
const extendsSchema = v.pipe(
  selectedUnion([extendsPathSchema, stringListSchema], (input) =>
    typeof input === 'string' ? extendsPathSchema : stringListSchema,
  ),
  v.description(
    'Path to a base config to extend, or an array of base config paths merged in order. Sources, skills, harnesses, and mcp servers from the base(s) are merged with this config. Omit to use this config as the full truth.',
  ),
)

const skillSourcesSchema = v.pipe(
  closedObject({
    global: v.optional(
      v.pipe(
        stringListSchema,
        v.description(
          'Project-wide skill source roots. Skills discovered here keep their own name.',
        ),
      ),
    ),
    scoped: v.optional(
      v.pipe(
        stringListSchema,
        v.description(
          'Repo-scoped skill source roots. Supports glob patterns. Skills discovered here are emitted as `<folder>-<name>`, prefixed with the first folder of their source path.',
        ),
      ),
    ),
  }),
  v.description('Directories to discover skill packages from.'),
)

const customAgentSourcesSchema = v.pipe(
  stringListSchema,
  v.description(
    'Custom-agent (subagent) source roots. Each directory holds markdown+frontmatter agent files. Global-only: scanned with no repo-scoped namespacing. Supports glob patterns for multi-repo projects.',
  ),
)

/** The sections of the user config whose depth differs between read and editor. */
type UserConfigParts = {
  $schema: v.GenericSchema
  harnessFiles: v.GenericSchema
  settings: v.GenericSchema
  skills: v.GenericSchema
  harnesses: v.GenericSchema
  mcp: v.GenericSchema
}

/** Builds the user config schema around the given section parts. */
function userConfigSchema<const TParts extends UserConfigParts>(parts: TParts) {
  return v.pipe(
    closedObject({
      $schema: v.optional(parts.$schema),
      extends: v.optional(extendsSchema),
      sources: v.optional(
        v.pipe(
          closedObject({
            instructions: v.optional(instructionEntriesSchema),
            skills: v.optional(skillSourcesSchema),
            customAgents: v.optional(customAgentSourcesSchema),
            harnessFiles: v.optional(parts.harnessFiles),
            settings: v.optional(parts.settings),
          }),
          v.description(
            'External content pulled from disk: instructions, skills, custom agents, whole harness files, and co-authored settings keys.',
          ),
        ),
      ),
      skills: v.optional(parts.skills),
      harnesses: v.optional(parts.harnesses),
      mcp: v.optional(parts.mcp),
    }),
    v.title('Agentplan Configuration'),
  )
}

/**
 * The read shapes of one `sources.harnessFiles` and one `sources.settings`
 * entry: an object with a string `to` and no undeclared keys. The values of
 * the other keys are left to each entry's resolver, which judges them while
 * folding `extends` layers, because a duplicate or a drop is only meaningful
 * in layer order.
 */
const harnessFileEntryReadSchema = closedObject({
  to: v.string(),
  from: v.optional(v.unknown()),
  drop: v.optional(v.unknown()),
})

const settingsEntryReadSchema = closedObject({
  to: v.string(),
  from: v.optional(v.unknown()),
  keys: v.optional(v.unknown()),
  drop: v.optional(v.unknown()),
})

/**
 * The user config as every command reads it. Instructions, skill sources,
 * custom-agent sources, and `extends` are checked in full. Each
 * `sources.harnessFiles` and `sources.settings` entry must be an object with a
 * string `to` and only its declared keys; their resolvers judge the values.
 * Harness values must be "enabled" or "disabled" and `skills` must be an
 * object; harness ids, MCP servers, and each skill preference are checked by
 * their resolvers.
 */
const userConfigReadSchema = userConfigSchema({
  $schema: v.unknown(),
  harnessFiles: v.array(harnessFileEntryReadSchema),
  settings: v.array(settingsEntryReadSchema),
  skills: jsonRecord(v.string(), v.unknown()),
  harnesses: jsonRecord(v.string(), harnessPreferenceSchema),
  mcp: v.unknown(),
})

/** The user config as an editor should validate it: every section in full. */
const userConfigEditorSchema = userConfigSchema({
  $schema: v.string(),
  harnessFiles: harnessFileEntriesSchema,
  settings: settingsEntriesSchema,
  skills: skillPreferencesSchema,
  harnesses: rootHarnessesSchema,
  mcp: mcpConfigSchema,
})

/** The user config after the read checks. */
type UserConfig = v.InferOutput<typeof userConfigReadSchema>

export { userConfigEditorSchema, userConfigReadSchema, userConfigSchemaPath }
export type { UserConfig }
