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
// env/header values are typed here and written whole with `mcp.set`.
export type AddDraft = {
  name: string
  transport: Transport
  command: string
  args: string
  cwd: string
  env: string
  url: string
  headers: string
}

export function emptyAddDraft(): AddDraft {
  return { name: '', transport: 'local', command: '', args: '', cwd: '', env: '', url: '', headers: '' }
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
// value so we can send only what actually changed.
export type EditDraft = {
  transport: Transport
  command: string
  args: string
  cwd: string
  url: string
  origCommand: string
  origArgs: string
  origCwd: string
  origUrl: string
  secrets: SecretRow[]
  newKey: string
  newValue: string
}

function parseArgs(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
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

export function buildAddServer(draft: AddDraft): McpServerDef {
  if (draft.transport === 'remote') {
    const headers = parseRecord(draft.headers)
    return {
      enabled: true,
      type: 'remote',
      url: draft.url.trim() || undefined,
      ...(Object.keys(headers).length ? { headers } : {}),
    }
  }
  const env = parseRecord(draft.env)
  return {
    enabled: true,
    type: 'local',
    command: draft.command.trim() || undefined,
    args: parseArgs(draft.args),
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
  const command = server.command ?? ''
  const args = (server.args ?? []).join('\n')
  const cwd = server.cwd ?? ''
  const url = server.url ?? ''
  const keys = transport === 'remote' ? server.headerKeys ?? [] : server.envKeys ?? []
  return {
    transport,
    command,
    args,
    cwd,
    url,
    origCommand: command,
    origArgs: args,
    origCwd: cwd,
    origUrl: url,
    secrets: keys.map((key) => ({ key, isNew: false, removed: false, changing: false, value: '' })),
    newKey: '',
    newValue: '',
  }
}

// Builds the field-level patch from a draft, including ONLY what changed. A
// cleared scalar becomes null; an emptied args textarea clears args. Secret
// keys contribute only when touched: a value sets the key, removal nulls it,
// and untouched keys are omitted so their on-disk values are preserved.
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
    const command = scalar(draft.command, draft.origCommand)
    if (command !== undefined) changes.command = command
    const cwd = scalar(draft.cwd, draft.origCwd)
    if (cwd !== undefined) changes.cwd = cwd
    if (draft.args.trim() !== draft.origArgs.trim()) {
      const parsed = parseArgs(draft.args)
      changes.args = parsed.length ? parsed : null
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
