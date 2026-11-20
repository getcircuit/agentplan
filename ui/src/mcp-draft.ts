// The pure draft model behind the MCP add and edit forms. No Svelte here: just
// the shapes the forms bind to and the unit-pure functions that seed a draft
// from a server and turn a draft back into a write the server understands.
//
// Editing is value-blind. An edit draft pre-fills from the non-secret fields a
// server exposes; secret VALUES are never shown, only their keys. `buildEdit`
// emits a field-level patch carrying ONLY what the user changed, so env/header
// values the UI never saw survive untouched on disk.
import type { McpServer, McpServerDef, McpServerEdit } from './types'

export type Transport = 'local' | 'remote'

// The add-server draft. A new server has no pre-existing secrets, so its
// env/header values are typed here and written whole with `mcp.set`. `command`
// holds the whole command line (eg. `npx -y @sveltejs/mcp`); it is shell-split
// into command + args at write time.
export type AddDraft = {
  name: string
  transport: Transport
  command: string
  cwd: string
  env: string
  url: string
  headers: string
}

export function emptyAddDraft(): AddDraft {
  return { name: '', transport: 'local', command: '', cwd: '', env: '', url: '', headers: '' }
}

// Quote-aware tokenizer for a command line. Splits on runs of whitespace, but
// keeps single- and double-quoted spans intact (inner spaces preserved), and
// strips the surrounding quotes. The first token is the command, the rest args.
export function splitCommand(line: string): string[] {
  const tokens: string[] = []
  let current = ''
  let inToken = false
  let quote: '"' | "'" | null = null

  let escaped = false

  for (const char of line) {
    if (escaped) {
      current += char
      escaped = false
      continue
    }

    if (quote === '"' && char === '\\') {
      escaped = true
      continue
    }

    if (quote) {
      if (char === quote) quote = null
      else current += char
      continue
    }

    if (char === '"' || char === "'") {
      quote = char
      inToken = true
      continue
    }

    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') {
      if (inToken) {
        tokens.push(current)
        current = ''
        inToken = false
      }

      continue
    }

    current += char
    inToken = true
  }

  if (inToken) tokens.push(current)
  return tokens
}

// Joins a command and its args back into a single command line that round-trips
// through `splitCommand`. Empty tokens and tokens with whitespace or quotes use
// double quotes, escaping both backslashes and double quotes inside them.
export function joinCommand(command: string, args: string[]): string {
  return [command, ...args]
    .map((token) => {
      if (token === '' || /[\s"']/.test(token)) {
        return `"${token.replace(/[\\"]/g, (char) => `\\${char}`)}"`
      }
      return token
    })
    .join(' ')
}

// One secret key row in the edit form. `isNew` marks a key added this session
// (its value is set); for an existing key, `removed` deletes it and `changing`
// reveals an input to overwrite its (never-shown) value.
export type SecretRow = {
  key: string
  isNew: boolean
  removed: boolean
  changing: boolean
  value: string
}

// The edit draft for one existing server. `orig*` snapshots the pre-filled
// value so we can send only what actually changed. `command` holds the whole
// command line (command + args joined), shell-split again at write time.
export type EditDraft = {
  transport: Transport
  command: string
  cwd: string
  url: string
  origCommand: string
  origCwd: string
  origUrl: string
  secrets: SecretRow[]
  newKey: string
  newValue: string
}

// Parses `KEY=value` lines into a record; blank lines and lines without `=`
// are skipped. Used only for the add-server form (new secrets).
function parseRecord(text: string): Record<string, string> {
  const out: Record<string, string> = {}

  for (const line of text.split('\n')) {
    const trimmed = line.trim()

    if (!trimmed) continue
    const eq = trimmed.indexOf('=')

    if (eq === -1) continue
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim()
  }

  return out
}

// Builds the minimal server definition written to agentplan.jsonc. `type` is
// NEVER written: the engine infers local vs remote from command vs url, and the
// validator rejects an explicit `type`. `enabled` is omitted too, since a
// declared server is enabled by default; the toggle writes `enabled: false` only
// to suppress. Empty optionals (args, cwd, env, headers) are dropped so the
// config stays minimal.
export function buildAddServer(draft: AddDraft): McpServerDef {
  if (draft.transport === 'remote') {
    const headers = parseRecord(draft.headers)

    return {
      url: draft.url.trim() || undefined,
      ...(Object.keys(headers).length ? { headers } : {}),
    }
  }

  const [command, ...args] = splitCommand(draft.command.trim())
  const cwd = draft.cwd.trim()
  const env = parseRecord(draft.env)

  return {
    command: command || undefined,
    ...(args.length ? { args } : {}),
    ...(cwd ? { cwd } : {}),
    ...(Object.keys(env).length ? { env } : {}),
  }
}

// The secret keys a server exposes, by transport (header names vs env names).
export function secretKeysOf(server: McpServer): string[] {
  return server.type === 'remote' ? server.headerKeys ?? [] : server.envKeys ?? []
}

// Seeds an edit draft from a server's non-secret fields. Secret values are
// never read; each known key becomes an untouched, value-blind row.
export function editDraftFor(server: McpServer): EditDraft {
  const transport: Transport = server.type === 'remote' ? 'remote' : 'local'
  const command = joinCommand(server.command ?? '', server.args ?? [])
  const cwd = server.cwd ?? ''
  const url = server.url ?? ''
  const keys = transport === 'remote' ? server.headerKeys ?? [] : server.envKeys ?? []

  return {
    transport,
    command,
    cwd,
    url,
    origCommand: command,
    origCwd: cwd,
    origUrl: url,
    secrets: keys.map((key) => ({ key, isNew: false, removed: false, changing: false, value: '' })),
    newKey: '',
    newValue: '',
  }
}

// Builds the field-level patch from a draft, including ONLY what changed. A
// cleared scalar becomes null; a changed command line re-sends command + args
// (both non-secret). Secret keys contribute only when touched: a value sets the
// key, removal nulls it, and untouched keys are omitted so their on-disk values
// are preserved.
export function buildEdit(draft: EditDraft): McpServerEdit {
  const changes: McpServerEdit = {}
  const scalar = (next: string, orig: string): string | null | undefined => {
    const trimmed = next.trim()

    if (trimmed === orig.trim()) return undefined
    return trimmed === '' ? null : trimmed
  }

  if (draft.transport === 'remote') {
    const url = scalar(draft.url, draft.origUrl)

    if (url !== undefined) changes.url = url
  } else {
    const cwd = scalar(draft.cwd, draft.origCwd)

    if (cwd !== undefined) changes.cwd = cwd
    // command + args are non-secret, so on any command-line change we re-send
    // both: the first token as command, the rest as args.
    if (draft.command.trim() !== draft.origCommand.trim()) {
      const [command, ...args] = splitCommand(draft.command.trim())

      changes.command = command || null
      changes.args = args.length ? args : null
    }
  }

  const bag: Record<string, string | null> = {}

  for (const row of draft.secrets) {
    if (row.isNew) bag[row.key] = row.value
    else if (row.removed) bag[row.key] = null
    else if (row.changing && row.value.trim() !== '') bag[row.key] = row.value
  }

  if (Object.keys(bag).length) {
    if (draft.transport === 'remote') changes.headers = bag
    else changes.env = bag
  }

  return changes
}
