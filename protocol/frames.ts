// Frames and event types

import { type SignedRecord } from './log'
import { type Signed } from './signed'

export type ErrorCode =
  | 'unsupported_version' | 'unauthenticated' | 'removed' | 'team_deleted' | 'forbidden'
  | 'not_found' | 'invalid' | 'too_large' | 'log_conflict' | 'stale_epoch' | 'id_conflict'
  | 'conversation_gone' | 'not_a_member' | 'clock' | 'invite_closed' | 'code_invalid'
  | 'limit_reached' | 'rate_limited' | 'restoring' | 'internal'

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

export function readClientFrame(text: string): ClientFrame {
  throw new Error('not built')
}

export function readServerFrame(text: string): ServerFrame {
  throw new Error('not built')
}

export function writeFrame(f: ClientFrame | ServerFrame): string {
  throw new Error('not built')
}
