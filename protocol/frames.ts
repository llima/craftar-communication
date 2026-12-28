// Frames: what travels on the connection, each known field checked and each unknown one dropped

import { Refused } from './refused'
import { fromB64, utf8, parseJson, isWhole } from './bytes'
import { checkTime, checkName, checkLine } from './text'
import { type SignedRecord } from './log'
import { type Signed } from './signed'
import { type Wrap } from './keys'
import { FRAME_BYTES, WRAP_BYTES, RETENTION_MIN, RETENTION_MAX } from './limits'

const ERROR_CODES = [
  'unsupported_version', 'unauthenticated', 'removed', 'team_deleted', 'forbidden', 'not_found', 'invalid', 'too_large',
  'log_conflict', 'stale_epoch', 'id_conflict', 'conversation_gone', 'not_a_member', 'clock', 'invite_closed', 'code_invalid',
  'limit_reached', 'rate_limited', 'restoring', 'internal'
] as const

export type ErrorCode = typeof ERROR_CODES[number]

export type { Wrap }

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

type Fields = Record<string, unknown>

function fields(value: unknown, where: string): Fields {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Refused('invalid', where)
  return value as Fields
}

function text(value: unknown, where: string): string {
  if (typeof value !== 'string') throw new Refused('invalid', where)
  return value
}

function whole(value: unknown, where: string, min: number, max?: number): number {
  if (!isWhole(value, min, max)) throw new Refused('invalid', where)
  return value
}

function flag(value: unknown, where: string): boolean {
  if (typeof value !== 'boolean') throw new Refused('invalid', where)
  return value
}

function bytes(value: unknown, where: string, length: number): string {
  const b64 = text(value, where)
  fromB64(b64, length)
  return b64
}

const id = (value: unknown, where: string) => bytes(value, where, 16)

function time(value: unknown, where: string): string {
  const at = text(value, where)
  checkTime(at)
  return at
}

function name(value: unknown, where: string): string {
  const label = text(value, where)
  checkName(label)
  return label
}

function list<T>(value: unknown, where: string, read: (item: unknown, where: string) => T): T[] {
  if (!Array.isArray(value)) throw new Refused('invalid', where)
  return value.map(item => read(item, where))
}

function orNull<T>(value: unknown, where: string, read: (value: unknown, where: string) => T): T | null {
  return value === null ? null : read(value, where)
}

// The field when it came, and no field at all when it did not
function optional<K extends string, T>(f: Fields, key: K, read: (value: unknown, where: string) => T): { [P in K]?: T } {
  const found: { [P in K]?: T } = {}
  if (Object.hasOwn(f, key)) found[key] = read(f[key], key)
  return found
}

// Passed on as it came: its own reader is the one that refuses a wrong sig or an unknown field
function signed(value: unknown, where: string): Signed {
  const f = fields(value, where)
  text(f['payload'], where)
  text(f['sig'], where)
  return value as Signed
}

const record = (value: unknown, where: string): SignedRecord => signed(value, where)

function wrap(value: unknown, where: string): Wrap {
  const f = fields(value, where)
  const nonce = bytes(f['nonce'], where, 12)
  const ct = text(f['ct'], where)
  if (fromB64(ct).length > WRAP_BYTES) throw new Refused('too_large', where)
  return { nonce, ct }
}

function versions(value: unknown, where: string): number[] {
  const found = list(value, where, v => whole(v, where, 1))
  if (found.length === 0) throw new Refused('invalid', where)
  return found
}

function lost(value: unknown, where: string): true {
  if (value !== true) throw new Refused('invalid', where)
  return value
}

const number = (value: unknown) => whole(value, 'n', 1)

// A frame, or the body of a call: the size and the depth before anything else
function open(source: string): Fields {
  if (typeof source !== 'string') throw new Refused('invalid', 'frame')
  if (utf8(source).length > FRAME_BYTES) throw new Refused('too_large', 'frame')
  return fields(parseJson(source), 'frame')
}

// The body of POST /v1/teams. With no code it is null; one that is there is checked. The record stays as it came:
// applyRecord(null, record) is what checks it, signature included
export function readTeamRequest(source: string): { code: string | null; record: SignedRecord } {
  const f = open(source)
  return { code: Object.hasOwn(f, 'code') ? checkLine(f['code'], 'code') : null, record: record(f['record'], 'record') }
}

// The body of POST /v1/owner-codes
export function readOwnerRequest(source: string): { code: string } {
  return { code: checkLine(open(source)['code'], 'code') }
}

// The one place where a refusal gets the frame's `n`, when the frame has a valid one
function readFrame<T>(source: string, read: (f: Fields) => T): T {
  const f = open(source)
  try {
    return read(f)
  } catch (e) {
    const n = f['n']
    if (e instanceof Refused && isWhole(n, 1)) throw new Refused(e.reason, e.where, n)
    throw e
  }
}

export function readClientFrame(source: string): ClientFrame {
  return readFrame<ClientFrame>(source, f => {
    const type = f['type']
    switch (type) {
      case 'auth':
        return { type, payload: text(f['payload'], 'payload'), sig: text(f['sig'], 'sig') }
      case 'log':
      case 'sync':
        return { type, n: number(f['n']), after: whole(f['after'], 'after', 0) }
      case 'append':
        return { type, n: number(f['n']), record: record(f['record'], 'record'), ...optional(f, 'wrap', wrap), ...optional(f, 'lost', lost) }
      case 'keys-stored':
      case 'machines':
        return { type, n: number(f['n']) }
      case 'send':
        return { type, n: number(f['n']), message: signed(f['message'], 'message') }
      case 'ack':
        return { type, n: number(f['n']), ids: list(f['ids'], 'ids', id) }
      case 'history':
        return {
          type, n: number(f['n']), ...optional(f, 'conversation', id),
          ...optional(f, 'before', (v, where) => whole(v, where, 1)), ...optional(f, 'limit', (v, where) => whole(v, where, 1, 50))
        }
      case 'delete':
        return { type, n: number(f['n']), id: id(f['id'], 'id') }
      case 'retention-preview':
        return { type, n: number(f['n']), days: whole(f['days'], 'days', RETENTION_MIN, RETENTION_MAX) }
      default:
        throw new Refused('invalid', 'type')
    }
  })
}

function teamEvent(value: unknown, where: string): TeamEvent {
  const f = fields(value, where)
  const event = whole(f['event'], 'event', 1)
  const kind = f['kind']
  switch (kind) {
    case 'record':
      return { event, kind, record: record(f['record'], 'record') }
    case 'message':
      return { event, kind, message: signed(f['message'], 'message'), receivedAt: time(f['receivedAt'], 'receivedAt') }
    case 'delivered':
      return { event, kind, id: id(f['id'], 'id'), at: time(f['at'], 'at') }
    case 'deleted':
      return { event, kind, id: id(f['id'], 'id') }
    default:
      throw new Refused('invalid', 'kind')
  }
}

function historyItem(value: unknown, where: string): HistoryItem {
  const f = fields(value, where)
  return {
    event: whole(f['event'], 'event', 1), message: signed(f['message'], 'message'),
    receivedAt: time(f['receivedAt'], 'receivedAt'), deliveredAt: orNull(f['deliveredAt'], 'deliveredAt', time)
  }
}

function machine(value: unknown, where: string): { id: string; label: string; lastSeen: string | null } {
  const f = fields(value, where)
  return { id: id(f['id'], 'id'), label: name(f['label'], 'label'), lastSeen: orNull(f['lastSeen'], 'lastSeen', time) }
}

function errorCode(value: unknown): ErrorCode {
  const code = ERROR_CODES.find(c => c === value)
  if (code === undefined) throw new Refused('invalid', 'code')
  return code
}

export function readServerFrame(source: string): ServerFrame {
  return readFrame<ServerFrame>(source, f => {
    const type = f['type']
    switch (type) {
      case 'hello':
        return {
          type, nonce: bytes(f['nonce'], 'nonce', 32), time: time(f['time'], 'time'),
          versions: versions(f['versions'], 'versions'), incarnation: id(f['incarnation'], 'incarnation')
        }
      case 'ready':
        return { type, seq: whole(f['seq'], 'seq', 1), event: whole(f['event'], 'event', 0), wrap: orNull(f['wrap'], 'wrap', wrap) }
      case 'event':
        return { type, ...teamEvent(f, 'event') }
      case 'error':
        return {
          type, ...optional(f, 'n', number), code: errorCode(f['code']),
          ...optional(f, 'retryAfter', (v, where) => whole(v, where, 1)), ...optional(f, 'versions', versions)
        }
      case 'records':
        return { type, n: number(f['n']), records: list(f['records'], 'records', record), more: flag(f['more'], 'more') }
      case 'events':
        return {
          type, n: number(f['n']), events: list(f['events'], 'events', teamEvent),
          upTo: whole(f['upTo'], 'upTo', 0), more: flag(f['more'], 'more')
        }
      case 'messages':
        return { type, n: number(f['n']), messages: list(f['messages'], 'messages', historyItem), more: flag(f['more'], 'more') }
      case 'count':
        return { type, n: number(f['n']), count: whole(f['count'], 'count', 0) }
      case 'machines':
        return { type, n: number(f['n']), machines: list(f['machines'], 'machines', machine) }
      case 'ok':
        return {
          type, n: number(f['n']), ...optional(f, 'seq', (v, where) => whole(v, where, 1)),
          ...optional(f, 'event', (v, where) => whole(v, where, 1)), ...optional(f, 'receivedAt', time)
        }
      default:
        throw new Refused('invalid', 'type')
    }
  })
}

export function writeFrame(f: ClientFrame | ServerFrame): string {
  return JSON.stringify(f)
}
