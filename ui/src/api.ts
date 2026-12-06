import type { ConfigOp, MutationResponse, ResolvedState } from './types'

// The page is opened at /?token=<hex>. We read the token once and append it to
// every data request. Static assets are loopback-only and carry no token.
const token = new URLSearchParams(location.search).get('token') ?? ''
const qs = `?token=${encodeURIComponent(token)}`

/** A request that came back with a non-2xx status and a server-provided message. */
export class ApiError extends Error {}

/**
 * Loads the resolved dashboard state. On failure the error carries the
 * server's plain-text message (for example, why agentplan.jsonc did not parse),
 * or the status code when the body is empty.
 */
export async function fetchState(): Promise<ResolvedState> {
  const res = await fetch(`/state${qs}`)

  if (!res.ok) {
    const message = (await res.text()).trim()

    throw new ApiError(
      message ? `Failed to load state: ${message}` : `Failed to load state (${res.status})`,
    )
  }
  return res.json()
}

/**
 * Opens the OS native folder/file dialog (server-side) and returns the chosen
 * path relative to the workspace, or null when the user cancels. The browser's
 * own folder input withholds absolute paths, so the loopback server asks the OS
 * directly; the dialog appears on the user's screen.
 */
export async function pickPath(kind: 'folder' | 'file'): Promise<string | null> {
  const params = new URLSearchParams({ token, kind })
  const res = await fetch(`/pick?${params}`)

  if (!res.ok) throw new ApiError(`Folder picker failed (${res.status})`)
  const data = await res.json()

  return typeof data?.path === 'string' ? data.path : null
}

async function postJson<T>(path: string, body: string): Promise<T> {
  const res = await fetch(`${path}${qs}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  })

  const data = await res.json()

  if (!res.ok) throw new ApiError(data?.error ?? `Request failed (${res.status})`)
  return data as T
}

export function applyConfigOp(op: ConfigOp): Promise<MutationResponse> {
  return postJson<MutationResponse>('/config-edit', JSON.stringify(op))
}

/**
 * Runs a full server-side regenerate over the current config without editing it,
 * returning fresh state. Used to resync after agentplan.jsonc was edited outside
 * the dashboard. The body is an empty object: the server reads no input, but the
 * shared poster always sends a JSON body.
 */
export function regenerate(): Promise<MutationResponse> {
  return postJson<MutationResponse>('/regenerate', '{}')
}
