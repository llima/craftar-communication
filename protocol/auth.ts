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
  // The signed wrapper: an object with payload and sig, nothing else
  if (s === null || typeof s !== 'object' || Array.isArray(s)) {
    throw new Refused('invalid', 'auth')
  }
  const wrapper = s as Record<string, unknown>
  for (const key of Object.keys(wrapper)) {
    if (key !== 'payload' && key !== 'sig') {
      throw new Refused('unknown_field', 'field')
    }
  }

  const { value } = readPayload(s)

  // v first: absent or not a whole number is 'invalid'; another whole number is 'unknown_version'
  const v = value['v']
  if (typeof v !== 'number' || !Number.isInteger(v)) {
    throw new Refused('invalid', 'v')
  }
  if (v !== 1) {
    throw new Refused('unknown_version', 'v')
  }

  // Check required fields
  if (typeof value['nonce'] !== 'string') throw new Refused('invalid', 'nonce')
  fromB64(value['nonce'], 32)

  if (typeof value['team'] !== 'string') throw new Refused('invalid', 'team')
  fromB64(value['team'], 32)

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
    fromB64(value['id'], 16)
  } else {
    // recovery: code required, id forbidden
    if (!hasCode || typeof value['code'] !== 'string') throw new Refused('invalid', 'code')
    if (value['code'] === '') throw new Refused('invalid', 'code')
    if (hasId) throw new Refused('invalid', 'id')
  }

  // Check for unknown fields
  const known = new Set(['v', 'nonce', 'team', 'host', 'role', 'id', 'code'])
  for (const key of Object.keys(value)) {
    if (!known.has(key)) {
      throw new Refused('unknown_field', 'field')
    }
  }

  // Build result
  const result: Auth = {
    v: 1,
    nonce: value['nonce'] as string,
    team: value['team'] as string,
    host: value['host'] as string,
    role,
  }
  if (hasId) result.id = value['id'] as string
  if (hasCode) result.code = value['code'] as string

  return result
}

const SCHEMES = new Set(['http:', 'https:', 'ws:', 'wss:'])

export function hostOf(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Refused('invalid', 'url')
  }

  if (!SCHEMES.has(parsed.protocol)) {
    throw new Refused('invalid', 'url')
  }

  // parsed.host is lower case, keeps brackets for IPv6, and excludes the default port
  return parsed.host
}
