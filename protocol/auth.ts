// Connection authentication

import { Refused } from './refused'
import { checkVersion, checkLine } from './text'
import { fromB64 } from './bytes'
import { signPayload, verifyPayload, readPayload, type Signed } from './signed'
import { type SignKey } from './crypto'
import { openInvites, isCurrent, type LogState } from './log'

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
  const { value } = readPayload(s)

  checkVersion(value['v'])

  // Check required fields: nonce, team, host
  const nonce = value['nonce']
  if (typeof nonce !== 'string') throw new Refused('invalid', 'nonce')
  fromB64(nonce, 32)

  const team = value['team']
  if (typeof team !== 'string') throw new Refused('invalid', 'team')
  fromB64(team, 32)

  const host = checkLine(value['host'], 'host')

  const role = value['role']
  if (role !== 'machine' && role !== 'invite' && role !== 'recovery') {
    throw new Refused('invalid', 'role')
  }

  // Check fields based on role
  const hasId = Object.hasOwn(value, 'id')
  const hasCode = Object.hasOwn(value, 'code')

  let id: string | undefined
  let code: string | undefined

  if (role === 'machine' || role === 'invite') {
    // id required, code forbidden
    const idVal = value['id']
    if (!hasId || typeof idVal !== 'string') throw new Refused('invalid', 'id')
    if (hasCode) throw new Refused('invalid', 'code')
    fromB64(idVal, 16)
    id = idVal
  } else {
    // recovery: code required, id forbidden
    code = checkLine(value['code'], 'code')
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
  const result: Auth = { v: 1, nonce, team, host, role }
  if (id !== undefined) result.id = id
  if (code !== undefined) result.code = code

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

// What a connection is served: everything its role may do, or only the log, with that word as the error that says why
export type Serve = 'open' | 'removed' | 'team_deleted'

// Whose key a connection brings, by the log. The nonce, the host, the clock, an invitation's expiry and the operator's
// code are the server's to check. A removal comes before the team's end, since that machine reads the log only up to it.
export async function checkAuth(state: LogState, s: unknown): Promise<{ auth: Auth; serve: Serve }> {
  const auth = readAuth(s)
  if (auth.team !== state.team) throw new Refused('unauthenticated', 'team')
  const machine = auth.role === 'machine' ? state.machines.find(m => m.id === auth.id) : undefined
  const invite = auth.role === 'invite' ? state.invites.find(i => i.id === auth.id) : undefined
  const key = auth.role === 'recovery' ? state.recoveryKeys.sign : machine?.sign ?? invite?.key
  if (key === undefined) throw new Refused('unauthenticated', 'id')

  // Nothing is said of an invitation, or of the team's end, to whoever does not hold the key
  await verifyPayload('auth', key, s as Signed)
  if (invite && !openInvites(state).some(i => i.id === invite.id)) throw new Refused('invite_closed', 'id')
  if (machine && !isCurrent(machine, state.seq)) return { auth, serve: 'removed' }
  return { auth, serve: state.deleted ? 'team_deleted' : 'open' }
}
