// Frames and event types

import { Refused } from './refused'
import { toB64, fromB64, utf8 } from './bytes'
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

function checkN(val: unknown, n: number | undefined): number {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 1 || val > Number.MAX_SAFE_INTEGER) {
    throw new Refused('invalid', 'n', n)
  }
  return val
}

function checkAfter(val: unknown, n: number): number {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 0) {
    throw new Refused('invalid', 'after', n)
  }
  return val
}

function checkSignedObject(val: unknown, n: number | undefined): Signed {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) throw new Refused('invalid', 'signed', n)
  const obj = val as Record<string, unknown>
  if (typeof obj['payload'] !== 'string') throw new Refused('invalid', 'payload', n)
  if (typeof obj['sig'] !== 'string') throw new Refused('invalid', 'sig', n)
  try { fromB64(obj['sig'], 64) } catch { throw new Refused('invalid', 'sig', n) }
  const result: Record<string, unknown> = { payload: obj['payload'], sig: obj['sig'] }
  for (const key of Object.keys(obj)) {
    if (key !== 'payload' && key !== 'sig') {
      result[key] = obj[key]
    }
  }
  return result as unknown as Signed
}

function checkRecord(val: unknown, n: number | undefined): SignedRecord {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) throw new Refused('invalid', 'record', n)
  const obj = val as Record<string, unknown>
  if (typeof obj['payload'] !== 'string') throw new Refused('invalid', 'payload', n)
  if (typeof obj['sig'] !== 'string') throw new Refused('invalid', 'sig', n)
  try { fromB64(obj['sig'], 64) } catch { throw new Refused('invalid', 'sig', n) }
  const result: SignedRecord = { payload: obj['payload'], sig: obj['sig'] }
  if (Object.hasOwn(obj, 'machineSig')) {
    if (typeof obj['machineSig'] !== 'string') throw new Refused('invalid', 'machineSig', n)
    try { fromB64(obj['machineSig'], 64) } catch { throw new Refused('invalid', 'machineSig', n) }
    result.machineSig = obj['machineSig']
  }
  return result
}

function checkWrap(val: unknown, n: number | undefined): Wrap {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) throw new Refused('invalid', 'wrap', n)
  const obj = val as Record<string, unknown>
  if (typeof obj['nonce'] !== 'string') throw new Refused('invalid', 'wrap.nonce', n)
  if (typeof obj['ct'] !== 'string') throw new Refused('invalid', 'wrap.ct', n)
  try { fromB64(obj['nonce'], 12) } catch { throw new Refused('invalid', 'wrap.nonce', n) }
  let ctBytes: Uint8Array
  try { ctBytes = fromB64(obj['ct']) } catch { throw new Refused('invalid', 'wrap.ct', n) }
  if (ctBytes.length > WRAP_BYTES) throw new Refused('too_large', 'wrap.ct', n)
  return { nonce: obj['nonce'], ct: obj['ct'] }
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
  if (typeof type !== 'string') throw new Refused('invalid', 'type', obj['n'] as number | undefined)
  
  if (type === 'auth') {
    if (typeof obj['payload'] !== 'string') throw new Refused('invalid', 'payload')
    if (typeof obj['sig'] !== 'string') throw new Refused('invalid', 'sig')
    try { fromB64(obj['sig'], 64) } catch { throw new Refused('invalid', 'sig') }
    return { type: 'auth', payload: obj['payload'], sig: obj['sig'] }
  }
  
  const n = checkN(obj['n'], undefined)
  
  if (!Object.hasOwn(CLIENT_TYPES, type)) throw new Refused('invalid', 'type', n)
  
  switch (type) {
    case 'log':
    case 'sync': {
      const after = checkAfter(obj['after'], n)
      return { type, n, after }
    }
    case 'append': {
      if (!Object.hasOwn(obj, 'record')) throw new Refused('invalid', 'record', n)
      const record = checkRecord(obj['record'], n)
      const result: ClientFrame = { type: 'append', n, record }
      if (Object.hasOwn(obj, 'wrap')) {
        const wrap = checkWrap(obj['wrap'], n)
        ;(result as { wrap?: Wrap }).wrap = wrap
      }
      if (Object.hasOwn(obj, 'lost')) {
        if (obj['lost'] !== true) throw new Refused('invalid', 'lost', n)
        ;(result as { lost?: true }).lost = true
      }
      return result
    }
    case 'keys-stored':
    case 'machines':
      return { type, n }
    case 'send': {
      if (!Object.hasOwn(obj, 'message')) throw new Refused('invalid', 'message', n)
      const message = checkSignedObject(obj['message'], n)
      return { type: 'send', n, message }
    }
    case 'ack': {
      if (!Object.hasOwn(obj, 'ids')) throw new Refused('invalid', 'ids', n)
      if (!Array.isArray(obj['ids'])) throw new Refused('invalid', 'ids', n)
      const ids: string[] = []
      for (const id of obj['ids']) {
        if (typeof id !== 'string') throw new Refused('invalid', 'ids', n)
        try { fromB64(id, 16) } catch { throw new Refused('invalid', 'ids', n) }
        ids.push(id)
      }
      return { type: 'ack', n, ids }
    }
    case 'history': {
      const result: ClientFrame = { type: 'history', n }
      if (Object.hasOwn(obj, 'conversation')) {
        if (typeof obj['conversation'] !== 'string') throw new Refused('invalid', 'conversation', n)
        try { fromB64(obj['conversation'], 16) } catch { throw new Refused('invalid', 'conversation', n) }
        ;(result as { conversation?: string }).conversation = obj['conversation']
      }
      if (Object.hasOwn(obj, 'before')) {
        if (typeof obj['before'] !== 'number' || !Number.isInteger(obj['before']) || obj['before'] < 1) {
          throw new Refused('invalid', 'before', n)
        }
        ;(result as { before?: number }).before = obj['before']
      }
      if (Object.hasOwn(obj, 'limit')) {
        if (typeof obj['limit'] !== 'number' || !Number.isInteger(obj['limit']) || obj['limit'] < 1 || obj['limit'] > 50) {
          throw new Refused('invalid', 'limit', n)
        }
        ;(result as { limit?: number }).limit = obj['limit']
      }
      return result
    }
    case 'delete': {
      if (!Object.hasOwn(obj, 'id')) throw new Refused('invalid', 'id', n)
      if (typeof obj['id'] !== 'string') throw new Refused('invalid', 'id', n)
      try { fromB64(obj['id'], 16) } catch { throw new Refused('invalid', 'id', n) }
      return { type: 'delete', n, id: obj['id'] }
    }
    case 'retention-preview': {
      if (!Object.hasOwn(obj, 'days')) throw new Refused('invalid', 'days', n)
      const days = obj['days']
      if (typeof days !== 'number' || !Number.isInteger(days) || days < RETENTION_MIN || days > RETENTION_MAX) {
        throw new Refused('invalid', 'days', n)
      }
      return { type: 'retention-preview', n, days }
    }
    default:
      throw new Refused('invalid', 'type', n)
  }
}

function checkEventNumber(val: unknown, n?: number): number {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 1) {
    throw new Refused('invalid', 'event', n)
  }
  return val
}

function readTeamEvent(obj: Record<string, unknown>, n: number | undefined): TeamEvent {
  const event = checkEventNumber(obj['event'], n)
  const kind = obj['kind']
  if (typeof kind !== 'string') throw new Refused('invalid', 'kind', n)
  
  switch (kind) {
    case 'record':
      return { event, kind: 'record', record: checkRecord(obj['record'], n) }
    case 'message': {
      const message = checkSignedObject(obj['message'], n)
      if (typeof obj['receivedAt'] !== 'string') throw new Refused('invalid', 'receivedAt', n)
      checkTime(obj['receivedAt'])
      return { event, kind: 'message', message, receivedAt: obj['receivedAt'] }
    }
    case 'delivered': {
      if (typeof obj['id'] !== 'string') throw new Refused('invalid', 'id', n)
      try { fromB64(obj['id'], 16) } catch { throw new Refused('invalid', 'id', n) }
      if (typeof obj['at'] !== 'string') throw new Refused('invalid', 'at', n)
      checkTime(obj['at'])
      return { event, kind: 'delivered', id: obj['id'], at: obj['at'] }
    }
    case 'deleted': {
      if (typeof obj['id'] !== 'string') throw new Refused('invalid', 'id', n)
      try { fromB64(obj['id'], 16) } catch { throw new Refused('invalid', 'id', n) }
      return { event, kind: 'deleted', id: obj['id'] }
    }
    default:
      throw new Refused('invalid', 'kind', n)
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
      if (typeof obj['nonce'] !== 'string') throw new Refused('invalid', 'nonce')
      try { fromB64(obj['nonce'], 32) } catch { throw new Refused('invalid', 'nonce') }
      if (typeof obj['time'] !== 'string') throw new Refused('invalid', 'time')
      checkTime(obj['time'])
      if (!Array.isArray(obj['versions']) || obj['versions'].length === 0) throw new Refused('invalid', 'versions')
      for (const v of obj['versions']) {
        if (typeof v !== 'number' || !Number.isInteger(v)) throw new Refused('invalid', 'versions')
      }
      if (typeof obj['incarnation'] !== 'string') throw new Refused('invalid', 'incarnation')
      try { fromB64(obj['incarnation'], 16) } catch { throw new Refused('invalid', 'incarnation') }
      return { type: 'hello', nonce: obj['nonce'], time: obj['time'], versions: obj['versions'] as number[], incarnation: obj['incarnation'] }
    }
    case 'ready': {
      if (typeof obj['seq'] !== 'number' || !Number.isInteger(obj['seq'])) throw new Refused('invalid', 'seq')
      if (typeof obj['event'] !== 'number' || !Number.isInteger(obj['event'])) throw new Refused('invalid', 'event')
      if (!Object.hasOwn(obj, 'wrap')) throw new Refused('invalid', 'wrap')
      let wrap: Wrap | null = null
      if (obj['wrap'] !== null) {
        wrap = checkWrap(obj['wrap'], undefined)
      }
      return { type: 'ready', seq: obj['seq'], event: obj['event'], wrap }
    }
    case 'event': {
      const event = readTeamEvent(obj, undefined)
      return { type: 'event', ...event }
    }
    case 'error': {
      if (typeof obj['code'] !== 'string' || !Object.hasOwn(ERROR_CODES, obj['code'])) {
        throw new Refused('invalid', 'code')
      }
      const result: ServerFrame = { type: 'error', code: obj['code'] as ErrorCode }
      if (Object.hasOwn(obj, 'n')) {
        ;(result as { n?: number }).n = obj['n'] as number
      }
      if (Object.hasOwn(obj, 'retryAfter')) {
        if (typeof obj['retryAfter'] !== 'number' || !Number.isInteger(obj['retryAfter']) || obj['retryAfter'] < 1) {
          throw new Refused('invalid', 'retryAfter')
        }
        ;(result as { retryAfter?: number }).retryAfter = obj['retryAfter']
      }
      if (Object.hasOwn(obj, 'versions')) {
        if (!Array.isArray(obj['versions'])) throw new Refused('invalid', 'versions')
        ;(result as { versions?: number[] }).versions = obj['versions'] as number[]
      }
      return result
    }
    case 'records': {
      if (!Object.hasOwn(obj, 'n')) throw new Refused('invalid', 'n')
      const n = checkN(obj['n'], undefined)
      if (!Array.isArray(obj['records'])) throw new Refused('invalid', 'records', n)
      if (!Object.hasOwn(obj, 'more')) throw new Refused('invalid', 'more', n)
      const records: SignedRecord[] = []
      for (const r of obj['records']) {
        records.push(checkRecord(r, n))
      }
      return { type: 'records', n, records, more: !!obj['more'] }
    }
    case 'events': {
      if (!Object.hasOwn(obj, 'n')) throw new Refused('invalid', 'n')
      const n = checkN(obj['n'], undefined)
      if (!Array.isArray(obj['events'])) throw new Refused('invalid', 'events', n)
      if (typeof obj['upTo'] !== 'number' || !Number.isInteger(obj['upTo'])) throw new Refused('invalid', 'upTo', n)
      if (!Object.hasOwn(obj, 'more')) throw new Refused('invalid', 'more', n)
      const events: TeamEvent[] = []
      for (const e of obj['events']) {
        if (e === null || typeof e !== 'object' || Array.isArray(e)) throw new Refused('invalid', 'events', n)
        events.push(readTeamEvent(e as Record<string, unknown>, n))
      }
      return { type: 'events', n, events, upTo: obj['upTo'], more: !!obj['more'] }
    }
    case 'messages': {
      if (!Object.hasOwn(obj, 'n')) throw new Refused('invalid', 'n')
      const n = checkN(obj['n'], undefined)
      if (!Array.isArray(obj['messages'])) throw new Refused('invalid', 'messages', n)
      if (!Object.hasOwn(obj, 'more')) throw new Refused('invalid', 'more', n)
      const messages: HistoryItem[] = []
      for (const m of obj['messages']) {
        if (m === null || typeof m !== 'object' || Array.isArray(m)) throw new Refused('invalid', 'messages', n)
        const item = m as Record<string, unknown>
        const event = checkEventNumber(item['event'], n)
        const message = checkSignedObject(item['message'], n)
        if (typeof item['receivedAt'] !== 'string') throw new Refused('invalid', 'receivedAt', n)
        checkTime(item['receivedAt'])
        if (!Object.hasOwn(item, 'deliveredAt')) throw new Refused('invalid', 'deliveredAt', n)
        let deliveredAt: string | null = null
        if (item['deliveredAt'] !== null) {
          if (typeof item['deliveredAt'] !== 'string') throw new Refused('invalid', 'deliveredAt', n)
          checkTime(item['deliveredAt'])
          deliveredAt = item['deliveredAt']
        }
        messages.push({ event, message, receivedAt: item['receivedAt'], deliveredAt })
      }
      return { type: 'messages', n, messages, more: !!obj['more'] }
    }
    case 'count': {
      if (!Object.hasOwn(obj, 'n')) throw new Refused('invalid', 'n')
      const n = checkN(obj['n'], undefined)
      if (typeof obj['count'] !== 'number' || !Number.isInteger(obj['count']) || obj['count'] < 0) {
        throw new Refused('invalid', 'count', n)
      }
      return { type: 'count', n, count: obj['count'] }
    }
    case 'machines': {
      if (!Object.hasOwn(obj, 'n')) throw new Refused('invalid', 'n')
      const n = checkN(obj['n'], undefined)
      if (!Array.isArray(obj['machines'])) throw new Refused('invalid', 'machines', n)
      const machines: { id: string; label: string; lastSeen: string | null }[] = []
      for (const m of obj['machines']) {
        if (m === null || typeof m !== 'object' || Array.isArray(m)) throw new Refused('invalid', 'machines', n)
        const item = m as Record<string, unknown>
        if (typeof item['id'] !== 'string') throw new Refused('invalid', 'id', n)
        try { fromB64(item['id'], 16) } catch { throw new Refused('invalid', 'id', n) }
        if (typeof item['label'] !== 'string') throw new Refused('invalid', 'label', n)
        checkName(item['label'])
        if (!Object.hasOwn(item, 'lastSeen')) throw new Refused('invalid', 'lastSeen', n)
        let lastSeen: string | null = null
        if (item['lastSeen'] !== null) {
          if (typeof item['lastSeen'] !== 'string') throw new Refused('invalid', 'lastSeen', n)
          checkTime(item['lastSeen'])
          lastSeen = item['lastSeen']
        }
        machines.push({ id: item['id'], label: item['label'], lastSeen })
      }
      return { type: 'machines', n, machines }
    }
    case 'ok': {
      if (!Object.hasOwn(obj, 'n')) throw new Refused('invalid', 'n')
      const n = checkN(obj['n'], undefined)
      const result: ServerFrame = { type: 'ok', n }
      if (Object.hasOwn(obj, 'seq')) {
        ;(result as { seq?: number }).seq = obj['seq'] as number
      }
      if (Object.hasOwn(obj, 'event')) {
        ;(result as { event?: number }).event = obj['event'] as number
      }
      if (Object.hasOwn(obj, 'receivedAt')) {
        ;(result as { receivedAt?: string }).receivedAt = obj['receivedAt'] as string
      }
      return result
    }
    default:
      throw new Refused('invalid', 'type')
  }
}

export function writeFrame(f: ClientFrame | ServerFrame): string {
  return JSON.stringify(f)
}
