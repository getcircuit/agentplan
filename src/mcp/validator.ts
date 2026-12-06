import * as v from '../vendor/valibot.mjs'

import {
  closedObject,
  isUnknownKeyIssue,
  issueKeys,
  jsonRecord,
  openObject,
  selectedUnion,
  unknownKeysFirst,
} from '../json-shapes.ts'
import {
  fail,
  formatObjectKey,
  isRecord,
  ok,
  omitUndefined,
} from '../validation.ts'
import type { ValidationIssue, ValidationResult } from '../validation.ts'

// In v2 `mcp` is a bare server map: every own key is a server name and every
// value a server definition. A server's type is inferred from its connection
// field (`command` is local, `url` is remote) and an explicit `type` is
// rejected. This module owns the shape, the issue wording, and the order in
// which issues are reported.

const NOT_OBJECT = 'must be an object'
const NOT_NON_EMPTY_STRING = 'must be a non-empty string'

/** Every key a server may carry. Keys outside this set are unsupported. */
const serverKeys = [
  'args',
  'command',
  'cwd',
  'enabled',
  'env',
  'headers',
  'oauth',
  'timeoutMs',
  'url',
] as const

/** `expected` of the issue a required connection field raises when it is unusable. */
const REQUIRED_FIELD = 'a usable connection field'

/** `expected` of the issue a server raises when its connection fields contradict. */
const CONNECTION_RULE = 'exactly one connection field'

/** `expected` of the issue raised for a v1 `mcp.servers` or `mcp.targets` key. */
const REMOVED_KEY = 'a server name'

/** The names an `mcp` server may use: a letter or digit, then letters, digits, `.`, `_` or `-`. */
const serverNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** A string that is not blank. Editors see the closest JSON Schema rule. */
const nonBlankStringSchema = v.pipe(
  v.string(NOT_NON_EMPTY_STRING),
  v.check((value: string) => value.trim() !== '', NOT_NON_EMPTY_STRING),
  v.metadata({ minLength: 1 }),
)

const stringListSchema = v.array(
  v.string('must be a string'),
  'must be an array of strings',
)

/** A map of string values, such as `env` and `headers`. */
const stringMapSchema = jsonRecord(
  v.string(),
  v.string('must be a string'),
  'must be an object with string values',
)

const enabledSchema = v.boolean('must be a boolean')

const timeoutMsSchema = v.pipe(
  v.number('must be a positive number'),
  v.check(
    (value) => Number.isFinite(value) && value > 0,
    'must be a positive number',
  ),
  v.metadata({ exclusiveMinimum: 0 }),
)

/** Why a remote `url` is unusable, or null when it is a usable http(s) URL. */
function urlProblem(url: string): string | null {
  if (url.trim() === '') return NOT_NON_EMPTY_STRING

  let protocol: string

  try {
    protocol = new URL(url).protocol
  } catch {
    return 'must be a valid URL'
  }

  return protocol === 'http:' || protocol === 'https:'
    ? null
    : 'must use http or https'
}

const urlSchema = v.pipe(
  v.string(NOT_NON_EMPTY_STRING),
  v.check(
    (url) => urlProblem(url) === null,
    (issue) =>
      typeof issue.input === 'string'
        ? (urlProblem(issue.input) ?? NOT_NON_EMPTY_STRING)
        : NOT_NON_EMPTY_STRING,
  ),
  v.metadata({ format: 'uri' }),
)

const oauthObjectSchema = closedObject(
  {
    resource: v.optional(nonBlankStringSchema),
    scopes: v.optional(stringListSchema),
  },
  'must be a boolean or object',
)

/**
 * `true`/`false` toggles OAuth; an object carries the only connection details a
 * harness maps (Codex).
 */
const oauthToggleSchema = v.boolean()

const oauthSchema = selectedUnion(
  [oauthToggleSchema, oauthObjectSchema],
  (input) =>
    typeof input === 'boolean' ? oauthToggleSchema : oauthObjectSchema,
)

/**
 * The fields of a server value with no connection: a disabled server, or an
 * `enabled` override of a server an `extends` base defines. The editor schema
 * accepts both; at runtime the base is merged in first, so only a disabled
 * server reaches this shape.
 */
const disabledServerEntries = {
  enabled: v.boolean(),
  timeoutMs: v.optional(timeoutMsSchema),
}

const localServerEntries = {
  enabled: v.optional(enabledSchema, true),
  timeoutMs: v.optional(timeoutMsSchema),
  // Present whenever a server is checked as local; optional here so a local
  // server value built in code may leave it unset, as an enabled: false one can.
  command: v.optional(nonBlankStringSchema),
  args: v.optional(stringListSchema, () => []),
  env: v.optional(stringMapSchema),
  cwd: v.optional(nonBlankStringSchema),
}

const remoteServerEntries = {
  enabled: v.optional(enabledSchema, true),
  timeoutMs: v.optional(timeoutMsSchema),
  // Present whenever a server is checked as remote; see `command` above.
  url: v.optional(urlSchema),
  headers: v.optional(stringMapSchema),
  oauth: v.optional(oauthSchema),
}

type McpOAuthConfig = v.InferOutput<typeof oauthSchema>

/** The suppression stub: a disabled server with no connection field. */
type DisabledMcpServer = {
  type?: undefined
  enabled: false
  timeoutMs?: number
}

type LocalMcpServer = { type: 'local' } & v.InferOutput<
  v.ObjectSchema<typeof localServerEntries, undefined>
>

type RemoteMcpServer = { type: 'remote' } & v.InferOutput<
  v.ObjectSchema<typeof remoteServerEntries, undefined>
>

type McpServer = DisabledMcpServer | LocalMcpServer | RemoteMcpServer

type McpConfig = {
  servers: Record<string, McpServer>
}

/**
 * Reports the connection field an enabled server needs when its value is
 * unusable, after the field's own issue.
 */
function requireConnectionField<TServer extends Record<string, unknown>>(
  field: 'command' | 'url',
  message: string,
) {
  return v.rawCheck<TServer>(({ dataset, addIssue }) => {
    const server: unknown = dataset.value

    if (!isRecord(server) || server.enabled !== true) return

    const value = server[field]
    const usable =
      field === 'url'
        ? isNonBlankString(value) && urlProblem(value) === null
        : isNonBlankString(value)

    if (usable) return

    addIssue({
      message,
      expected: REQUIRED_FIELD,
      path: [
        { type: 'object', origin: 'value', input: server, key: field, value },
      ],
    })
  })
}

const disabledServerSchema = v.pipe(
  closedObject(disabledServerEntries, NOT_OBJECT),
  v.transform(
    (server): DisabledMcpServer =>
      server.timeoutMs === undefined
        ? { enabled: false }
        : { enabled: false, timeoutMs: server.timeoutMs },
  ),
)

const localServerObject = closedObject(localServerEntries, NOT_OBJECT)

const localServerSchema = v.pipe(
  localServerObject,
  v.metadata({ required: ['command'] }),
  requireConnectionField<v.InferOutput<typeof localServerObject>>(
    'command',
    'is required for enabled local MCP servers',
  ),
  v.transform(
    (server): LocalMcpServer =>
      omitUndefined({
        type: 'local' as const,
        enabled: server.enabled,
        command: server.command,
        args: server.args,
        env: server.env,
        cwd: server.cwd,
        timeoutMs: server.timeoutMs,
      }),
  ),
)

const remoteServerObject = closedObject(remoteServerEntries, NOT_OBJECT)

const remoteServerSchema = v.pipe(
  remoteServerObject,
  v.metadata({ required: ['url'] }),
  requireConnectionField<v.InferOutput<typeof remoteServerObject>>(
    'url',
    'is required for enabled remote MCP servers',
  ),
  v.transform(
    (server): RemoteMcpServer =>
      omitUndefined({
        type: 'remote' as const,
        enabled: server.enabled,
        url: server.url,
        headers: server.headers,
        oauth: server.oauth,
        timeoutMs: server.timeoutMs,
      }),
  ),
)

/**
 * A server whose connection fields cannot be typed: it reports `message` after
 * its unsupported keys, `enabled`, and `timeoutMs`, and never succeeds.
 */
function untypableServerSchema(message: string) {
  return v.pipe(
    closedObject(
      {
        enabled: v.optional(enabledSchema),
        timeoutMs: v.optional(timeoutMsSchema),
        args: v.optional(v.unknown()),
        command: v.optional(v.unknown()),
        cwd: v.optional(v.unknown()),
        env: v.optional(v.unknown()),
        headers: v.optional(v.unknown()),
        oauth: v.optional(v.unknown()),
        url: v.optional(v.unknown()),
      },
      NOT_OBJECT,
    ),
    v.rawCheck(({ addIssue }) => {
      addIssue({ message, expected: CONNECTION_RULE })
    }),
    v.never(),
  )
}

const ambiguousServerSchema = untypableServerSchema(
  'a server cannot set both command and url: command is local, url is remote',
)

const unconnectedServerSchema = untypableServerSchema(
  'an enabled server needs either command (local) or url (remote)',
)

/** A server that declares `type`, which is inferred and must be removed. */
const explicitTypeServerSchema = v.pipe(
  openObject({
    type: v.never('type is inferred from command/url and must be removed'),
  }),
  v.never(),
)

/**
 * One server definition. The JSON Schema offers the three valid forms; at
 * runtime the server is checked as the form its fields imply.
 */
const mcpServerSchema = selectedUnion(
  [disabledServerSchema, localServerSchema, remoteServerSchema],
  (input) => {
    if (!isRecord(input)) return disabledServerSchema
    if (input.type !== undefined) return explicitTypeServerSchema

    const hasCommand = input.command !== undefined
    const hasUrl = input.url !== undefined

    if (hasCommand && hasUrl) return ambiguousServerSchema
    if (hasCommand) return localServerSchema
    if (hasUrl) return remoteServerSchema

    return input.enabled === false
      ? disabledServerSchema
      : unconnectedServerSchema
  },
)

/** The `mcp` server map. */
const mcpConfigSchema = v.pipe(
  jsonRecord(
    v.pipe(
      v.string(),
      v.regex(
        serverNamePattern,
        'server name must start with a letter or number and contain only letters, numbers, dot, underscore, or dash',
      ),
    ),
    mcpServerSchema,
    NOT_OBJECT,
  ),
  v.rawCheck(({ dataset, addIssue }) => {
    const servers: unknown = dataset.value

    if (!isRecord(servers)) return

    const removedKeys = [
      [
        'servers',
        'mcp.servers is removed in v2: mcp is now a bare server map (move servers up one level)',
      ],
      ['targets', 'mcp.targets is removed in v2: use the root "harnesses" key'],
    ] as const

    for (const [key, message] of removedKeys) {
      if (!(key in servers)) continue

      addIssue({
        message,
        expected: REMOVED_KEY,
        path: [
          {
            type: 'object',
            origin: 'key',
            input: servers,
            key,
            value: servers[key],
          },
        ],
      })
    }
  }),
  v.description(
    'Bare MCP server map. Every key is a server name, every value a server definition. User entries override base entries by name. The server type is inferred from command (local) or url (remote); an explicit type is rejected.',
  ),
)

/**
 * The position of a server issue in the order this validator reports them:
 * unsupported keys, `enabled`, `timeoutMs`, the fields the server's form
 * forbids (in {@link serverKeys} order), the form's own fields, then the rule
 * the whole server breaks.
 */
function serverIssueRank(
  issue: v.BaseIssue<unknown>,
  fieldKeys: Array<string | number>,
): number {
  const [field] = fieldKeys

  if (issue.expected === REQUIRED_FIELD || issue.expected === CONNECTION_RULE) {
    return 5
  }

  if (isUnknownKeyIssue(issue) && fieldKeys.length === 1) {
    return isServerKey(field)
      ? 3 + serverKeys.indexOf(field) / serverKeys.length
      : 0
  }

  if (fieldKeys.length === 1 && field === 'enabled') return 1
  if (fieldKeys.length === 1 && field === 'timeoutMs') return 2

  return 4
}

function isServerKey(value: unknown): value is (typeof serverKeys)[number] {
  return serverKeys.some((key) => key === value)
}

/** Formats an issue path below the server, eg. `.args[0]` or `["X-Key"]`. */
function formatFieldPath(keys: Array<string | number>): string {
  return keys
    .map((key) => (typeof key === 'number' ? `[${key}]` : formatObjectKey(key)))
    .join('')
}

/** Maps one server's issues to validation issues in report order. */
function serverValidationIssues(
  serverPath: string,
  issues: v.BaseIssue<unknown>[],
): ValidationIssue[] {
  const ranked = unknownKeysFirst(issues).map((issue) => {
    const fieldKeys = issueKeys(issue).slice(1)

    return { issue, fieldKeys, rank: serverIssueRank(issue, fieldKeys) }
  })

  // Array.prototype.sort is stable, so issues of equal rank keep their order.
  ranked.sort((left, right) => left.rank - right.rank)

  return ranked.map(({ issue, fieldKeys }) => {
    const path = `${serverPath}${formatFieldPath(fieldKeys)}`

    if (!isUnknownKeyIssue(issue)) return { path, message: issue.message }

    return {
      path,
      message:
        fieldKeys.length === 1 && isServerKey(fieldKeys[0])
          ? 'is not valid for this MCP server type'
          : 'is not supported',
    }
  })
}

/**
 * Validates the `mcp` server map into a typed config. A config that still
 * nests servers under the v1 `servers` or `targets` keys gets only the
 * guiding errors for those keys.
 */
function validateMcpConfig(value: unknown): ValidationResult<McpConfig> {
  if (value === undefined) {
    return ok({ servers: {} })
  }

  const result = v.safeParse(mcpConfigSchema, value)

  if (result.success) {
    return ok({ servers: result.output })
  }

  const removedKeyIssues = result.issues.filter(
    (issue) => issue.expected === REMOVED_KEY,
  )

  if (removedKeyIssues.length > 0) {
    return fail(
      removedKeyIssues.map((issue) => ({
        path: `mcp.${String(issueKeys(issue)[0])}`,
        message: issue.message,
      })),
    )
  }

  const issuesByServer = new Map<string, v.BaseIssue<unknown>[]>()
  const errors: ValidationIssue[] = []

  for (const issue of result.issues) {
    const [serverName] = issueKeys(issue)

    if (serverName === undefined) {
      errors.push({ path: 'mcp', message: issue.message })
      continue
    }

    const name = String(serverName)
    const serverIssues = issuesByServer.get(name) ?? []

    serverIssues.push(issue)
    issuesByServer.set(name, serverIssues)
  }

  for (const [name, serverIssues] of issuesByServer) {
    const serverPath = `mcp${formatObjectKey(name)}`
    const nameIssue = serverIssues.find(
      (issue) => issue.path?.[0]?.origin === 'key',
    )

    // A server with an invalid name is reported once, without judging its body.
    if (nameIssue) {
      errors.push({ path: serverPath, message: nameIssue.message })
      continue
    }

    errors.push(...serverValidationIssues(serverPath, serverIssues))
  }

  return fail(errors)
}

export { mcpConfigSchema, serverNamePattern, validateMcpConfig }
export type { McpConfig, McpOAuthConfig, McpServer }
