// Messages with real keys, and the service's events over an `AcmeTeam`: numbered, in order, with no rule of its own.

import * as P from '../protocol/index'
import { ServiceError, type Ask } from '../src/connection'
import { AT, newId, service, type AcmeTeam, type Machine } from './acme-team'

type Event = P.TeamEvent
type Written = { id: string; conversation: string; wire: P.Signed }
export type Over = Partial<P.MessagePayload> & { title?: string; text?: string; sign?: string; key?: P.Bytes; content?: P.Bytes; more?: object }

/** Signed by that computer under the team's epoch of now. `content`: encrypted as it is. `more`: fields beside the known ones. */
export async function write(t: AcmeTeam, from: Machine, to: string, over: Over = {}): Promise<Written> {
  const { title = 'Hello', text = 'Hi', sign = from.sign, key = t.keys[t.keys.length - 1], content, more, ...head } = over
  const h = {
    team: t.state.team, id: newId(), conversation: newId(), from: { person: from.person, machine: from.id }, to,
    epoch: t.state.epochs.length, head: { seq: t.state.seq, hash: t.state.hash }, at: AT, ...head,
  }
  const signer = await P.signKey(P.fromB64(sign))
  let wire: P.Signed
  if (content || more) {
    const nonce = P.randomBytes(12)
    const plain = content ?? P.utf8(JSON.stringify({ title, text }))
    const ct = await P.seal(await P.messageKey(key, h.id), nonce, plain, P.aad.message(h))
    wire = await P.signPayload('message', signer, { v: 1, ...h, nonce: P.toB64(nonce), ct: P.toB64(ct), ...more })
  } else wire = await P.sealMessage(h, h.inReplyTo ? { text } : { title, text }, key, signer, P.randomBytes(12))
  return { id: h.id, conversation: h.conversation, wire }
}

export function mailService(team: AcmeTeam, page = 50) {
  const w = {
    ...service(team, page), events: [] as Event[], acks: [] as string[], delivered: new Map<string, string>(), more: 0,
    /** Before each question; it may throw */
    before: async (_: Ask): Promise<void> => {},
    /** Answers in place of it, when it gives something */
    closed: null as ((_: Ask) => Promise<object | null>) | null,
  }
  const next = () => w.events.length + w.more + 1
  const add = <E extends Event>(e: Omit<E, 'event'>, event = next()): E => {
    const made = { event, ...e } as E
    w.events.push(made)
    w.more = event - w.events.length
    return made
  }
  const log = w.ask
  const ask = async (f: Ask): Promise<any> => {
    await w.before(f)
    const other = await w.closed?.(f)
    if (other) return other
    if (f.type === 'log' || f.type === 'append') return log(f, 'ok')
    w.asked.push(f)
    if (f.type === 'sync') {
      const all = w.events.filter((e) => e.event > f.after)
      const events = all.slice(0, page)
      return { type: 'events', n: 1, events, upTo: all.length > page ? events[page - 1].event : next() - 1, more: all.length > page }
    }
    if (f.type === 'history') {
      const all = w.events.filter((e) => e.kind === 'message').reverse()
        .filter((e) => (!f.before || e.event < f.before) && (!f.conversation || idOf(e.message, 'conversation') === f.conversation))
      const some = all.slice(0, Math.min(page, f.limit ?? 50))
      return { type: 'messages', n: 1, more: all.length > some.length, messages: some.map((e) => ({ event: e.event, message: e.message, receivedAt: e.receivedAt, deliveredAt: w.delivered.get(idOf(e.message, 'id')) ?? null })) }
    }
    if (f.type === 'ack') w.acks.push(...f.ids)
    if (f.type === 'delete') drop(f.id)
    if (f.type === 'send') return stored(f.message)
    return { type: 'ok', n: 1 }
  }
  /** The id before any other check, then the protocol's */
  const stored = async (wire: P.Signed) => {
    const id = idOf(wire, 'id')
    const had = w.events.find((e) => e.kind === 'message' && idOf(e.message, 'id') === id)
    if (had?.kind === 'message') {
      if (had.message.payload !== wire.payload) throw new ServiceError('id_conflict')
      return { type: 'ok', n: 1, event: had.event, receivedAt: had.receivedAt }
    }
    try {
      const hashes = await Promise.all(w.team.records.map(async (r) => (await P.readRecord(r)).hash))
      await P.checkSent(w.team.state, wire, (seq) => hashes[seq - 1])
    } catch (e) {
      throw new ServiceError(e instanceof P.Refused ? (e.reason as 'invalid') : 'internal')
    }
    const e = add({ kind: 'message', message: wire, receivedAt: AT } as Event)
    return { type: 'ok', n: 1, event: e.event, receivedAt: AT }
  }
  const drop = (id: string) => {
    w.events = w.events.filter((e) => e.kind !== 'message' || idOf(e.message, 'id') !== id)
    w.more++
    return add({ kind: 'deleted', id } as Event)
  }
  return Object.assign(w, {
    ask: ask as any, drop, next,
    message: (m: { wire: P.Signed }, receivedAt = AT) => add({ kind: 'message', message: m.wire, receivedAt } as Event),
    record: (record: P.SignedRecord) => add({ kind: 'record', record } as Event),
    event: (e: object) => add(e as Event),
    ready: () => ({ type: 'ready', seq: team.state.seq, event: next() - 1, wrap: null }) as const,
    count: (type: Ask['type']) => w.asked.filter((f) => f.type === type).length,
  })
}
const idOf = (s: P.Signed, field: 'id' | 'conversation'): string => {
  try {
    return JSON.parse(P.fromUtf8(P.fromB64(s.payload)))[field]
  } catch {
    return ''
  }
}
