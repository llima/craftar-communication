// Messages: sealed and checked

import { type Bytes } from './bytes'
import { type SignKey } from './crypto'
import { type Signed } from './signed'
import { type LogState } from './log'

export type MessagePayload = {
  v: 1
  team: string
  id: string
  conversation: string
  inReplyTo?: string
  from: { person: string; machine: string }
  to: string
  epoch: number
  head: { seq: number; hash: string }
  at: string
  nonce: string
  ct: string
}

export type Content = { title?: string; text: string }

export function writeContent(c: Content): Bytes {
  throw new Error('not built')
}

export async function sealMessage(
  h: Omit<MessagePayload, 'v' | 'nonce' | 'ct'>,
  c: Content,
  key: Bytes,
  sign: SignKey,
  nonce: Bytes
): Promise<Signed> {
  throw new Error('not built')
}

export function readMessage(s: unknown): MessagePayload {
  throw new Error('not built')
}

export async function checkSent(
  state: LogState,
  s: unknown,
  hashAt: (seq: number) => string | undefined
): Promise<MessagePayload> {
  throw new Error('not built')
}

export async function checkReceived(
  state: LogState,
  me: string,
  s: unknown,
  hashAt: (seq: number) => string | undefined
): Promise<MessagePayload> {
  throw new Error('not built')
}

export async function openMessage(m: MessagePayload, key: Bytes | null): Promise<Content> {
  throw new Error('not built')
}
