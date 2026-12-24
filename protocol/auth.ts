// Connection authentication

import { Refused } from './refused'
import { fromB64 } from './bytes'
import { signPayload, readPayload } from './signed'
import { type SignKey } from './crypto'
import { type Signed } from './signed'

export type Auth = {
  v: number
  nonce: string
  team: string
  host: string
  role: 'machine' | 'invite' | 'recovery'
  id?: string
  code?: string
}

export async function signAuth(a: Auth, key: SignKey): Promise<Signed> {
  // Field order: v, nonce, team, host, role, id, code
  const payload: Record<string, unknown> = {
    v: a.v,
    nonce: a.nonce,
    team: a.team,
    host: a.host,
    role: a.role,
  }
  if (a.id !== undefined) payload['id'] = a.id
  if (a.code !== undefined) payload['code'] = a.code
  return signPayload('auth', key, payload)
}

export function readAuth(s: unknown): Auth {
  // Check the signed wrapper only has payload and sig
  if (s === null || typeof s !== 'object' || Array.isArray(s)) {
    throw new Refused('invalid', 'auth')
  }
  const wrapper = s as Record<string, unknown>
  for (const key of Object.keys(wrapper)) {
    if (key !== 'payload' && key !== 'sig') {
      throw new Refused('unknown_field', key)
    }
  }

  const { value } = readPayload(s)
  
  // Check v first (unknown_version for wrong version)
  if (typeof value['v'] !== 'number' || value['v'] !== 1) {
    throw new Refused('unknown_version', 'v')
  }
  
  // Check required fields
  if (typeof value['nonce'] !== 'string') throw new Refused('invalid', 'nonce')
  try { fromB64(value['nonce'], 32) } catch { throw new Refused('invalid', 'nonce') }
  
  if (typeof value['team'] !== 'string') throw new Refused('invalid', 'team')
  try { fromB64(value['team'], 32) } catch { throw new Refused('invalid', 'team') }
  
  if (typeof value['host'] !== 'string' || value['host'] === '') {
    throw new Refused('invalid', 'host')
  }
  
  const role = value['role']
  if (role !== 'machine' && role !== 'invite' && role !== 'recovery') {
    throw new Refused('invalid', 'role')
  }
  
  // Check fields based on role
  const hasId = Object.hasOwn(value, 'id')
  const hasCode = Object.hasOwn(value, 'code')
  
  if (role === 'machine' || role === 'invite') {
    // id required, code forbidden
    if (!hasId || typeof value['id'] !== 'string') throw new Refused('invalid', 'id')
    if (hasCode) throw new Refused('invalid', 'code')
    try { fromB64(value['id'], 16) } catch { throw new Refused('invalid', 'id') }
  } else {
    // recovery: code required, id forbidden
    if (!hasCode || typeof value['code'] !== 'string') throw new Refused('invalid', 'code')
    if (hasId) throw new Refused('invalid', 'id')
  }
  
  // Check for unknown fields
  const known = new Set(['v', 'nonce', 'team', 'host', 'role', 'id', 'code'])
  for (const key of Object.keys(value)) {
    if (!known.has(key)) {
      throw new Refused('unknown_field', key)
    }
  }
  
  // Build result
  const result: Auth = {
    v: 1,
    nonce: value['nonce'],
    team: value['team'],
    host: value['host'],
    role,
  }
  if (hasId) result.id = value['id'] as string
  if (hasCode) result.code = value['code'] as string
  
  return result
}

export function hostOf(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Refused('invalid', 'url')
  }
  
  // Only allow http, https, ws, wss
  const protocol = parsed.protocol
  if (protocol !== 'http:' && protocol !== 'https:' && protocol !== 'ws:' && protocol !== 'wss:') {
    throw new Refused('invalid', 'url')
  }
  
  // Get hostname (lowercase by URL constructor)
  // For IPv6, the URL hostname already includes brackets
  let host = parsed.hostname.toLowerCase()
  
  // Get port
  const port = parsed.port
  
  // Check if default port
  const isSecure = protocol === 'https:' || protocol === 'wss:'
  const defaultPort = isSecure ? '443' : '80'
  
  // Include port if non-default
  if (port && port !== defaultPort) {
    host = `${host}:${port}`
  }
  
  return host
}
