// Frames and event types

import { Refused } from './refused'
import { utf8 } from './bytes'
import { checkTime, checkName } from './text'
import { type SignedRecord } from './log'
import { type Signed } from './signed'
import { FRAME_BYTES, WRAP_BYTES, RETENTION_MIN, RETENTION_MAX } from './limits'

export type ErrorCode =
  | 'unsupported_version' | 'unauthenticated' | 'removed' | 'team_deleted' | 'forbidden'
  | 'not_found' | 'invalid' | 'too_large' | 'log_conflict' | 'stale_epoch' | 'id_conflict'
  | 'conversation_gone' | 'not_a_member' | 'clock' | 'invite_closed' | 'code_invalid'
  | 'limit_reached' | 'rate_limited' | 'restoring' | 'internal'

const ERROR_CODES: Record<string, true> = Object.create(null)
for (const c of ['unsupported_version', 'unauthenticated', 'removed', 'team_deleted', 'forbidden',
  'not_found', 'invalid', 'too_large', 'log_conflict', 'stale_epoch', 'id_conflict',
  'conversation_gone', 'not_a_member', 'clock', 'invite_closed', 'code_invalid',
  'limit_reached', 'rate_limited', 'restoring', 'internal']) {
  ERROR_CODES[c] = true
}

export type Wrap = { nonce: string; ct: string }

export type TeamEvent = { event: number } & (
  | { kind: 'record'; record: SignedRecord }
  | { kind: 'message'; message: Signed; receivedAt: string }
  | { kind: 'delivered'; id: string; at: string }
  | { kind: 'deleted'; id: string }
)

export type HistoryItem = { event: number; message: Signed; receivedAt: string; deliveredAt: string | null }

export type ClientFrame =
  | { type: 'auth'; payload: string; sig: string }
  | { n: number } & (
    | { type: 'log' | 'sync'; after: number }
    | { type: 'append'; record: SignedRecord; wrap?: Wrap; lost?: true }
    | { type: 'keys-stored' | 'machines' }
    | { type: 'send'; message: Signed }
    | { type: 'ack'; ids: string[] }
    | { type: 'history'; conversation?: string; before?: number; limit?: number }
    | { type: 'delete'; id: string }
    | { type: 'retention-preview'; days: number }
  )

export type ServerFrame =
  | { type: 'hello'; nonce: string; time: string; versions: number[]; incarnation: string }
  | { type: 'ready'; seq: number; event: number; wrap: Wrap | null }
  | { type: 'event' } & TeamEvent
  | { type: 'error'; n?: number; code: ErrorCode; retryAfter?: number; versions?: number[] }
  | { n: number } & (
    | { type: 'records'; records: SignedRecord[]; more: boolean }
    | { type: 'events'; events: TeamEvent[]; upTo: number; more: boolean }
    | { type: 'messages'; messages: HistoryItem[]; more: boolean }
    | { type: 'count'; count: number }
    | { type: 'machines'; machines: { id: string; label: string; lastSeen: string | null }[] }
    | { type: 'ok'; seq?: number; event?: number; receivedAt?: string }
  )

// A whole number between min and max (inclusive)
function checkWhole(val: unknown, min: number, max: number, where: string): number {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
    throw new Refused('invalid', where)
  }
  return val
}

// A base64url string of exactly the given byte length
function checkId(val: unknown, bytes: number, where: string): string {
  if (typeof val !== 'string') throw new Refused('invalid', where)
  // base64url: 4 chars per 3 bytes; for lengths not divisible by 3, we have partial groups
  const rem = bytes % 3
  const expectedLen = Math.floor(bytes / 3) * 4 + (rem === 0 ? 0 : rem === 1 ? 2 : 3)
  if (val.length !== expectedLen) throw new Refused('invalid', where)
  // Check each character
  for (let i = 0; i < val.length; i++) {
    const c = val.charCodeAt(i)
    const ok = (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45 || c === 95
    if (!ok) throw new Refused('invalid', where)
  }
  // Check spare bits in last character
  if (rem === 1) {
    const lastVal = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.indexOf(val[val.length - 1])
    if ((lastVal & 0x0f) !== 0) throw new Refused('invalid', where)
  } else if (rem === 2) {
    const lastVal = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.indexOf(val[val.length - 1])
    if ((lastVal & 0x03) !== 0) throw new Refused('invalid', where)
  }
  return val
}

// Read each item with the given function
function checkList<T>(val: unknown, read: (item: unknown) => T, where: string): T[] {
  if (!Array.isArray(val)) throw new Refused('invalid', where)
  const result: T[] = []
  for (const item of val) {
    result.push(read(item))
  }
  return result
}

// Return the value if present, or undefined if absent
function checkOptional<T>(obj: Record<string, unknown>, key: string, read: (val: unknown) => T): T | undefined {
  if (!Object.hasOwn(obj, key)) return undefined
  return read(obj[key])
}

// A signed object: payload and sig are strings, the object passes through unchanged
function checkSigned(val: unknown, where: string): Signed {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) throw new Refused('invalid', where)
  const obj = val as Record<string, unknown>
  if (typeof obj['payload'] !== 'string') throw new Refused('invalid', 'payload')
  if (typeof obj['sig'] !== 'string') throw new Refused('invalid', 'sig')
  checkId(obj['sig'], 64, 'sig')
  return obj as unknown as Signed
}

// A record: payload and sig are strings, machineSig if present is a string
function checkRecord(val: unknown, where: string): SignedRecord {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) throw new Refused('invalid', where)
  const obj = val as Record<string, unknown>
  if (typeof obj['payload'] !== 'string') throw new Refused('invalid', 'payload')
  if (typeof obj['sig'] !== 'string') throw new Refused('invalid', 'sig')
  checkId(obj['sig'], 64, 'sig')
  if (Object.hasOwn(obj, 'machineSig')) {
    if (typeof obj['machineSig'] !== 'string') throw new Refused('invalid', 'machineSig')
    checkId(obj['machineSig'], 64, 'machineSig')
  }
  return obj as unknown as SignedRecord
}

// A wrap for an invitation or ready
function checkWrap(val: unknown, where: string): Wrap {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) throw new Refused('invalid', where)
  const obj = val as Record<string, unknown>
  if (typeof obj['nonce'] !== 'string') throw new Refused('invalid', where + '.nonce')
  if (typeof obj['ct'] !== 'string') throw new Refused('invalid', where + '.ct')
  checkId(obj['nonce'], 12, where + '.nonce')
  // ct length check: base64url encoded length
  const ctLen = obj['ct'].length
  // decode length from base64 length: (n * 3) / 4, accounting for padding absence
  const rem = ctLen % 4
  const fullGroups = Math.floor(ctLen / 4)
  let ctBytes = fullGroups * 3
  if (rem === 2) ctBytes += 1
  else if (rem === 3) ctBytes += 2
  else if (rem === 1) throw new Refused('invalid', where + '.ct')
  // validate characters
  for (let i = 0; i < ctLen; i++) {
    const c = (obj['ct'] as string).charCodeAt(i)
    const ok = (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45 || c === 95
    if (!ok) throw new Refused('invalid', where + '.ct')
  }
  if (ctBytes > WRAP_BYTES) throw new Refused('too_large', where + '.ct')
  return { nonce: obj['nonce'] as string, ct: obj['ct'] as string }
}

// Check that more is exactly true or false
function checkMore(val: unknown, where: string): boolean {
  if (val !== true && val !== false) throw new Refused('invalid', where)
  return val
}

// Check versions array: at least one whole number >= 1
function checkVersions(val: unknown, where: string): number[] {
  if (!Array.isArray(val) || val.length === 0) throw new Refused('invalid', where)
  for (const v of val) {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new Refused('invalid', where)
  }
  return val as number[]
}

const CLIENT_TYPES: Record<string, true> = Object.create(null)
for (const t of ['auth', 'log', 'sync', 'append', 'keys-stored', 'machines', 'send', 'ack', 'history', 'delete', 'retention-preview']) {
  CLIENT_TYPES[t] = true
}

export function readClientFrame(text: string): ClientFrame {
  const bytes = utf8(text)
  if (bytes.length > FRAME_BYTES) throw new Refused('too_large', 'frame')

  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new Refused('invalid', 'json') }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Refused('invalid', 'frame')
  const obj = parsed as Record<string, unknown>

  const type = obj['type']
  if (typeof type !== 'string') {
    // read n first to include it in the refusal
    const rawN = obj['n']
    if (typeof rawN === 'number' && Number.isInteger(rawN) && rawN >= 1 && rawN <= Number.MAX_SAFE_INTEGER) {
      throw new Refused('invalid', 'type', rawN)
    }
    throw new Refused('invalid', 'type')
  }

  if (type === 'auth') {
    if (typeof obj['payload'] !== 'string') throw new Refused('invalid', 'payload')
    if (typeof obj['sig'] !== 'string') throw new Refused('invalid', 'sig')
    checkId(obj['sig'], 64, 'sig')
    return { type: 'auth', payload: obj['payload'], sig: obj['sig'] }
  }

  // All other types require n first
  const n = checkWhole(obj['n'], 1, Number.MAX_SAFE_INTEGER, 'n')

  // The rest is wrapped in a try/catch to add n to any Refused
  try {
    if (!Object.hasOwn(CLIENT_TYPES, type)) throw new Refused('invalid', 'type')

    switch (type) {
      case 'log':
      case 'sync': {
        const after = checkWhole(obj['after'], 0, Number.MAX_SAFE_INTEGER, 'after')
        return { type, n, after }
      }
      case 'append': {
        if (!Object.hasOwn(obj, 'record')) throw new Refused('invalid', 'record')
        const record = checkRecord(obj['record'], 'record')
        const result: ClientFrame = { type: 'append', n, record }
        if (Object.hasOwn(obj, 'wrap')) {
          (result as { wrap?: Wrap }).wrap = checkWrap(obj['wrap'], 'wrap')
        }
        if (Object.hasOwn(obj, 'lost')) {
          if (obj['lost'] !== true) throw new Refused('invalid', 'lost')
          ;(result as { lost?: true }).lost = true
        }
        return result
      }
      case 'keys-stored':
      case 'machines':
        return { type, n }
      case 'send': {
        if (!Object.hasOwn(obj, 'message')) throw new Refused('invalid', 'message')
        const message = checkSigned(obj['message'], 'message')
        return { type: 'send', n, message }
      }
      case 'ack': {
        if (!Object.hasOwn(obj, 'ids')) throw new Refused('invalid', 'ids')
        const ids = checkList(obj['ids'], item => {
          if (typeof item !== 'string') throw new Refused('invalid', 'ids')
          return checkId(item, 16, 'ids')
        }, 'ids')
        return { type: 'ack', n, ids }
      }
      case 'history': {
        const result: ClientFrame = { type: 'history', n }
        const conversation = checkOptional(obj, 'conversation', v => checkId(v, 16, 'conversation'))
        if (conversation !== undefined) (result as { conversation?: string }).conversation = conversation
        const before = checkOptional(obj, 'before', v => checkWhole(v, 1, Number.MAX_SAFE_INTEGER, 'before'))
        if (before !== undefined) (result as { before?: number }).before = before
        const limit = checkOptional(obj, 'limit', v => checkWhole(v, 1, 50, 'limit'))
        if (limit !== undefined) (result as { limit?: number }).limit = limit
        return result
      }
      case 'delete': {
        if (!Object.hasOwn(obj, 'id')) throw new Refused('invalid', 'id')
        const id = checkId(obj['id'], 16, 'id')
        return { type: 'delete', n, id }
      }
      case 'retention-preview': {
        if (!Object.hasOwn(obj, 'days')) throw new Refused('invalid', 'days')
        const days = checkWhole(obj['days'], RETENTION_MIN, RETENTION_MAX, 'days')
        return { type: 'retention-preview', n, days }
      }
      default:
        throw new Refused('invalid', 'type')
    }
  } catch (e) {
    if (e instanceof Refused && e.n === undefined) {
      throw new Refused(e.reason, e.where, n)
    }
    throw e
  }
}

function readTeamEvent(obj: Record<string, unknown>): TeamEvent {
  const event = checkWhole(obj['event'], 1, Number.MAX_SAFE_INTEGER, 'event')
  const kind = obj['kind']
  if (typeof kind !== 'string') throw new Refused('invalid', 'kind')

  switch (kind) {
    case 'record':
      return { event, kind: 'record', record: checkRecord(obj['record'], 'record') }
    case 'message': {
      const message = checkSigned(obj['message'], 'message')
      if (typeof obj['receivedAt'] !== 'string') throw new Refused('invalid', 'receivedAt')
      checkTime(obj['receivedAt'])
      return { event, kind: 'message', message, receivedAt: obj['receivedAt'] }
    }
    case 'delivered': {
      const id = checkId(obj['id'], 16, 'id')
      if (typeof obj['at'] !== 'string') throw new Refused('invalid', 'at')
      checkTime(obj['at'])
      return { event, kind: 'delivered', id, at: obj['at'] }
    }
    case 'deleted': {
      const id = checkId(obj['id'], 16, 'id')
      return { event, kind: 'deleted', id }
    }
    default:
      throw new Refused('invalid', 'kind')
  }
}

const SERVER_TYPES: Record<string, true> = Object.create(null)
for (const t of ['hello', 'ready', 'event', 'error', 'records', 'events', 'messages', 'count', 'machines', 'ok']) {
  SERVER_TYPES[t] = true
}

export function readServerFrame(text: string): ServerFrame {
  const bytes = utf8(text)
  if (bytes.length > FRAME_BYTES) throw new Refused('too_large', 'frame')

  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new Refused('invalid', 'json') }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Refused('invalid', 'frame')
  const obj = parsed as Record<string, unknown>

  const type = obj['type']
  if (typeof type !== 'string' || !Object.hasOwn(SERVER_TYPES, type)) throw new Refused('invalid', 'type')

  switch (type) {
    case 'hello': {
      const nonce = checkId(obj['nonce'], 32, 'nonce')
      if (typeof obj['time'] !== 'string') throw new Refused('invalid', 'time')
      checkTime(obj['time'])
      const versions = checkVersions(obj['versions'], 'versions')
      const incarnation = checkId(obj['incarnation'], 16, 'incarnation')
      return { type: 'hello', nonce, time: obj['time'], versions, incarnation }
    }
    case 'ready': {
      const seq = checkWhole(obj['seq'], 1, Number.MAX_SAFE_INTEGER, 'seq')
      const event = checkWhole(obj['event'], 0, Number.MAX_SAFE_INTEGER, 'event')
      if (!Object.hasOwn(obj, 'wrap')) throw new Refused('invalid', 'wrap')
      let wrap: Wrap | null = null
      if (obj['wrap'] !== null) {
        wrap = checkWrap(obj['wrap'], 'wrap')
      }
      return { type: 'ready', seq, event, wrap }
    }
    case 'event': {
      const event = readTeamEvent(obj)
      return { type: 'event', ...event }
    }
    case 'error': {
      if (typeof obj['code'] !== 'string' || obj['code'] === '' || !Object.hasOwn(ERROR_CODES, obj['code'])) {
        throw new Refused('invalid', 'code')
      }
      const result: ServerFrame = { type: 'error', code: obj['code'] as ErrorCode }
      if (Object.hasOwn(obj, 'n')) {
        const errorN = checkWhole(obj['n'], 1, Number.MAX_SAFE_INTEGER, 'n')
        ;(result as { n?: number }).n = errorN
      }
      if (Object.hasOwn(obj, 'retryAfter')) {
        const retryAfter = checkWhole(obj['retryAfter'], 1, Number.MAX_SAFE_INTEGER, 'retryAfter')
        ;(result as { retryAfter?: number }).retryAfter = retryAfter
      }
      if (Object.hasOwn(obj, 'versions')) {
        const versions = checkVersions(obj['versions'], 'versions')
        ;(result as { versions?: number[] }).versions = versions
      }
      return result
    }
    case 'records': {
      if (!Object.hasOwn(obj, 'n')) throw new Refused('invalid', 'n')
      const n = checkWhole(obj['n'], 1, Number.MAX_SAFE_INTEGER, 'n')
      try {
        const records = checkList(obj['records'], r => checkRecord(r, 'records'), 'records')
        const more = checkMore(obj['more'], 'more')
        return { type: 'records', n, records, more }
      } catch (e) {
        if (e instanceof Refused && e.n === undefined) throw new Refused(e.reason, e.where, n)
        throw e
      }
    }
    case 'events': {
      if (!Object.hasOwn(obj, 'n')) throw new Refused('invalid', 'n')
      const n = checkWhole(obj['n'], 1, Number.MAX_SAFE_INTEGER, 'n')
      try {
        const events = checkList(obj['events'], e => {
          if (e === null || typeof e !== 'object' || Array.isArray(e)) throw new Refused('invalid', 'events')
          return readTeamEvent(e as Record<string, unknown>)
        }, 'events')
        const upTo = checkWhole(obj['upTo'], 0, Number.MAX_SAFE_INTEGER, 'upTo')
        const more = checkMore(obj['more'], 'more')
        return { type: 'events', n, events, upTo, more }
      } catch (e) {
        if (e instanceof Refused && e.n === undefined) throw new Refused(e.reason, e.where, n)
        throw e
      }
    }
    case 'messages': {
      if (!Object.hasOwn(obj, 'n')) throw new Refused('invalid', 'n')
      const n = checkWhole(obj['n'], 1, Number.MAX_SAFE_INTEGER, 'n')
      try {
        const messages = checkList(obj['messages'], m => {
          if (m === null || typeof m !== 'object' || Array.isArray(m)) throw new Refused('invalid', 'messages')
          const item = m as Record<string, unknown>
          const event = checkWhole(item['event'], 1, Number.MAX_SAFE_INTEGER, 'event')
          const message = checkSigned(item['message'], 'message')
          if (typeof item['receivedAt'] !== 'string') throw new Refused('invalid', 'receivedAt')
          checkTime(item['receivedAt'])
          if (!Object.hasOwn(item, 'deliveredAt')) throw new Refused('invalid', 'deliveredAt')
          let deliveredAt: string | null = null
          if (item['deliveredAt'] !== null) {
            if (typeof item['deliveredAt'] !== 'string') throw new Refused('invalid', 'deliveredAt')
            checkTime(item['deliveredAt'])
            deliveredAt = item['deliveredAt']
          }
          return { event, message, receivedAt: item['receivedAt'], deliveredAt }
        }, 'messages')
        const more = checkMore(obj['more'], 'more')
        return { type: 'messages', n, messages, more }
      } catch (e) {
        if (e instanceof Refused && e.n === undefined) throw new Refused(e.reason, e.where, n)
        throw e
      }
    }
    case 'count': {
      if (!Object.hasOwn(obj, 'n')) throw new Refused('invalid', 'n')
      const n = checkWhole(obj['n'], 1, Number.MAX_SAFE_INTEGER, 'n')
      try {
        const count = checkWhole(obj['count'], 0, Number.MAX_SAFE_INTEGER, 'count')
        return { type: 'count', n, count }
      } catch (e) {
        if (e instanceof Refused && e.n === undefined) throw new Refused(e.reason, e.where, n)
        throw e
      }
    }
    case 'machines': {
      if (!Object.hasOwn(obj, 'n')) throw new Refused('invalid', 'n')
      const n = checkWhole(obj['n'], 1, Number.MAX_SAFE_INTEGER, 'n')
      try {
        const machines = checkList(obj['machines'], m => {
          if (m === null || typeof m !== 'object' || Array.isArray(m)) throw new Refused('invalid', 'machines')
          const item = m as Record<string, unknown>
          const id = checkId(item['id'], 16, 'id')
          if (typeof item['label'] !== 'string') throw new Refused('invalid', 'label')
          checkName(item['label'])
          if (!Object.hasOwn(item, 'lastSeen')) throw new Refused('invalid', 'lastSeen')
          let lastSeen: string | null = null
          if (item['lastSeen'] !== null) {
            if (typeof item['lastSeen'] !== 'string') throw new Refused('invalid', 'lastSeen')
            checkTime(item['lastSeen'])
            lastSeen = item['lastSeen']
          }
          return { id, label: item['label'], lastSeen }
        }, 'machines')
        return { type: 'machines', n, machines }
      } catch (e) {
        if (e instanceof Refused && e.n === undefined) throw new Refused(e.reason, e.where, n)
        throw e
      }
    }
    case 'ok': {
      if (!Object.hasOwn(obj, 'n')) throw new Refused('invalid', 'n')
      const n = checkWhole(obj['n'], 1, Number.MAX_SAFE_INTEGER, 'n')
      try {
        const result: ServerFrame = { type: 'ok', n }
        const seq = checkOptional(obj, 'seq', v => checkWhole(v, 1, Number.MAX_SAFE_INTEGER, 'seq'))
        if (seq !== undefined) (result as { seq?: number }).seq = seq
        const event = checkOptional(obj, 'event', v => checkWhole(v, 1, Number.MAX_SAFE_INTEGER, 'event'))
        if (event !== undefined) (result as { event?: number }).event = event
        const receivedAt = checkOptional(obj, 'receivedAt', v => {
          if (typeof v !== 'string') throw new Refused('invalid', 'receivedAt')
          checkTime(v)
          return v
        })
        if (receivedAt !== undefined) (result as { receivedAt?: string }).receivedAt = receivedAt
        return result
      } catch (e) {
        if (e instanceof Refused && e.n === undefined) throw new Refused(e.reason, e.where, n)
        throw e
      }
    }
    default:
      throw new Refused('invalid', 'type')
  }
}

export function writeFrame(f: ClientFrame | ServerFrame): string {
  return JSON.stringify(f)
}
