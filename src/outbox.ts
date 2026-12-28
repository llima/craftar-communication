// Messages that the person sent (Spec 69 section 6.3): each waits here, sealed, and leaves once.
//
// Only `press` puts one here. It is encrypted for the team and signed when it leaves, and once it was tried the same bytes go
// again until the service answers. From then on its id stands for that text: what comes back to the person gets a new one.
//
// A text is in one place. Where a stop or a failed write left it in two, the later one counts, and nothing leaves before that.

import { checkText, checkTitle, isCurrent, randomBytes, readMessage, sealMessage, signKey, fromB64, TITLE_CHARS, toB64 } from '../protocol/index'
import type { ErrorCode, LogState, Signed } from '../protocol/index'
import type { TeamClock } from './clock'
import { ServiceError, type Connection } from './connection'
import type { Origin, Project, Table } from './deliveries'
import type { Draft, Drafts } from './drafts'
import { Queue } from './host'
import type { Mail } from './mail'
import type { Store } from './store'
import type { Talks } from './talks'
import type { Team } from './team'
import type { Vault } from './vault'

export type Leaving = {
  id: string
  to: string
  conversation: string
  inReplyTo: string | null
  title: string | null
  text: string
  origin: Origin
  pressedAt: number
  /** Bytes that carry it may have reached the service */
  tried: boolean
  /** As in its draft */
  received?: string
}
/** `not_delivered`: the service lost it in a restore, and nobody was known to have it */
export type Why = 'recipient_left' | 'not_delivered' | 'conversation_gone' | 'unconfirmed' | 'refused'
/** `until`: *Send* waits for that time */
export type Back = { draft: Draft; why: Why; code: ErrorCode | null; until: string | null }

/** Since when the service answers that it failed with this message, and whether that has been so for more than a day */
type Fails = { since: number; long: boolean }
/** `wire`: the bytes that go again. `next`: its id as a draft, once it was tried. `unconfirmed`: another message holds its id, and nothing sends it again. `lost`: it was sent, and the service lost it: only a press sends it again. `asks`: whether that other message is this one was not answered yet. */
type Kept = Leaving & { fails?: Fails; wire: Signed | null; next: string | null; unconfirmed: boolean; asks?: boolean; lost?: boolean; /** The person stopped it: the message that has its id is this one */ stopped?: true }
type Returned = { id: string; why: Why; code: ErrorCode | null; until: string | null }
/** `messages`: those that this agent wrote there, without another in between. Absent in what an earlier version kept. */
type Asked = { conversation: string; origin: Origin; at: number; messages?: string[] }

/** Worth the same bytes again, later */
const LATER: readonly ServiceError['code'][] = ['lost', 'restoring', 'removed', 'team_deleted']
const ORIGINS = 500
const QUESTIONS = 50
const UNCONFIRMED = { why: 'unconfirmed', code: 'id_conflict', until: null } as const
const NOT_DELIVERED = { why: 'not_delivered', code: null, until: null } as const
const NOWHERE: Origin = { terminal: null, agent: null, session: null, tab: null, workspace: null }
/** Between two tries on a connection that stays up */
const AGAIN_MS = 30_000
const LONGEST_S = 24 * 60 * 60
const DAY_MS = 24 * 60 * 60_000

export class Outbox {
  private readonly team: Team
  private readonly mail: Mail
  private readonly vault: Vault
  private readonly drafts: Drafts
  private readonly talks: Talks
  private readonly ask: Connection['ask']
  private readonly clock: TeamClock
  private readonly connected: () => boolean
  private readonly table: Table<Kept>
  private readonly returned: Table<Returned>
  private readonly origins: Table<Asked>
  private readonly after: (ms: number, run: () => void) => void
  /** The runs: they wait for the service */
  private readonly queue = new Queue()
  /** Every move of a text from one place to another. Nothing here waits for the service. */
  private readonly moves = new Queue()
  /** Drafts again, and still to be taken out of here */
  private readonly over = new Set<string>()
  /** As they were before a try that did not leave, where the disk still says that it did */
  private readonly unsent = new Map<string, Kept>()
  private due = false

  constructor(p: { team: Team; mail: Mail; vault: Vault; store: Store; drafts: Drafts; talks: Talks; ask: Connection['ask']; clock: TeamClock; connected(): boolean; after(ms: number, run: () => void): void }) {
    this.team = p.team
    this.mail = p.mail
    this.vault = p.vault
    this.drafts = p.drafts
    this.talks = p.talks
    this.ask = p.ask
    this.clock = p.clock
    this.connected = p.connected
    this.after = p.after
    // Not one of the moves: they discard drafts too
    this.drafts.before = (d) => this.takeOut(d)
    this.table = p.store.table('outbox')
    this.returned = p.store.table('returned')
    this.origins = p.store.table('origins')
  }

  /** At the worker's start, before the person is shown anything */
  async restart(): Promise<void> {
    for (const l of this.table.all()) if (l.lost && !this.isLost(l)) await this.table.remove(l.id)
    for (const { id } of this.table.all()) await this.settle(id)
    for (const { id } of this.returned.all()) if (!this.drafts.get(id) && !this.lost(id)) await this.returned.remove(id)
  }

  /** The person's *Send*, of this draft with this text. It ends once the message is kept, and then it leaves when it can. `false`: there is no such draft now. */
  async press(draft: { id: string }, text: string): Promise<boolean> {
    const taken = await this.moves.run(async () => {
      // The same text is the same message, for whoever has it already
      const same = this.lost(draft.id)
      if (same && same.text === text) {
        this.mayGo(same.id)
        await this.table.put(same.id, { ...same, fails: undefined, lost: false, pressedAt: Math.max(this.now(), ...this.table.all().map((l) => l.pressedAt + 1)) })
        await this.returned.remove(same.id).catch(() => {})
        return true
      }
      const from = same ?? this.unconfirmed(draft.id)
      const d = from ? this.draftOf(from) : this.drafts.get(draft.id)
      const old = d && this.table.get(d.id)
      if (!d || (old && !this.over.has(old.id))) return false
      checkText(text)
      const title = d.inReplyTo === null ? (d.title ?? titleOf(text)) : null
      if (d.conversation === null) checkTitle(title)
      this.mayGo(from?.id ?? d.id)
      // Only now: one that cannot go stays the message it was
      if (from) await this.asDraft(from, d)
      const { id, to, inReplyTo, origin, received } = d
      const pressedAt = Math.max(this.now(), d.at + 1, ...this.table.all().map((l) => l.pressedAt + 1))
      // The row that it came back from. One of the same id is replaced.
      await this.takeOut(d, id)
      await this.table.put(id, { id, to, conversation: d.conversation ?? newId(), inReplyTo, title, text, origin, pressedAt, tried: false, wire: null, next: null, unconfirmed: false, ...(received !== undefined && { received }) })
      this.over.delete(id)
      // Kept from here on: a draft that stays is taken out before the message leaves
      await this.drafts.discard(id).catch(() => {})
      await this.returned.remove(id).catch(() => {})
      return true
    })
    if (taken) void this.run().catch(() => {})
    return taken
  }

  private mayGo(id: string): void {
    const until = this.returned.get(id)?.until
    if (until && Date.parse(until) > this.now()) throw new ServiceError('rate_limited', Math.ceil((Date.parse(until) - this.now()) / 1_000))
  }

  /** The person's *Discard*, of a draft or of what came back */
  discard(id: string): Promise<void> {
    return this.moves.run(async () => {
      if (this.unconfirmed(id) || this.lost(id)) {
        await this.table.remove(id)
        await this.returned.remove(id)
      } else await this.drafts.discard(id)
    })
  }

  private unconfirmed(id: string): Kept | null {
    const l = this.table.get(id)
    return l?.unconfirmed && !this.over.has(id) && !this.ended(l) ? l : null
  }

  /** Stopped, and then its message was seen here, deleted since or not: its text is offered no more. The service's word alone takes no text away. */
  private ended(l: Kept): boolean {
    return l.stopped === true && l.unconfirmed && (this.came(l) || this.mail.isDeleted(l.id))
  }

  /** Something here ended by what the service showed, and is still on the disk */
  leaves(): boolean {
    return this.table.all().some((l) => this.ended(l))
  }

  private lost(id: string): Kept | null {
    const l = this.table.get(id)
    return l && this.isLost(l) && !this.over.has(id) ? l : null
  }

  private isLost(l: Kept): boolean {
    // Its message may have left the disk to make room: its text is here
    return l.lost === true && this.mail.isLost(l.id)
  }

  /** The service lost one that it had taken: its text is the person's to send again */
  notDelivered(id: string): Promise<void> {
    return this.moves.run(async () => {
      const [i, c, wire] = [this.mail.item(id), await this.mail.content(id), this.mail.wire(id)]
      if (!i || !c || !wire || this.table.get(id)?.lost) return
      // Of a question that is gone already nobody knows: it came before its answer did
      const received = i.inReplyTo === null ? null : (this.mail.item(i.inReplyTo)?.receivedAt ?? this.talks.at(i.inReplyTo) ?? i.receivedAt)
      await this.table.put(id, {
        id, to: i.to, conversation: i.conversation, inReplyTo: i.inReplyTo, title: c.title ?? null, text: c.text, origin: this.asker(i.conversation, id) ?? this.wrote(i.conversation, id),
        pressedAt: Date.parse(i.at), tried: true, next: newId(), unconfirmed: false, lost: true, ...(received !== null && { received }),
        // Another computer of this person signed it: this one signs it again
        wire: readMessage(wire).from.machine === this.team.me().machine ? wire : null,
      })
    })
  }

  /** Its message is erased here: neither its text nor a press on it stays */
  forget(id: string): Promise<void> {
    return this.moves.run(async () => {
      if (this.table.get(id)) await this.table.remove(id)
      if (this.returned.get(id)) await this.returned.remove(id)
    })
  }

  /** From here on its text is a draft with a new id, and still says why it came back */
  private async asDraft(l: Kept, d: Draft): Promise<void> {
    await this.returned.put(d.id, { id: d.id, ...(l.lost ? this.said(l.id) : UNCONFIRMED) })
    await this.drafts.back(d)
    await this.leave(l)
    if (d.id !== l.id) await this.returned.remove(l.id)
  }

  /** Back to a draft. `false`: it may have left. */
  cancel(id: string): Promise<boolean> {
    return this.moves.run(async () => {
      const row = this.table.get(id)
      const l = row && this.known(row)
      if (!l || l.tried || this.over.has(id)) return false
      await this.drafts.back(this.draftOf(l))
      this.unsent.delete(id)
      await this.leave(l)
      return true
    })
  }

  /** The person's *Stop trying*, of one that the service failed with for more than a day. Its text goes again only as a new message, and is withdrawn
   * when the service turns out to have this one. `false`: it is not one of those now. */
  stop(id: string): Promise<boolean> {
    return this.moves.run(async () => {
      const l = this.table.get(id)
      if (!l?.fails?.long || l.unconfirmed || l.lost || this.over.has(id) || this.came(l)) return false
      await this.table.put(id, { ...l, unconfirmed: true, asks: true, stopped: true })
      this.unsent.delete(id)
      return true
    })
  }

  /** One that is known not to have left, though the disk still says that it was tried. Never of an earlier press, whose text this one replaced. */
  private known(l: Kept): Kept {
    const before = this.unsent.get(l.id)
    return before?.pressedAt === l.pressedAt ? before : l
  }

  /** What waits, in the order pressed. Once the log is at its head on a new connection, and by itself while something waits on one that stays up. */
  run(): Promise<void> {
    return this.queue.run(async () => {
      try {
        await this.all()
      } finally {
        this.wake()
      }
    })
  }

  /** `failing`: the person may stop it */
  waiting(): (Leaving & { failing: boolean })[] {
    return this.inOrder().filter((l) => !l.unconfirmed && !l.lost && !this.over.has(l.id) && !this.came(l)).map((l) => this.known(l)).map(({ wire: _, next: __, unconfirmed: ___, lost: ____, asks: _____, stopped: ______, fails, ...l }) => ({ ...l, failing: fails?.long === true }))
  }

  /** What came back, until it is sent again or discarded */
  back(): Back[] {
    const drafts = this.returned.all().flatMap(({ id, why, code, until }) => {
      const draft = this.drafts.get(id)
      return draft && (!this.table.get(id) || this.over.has(id)) ? [{ draft, why, code, until }] : []
    })
    const rows = this.inOrder().filter((l) => (l.unconfirmed && !this.ended(l)) || this.isLost(l))
    return [...drafts, ...rows.map((l) => ({ draft: { ...this.draftOf(l), id: l.id, at: l.pressedAt }, ...(l.lost ? this.said(l.id) : UNCONFIRMED) }))]
  }

  /** The answers that came back and stay here, not among the drafts */
  answers(): { id: string; inReplyTo: string; at: number; received?: string }[] {
    return this.table.all().flatMap((l) => (l.unconfirmed && l.inReplyTo !== null ? [{ id: l.id, inReplyTo: l.inReplyTo, at: l.pressedAt, received: l.received }] : []))
  }

  /** Why one that the service lost is still here: its last press may have been refused */
  private said(id: string): Omit<Returned, 'id'> {
    const r = this.returned.get(id)
    return r ? { why: r.why, code: r.code, until: r.until } : NOT_DELIVERED
  }

  /** Of the last one sent in it from this computer */
  origin(conversation: string): Origin | null {
    return this.origins.get(conversation)?.origin ?? null
  }

  /** Of one that begins a conversation, whose message is here and whose project is still being written */
  project(conversation: string): Project | null {
    return this.table.all().find((l) => l.inReplyTo === null && l.conversation === conversation && this.came(l))?.origin.workspace?.project ?? null
  }

  private now(): number {
    return Date.parse(this.clock.atLeast() ?? '') || 0
  }

  private inOrder(): Kept[] {
    return this.table.all().sort((a, b) => a.pressedAt - b.pressedAt)
  }

  /** Of one message sent from this computer. `null`: another agent wrote there since, or nobody knows. */
  asker(conversation: string, message: string): Origin | null {
    const a = this.origins.get(conversation)
    return a?.origin?.terminal && a.messages?.includes(message) ? a.origin : null
  }

  /** The names of the agent that wrote it, with no terminal to offer: another one wrote there since */
  private wrote(conversation: string, message: string): Origin {
    const by = this.talks.writer(message, conversation)
    if (!by) return NOWHERE
    const project = this.talks.all().find((x) => x.id === by.project)
    return { ...NOWHERE, tab: by.tab, workspace: { id: '', name: by.where, alone: by.alone, ...(project && { project }) } }
  }

  private async asked(a: Asked, message: string): Promise<void> {
    const last = this.origins.get(a.conversation)
    const same = last !== null && last.origin?.terminal === a.origin.terminal && last.origin.agent === a.origin.agent && last.origin.session === a.origin.session
    const before = same ? (last.messages ?? []).filter((id) => id !== message) : []
    await this.origins.put(a.conversation, { ...a, messages: [...before, message].slice(-QUESTIONS) })
    const old = this.origins.all().sort((x, y) => y.at - x.at).slice(ORIGINS)
    for (const { conversation } of old) await this.origins.remove(conversation)
  }

  private draftOf(l: Kept): Draft {
    const first = l.inReplyTo === null
    return {
      id: l.next ?? l.id, to: l.to, conversation: first ? null : l.conversation, inReplyTo: l.inReplyTo, title: l.title, text: l.text,
      origin: l.origin, at: Math.max(this.now(), l.pressedAt), ...(l.received !== undefined && { received: l.received }),
    }
  }

  private async all(): Promise<void> {
    // The next ones to that person would come before it
    const held = new Set<string>()
    for (const { id, to } of this.inOrder()) {
      for (let again = false; ; again = true) {
        if (this.holds()) return
        const l = held.has(to) ? null : await this.settle(id)
        if (l?.asks && this.team.following()) await this.looks(l)
        if (!l || l.unconfirmed || l.lost) break
        const end = await this.one(l)
        if (end === 'done') break
        if (end === 'wait') return
        if (end === 'busy' || again) {
          held.add(to)
          break
        }
      }
    }
  }

  /** Whether the message that has its id is the one that was pressed. Nothing is sent for that, and no other message waits for it. */
  private async looks(l: Kept): Promise<void> {
    let there = false
    try {
      there = await this.mail.holds(l)
    } catch (e) {
      if (e instanceof ServiceError) return
      throw e
    }
    await this.moves.run(async () => {
      const now = this.table.get(l.id)
      if (!now?.asks || this.over.has(l.id)) return
      if (there) {
        await this.began(l)
        await this.table.remove(l.id)
      }
      else await this.table.put(l.id, { ...now, asks: false })
    })
  }

  /** The service asked for time, whoever the message is for */
  private holds(): boolean {
    const now = this.now()
    return this.returned.all().some(({ until }) => until !== null && Date.parse(until) > now)
  }

  private wake(): void {
    if (this.due || !this.connected() || !(this.waiting().length || this.over.size || this.table.all().some((l) => l.asks))) return
    this.due = true
    this.after(AGAIN_MS, () => {
      this.due = false
      void this.run().catch(() => {})
    })
  }

  /** The message, once its text is nowhere else. `null`: it is a draft again. */
  private settle(id: string): Promise<Kept | null> {
    return this.moves.run(async () => {
      const l = this.table.get(id)
      if (!l) return null
      if (this.ended(l)) {
        if (this.came(l)) await this.began(l)
        await this.table.remove(id)
        return null
      }
      const draft = [id, l.next ?? id].map((x) => this.drafts.get(x)).find((d) => d && this.replaces(d, l))
      if (draft || this.over.has(id)) {
        this.over.add(id)
        await this.table.remove(id)
        this.over.delete(id)
        return null
      }
      if (this.drafts.get(id)) await this.drafts.discard(id)
      const before = this.known(l)
      if (before === l) return l
      await this.table.put(id, before)
      this.unsent.delete(id)
      return before
    })
  }

  /** Whether that draft is where the text of the row went */
  private replaces(d: Draft, l: Kept): boolean {
    return d.id === l.next || (d.id === l.id && d.at >= l.pressedAt)
  }

  private async takeOut(d: Draft, but?: string): Promise<void> {
    for (const l of this.table.all()) {
      if (l.id === but || !this.replaces(d, l)) continue
      await this.table.remove(l.id)
      this.over.delete(l.id)
    }
  }

  /** Its own event brought it: it is a message of the conversation now */
  private came(l: Kept): boolean {
    return l.tried && this.mail.item(l.id)?.mine === true && !this.mail.isLost(l.id)
  }

  /** The service has its message: from here on the conversation has its agent's project. A stop before the row goes does it again. */
  private async began(l: Kept): Promise<void> {
    // Deleted already, it brings nothing
    const at = this.mail.item(l.id)?.receivedAt
    if (at) await this.talks.began({ conversation: l.conversation, id: l.id, at, first: l.inReplyTo === null }, l.origin).catch(() => {})
  }

  /** Its text is a draft again. A write that fails is made again before anything leaves. */
  private async leave(l: Kept): Promise<void> {
    this.over.add(l.id)
    await this.table.remove(l.id).then(() => this.over.delete(l.id), () => {})
  }

  /** Whether a message signed over that state may leave at this moment */
  private open(state: LogState | null): boolean {
    // A removal that the log holds comes before any message
    return state !== null && this.connected() && this.team.following() && !this.team.gone() && this.team.state()?.hash === state.hash
  }

  /** `again`: the service took nothing, and it is made once more now. `busy`: this one waits. `wait`: all do. */
  private async one(l: Kept): Promise<'done' | 'wait' | 'busy' | 'again'> {
    const state = this.team.state()
    if (!state || !this.open(state)) return 'wait'
    if (this.came(l)) {
      await this.began(l)
      await this.table.remove(l.id)
      return 'done'
    }
    // Bytes that were tried may be there already, whoever left since
    if (!l.wire && !isIn(state, l.to)) return this.giveBack(l, 'recipient_left', null)
    const wire = l.wire ?? (await this.made(l, state))
    if (!wire) return 'wait'
    const tried: Kept = { ...l, tried: true, wire, next: l.next ?? newId() }
    if (!l.wire) {
      const taken = await this.moves.run(async () => {
        if (!this.stands(l)) return false
        await this.table.put(l.id, tried)
        await this.asked({ conversation: l.conversation, origin: l.origin, at: l.pressedAt }, l.id).catch(() => {})
        return true
      })
      if (!taken) return 'done'
      if (!this.open(state)) {
        // It did not leave
        return this.moves.run<'again' | 'done'>(async () => {
          if (!this.stands(l)) return 'done'
          this.unsent.set(l.id, l)
          await this.table.put(l.id, l)
          this.unsent.delete(l.id)
          return 'again'
        })
      }
    }
    try {
      const { event, receivedAt } = await this.ask({ type: 'send', message: wire }, 'ok')
      // Without them it waits for its own event: until then its text is only here
      if (event === undefined || receivedAt === undefined) return this.failed(tried)
      // Deleted while it was on its way: there too
      if (this.mail.isDeleted(l.id)) await this.mail.removeAgain(l.id)
      else {
        await this.mail.sent(wire, event, receivedAt)
        await this.began(l)
      }
      await this.table.remove(l.id)
      return 'done'
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e
      return this.refused(tried, e)
    }
  }

  private async failed(l: Kept): Promise<'busy'> {
    const { since, long } = l.fails ?? { since: this.now(), long: false }
    const now = { since, long: this.now() - since > DAY_MS }
    // Twice at most, and not at each try. A disk that refuses it is asked at the next one.
    if (!l.fails || now.long !== long) await this.still(l, { fails: now }).catch(() => {})
    return 'busy'
  }

  private async refused(l: Kept, e: ServiceError): Promise<'done' | 'wait' | 'busy' | 'again'> {
    if (e.code === 'internal') return this.failed(l)
    if (LATER.includes(e.code)) return 'wait'
    switch (e.code) {
      case 'stale_epoch':
      case 'clock':
        if (!(await this.still(l, { wire: null }))) return 'done'
        await this.team.catchUp()
        return 'again'
      case 'id_conflict':
        // Another computer of this person may have sent it, or this one before it was lost
        if (await this.still(l, { wire: null, unconfirmed: true, asks: true })) await this.looks(l)
        return 'done'
      case 'not_a_member': {
        // The service says so: the log knows
        await this.team.catchUp()
        const state = this.team.state()
        return this.giveBack(l, state && isIn(state, l.to) ? 'refused' : 'recipient_left', e.code)
      }
      case 'conversation_gone':
        return this.giveBack({ ...l, inReplyTo: null, title: l.title ?? (await this.mail.title(l.conversation)) ?? titleOf(l.text) }, 'conversation_gone', e.code)
      case 'rate_limited':
        return this.giveBack(l, 'refused', e.code, new Date(this.now() + Math.min(e.retryAfter ?? 1, LONGEST_S) * 1_000).toISOString())
      default:
        return this.giveBack(l, 'refused', e.code as ErrorCode)
    }
  }

  /** Not pressed again, stopped, deleted or taken elsewhere meanwhile */
  private stands(l: Kept): boolean {
    const now = this.table.get(l.id)
    return !this.over.has(l.id) && now?.pressedAt === l.pressedAt && now.unconfirmed === l.unconfirmed
  }

  /** `false`: it does not stand any more */
  private still(l: Kept, now: Partial<Kept>): Promise<boolean> {
    return this.moves.run(async () => {
      if (!this.stands(l)) return false
      await this.table.put(l.id, { ...l, ...now })
      return true
    })
  }

  /** A draft again, which only a new press sends */
  private giveBack(l: Kept, why: Why, code: ErrorCode | null, until: string | null = null): Promise<'done'> {
    return this.moves.run<'done'>(async () => {
      if (!this.stands(l)) return 'done'
      // Somebody may have it already: it stays the same message, unless its conversation is gone
      if (this.mail.isLost(l.id) && why !== 'conversation_gone') {
        await this.returned.put(l.id, { id: l.id, why, code, until })
        await this.table.put(l.id, { ...l, lost: true })
        return 'done'
      }
      const draft = this.draftOf(l)
      // Its reason first: a draft with none would look as if it was never sent
      await this.returned.put(draft.id, { id: draft.id, why, code, until })
      await this.drafts.back(draft)
      await this.leave(l)
      return 'done'
    })
  }

  /** `null`: not now. This computer may not hold the team's key, or not know the time. */
  private async made(l: Leaving, state: LogState): Promise<Signed | null> {
    const [me, at, epoch] = [this.team.me(), this.clock.now(), state.epochs[state.epochs.length - 1].number]
    const key = this.team.key(epoch)
    if (!me.person || !at || !key) return null
    const { id, to, conversation, inReplyTo, title, text } = l
    const header = {
      team: state.team, id, conversation, from: { person: me.person, machine: me.machine }, to, epoch,
      head: { seq: state.seq, hash: state.hash }, at,
    }
    const sign = await signKey(fromB64(this.vault.secret().machine.sign))
    if (inReplyTo === null) return sealMessage(header, { title: title ?? undefined, text }, key, sign, randomBytes(12))
    return sealMessage({ ...header, inReplyTo }, { text }, key, sign, randomBytes(12))
  }
}

const isIn = (s: LogState, person: string) => s.persons.some((p) => p.id === person && isCurrent(p, s.seq))

/** Of one's own words, when the old title was erased with its message: a new conversation can not go without one */
function titleOf(text: string): string | null {
  const line = text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).find((l) => l !== '')
  return line ? [...line].slice(0, TITLE_CHARS).join('').trim() : null
}

const newId = () => toB64(randomBytes(16))
