// Messages: sealed and checked

import { Refused } from './refused'
import { toB64, fromB64, utf8, fromUtf8, readJson, type Bytes } from './bytes'
import { checkTitle, checkText, checkTime, checkFields } from './text'
import { seal, open, type SignKey } from './crypto'
import { signPayload, verifyPayload, type Signed } from './signed'
import { isCurrent, type LogState } from './log'
import { messageKey, aad } from './keys'
import { MESSAGE_BYTES, CT_BYTES } from './limits'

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
  const obj: Record<string, string> = {}
  if (c.title !== undefined) obj['title'] = c.title
  obj['text'] = c.text
  return utf8(JSON.stringify(obj))
}

export async function sealMessage(
  h: Omit<MessagePayload, 'v' | 'nonce' | 'ct'>,
  c: Content,
  key: Bytes,
  sign: SignKey,
  nonce: Bytes
): Promise<Signed> {
  const isFirst = h.inReplyTo === undefined
  if (isFirst && c.title === undefined) throw new Refused('invalid', 'title')
  if (!isFirst && c.title !== undefined) throw new Refused('invalid', 'title')
  
  if (c.title !== undefined) checkTitle(c.title)
  checkText(c.text)
  
  const content = writeContent(c)
  const header: { team: string; id: string; conversation: string; from: { person: string; machine: string }; to: string; epoch: number } = {
    team: h.team, id: h.id, conversation: h.conversation, from: h.from, to: h.to, epoch: h.epoch
  }
  const msgAad = aad.message(header)
  const msgKey = await messageKey(key, h.id)
  const ct = await seal(msgKey, nonce, content, msgAad)
  
  if (ct.length > CT_BYTES) throw new Refused('too_large', 'ct')
  
  const payload: MessagePayload = {
    v: 1,
    team: h.team,
    id: h.id,
    conversation: h.conversation,
    ...(h.inReplyTo !== undefined ? { inReplyTo: h.inReplyTo } : {}),
    from: h.from,
    to: h.to,
    epoch: h.epoch,
    head: h.head,
    at: h.at,
    nonce: toB64(nonce),
    ct: toB64(ct)
  } as MessagePayload
  
  return signPayload('message', sign, payload)
}

export function readMessage(s: unknown): MessagePayload {
  if (s === null || typeof s !== 'object' || Array.isArray(s)) throw new Refused('invalid', 'message')
  const outer = s as Record<string, unknown>
  
  if (!Object.hasOwn(outer, 'payload') || !Object.hasOwn(outer, 'sig')) throw new Refused('invalid', 'message')
  for (const key of Object.keys(outer)) {
    if (key !== 'payload' && key !== 'sig') throw new Refused('unknown_field', 'field')
  }
  
  fromB64(outer['sig'], 64)
  const bytes = fromB64(outer['payload'])
  
  if (bytes.length > MESSAGE_BYTES) throw new Refused('too_large', 'payload')
  
  const value = readJson(bytes)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Refused('invalid', 'payload')
  const val = value as Record<string, unknown>
  
  const v = val['v']
  if (v !== 1) {
    if (typeof v === 'number' && v > 1) throw new Refused('unknown_version', 'v')
    throw new Refused('invalid', 'v')
  }
  
  const hasInReplyTo = Object.hasOwn(val, 'inReplyTo')
  const optional = hasInReplyTo ? ['inReplyTo'] : []
  const obj = checkFields(val, ['v', 'team', 'id', 'conversation', 'from', 'to', 'epoch', 'head', 'at', 'nonce', 'ct'], optional)
  
  fromB64(obj['team'], 32)
  fromB64(obj['id'], 16)
  fromB64(obj['conversation'], 16)
  fromB64(obj['to'], 16)
  checkTime(obj['at'])
  fromB64(obj['nonce'], 12)
  
  const ctBytes = fromB64(obj['ct'])
  if (ctBytes.length > CT_BYTES) throw new Refused('too_large', 'ct')
  
  const fromObj = checkFields(obj['from'], ['person', 'machine'], [])
  fromB64(fromObj['person'], 16)
  fromB64(fromObj['machine'], 16)
  
  const headObj = checkFields(obj['head'], ['seq', 'hash'], [])
  if (typeof headObj['seq'] !== 'number' || !Number.isInteger(headObj['seq']) || headObj['seq'] < 1) {
    throw new Refused('invalid', 'head.seq')
  }
  fromB64(headObj['hash'], 32)
  
  if (typeof obj['epoch'] !== 'number' || !Number.isInteger(obj['epoch']) || obj['epoch'] < 1) {
    throw new Refused('invalid', 'epoch')
  }
  
  if (hasInReplyTo) {
    if (typeof obj['inReplyTo'] !== 'string' || obj['inReplyTo'] === '') throw new Refused('invalid', 'inReplyTo')
    fromB64(obj['inReplyTo'], 16)
  }
  
  const result: MessagePayload = {
    v: 1,
    team: obj['team'] as string,
    id: obj['id'] as string,
    conversation: obj['conversation'] as string,
    from: { person: fromObj['person'] as string, machine: fromObj['machine'] as string },
    to: obj['to'] as string,
    epoch: obj['epoch'] as number,
    head: { seq: headObj['seq'] as number, hash: headObj['hash'] as string },
    at: obj['at'] as string,
    nonce: obj['nonce'] as string,
    ct: obj['ct'] as string
  }
  if (hasInReplyTo) result.inReplyTo = obj['inReplyTo'] as string
  
  return result
}

export async function checkSent(
  state: LogState,
  s: unknown,
  hashAt: (seq: number) => string | undefined
): Promise<MessagePayload> {
  const m = readMessage(s)
  const outer = s as Record<string, unknown>
  
  if (state.deleted) throw new Refused('team_deleted', 'state')
  
  if (m.team !== state.team) throw new Refused('invalid', 'team')
  
  const machine = state.machines.find(x => x.id === m.from.machine && isCurrent(x, state.seq))
  if (!machine) throw new Refused('unauthenticated', 'from.machine')
  if (machine.person !== m.from.person) throw new Refused('unauthenticated', 'from.person')
  
  await verifyPayload('message', machine.sign, { payload: outer['payload'] as string, sig: outer['sig'] as string })
  
  const currentEpoch = state.epochs[state.epochs.length - 1].number
  if (m.epoch < currentEpoch) throw new Refused('stale_epoch', 'epoch')
  if (m.epoch > currentEpoch) throw new Refused('invalid', 'epoch')
  
  if (m.head.seq > state.seq) throw new Refused('invalid', 'head.seq')
  const hash = hashAt(m.head.seq)
  if (hash !== m.head.hash) throw new Refused('invalid', 'head.hash')
  
  const epochAtHead = [...state.epochs].reverse().find(e => e.seq <= m.head.seq)
  if (!epochAtHead || epochAtHead.number !== m.epoch) {
    throw new Refused('invalid', 'epoch')
  }
  
  if (m.head.seq < machine.from) throw new Refused('invalid', 'head.seq')
  
  if (m.to === m.from.person) throw new Refused('invalid', 'to')
  const recipient = state.persons.find(p => p.id === m.to && isCurrent(p, state.seq))
  if (!recipient) throw new Refused('not_a_member', 'to')
  
  return m
}

export async function checkReceived(
  state: LogState,
  me: string,
  s: unknown,
  hashAt: (seq: number) => string | undefined
): Promise<MessagePayload> {
  const m = readMessage(s)
  const outer = s as Record<string, unknown>
  
  if (m.team !== state.team) throw new Refused('invalid', 'team')
  
  if (m.to !== me && m.from.person !== me) throw new Refused('invalid', 'me')
  if (m.to === m.from.person) throw new Refused('invalid', 'to')
  
  const machine = state.machines.find(x => x.id === m.from.machine)
  if (machine) {
    await verifyPayload('message', machine.sign, { payload: outer['payload'] as string, sig: outer['sig'] as string })
    
    if (m.head.seq > state.seq) throw new Refused('head_ahead', 'signed')
    
    const hash = hashAt(m.head.seq)
    if (hash !== m.head.hash) throw new Refused('log_split', 'head.hash')
    
    if (!isCurrent(machine, m.head.seq)) throw new Refused('unauthenticated', 'from.machine')
    if (machine.person !== m.from.person) throw new Refused('unauthenticated', 'from.person')
    
    const epochAtHead = [...state.epochs].reverse().find(e => e.seq <= m.head.seq)
    if (!epochAtHead || epochAtHead.number !== m.epoch) {
      throw new Refused('invalid', 'epoch')
    }
  } else {
    if (m.head.seq > state.seq) throw new Refused('head_ahead', 'unsigned')
    throw new Refused('unauthenticated', 'from.machine')
  }
  
  return m
}

export async function openMessage(m: MessagePayload, key: Bytes | null): Promise<Content> {
  if (key === null) throw new Refused('key_not_held', 'key')
  
  const header: { team: string; id: string; conversation: string; from: { person: string; machine: string }; to: string; epoch: number } = {
    team: m.team, id: m.id, conversation: m.conversation, from: m.from, to: m.to, epoch: m.epoch
  }
  const msgAad = aad.message(header)
  const msgKey = await messageKey(key, m.id)
  const nonce = fromB64(m.nonce, 12)
  const ct = fromB64(m.ct)
  
  const plain = await open(msgKey, nonce, ct, msgAad)
  
  const value = readJson(plain)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Refused('invalid', 'content')
  const val = value as Record<string, unknown>
  
  const hasTitle = Object.hasOwn(val, 'title')
  const hasInReplyTo = m.inReplyTo !== undefined
  
  if (hasInReplyTo && hasTitle) throw new Refused('invalid', 'title')
  if (!hasInReplyTo && !hasTitle) throw new Refused('invalid', 'title')
  
  try {
    const optional = hasTitle ? ['title'] : []
    const obj = checkFields(val, ['text'], optional)
    
    if (hasTitle) checkTitle(obj['title'])
    checkText(obj['text'])
    
    const result: Content = { text: obj['text'] as string }
    if (hasTitle) result.title = obj['title'] as string
    
    return result
  } catch (e) {
    if (e instanceof Refused && (e.reason === 'unknown_field' || e.reason === 'too_large')) {
      throw new Refused('invalid', e.where)
    }
    throw e
  }
}
