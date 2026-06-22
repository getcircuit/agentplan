import type {
  ConfigOp,
  GenerateResponse,
  MutationResponse,
  ResolvedState,
} from './types'

// The page is opened at /?token=<hex>. We read the token once and append it to
// every data request. Static assets are loopback-only and carry no token.
const token = new URLSearchParams(location.search).get('token') ?? ''
const qs = `?token=${encodeURIComponent(token)}`

/** A request that came back with a non-2xx status and a server-provided message. */
export class ApiError extends Error {}

export async function fetchState(): Promise<ResolvedState> {
  const res = await fetch(`/state${qs}`)
  if (!res.ok) throw new ApiError(`Failed to load state (${res.status})`)
  return res.json()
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

export function generate(): Promise<GenerateResponse> {
  return postJson<GenerateResponse>('/generate', '{}')
}
