// The messages on this computer (Spec 68 sections 7 to 9, Spec 69 section 5.5): verified one by one before anything of them is shown.
//
// A message is kept first and counted as received once it opened. So one that is kept and not received yet waits for its key,
// or for the end of what a stop cut, and both go on in the same way.

import { checkReceived, openMessage, readMessage, readRecord, Refused } from '../protocol/index'
import type { Content, HistoryItem, MessagePayload, Signed, TeamEvent } from '../protocol/index'
import type { TeamClock } from './clock'
import { ServiceError, type Connection, type Ready } from './connection'
import type { Deliveries } from './deliveries'
import type { Drafts } from './drafts'
import type { Outbox } from './outbox'
import { Queue } from './host'
import type { Blob, Kept, Store } from './store'
import type { Talks } from './talks'
import type { Team } from './team'

export type Refusal = 'proof' | 'hidden' | 'unreadable' | 'newer'
/** Its number is the event's: the same message refused twice is told once */
export type RefusedOne = { id: number; at: string; why: Refusal }
export type Item = {
  id: string
  conversation: string
  inReplyTo: string | null
  from: string
  to: string
  at: string
  receivedAt: string
  key: 'open' | 'no_key'
  /** The message it answers is not held */
  orphan: boolean
  mine: boolean
  /** `null` when it is not mine */
  sent: 'sent' | 'delivered' | 'answered' | 'lost' | null
  aside: boolean
}

/** `start`: where it began: what came before has no event for this computer, and is news only when a restore reads the history again. `passed`: the computers whose removal's event came, by its number. `acks`: those not answered yet. `of`: the service that it is of. */
type Cursor = { at: number; start: number; passed: Record<string, number>; acks: string[]; of?: string; redo?: Redo | null }
/** What is still to be done once a restored team is open again, in this order. `repeat`: the deletions that the person pressed. `from`: how far
 * the ones that this computer missed were read, up to `to`. `lost`: the person's messages that nobody was known to have, and that
 * the history did not show yet. */
type Redo = { repeat: string[]; from: number | null; to: number; lost: string[]; only?: boolean }
/** `full`: something that arrives found no room in it */
type Reading = { before: number | null; full: boolean }
/** What the outbox keeps of one that the service lost */
type Again = { to: string; conversation: string | null; title: string | null; text: string }
/** By the day it was received, or deleted. What is as old as `floor`, or older, is no longer known, and is never news. `own`: this person's, deleted
 * here or on another computer of theirs. `missed`: deleted here when the service had lost it, and to whom each went, until it is dismissed. `lost`: sent by this person, and gone from the service. */
type Ids = { seen: Record<string, number>; gone: Record<string, number>; own?: Record<string, number>; lost?: Record<string, number>; missed?: Record<string, string>; floor: number }
/** `of`: its signature, by which it is known under another number */
type KeptRefusal = RefusedOne & { of?: string; dismissed: boolean }
type Header = Pick<MessagePayload, 'inReplyTo' | 'at' | 'epoch'>
/** `wait`: it can not be judged now, and is neither refused nor passed */
type Judged = Refusal | 'wait' | null

const DAY = 24 * 60 * 60_000
const YEAR = 365
const PAGE = 50
const MINUTE = 60_000
/** Of one answer to what was missed: more than a year of a busy team */
const MOST_PAGES = 10_000
/** Pages asked for in one press, when all that they bring is here already */
const PAGES = 10
const REFUSALS = 200
const ACKS = 1_000
/** In characters: older messages that this computer has no room to keep */
const FETCHED = 8 * 1024 * 1024
const day = (time: string) => Math.floor(Date.parse(time) / DAY)

export class Mail {
  private readonly team: Team
  private readonly store: Store
  private readonly deliveries: Deliveries
  private readonly drafts: Drafts
  private readonly talks: Talks
  private readonly ask: Connection['ask']
  private readonly clock: TeamClock
  private readonly arrived: (i: Item) => void
  private readonly after: (ms: number, run: () => void) => void
  /** Before a message that the service lost is said to be: its text goes back to the person */
  private readonly notDelivered: (id: string) => Promise<void>
  /** One that the service lost is erased here: its text goes from wherever it waits for a press */
  private readonly forget: (id: string) => Promise<void>
  /** Answers that came back, and are not among the drafts */
  private readonly answers: Outbox['answers']
  private readonly openOne: typeof openMessage
  private readonly blobs: { cursor: Blob<Cursor>; ids: Blob<Ids>; refusals: Blob<KeptRefusal[]> }
  /** What the network and the disk change together: a page, an event, a deletion */
  private readonly queue = new Queue()

  private cursor: Cursor | null = null
  private ids: Ids = { seen: {}, gone: {}, floor: 0 }
  private refused: KeptRefusal[] = []
  private readonly dirty = new Set<'cursor' | 'ids' | 'refusals'>()
  /** Received and not announced yet */
  private news: string[] = []
  /** The service pushes, and the cursor follows. Without it an event is left for the next `sync`. */
  private live = false
  private waitsForRoom = false
  /** How far the events after a full disk were read, though the cursor waits: a connection cut there goes on from it */
  private readTo = 0
  private readonly headers = new Map<string, Header>()
  private readonly fetched = new Map<string, Kept>()
  /** How far back `older` went, by conversation */
  private readonly back = new Map<string, number>()
  /** Conversations whose earlier messages were asked for in this connection */
  private readonly looked = new Set<string>()
  /** The reading that follows a restore: the one that goes on, and how far back its history is */
  private redoing: Reading | null = null

  constructor(p: {
    team: Team; store: Store; deliveries: Deliveries; drafts: Drafts; talks: Talks; ask: Connection['ask']; clock: TeamClock; arrived(i: Item): void
    after(ms: number, run: () => void): void; notDelivered(id: string): Promise<void>; forget(id: string): Promise<void>; answers: Outbox['answers']
    open?: typeof openMessage
  }) {
    this.team = p.team
    this.store = p.store
    this.deliveries = p.deliveries
    this.drafts = p.drafts
    this.talks = p.talks
    this.ask = p.ask
    this.clock = p.clock
    this.arrived = p.arrived
    this.after = p.after
    this.notDelivered = p.notDelivered
    this.forget = p.forget
    this.answers = p.answers
    this.openOne = p.open ?? openMessage
    this.blobs = { cursor: p.store.blob('cursor'), ids: p.store.blob('ids'), refusals: p.store.blob('refusals') }
    this.load()
  }

  /** Again after the store opened, or was erased */
  load(): void {
    this.cursor = this.blobs.cursor.get()
    const ids = this.blobs.ids.get()
    this.ids = ids ?? { seen: {}, gone: {}, floor: 0 }
    // The text that waits to be sent again, pressed already or not, says by itself that it was lost: only such a row has the field
    if (!ids) for (const { id, lost } of this.store.table<{ id: string; lost?: boolean }>('outbox').all()) if (lost !== undefined) this.ids.lost = { ...this.ids.lost, [id]: this.today() }
    this.refused = this.blobs.refusals.get() ?? []
    this.dirty.clear()
    this.news = []
    this.live = false
    this.waitsForRoom = false
    this.readTo = 0
    this.redoing = null
    for (const m of [this.headers, this.fetched, this.back, this.looked]) m.clear()
  }

  /** The log to its head, then what was missed, then live events */
  resume(r: Ready): Promise<void> {
    return this.queue.run(async () => {
      this.live = false
      this.looked.clear()
      await this.team.catchUp(r.seq)
      const state = this.team.state()
      if (!this.cursor && state && this.team.following()) {
        // One whose cursor was lost reads everything again: what it knows is not news
        const first = this.blobs.ids.get() === null && this.store.messages.newest().length === 0
        // A removal in the log when the cursor begins has no event to come after
        const passed = first ? state.machines.filter((m) => m.to !== null && m.to <= r.seq).map((m) => [m.id, r.event]) : []
        const at = first ? r.event : 0
        const cursor = { at, start: at, passed: Object.fromEntries(passed), acks: [], of: this.team.known() ?? undefined }
        // Before anything else is on the disk: a cursor made later would take the past for news
        await this.blobs.cursor.put(cursor)
        this.cursor = cursor
      }
      if (this.cursor && this.team.following()) await this.ofThisService(r)
      // Beyond what there is: that number was never true, and what came since is read again
      if (this.cursor && this.team.following() && this.cursor.at > r.event) {
        this.cursor.at = Math.min(this.cursor.start, r.event)
        for (const m of Object.keys(this.cursor.passed)) this.passes(m, r.event)
        this.dirty.add('cursor')
      }
      if (this.readTo > r.event) this.readTo = 0
      await this.sync()
    })
  }

  /** The numbers of a service that was restored are given again: the cursor begins at its last one */
  private async ofThisService(r: Ready): Promise<void> {
    const [cursor, of] = [this.cursor as Cursor, this.team.known() as string]
    if (cursor.of === of) return
    if (cursor.of === undefined) {
      cursor.of = of
      return void this.dirty.add('cursor')
    }
    // Of the first connection that found it open, also when a stop came before this
    const first = this.team.opened() ?? r
    const [seq, event] = [Math.min(first.seq, r.seq), Math.min(first.event, r.event)]
    const mine = this.items(this.held().filter((k) => k.from === this.team.me().person && !k.deliveredAt))
    // What only this computer has stays before what comes from now on
    for (const k of this.held().filter((x) => x.event > event)) await this.renumber(k, event)
    this.refused = this.refused.map((x, n) => ({ ...x, id: n - this.refused.length }))
    this.dirty.add('refusals')
    // Whose removal had passed here stays out, whatever the service says that its log holds now
    const removed = (this.team.state()?.machines ?? []).filter((m) => m.to !== null && m.to <= seq).map((m) => m.id)
    const passed = [...Object.keys(cursor.passed), ...removed].map((id) => [id, event])
    this.cursor = {
      at: event, start: event, passed: Object.fromEntries(passed), acks: cursor.acks, of,
      redo: { repeat: Object.keys(this.ids.own ?? {}), from: 0, to: event, lost: mine.filter((i) => i.sent === 'sent').map((i) => i.id) },
    }
    // Until the history is read their text is here alone. Without room they are as every other.
    for (const id of this.cursor.redo?.lost ?? []) {
      const k = this.store.messages.get(id)
      if (k) await this.store.messages.put(k, true)
    }
    this.dirty.add('cursor')
    this.readTo = 0
    await this.commit()
  }

  private async renumber(k: Kept, event: number): Promise<void> {
    if (this.fetched.has(k.id)) this.fetched.set(k.id, { ...k, event })
    if (this.store.messages.get(k.id)) await this.store.messages.put({ ...k, event }, this.store.messages.pinned(k.id))
  }

  /** One part at a time, so that what comes meanwhile is not held. What a cut leaves, the next connection takes up. */
  private async again(): Promise<void> {
    if (!this.cursor?.redo) return
    const mine = (this.redoing = { before: null, full: false })
    // `live` is still of the connection before, until the next one is read, or as far as there is room for it
    const goes = () => mine === this.redoing && (this.live || this.waitsForRoom) && !this.team.restoring() && this.team.out() === null && this.cursor?.of === this.team.known() && !!this.cursor?.redo
    const ends = () => { if (mine === this.redoing) this.redoing = null }
    const part = async () => {
      if (!goes()) return ends(), false
      // The log is being read: nothing can be judged now
      if (!this.team.following()) throw new ServiceError('internal')
      await this.part(this.cursor?.redo as Redo, mine)
      return true
    }
    try {
      while (await this.queue.run(part));
    } catch (e) {
      if (e instanceof ServiceError && e.code === 'lost') return ends()
      const wait = e instanceof ServiceError && e.code === 'rate_limited' ? Math.min((e.retryAfter ?? 60) * 1_000, DAY) : MINUTE
      // Whether it still goes on is looked at in its turn: an event may be being taken now
      this.after(wait, () => { if (mine === this.redoing) void this.again() })
    }
  }

  private async part(redo: Redo, reading: Reading): Promise<void> {
    const cursor = this.cursor as Cursor
    const done = async (left: Redo | null) => {
      cursor.redo = left
      this.dirty.add('cursor')
      await this.commit()
    }
    const [id, ...repeat] = redo.repeat
    if (id !== undefined) {
      await this.ask({ type: 'delete', id }, 'ok').catch((e) => {
        // It has it no more, or never had it
        if (!(e instanceof ServiceError) || !['not_found', 'forbidden'].includes(e.code)) throw e
      })
      return done(redo.only && !repeat.length ? null : { ...redo, repeat })
    }
    if (redo.from !== null) {
      const a = await this.ask({ type: 'sync', after: redo.from }, 'events')
      // One that left the disk may still have its project here, a delivery or a draft of an answer
      for (const e of a.events) if (e.kind === 'deleted' && (this.local(e.id) || this.talks.has(e.id) || this.outlives().has(e.id))) await this.deleted(e.id)
      if (a.upTo < redo.to && (!a.more || a.upTo <= redo.from)) throw new ServiceError('internal')
      return done({ ...redo, from: a.upTo >= redo.to ? null : a.upTo })
    }
    const { lowest, more } = await this.page(null, reading.before)
    // What has no room is read again once there is: as with an event, no timer asks for it. What this person sent may be what
    // holds it, and leaves only when the whole history said what the service has: until then its text may be here alone.
    const holds = (cursor.redo as Redo).lost.length > 0 || this.ownPinned().length > 0
    if (reading.full && !holds) throw new ServiceError('lost')
    if (more) {
      reading.before = lowest
      return
    }
    for (const x of (cursor.redo as Redo).lost) {
      if (!this.local(x) && !this.store.table('outbox').get(x)) continue
      await this.notDelivered(x)
      this.ids.lost = { ...this.ids.lost, [x]: this.today() }
      this.dirty.add('ids')
      // It is said from here on: a later try of the others does not say it again
      await this.commit()
      const left = cursor.redo as Redo
      left.lost = left.lost.filter((y) => y !== x)
      this.dirty.add('cursor')
      await this.commit()
      // Its text is kept in the outbox now: it gives its room to the next one's
      if (this.store.messages.pinned(x)) await this.store.messages.unpin(x)
    }
    // What is left is of the history that was read: messages that were deleted, and are there
    const { repeat: there } = cursor.redo as Redo
    // Before it is said to be done: what fails here is done again
    for (const id of this.ownPinned()) await this.unpin(id)
    this.roomAgain()
    if (!reading.full) return done(there.length ? { repeat: there, from: null, to: redo.to, lost: [], only: true } : null)
    // There is room now: once more, for what had none
    Object.assign(reading, { before: null, full: false })
    await done({ repeat: there, from: null, to: redo.to, lost: [] })
  }

  /** This person's, which stay until the history says whether the service has them */
  private ownPinned(): string[] {
    const { messages } = this.store
    return messages.newest().filter((k) => k.from === this.team.me().person && messages.pinned(k.id)).map((k) => k.id)
  }

  /** The service has it, whoever sent it there */
  private found(id: string): void {
    const redo = this.cursor?.redo
    if (redo?.lost.includes(id)) {
      redo.lost = redo.lost.filter((x) => x !== id)
      this.dirty.add('cursor')
    }
    if (!this.isLost(id)) return
    delete this.ids.lost?.[id]
    this.dirty.add('ids')
  }

  /** Sent by this person, and lost by the service before anybody was known to have it */
  isLost(id: string): boolean {
    return this.ids.lost?.[id] !== undefined
  }

  /** Whether what the service has under the id of a lost one is that message: an id alone proves nothing */
  private async isThere(m: MessagePayload, wire: Signed): Promise<boolean> {
    if (!(this.isLost(m.id) || this.cursor?.redo?.lost.includes(m.id))) return true
    // One that left the disk to make room is known by its text, which waits to be sent again
    const held = this.local(m.id)
    const k = held ?? this.store.table<Again>('outbox').get(m.id)
    if (!k) return true
    if (held?.wire.payload !== wire.payload || held.wire.sig !== wire.sig) {
      const from = held ? held.from : this.team.me().person
      if (m.from.person !== from || m.to !== k.to || m.conversation !== k.conversation) return false
      const why = await this.judge(m, wire)
      if (why === 'wait') throw new ServiceError('internal')
      if (why) return false
      const [its, own] = [await this.open(m), held ? await this.open(readMessage(held.wire)) : (k as Again)]
      if (typeof its === 'string' || typeof own === 'string' || its.text !== own.text || (its.title ?? null) !== (own.title ?? null)) return false
    }
    this.found(m.id)
    if (this.store.messages.pinned(m.id)) await this.unpin(m.id)
    return true
  }

  /** Deleted by this person, whatever the service had of it then */
  isDeleted(id: string): boolean {
    return this.ids.own?.[id] !== undefined && this.isGone(id)
  }

  /** As it was signed */
  wire(id: string): Signed | null {
    return this.local(id)?.wire ?? null
  }

  /** Whether the message that the service has under that id is this person's, and says the same. It is kept when it is. */
  holds(m: { id: string; conversation: string; to: string; title: string | null; text: string }): Promise<boolean> {
    return this.queue.run(async () => {
      for (let before: number | null = null, n = 0; n < MOST_PAGES; n++) {
        const a: { messages: HistoryItem[]; more: boolean } = await this.ask({ type: 'history', limit: PAGE, conversation: m.conversation, ...(before && { before }) }, 'messages')
        for (const i of a.messages) {
          const it = this.read(i.message)
          if (typeof it === 'string' || it.id !== m.id) continue
          if (it.from.person !== this.team.me().person || it.to !== m.to || it.conversation !== m.conversation || (await this.judge(it, i.message)) !== null) return false
          const c = await this.open(it)
          if (typeof c === 'string' || c.text !== m.text || (c.title ?? null) !== m.title) return false
          await this.past(i, m.conversation)
          this.found(m.id)
          await this.commit()
          return this.local(m.id) !== null
        }
        const lowest = Math.min(...a.messages.map((i) => i.event))
        if (!a.more || a.messages.length === 0 || (before !== null && lowest >= before)) return false
        before = lowest
      }
      return false
    })
  }

  /** The person's *Check again* */
  check(): Promise<void> {
    return this.queue.run(async () => {
      await this.team.catchUp()
      await this.sync()
    })
  }

  event(e: TeamEvent): Promise<void> {
    return this.queue.run(async () => {
      // Not of the log that is here
      if (this.team.restoring() || this.team.out() !== null) return
      if (this.live) await this.take([e], e.event)
      // The cursor stays before the one that has no room
      else if (this.waitsForRoom) await this.only([e])
    })
  }

  /** Opened each time, and kept by nobody here. `null`: it is not held, or its key is not. */
  async content(id: string): Promise<Content | null> {
    const k = this.local(id)
    if (!k) return null
    const read = await this.open(readMessage(k.wire))
    return typeof read === 'string' ? null : read
  }

  async title(conversation: string): Promise<string | null> {
    const first = this.of(conversation).find((k) => !this.header(k).inReplyTo)
    return (first && (await this.content(first.id))?.title) ?? null
  }

  /** The title that is shown with message `id`: an answer has its conversation's */
  async titleOf(id: string): Promise<string | null> {
    const k = this.local(id)
    return k ? ((await this.content(id))?.title ?? (await this.title(k.conversation))) : null
  }

  item(id: string): Item | null {
    const k = this.local(id)
    return k && this.items([k])[0]
  }

  /** The newest first */
  all(): Item[] {
    return this.items(this.held())
  }

  /** The oldest first */
  conversation(id: string): Item[] {
    return this.items(this.of(id))
  }

  /** Received, and not yet read by an agent, set aside, or waiting for one to read it */
  toHand(): Item[] {
    return this.items(this.held().filter((k) => {
      if (k.from === this.team.me().person || !this.store.messages.pinned(k.id) || this.isAside(k.id) || this.deliveries.waiting(k.id)) return false
      return (this.deliveries.of(k.id)?.readAt ?? null) === null
    }))
  }

  refusals(): RefusedOne[] {
    return this.refused.filter((r) => !r.dismissed).map(({ id, at, why }) => ({ id, at, why }))
  }

  dismiss(id: number): Promise<void> {
    return this.queue.run(async () => {
      this.refused = this.refused.map((r) => (r.id === id ? { ...r, dismissed: true } : r))
      this.dirty.add('refusals')
      await this.commit()
    })
  }

  /** Until something that was not here comes, or there is no more */
  older(conversation: string | null): Promise<{ more: boolean }> {
    return this.queue.run(async () => {
      const key = conversation ?? ''
      const had = new Set(this.held().map((k) => k.id))
      for (let n = 1; ; n++) {
        const { lowest, more } = await this.page(conversation, this.back.get(key) ?? null)
        if (lowest !== null) this.back.set(key, lowest)
        if (!more || n === PAGES || this.held().some((k) => !had.has(k.id))) return { more }
      }
    })
  }

  /** Looks at one page before that event. `here`: the service did not answer, and only what is held was looked at. */
  search(words: string, before: number | null): Promise<{ items: Item[]; before: number | null; here: boolean }> {
    return this.queue.run(async () => {
      const earlier = () => this.held().filter((k) => before === null || k.event < before)
      let from: number | null
      let here = false
      try {
        const { lowest, more } = await this.page(null, before)
        from = more ? lowest : null
      } catch (e) {
        if (!(e instanceof ServiceError) || !['lost', 'restoring'].includes(e.code)) throw e
        here = true
        const rest = earlier()
        from = rest.length > PAGE ? rest[PAGE - 1].event : null
      }
      const wanted = plain(words).split(/\s+/).filter(Boolean)
      const found: Kept[] = []
      const [me, state] = [this.team.me().person, this.team.state()]
      for (const k of earlier()) {
        if (from !== null && k.event < from) continue
        const c = await this.content(k.id)
        if (!c) continue
        const other = k.from === me ? k.to : k.from
        const name = state?.persons.find((p) => p.id === other)?.name ?? ''
        const all = plain([await this.title(k.conversation) ?? '', c.text, name].join('\n'))
        if (wanted.every((w) => all.includes(w))) found.push(k)
      }
      return { items: this.items(found), before: from, here }
    })
  }

  async aside(id: string): Promise<void> {
    if (!this.local(id)) return
    await this.store.table<string>('aside').put(id, id)
    await this.unpin(id)
  }

  /** An agent read it. It may be told twice. One that was handed to another agent meanwhile waits for that one, and stays. */
  async handed(id: string): Promise<void> {
    if (this.deliveries.of(id)?.readAt !== null) await this.unpin(id)
  }

  /** It waits for an agent once more, so it does not leave to make room. With no room, it is as it was. */
  async stay(id: string): Promise<void> {
    const k = this.local(id)
    if (k && !this.store.messages.pinned(id)) await this.store.messages.put(k, true)
  }

  /** Before it is handed over again: it stays until it is read. `false`: it is not held, or there is no room. */
  async hold(id: string): Promise<boolean> {
    const k = this.local(id)
    if (!k || this.expired(k.receivedAt) || !(await this.store.messages.put(k, true))) return false
    await this.store.table<string>('aside').remove(id)
    return !this.isGone(id)
  }

  /** One of ours that the service stored */
  sent(wire: Signed, event: number, receivedAt: string): Promise<void> {
    return this.queue.run(async () => {
      const m = readMessage(wire)
      const k = this.local(m.id)
      if (this.isLost(m.id)) {
        this.found(m.id)
        if (k) {
          await this.renumber(k, event)
          return this.commit()
        }
        // It had left the disk to make room
      } else if (this.isKnown(m.id)) return
      await this.keep(m, wire, event, receivedAt, null, false)
      if (!this.store.messages.get(m.id)) this.remember(m, { event, message: wire, receivedAt, deliveredAt: null })
      this.received(m.id, false)
      await this.commit()
    })
  }

  /** The service said so, as an event or as its answer */
  wasDeleted(id: string): boolean {
    return this.isGone(id) && !this.store.messages.get(id) && !this.fetched.has(id)
  }

  /** For both, once the service has done it. One's own only. */
  remove(id: string): Promise<void> {
    return this.queue.run(async () => {
      const k = this.local(id)
      if (k && k.from !== this.team.me().person) throw new ServiceError('forbidden')
      let missed = false
      try {
        await this.ask({ type: 'delete', id }, 'ok')
      } catch (e) {
        // It has it no more: that is what was asked
        if (!k || !(e instanceof ServiceError) || e.code !== 'not_found') throw e
        // One that was deleted it would still know. It lost this one, or its time came.
        missed = !this.expired(k.receivedAt)
      }
      if (missed && k) this.ids.missed = { ...this.ids.missed, [id]: k.to }
      await this.deleted(id)
      await this.commit()
    })
  }

  /** Deleted here, while the service could tell nobody: the other person may still have it */
  missed(): { id: string; to: string }[] {
    return Object.entries(this.ids.missed ?? {}).map(([id, to]) => ({ id, to }))
  }

  dismissMissed(id: string): Promise<void> {
    return this.queue.run(async () => {
      const { [id]: _, ...missed } = this.ids.missed ?? {}
      this.ids.missed = missed
      this.dirty.add('ids')
      await this.commit()
    })
  }

  /** What was deleted while it was on its way: the service took it after the deletion, which is made until it is answered */
  removeAgain(id: string): Promise<void> {
    return this.queue.run(async () => {
      this.repeats(id)
      await this.commit()
    })
  }

  /** The service has one that this person deleted */
  private repeats(id: string): void {
    const cursor = this.cursor as Cursor
    const redo = cursor.redo ?? { repeat: [], from: null, to: cursor.at, lost: [], only: true }
    if (redo.repeat.includes(id)) return
    cursor.redo = { ...redo, repeat: [...redo.repeat, id] }
    this.dirty.add('cursor')
    // One that runs finds it by itself
    if (!this.redoing) void this.again()
  }

  /** The retention, from the time the service received each, and the ids that are kept for a while */
  sweep(): Promise<void> {
    return this.queue.run(async () => {
      const now = this.clock.atLeast()
      if (!now || !this.cursor || !this.team.state()) return
      const failed: unknown[] = []
      // One whose erasing was cut is still here
      const old = [...this.store.messages.newest(), ...this.fetched.values()].filter((k) => this.isGone(k.id) || this.expired(k.receivedAt))
      // One that left the disk, and is known here only by what is of it
      const rest = [...this.outlives()].filter(([id, at]) => !this.local(id) && this.over(id, at)).map(([id]) => ({ id }))
      const here = new Map<string, Kept[]>()
      for (const k of this.held()) if (!this.expired(k.receivedAt)) here.set(k.conversation, [...(here.get(k.conversation) ?? []), k])
      // Before they go, each record once and not once for each message
      await this.talks.sweep((id, at) => this.over(id, at), (c) => here.get(c) ?? []).catch((e) => failed.push(e))
      for (const { id } of [...old, ...rest]) await this.erase(id).catch((e) => failed.push(e))
      // What the disk refused at a press or at a reading: it stays while its newest delivery is unread, and not after it was read
      for (const k of this.store.messages.newest()) {
        const d = this.deliveries.of(k.id)
        const aside = this.isAside(k.id)
        if (k.from !== this.team.me().person && (d || aside)) await (!aside && d?.readAt === null ? this.stay(k.id) : this.unpin(k.id)).catch((e) => failed.push(e))
      }
      const aside = this.store.table<string>('aside')
      for (const id of aside.all()) if (!this.local(id)) await aside.remove(id).catch((e) => failed.push(e))
      const floor = day(now) - this.window()
      // One that left the disk, and whose text waits to be sent again
      const rows = this.store.table<{ id: string; pressedAt: number }>('outbox')
      for (const id of Object.keys(this.ids.lost ?? {})) {
        const row = this.local(id) ? null : rows.get(id)
        if (row && this.expired(new Date(row.pressedAt).toISOString())) await this.erase(id).catch((e) => failed.push(e))
      }
      if (floor > this.ids.floor) {
        // For as long as it, or its text, is held
        const still = Object.fromEntries(Object.entries(this.ids.lost ?? {}).filter(([id]) => this.local(id) || rows.get(id)))
        const young = (ids: Record<string, number>) => Object.fromEntries(Object.entries(ids).filter(([, d]) => d > floor))
        this.ids = { seen: young(this.ids.seen), gone: young(this.ids.gone), own: young(this.ids.own ?? {}), lost: { ...young(this.ids.lost ?? {}), ...still }, missed: this.ids.missed, floor }
        this.dirty.add('ids')
      }
      await this.commit()
      if (failed.length) throw failed[0]
    })
  }

  /** The messages that a delivery or a draft of an answer names, and when the service received each, or else a later moment */
  private outlives(): Map<string, string> {
    const all = new Map<string, string>()
    const put = (id: string, at: string | null | undefined, late: number) => all.set(id, at ?? all.get(id) ?? this.talks.at(id) ?? new Date(late).toISOString())
    for (const d of this.drafts.all()) if (d.inReplyTo !== null) put(d.inReplyTo, d.received, d.at)
    for (const a of this.answers()) put(a.inReplyTo, a.received, a.at)
    for (const d of this.deliveries.all()) put(d.message, d.received, d.at)
    return all
  }

  // What is held

  /** Deleted, or past its time, whether or not it is held */
  over(id: string, receivedAt: string): boolean {
    return this.isGone(id) || this.expired(receivedAt)
  }

  /** Its place in the order of the service, which a page of the history ends by */
  eventOf(id: string): number {
    return this.local(id)?.event ?? 0
  }

  private local(id: string): Kept | null {
    return this.isGone(id) ? null : (this.store.messages.get(id) ?? this.fetched.get(id) ?? null)
  }

  /** The newest first */
  private held(): Kept[] {
    const kept = this.store.messages
    const more = [...this.fetched.values()].filter((k) => !kept.get(k.id))
    return [...kept.newest(), ...more].filter((k) => !this.isGone(k.id)).sort((a, b) => b.event - a.event)
  }

  private of(conversation: string): Kept[] {
    return this.held().filter((k) => k.conversation === conversation).reverse()
  }

  private header(k: Kept): Header {
    let h = this.headers.get(k.id)
    if (!h) {
      const { inReplyTo, at, epoch } = readMessage(k.wire)
      this.headers.set(k.id, (h = { inReplyTo, at, epoch }))
    }
    return h
  }

  private items(list: Kept[]): Item[] {
    // Also before there is a key store to say who this is
    if (!list.length) return []
    const me = this.team.me().person
    const answered = new Set(this.held().filter((k) => k.from !== me).map((k) => this.header(k).inReplyTo))
    return list.map((k) => {
      const { inReplyTo = null, at, epoch } = this.header(k)
      const mine = k.from === me
      const sent = answered.has(k.id) ? 'answered' : k.deliveredAt ? 'delivered' : 'sent'
      return {
        id: k.id, conversation: k.conversation, inReplyTo, from: k.from, to: k.to, at, receivedAt: k.receivedAt,
        key: this.hasKey(epoch) ? 'open' : 'no_key', orphan: inReplyTo !== null && !this.local(inReplyTo),
        mine, sent: !mine ? null : this.isLost(k.id) ? 'lost' : sent, aside: this.isAside(k.id),
      }
    })
  }

  /** Also while the key store does not answer */
  private hasKey(epoch: number): boolean {
    try {
      return this.team.key(epoch) !== null
    } catch {
      return false
    }
  }

  private isGone(id: string): boolean {
    return this.ids.gone[id] !== undefined
  }

  private isKnown(id: string): boolean {
    return this.isGone(id) || this.ids.seen[id] !== undefined
  }

  /** Not so old that whether it came before is no longer known */
  private isRecent(m: MessagePayload): boolean {
    return day(m.at) > Math.max(this.ids.floor, this.today() - this.window())
  }

  private isIn(machine: string): boolean {
    return !!this.team.state()?.machines.some((x) => x.id === machine && x.to === null)
  }

  private isAside(id: string): boolean {
    return this.store.table<string>('aside').get(id) !== null
  }

  // Receiving

  private async sync(): Promise<void> {
    this.live = false
    if (!this.cursor || !this.team.following() || !this.team.me().person) return
    const seq = this.team.state()?.seq ?? 0
    await this.waiting()
    for (let n = 1; ; n++) {
      const before = this.cursor.at
      const a = await this.ask({ type: 'sync', after: before }, 'events')
      if (!(await this.take(a.events, a.upTo))) {
        if (!this.waitsForRoom) return
        await this.afterFull()
        // What this person sent may hold the room, until the history is read
        if (!this.redoing) void this.again()
        return
      }
      if (!a.more) break
      if (this.cursor.at <= before || n === MOST_PAGES) throw new ServiceError('lost')
    }
    this.waitsForRoom = false
    // Each removal that the log held before was among those events. One whose event did not come counts from here.
    for (const m of this.team.state()?.machines ?? []) {
      if (m.to !== null && m.to <= seq) this.passes(m.id, this.cursor.at)
    }
    await this.commit()
    this.live = true
    void this.again()
  }

  /** What comes after a message that has no room, but for the messages */
  private async afterFull(): Promise<void> {
    let after = Math.max((this.cursor as Cursor).at, this.readTo)
    for (let n = 0; n < MOST_PAGES; n++) {
      const a = await this.ask({ type: 'sync', after }, 'events')
      if (!(await this.only(a.events)) || a.upTo <= after) return
      after = this.readTo = a.upTo
      if (!a.more) return
    }
  }

  /** `false`: one can not be taken now */
  private async only(events: TeamEvent[]): Promise<boolean> {
    try {
      for (const e of events) if (e.kind !== 'message' && !(await this.one(e))) return false
      return true
    } finally {
      await this.commit()
    }
  }

  /** `false`: one can not be taken now, and the cursor stays before it. What came before it is kept, also when it fails. */
  private async take(events: TeamEvent[], upTo: number): Promise<boolean> {
    const cursor = this.cursor as Cursor
    const to = (event: number) => {
      if (event <= cursor.at) return
      cursor.at = event
      this.dirty.add('cursor')
    }
    this.live = false
    try {
      for (const e of events) {
        if (e.event <= cursor.at) continue
        if (!(await this.one(e))) return false
        to(e.event)
      }
      to(upTo)
    } finally {
      await this.commit()
    }
    return (this.live = true)
  }

  private async one(e: TeamEvent): Promise<boolean> {
    if (e.kind === 'message') return this.message(e.message, e.event, e.receivedAt)
    if (e.kind === 'deleted') await this.deleted(e.id)
    if (e.kind === 'delivered') await this.delivered(e.id, e.at)
    if (e.kind === 'record') {
      await this.team.record(e.record)
      if (!this.team.following()) return false
      const { seq } = (await readRecord(e.record)).record
      await this.waiting()
      for (const m of this.team.state()?.machines ?? []) if (m.to === seq) this.passes(m.id, e.event)
    }
    return true
  }

  private async message(wire: Signed, event: number, receivedAt: string): Promise<boolean> {
    const m = this.read(wire)
    if (typeof m === 'string') return this.refuse(event, m, wire)
    const mine = m.from.person === this.team.me().person
    if (this.isKnown(m.id)) {
      if (mine) await this.isThere(m, wire)
      if (mine && this.isDeleted(m.id)) this.repeats(m.id)
      // One that was not kept here is not told as arrived
      if (!mine && (this.isGone(m.id) || this.store.messages.get(m.id))) this.ack(m.id)
      return true
    }
    const kept = this.store.messages.get(m.id)
    if (kept) return this.finish(kept)
    // The service stores nothing of a computer after its removal
    const why = this.isPast(m, event) ? 'proof' : ((await this.judge(m, wire)) ?? (await this.between(m, true)))
    if (why === 'wait') return false
    if (why) return this.refuse(event, why, wire)
    const content = await this.open(m)
    if (typeof content === 'string' && content !== 'no_key') return this.refuse(event, content, wire)
    if (!this.expired(receivedAt)) {
      const news = !mine && this.isRecent(m)
      if (!(await this.keep(m, wire, event, receivedAt, null, news))) return !(this.waitsForRoom = true)
    }
    // The writer is not told that one arrived which is not here
    if (content !== 'no_key') this.received(m.id, !mine && this.store.messages.get(m.id) !== null)
    return true
  }

  /** A number that was too high once gives way to the lower one */
  private passes(machine: string, event: number): void {
    const { passed } = this.cursor as Cursor
    passed[machine] = Math.min(passed[machine] ?? event, event)
    this.dirty.add('cursor')
  }

  /** Sent after the event of its computer's removal */
  private isPast(m: MessagePayload, event: number): boolean {
    const passed = this.cursor?.passed[m.from.machine]
    return passed !== undefined && event > passed
  }

  /** Those kept that did not open yet */
  private async waiting(): Promise<void> {
    for (const k of this.store.messages.newest().reverse()) if (!this.isKnown(k.id)) await this.finish(k)
    await this.commit()
  }

  private async finish(k: Kept): Promise<true> {
    const m = readMessage(k.wire)
    const content = await this.open(m)
    if (content === 'no_key') return true
    if (typeof content === 'string') {
      await this.erase(k.id)
      return this.refuse(k.event, content, k.wire)
    }
    this.received(k.id, k.from !== this.team.me().person && k.deliveredAt === null)
    return true
  }

  private received(id: string, ack: boolean): void {
    this.ids.seen[id] = this.today()
    this.dirty.add('ids')
    if (ack) this.ack(id)
    if (this.store.messages.pinned(id)) this.news.push(id)
  }

  private ack(id: string): void {
    const cursor = this.cursor as Cursor
    if (cursor.acks.includes(id)) return
    cursor.acks.push(id)
    this.dirty.add('cursor')
  }

  /** The disk first, then the person, then the service */
  private async commit(): Promise<void> {
    const write = async (name: 'cursor' | 'ids' | 'refusals', put: () => Promise<void>) => {
      if (!this.dirty.has(name)) return
      await put()
      this.dirty.delete(name)
    }
    // The cursor is the last: what it leaves behind is on the disk
    await write('ids', () => this.blobs.ids.put(this.ids))
    await write('refusals', () => this.blobs.refusals.put(this.refused))
    await write('cursor', () => this.blobs.cursor.put(this.cursor))
    for (const id of this.news.splice(0)) {
      const i = this.item(id)
      try {
        if (i) Promise.resolve(this.arrived(i)).catch(() => {})
      } catch {
        // What the owner shows stops no message
      }
    }
    await this.acknowledge()
  }

  /** What has no answer is sent again after the next change, a restart included */
  private async acknowledge(): Promise<void> {
    const cursor = this.cursor
    while (cursor && cursor.acks.length > 0) {
      const ids = cursor.acks.slice(0, ACKS)
      try {
        await this.ask({ type: 'ack', ids }, 'ok')
      } catch {
        return
      }
      cursor.acks.splice(0, ids.length)
    }
  }

  // One message, with nothing of it told to anybody. What it throws is its own fault, whatever it is.

  private read(wire: Signed): MessagePayload | Refusal {
    try {
      return readMessage(wire)
    } catch (e) {
      return unreadable(e)
    }
  }

  private async open(m: MessagePayload): Promise<Content | Refusal | 'no_key'> {
    // Outside: a key store that fails is not the message's fault
    const key = this.team.key(m.epoch)
    if (!key) return 'no_key'
    try {
      return await this.openOne(m, key)
    } catch (e) {
      return unreadable(e)
    }
  }

  /** Rules 1 to 3 of Spec 68 section 7 */
  private async judge(m: MessagePayload, wire: Signed): Promise<Judged> {
    for (let again = false; ; again = true) {
      const [state, me] = [this.team.state(), this.team.me().person]
      if (!state || !me) return 'wait'
      const why = await checkReceived(state, me, wire, (seq) => this.team.hashAt(seq)).then(() => null, (e: unknown) => e)
      if (why === null) return null
      if (!(why instanceof Refused)) return 'unreadable'
      if (why.reason !== 'head_ahead' && why.reason !== 'log_split') return 'proof'
      if (why.reason === 'head_ahead' && !again) {
        await this.team.catchUp()
        if (!this.team.following()) return 'wait'
        continue
      }
      // Until its signature passes, nobody is named
      const kind = why.reason === 'log_split' ? 'two_logs' : 'hidden_change'
      if (why.where !== 'unsigned') await this.team.warn(kind, m.from.machine, m.head.seq, m.head.hash)
      return 'hidden'
    }
  }

  /** Rule 4: two persons, and one first message */
  private async between(m: MessagePayload, fetch: boolean): Promise<Judged> {
    if (fetch && m.inReplyTo && !this.local(m.inReplyTo) && !this.looked.has(m.conversation)) {
      this.looked.add(m.conversation)
      try {
        await this.page(m.conversation, null)
      } catch (e) {
        if (!(e instanceof ServiceError) || e.code === 'lost') throw e
      }
    }
    const pair = [m.from.person, m.to]
    const others = this.of(m.conversation).filter((k) => k.id !== m.id)
    if (others.some((k) => !pair.includes(k.from) || !pair.includes(k.to))) return 'proof'
    if (!m.inReplyTo) return others.some((k) => !this.header(k).inReplyTo) ? 'proof' : null
    const earlier = this.local(m.inReplyTo)
    return earlier && earlier.conversation !== m.conversation ? 'proof' : null
  }

  private refuse(event: number, why: Refusal, { sig }: Signed): true {
    // Told once, whatever number a restore gives it. What is no signature at all may be of any length.
    const of = typeof sig === 'string' ? sig.slice(0, 100) : undefined
    if (this.refused.some((r) => r.id === event || (of !== undefined && r.of === of))) return true
    const one = { id: event, at: this.clock.atLeast() ?? '', why, dismissed: false, of }
    this.refused = [...this.refused, one].sort((a, b) => a.id - b.id).slice(-REFUSALS)
    this.dirty.add('refusals')
    return true
  }

  // History

  /** Judged by what its records say only, and announced only after a restore */
  private async page(conversation: string | null, before: number | null): Promise<{ lowest: number | null; more: boolean }> {
    // Another log's: nothing is asked, and what is here is all there is
    if (this.team.out() !== null) return { lowest: null, more: false }
    if (this.team.restoring()) throw new ServiceError('restoring')
    const a = await this.ask({ type: 'history', limit: PAGE, ...(conversation && { conversation }), ...(before && { before }) }, 'messages')
    let lowest: number | null = null
    try {
      // The first one written holds its conversation
      for (const i of [...a.messages].sort((x, y) => x.event - y.event)) {
        if (before !== null && i.event >= before) continue
        lowest = Math.min(lowest ?? i.event, i.event)
        // One that did not arrive yet does so by its event
        if (this.cursor && i.event <= this.cursor.at) await this.past(i, conversation)
      }
    } finally {
      await this.commit()
    }
    return { lowest, more: a.more && lowest !== null }
  }

  private async past(i: HistoryItem, conversation: string | null): Promise<void> {
    const refuse = (why: Refusal) => this.refuse(i.event, why, i.message)
    const m = this.read(i.message)
    if (typeof m === 'string') return void refuse(m)
    if (!(await this.isThere(m, i.message))) return
    if (this.isDeleted(m.id) && this.cursor && m.from.person === this.team.me().person) return this.repeats(m.id)
    if (this.isGone(m.id) || this.expired(i.receivedAt) || (conversation && m.conversation !== conversation)) return
    if (this.local(m.id)) return i.deliveredAt ? this.delivered(m.id, i.deliveredAt) : undefined
    const why = this.isPast(m, i.event) ? 'proof' : (await this.judge(m, i.message)) ?? (await this.between(m, false))
    if (why === 'wait') return
    if (why) return void refuse(why)
    const content = await this.open(m)
    if (typeof content === 'string' && content !== 'no_key') return void refuse(content)
    // After a restore, what came while this computer was off has no event for it. Nobody had it, so it is told here.
    // Not when its computer left the team: a service that was tampered with could bring in what that one signs now.
    const mine = m.from.person === this.team.me().person
    const news = !!this.cursor?.redo && !this.cursor.redo.only && !mine && i.deliveredAt === null && !this.isKnown(m.id) && this.isRecent(m) && this.isIn(m.from.machine)
    if (!(await this.keep(m, i.message, i.event, i.receivedAt, i.deliveredAt, news)) && news) {
      // Also when the same page makes room after it
      if (this.redoing) this.redoing.full = true
      return void (this.waitsForRoom = true)
    }
    if (!this.store.messages.get(m.id)) {
      // Shown here, though not kept: it is not new later
      if (!mine && this.isRecent(m)) this.received(m.id, false)
      return this.remember(m, i)
    }
    if (content !== 'no_key' || (!mine && i.deliveredAt !== null)) this.received(m.id, !mine && i.deliveredAt === null)
  }

  /** For as long as the plugin runs, the last ones asked for */
  private remember(m: MessagePayload, i: HistoryItem): void {
    this.fetched.set(m.id, this.asKept(m, i.message, i.event, i.receivedAt, i.deliveredAt))
    let size = 0
    for (const [id, k] of [...this.fetched].reverse()) if ((size += k.wire.payload.length) > FETCHED) this.fetched.delete(id)
  }

  // Keeping and erasing

  private asKept(m: MessagePayload, wire: Signed, event: number, receivedAt: string, deliveredAt: string | null): Kept {
    const now = this.clock.now() ?? this.clock.atLeast()
    return {
      id: m.id, event, receivedAt: now && now < receivedAt ? now : receivedAt, deliveredAt,
      conversation: m.conversation, from: m.from.person, to: m.to, wire: { payload: wire.payload, sig: wire.sig },
    }
  }

  private keep(m: MessagePayload, wire: Signed, event: number, receivedAt: string, deliveredAt: string | null, pinned: boolean): Promise<boolean> {
    return this.store.messages.put(this.asKept(m, wire, event, receivedAt, deliveredAt), pinned)
  }

  private async delivered(id: string, at: string): Promise<void> {
    const k = this.local(id)
    if (!k || k.deliveredAt || k.from !== this.team.me().person) return
    this.found(id)
    if (this.fetched.has(id)) this.fetched.set(id, { ...k, deliveredAt: at })
    if (this.store.messages.get(id)) await this.store.messages.put({ ...k, deliveredAt: at }, false)
  }

  private async deleted(id: string): Promise<void> {
    // Also from another computer of this person, or when the answer to the press was lost
    if (this.local(id)?.from === this.team.me().person) this.ids.own = { ...this.ids.own, [id]: this.today() }
    // Told again, it makes no room
    if (this.isGone(id) && !this.store.messages.get(id) && !this.fetched.has(id)) return
    this.ids.gone[id] = this.today()
    this.dirty.add('ids')
    await this.erase(id)
  }

  /** What an agent could still read or answer goes first, and the message last: while something of it stays, it is tried again */
  private async erase(id: string): Promise<void> {
    const first = await Promise.allSettled([this.deliveries.forget(id)])
    // After it, or a reply made meanwhile would stay
    const drafts = this.drafts.all().filter((d) => d.inReplyTo === id).map((d) => this.drafts.discard(d.id))
    const answers = this.answers().filter((a) => a.inReplyTo === id).map((a) => this.forget(a.id))
    const failed = [...first, ...(await Promise.allSettled([...drafts, ...answers]))].find((r) => r.status === 'rejected')
    if (failed) throw (failed as PromiseRejectedResult).reason
    if (this.isLost(id)) await this.forget(id)
    await this.store.table<string>('aside').remove(id)
    const of = this.store.messages.get(id)?.conversation ?? this.fetched.get(id)?.conversation ?? null
    await this.talks.gone(id, of, (c) => this.of(c).filter((k) => k.id !== id))
    await this.store.messages.remove(id)
    this.fetched.delete(id)
    this.headers.delete(id)
    if (this.isLost(id)) {
      delete this.ids.lost?.[id]
      this.dirty.add('ids')
    }
    this.roomAgain()
  }

  private async unpin(id: string): Promise<void> {
    await this.store.messages.unpin(id)
    this.roomAgain()
  }

  private roomAgain(): void {
    if (!this.waitsForRoom) return
    this.waitsForRoom = false
    // Without a connection, the next one brings them
    void this.queue.run(async () => {
      // The log may be on its way: after that reading, not without it
      if (!this.team.following()) await this.team.catchUp()
      await this.sync()
    }).catch(() => {})
  }

  private today(): number {
    const now = this.clock.atLeast()
    return now ? day(now) : 0
  }

  private window(): number {
    return Math.min(this.team.state()?.retentionDays ?? YEAR, YEAR) + 2
  }

  private expired(receivedAt: string): boolean {
    const [now, days] = [this.clock.atLeast(), this.team.state()?.retentionDays]
    if (!now) return false
    const by = (time: string, d: number) => Math.min(Date.parse(time), Date.parse(now)) - Date.parse(receivedAt) > d * DAY
    return (!!days && by(now, days)) || this.team.periods().some((p) => by(p.to, p.days))
  }
}

function unreadable(e: unknown): Refusal {
  return e instanceof Refused && e.reason.startsWith('unknown_') ? 'newer' : 'unreadable'
}

/** In lower case and without its marks. Those written apart go first: `normalize` sorts a run of them in the square of its length. */
export const plain = (s: string) => s.replace(/\p{M}/gu, '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
