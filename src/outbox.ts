// Messages that the person sent (Spec 69 section 6.3): each waits here, sealed, and leaves once.
//
// Only `press` puts one here. It is encrypted for the team and signed when it leaves, and once it was tried the same bytes go
// again until the service answers.

import { checkText, checkTitle, isCurrent, randomBytes, Refused, sealMessage, signKey, fromB64, TITLE_CHARS, toB64 } from '../protocol/index'
import type { ErrorCode, LogState, Signed } from '../protocol/index'
import type { TeamClock } from './clock'
import { ServiceError, type Connection } from './connection'
import type { Origin, Table } from './deliveries'
import type { Draft, Drafts } from './drafts'
import { Queue } from './host'
import type { Mail } from './mail'
import type { Store } from './store'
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
  /** It may have reached the service */
  tried: boolean
}
export type Why = 'recipient_left' | 'conversation_gone' | 'unconfirmed' | 'refused'
/** `until`: *Send* waits for that time */
export type Back = { draft: Draft; why: Why; code: ErrorCode | null; until: string | null }

/** `wire`: the bytes that were tried. `unconfirmed`: another message holds its id, and nothing sends it again. */
type Kept = Leaving & { wire: Signed | null; unconfirmed: boolean }
type Returned = { id: string; why: Why; code: ErrorCode | null; until: string | null }
type Asked = { conversation: string; origin: Origin; at: number }

/** Worth the same bytes again, later */
const LATER: readonly ServiceError['code'][] = ['lost', 'internal', 'restoring', 'removed', 'team_deleted']
const ORIGINS = 500

export class Outbox {
  private readonly team: Team
  private readonly mail: Mail
  private readonly vault: Vault
  private readonly drafts: Drafts
  private readonly ask: Connection['ask']
  private readonly clock: TeamClock
  private readonly connected: () => boolean
  private readonly table: Table<Kept>
  private readonly returned: Table<Returned>
  private readonly origins: Table<Asked>
  private readonly queue = new Queue()
  private readonly cancelling = new Set<string>()

  constructor(p: { team: Team; mail: Mail; vault: Vault; store: Store; drafts: Drafts; ask: Connection['ask']; clock: TeamClock; connected(): boolean }) {
    this.team = p.team
    this.mail = p.mail
    this.vault = p.vault
    this.drafts = p.drafts
    this.ask = p.ask
    this.clock = p.clock
    this.connected = p.connected
    this.table = p.store.table('outbox')
    this.returned = p.store.table('returned')
    this.origins = p.store.table('origins')
  }

  /** At the worker's start: a stop between the two halves of a press, a cancel or a return left the text twice, and the later one counts */
  async restart(): Promise<void> {
    for (const { id, pressedAt } of this.table.all()) {
      const draft = this.drafts.get(id)
      if (!draft) continue
      if (draft.at >= pressedAt) await this.table.remove(id)
      else await this.drafts.discard(id)
    }
    for (const { id } of this.returned.all()) if (!this.drafts.get(id)) await this.returned.remove(id)
  }

  /** The person's *Send*, of this draft with this text. It ends once the message is kept, and then it leaves when it can. */
  async press(draft: Draft, text: string): Promise<void> {
    if (!this.drafts.get(draft.id) || this.table.get(draft.id)) return
    checkText(text)
    if (draft.conversation === null) checkTitle(draft.title)
    const until = this.returned.get(draft.id)?.until
    if (until && Date.parse(until) > this.now()) throw new ServiceError('rate_limited')
    const { id, to, inReplyTo, title, origin } = draft
    const conversation = draft.conversation ?? newId()
    const pressedAt = Math.max(this.now(), draft.at + 1, ...this.table.all().map((l) => l.pressedAt + 1))
    await this.table.put(id, { id, to, conversation, inReplyTo, title, text, origin, pressedAt, tried: false, wire: null, unconfirmed: false })
    // Kept from here on: what fails now is ended by `restart`
    await this.drafts.discard(id).catch(() => {})
    await this.returned.remove(id).catch(() => {})
    await this.asked({ conversation, origin, at: pressedAt }).catch(() => {})
    void this.run().catch(() => {})
  }

  /** Back to a draft. `false`: it may have left. */
  async cancel(id: string): Promise<boolean> {
    const l = this.table.get(id)
    if (!l || l.tried || this.cancelling.has(id)) return false
    this.cancelling.add(id)
    try {
      await this.drafts.back(this.draftOf(l))
      await this.table.remove(id)
      return true
    } finally {
      this.cancelling.delete(id)
    }
  }

  /** What waits, in the order pressed. Once the log is at its head on a new connection, and now and then: it ends at the first that has to wait. */
  run(): Promise<void> {
    return this.queue.run(async () => {
      for (const { id } of this.inOrder()) {
        for (let again = false; ; again = true) {
          const l = this.table.get(id)
          if (!l || l.unconfirmed) break
          const end = await this.one(l)
          if (end === 'wait' || (end === 'again' && again)) return
          if (end === 'done') break
        }
      }
    })
  }

  waiting(): Leaving[] {
    return this.inOrder().filter((l) => !l.unconfirmed && !this.cancelling.has(l.id)).map(({ wire: _, unconfirmed: __, ...l }) => l)
  }

  /** What came back, until it is sent again or discarded */
  back(): Back[] {
    const drafts = this.returned.all().flatMap(({ id, why, code, until }) => {
      const draft = this.drafts.get(id)
      return draft && !this.table.get(id) ? [{ draft, why, code, until }] : []
    })
    const unconfirmed = this.inOrder().filter((l) => l.unconfirmed)
    return [...drafts, ...unconfirmed.map((l) => ({ draft: this.draftOf(l), why: 'unconfirmed' as const, code: 'id_conflict' as const, until: null }))]
  }

  /** Of the last one sent in it from this computer */
  origin(conversation: string): Origin | null {
    return this.origins.get(conversation)?.origin ?? null
  }

  private now(): number {
    return Date.parse(this.clock.atLeast() ?? '') || 0
  }

  private inOrder(): Kept[] {
    return this.table.all().sort((a, b) => a.pressedAt - b.pressedAt)
  }

  private async asked(a: Asked): Promise<void> {
    await this.origins.put(a.conversation, a)
    const old = this.origins.all().sort((x, y) => y.at - x.at).slice(ORIGINS)
    for (const { conversation } of old) await this.origins.remove(conversation)
  }

  private draftOf(l: Leaving): Draft {
    const first = l.inReplyTo === null
    return {
      id: l.id, to: l.to, conversation: first ? null : l.conversation, inReplyTo: l.inReplyTo, title: l.title, text: l.text,
      origin: l.origin, at: Math.max(this.now(), l.pressedAt),
    }
  }

  /** `again`: made once more now, since the service took nothing */
  private async one(l: Kept): Promise<'done' | 'wait' | 'again'> {
    const state = this.team.state()
    // A removal that the log holds comes before any message
    if (!state || !this.connected() || !this.team.following() || this.team.gone()) return 'wait'
    // One that was tried may be there already, whoever left since
    if (!l.wire && !state.persons.some((p) => p.id === l.to && isCurrent(p, state.seq))) return this.giveBack(l, 'recipient_left', null)
    const wire = l.wire ?? (await this.made(l, state))
    if (!wire) return 'wait'
    if (this.cancelling.has(l.id) || !this.table.get(l.id)) return 'done'
    if (!l.wire) await this.table.put(l.id, { ...l, tried: true, wire })
    try {
      const { event, receivedAt } = await this.ask({ type: 'send', message: wire }, 'ok')
      // Without them its own event brings it
      if (event !== undefined && receivedAt !== undefined) await this.mail.sent(wire, event, receivedAt)
      await this.table.remove(l.id)
      return 'done'
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e
      return this.refused(l, e)
    }
  }

  private async refused(l: Kept, e: ServiceError): Promise<'done' | 'wait' | 'again'> {
    if (LATER.includes(e.code)) return 'wait'
    switch (e.code) {
      case 'stale_epoch':
      case 'clock':
        await this.table.put(l.id, { ...l, tried: false, wire: null })
        await this.team.catchUp()
        return 'again'
      case 'id_conflict':
        await this.table.put(l.id, { ...l, tried: true, wire: null, unconfirmed: true })
        return 'done'
      case 'not_a_member':
        return this.giveBack(l, 'recipient_left', e.code)
      case 'conversation_gone':
        return this.giveBack({ ...l, inReplyTo: null, title: (await this.mail.title(l.conversation)) ?? titleOf(l.text) }, 'conversation_gone', e.code)
      case 'rate_limited':
        await this.giveBack(l, 'refused', e.code, new Date(this.now() + (e.retryAfter ?? 1) * 1_000).toISOString())
        // The next ones would be refused as well
        return 'wait'
      default:
        return this.giveBack(l, 'refused', e.code as ErrorCode)
    }
  }

  /** A draft again, which only a new press sends */
  private async giveBack(l: Leaving, why: Why, code: ErrorCode | null, until: string | null = null): Promise<'done'> {
    // Its reason first: a draft with none would look as if it was never sent
    await this.returned.put(l.id, { id: l.id, why, code, until })
    await this.drafts.back(this.draftOf(l))
    await this.table.remove(l.id)
    return 'done'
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

/** Of one's own words, when the old title was erased with its message: a new conversation can not go without one */
function titleOf(text: string): string | null {
  const line = text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).find((l) => l !== '')
  return line ? [...line].slice(0, TITLE_CHARS).join('').trim() : null
}

const newId = () => toB64(randomBytes(16))
