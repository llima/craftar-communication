// What the panel may ask (Spec 69 section 6.4). Each press carries a hash of what was on the screen, and it is made again
// here from what is true now: when the two differ nothing happens, and the panel draws again.

import type { OrcaWorkerApi } from 'orca/worker'
import { checkText } from '../protocol/index'
import { Stopped, type Act } from './changes'
import { offReason, type Row } from './coordinators'
import type { Delivery } from './deliveries'
import { WhichOwner } from './entering'
import { handOver } from './hand-over'
import type { Item } from './mail'
import type { Plugin } from './plugin'
import { NOTICE, SAY, why, type During } from './sentences'
import { addresses, markCharacters, shown } from './shown-text'
import {
  LIST, TOLD, changeView, conversationOf, countsOf, draftView, draftsOf, handView, leavingView, placeIn, gonePress, limitOf, proofId, proofs, makeView, names, needsName, noticesOf, pressOf, sendPress, setupPress, shownOr, stateOf, type ChangeView, type Counts, type DraftView, type HandView, type LeavingView, type Press, type FoundView, type SentState, type View, type Who,
} from './view'
import { talkRows } from './view-projects'

/** `say`: `null` when nothing names what failed. `marked`: the field's text with its hidden characters as codes. `owners`: more than one could be who
 * comes back, and the person says which. */
export type Did = { ok: true } | { ok: false; say: string | null; marked: string | null; owners?: { team: string; people: Who[] } }
export type Text = { body: string; edit: string; counts: Counts; runs: number; press: Press | null }
export type RowView = {
  terminal: string; name: string; where: string; state: Row['state']; since: string | null; coordinator: boolean; off: string | null; press: Press
}
/** `folder`: only when another project shows the same name */
export type Choice = { id: string; name: string; folder: string | null; agents: number; press: Press }
/** `now`: the one it has. `held`: an agent has a message of it, and can still read or answer it. */
export type Choices = { projects: Choice[]; now: { name: string } | null; held: boolean; cut: boolean }
/** `project`: the name of the conversation's. With none there are no rows. `title`: the one that these presses stand on. */
export type Rows = { project: string | null; title: string | null; rows: RowView[]; chosen: string | null; gone: string | null; cut: boolean }
/** `project`: its name. `told`: the title that an agent would read, which is not that of a draft. */
export type Talk = {
  title: string | null; told: string | null; person: Who | null; project: string | null; more: boolean; say: string | null
  items: {
    id: string; mine: boolean; from: Who; at: string; counts: Counts | null; closed: string | null; canHand: boolean; press: Press | null; state: SentState
    /** Who wrote one of this person's, and where: only in another project than the conversation's */
    by: { agent: string; place: string | null } | null
    read: { by: string; place: string; at: string } | null
    /** An agent has it and did not read it yet. `note`: Orca's reason. */
    waits: { by: string; place: string; note: string | null } | null
    /** It waits to be handed over */
    hand: HandView | null
  }[]
  drafts: DraftView[]; leaving: LeavingView[]
}
export type { ChangeView } from './view'

const DONE: Did = { ok: true }
const no = (say: string | null, marked: string | null = null): Did => ({ ok: false, say, marked })
const ACTS: readonly Act[] = ['invite', 'computer', 'cancel', 'owner', 'member', 'remove', 'turn-off', 'recovery', 'repair', 'retention', 'delete-team']

// Its shape, exactly: a page of another version, or another caller, gets nothing by half

class Invalid extends Error {
  readonly code = 'invalid_params'
  constructor() {
    super('invalid_params')
  }
}
type Kind = 'string' | 'string?' | 'number' | 'number?'
type Of<S extends Record<string, Kind>> = {
  [K in keyof S]: S[K] extends 'string' ? string : S[K] extends 'string?' ? string | null : S[K] extends 'number' ? number : number | null
}
const LONGEST = 200_000
/** This computer's name in the team, until the person types one */
const UNNAMED = 'Computer 1'
function read<S extends Record<string, Kind>>(input: unknown, shape: S): Of<S> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Invalid()
  const given = input as Record<string, unknown>
  const keys = Object.keys(shape)
  if (Object.keys(given).length !== keys.length || !keys.every((k) => Object.hasOwn(given, k))) throw new Invalid()
  for (const k of keys) {
    const [v, kind] = [given[k], shape[k]]
    if (v === null && kind.endsWith('?')) continue
    if (typeof v !== kind.replace('?', '') || (typeof v === 'string' && v.length > LONGEST) || (typeof v === 'number' && (!Number.isSafeInteger(v) || v < 0))) throw new Invalid()
  }
  return given as Of<S>
}
function one<T extends string>(value: string, of: readonly T[]): T {
  if (!of.includes(value as T)) throw new Invalid()
  return value as T
}

const whoOf = (people: { id: string; name: string }[]): Who[] => {
  const all = addresses(people)
  return people.map(({ id }) => ({ id, name: all.get(id)?.name ?? '', short: all.get(id)?.short ?? null }))
}

/** What only reads waits for the storage to open: a press made before it is refused, and made again by the person */
const READS = new Set(['cc.text', 'cc.rows', 'cc.gone', 'cc.history', 'cc.conversation', 'cc.preview', 'cc.changes', 'cc.projects', 'cc.talks'])

export class Requests {
  private readonly p: Plugin
  private listing: ReturnType<Requests['list']> | null = null
  /** Conversations whose project is being changed: nothing of them is handed over meanwhile */
  private readonly changing = new Set<string>()
  /** The drafts that a page showed: only this computer ever knew them */
  private readonly begun = new Set<string>()

  constructor(p: Plugin) {
    this.p = p
  }

  /** Every request there is */
  register(orca: OrcaWorkerApi): void {
    const all: Record<string, (input: unknown) => Promise<unknown>> = {
      'cc.view': (i) => (read(i, {}), this.view()),
      'cc.text': (i) => this.text(read(i, { kind: 'string', id: 'string' })),
      'cc.rows': (i) => this.rows(read(i, { message: 'string' })),
      'cc.send': (i) => this.send(read(i, { draft: 'string', press: 'string', text: 'string?' })),
      'cc.discard': (i) => this.does('send', async ({ id }) => { await this.p.outbox.discard(id) }, i),
      'cc.cancel': (i) => this.does('send', async ({ id }) => { if (!(await this.p.outbox.cancel(id))) throw new Stopped('changed') }, i),
      'cc.stop': (i) => this.does('send', async ({ id }) => { if (!(await this.p.outbox.stop(id))) throw new Stopped('changed') }, i),
      'cc.aside': (i) => this.does('send', async ({ id }) => { await this.p.mail.aside(id) }, i),
      'cc.dismiss': (i) => this.does('send', ({ id }) => this.dismiss(id), i),
      'cc.hand': (i) => this.hand(read(i, { message: 'string', terminal: 'string', press: 'string' })),
      'cc.projects': (i) => this.projects(read(i, { conversation: 'string' })),
      'cc.project': (i) => this.project(read(i, { conversation: 'string', project: 'string', press: 'string' })),
      'cc.talks': (i) => talkRows(this.p, read(i, { project: 'string?' }).project),
      'cc.gone': (i) => this.gone(read(i, { rows: 'string' })),
      'cc.history': (i) => this.history(read(i, { words: 'string', before: 'number?' })),
      'cc.conversation': (i) => this.conversation(read(i, { id: 'string', count: 'number', older: 'number' })),
      'cc.delete': (i) => this.remove(read(i, { message: 'string', press: 'string' })),
      'cc.code': (i) => this.code(read(i, { code: 'string' })),
      'cc.enter': (i) => this.enter(read(i, { code: 'string?', teamName: 'string?', name: 'string?', label: 'string?', recovery: 'string?', person: 'string?' })),
      'cc.saved': (i) => this.saved(read(i, { code: 'string' })),
      'cc.shown': (i) => this.does('send', async ({ id }) => { await this.p.changes.shown(id) }, i),
      'cc.act': (i) => this.act(read(i, { act: 'string', target: 'string?', press: 'string', typed: 'string?', days: 'number?' })),
      'cc.erase': (i) => this.erase(read(i, { press: 'string' })),
      'cc.preview': (i) => this.preview(read(i, { days: 'number' })),
      'cc.seen': (i) => (read(i, {}), this.lastSeen()),
      'cc.setup': (i) => this.setup(read(i, { act: 'string', seen: 'string' })),
      'cc.later': (i) => this.later(read(i, { card: 'string' })),
      'cc.try': (i) => (read(i, {}), this.tryAgain()),
      'cc.check': (i) => (read(i, {}), this.check()),
      'cc.changes': (i) => this.changes(read(i, { before: 'number?' })),
    }
    for (const [name, handler] of Object.entries(all)) orca.panels.handle(name, READS.has(name) ? async (i) => { await this.p.opening; return handler(i) } : handler)
    // The page reads it all again: a view is never pushed
    this.p.onChange(() => orca.panels.post('cc.changed', {}))
  }

  async view(): Promise<View> {
    return makeView(this.p, await this.p.setup.look())
  }

  // Messages

  private draft(id: string) {
    return this.p.outbox.back().find((b) => b.draft.id === id)?.draft ?? this.p.drafts.get(id)
  }

  async text({ kind, id }: { kind: string; id: string }): Promise<Text | null> {
    const d = one(kind, ['draft', 'message']) === 'draft' ? this.draft(id) : null
    // One that may be stopped is read before that. No press sends it.
    const stuck = kind === 'draft' ? this.p.outbox.waiting().find((l) => l.id === id && l.failing) : undefined
    const text = kind === 'draft' ? (d?.text ?? stuck?.text ?? null) : ((await this.p.mail.content(id))?.text ?? null)
    if (text === null) return null
    const [body, edit] = [shown(text), markCharacters(text)]
    const marks = (s: string) => s.match(/\[[0-9]{1,5} (?:spaces|empty lines)\]/g)?.length ?? 0
    return { body, edit, counts: countsOf(text), runs: marks(body) - marks(edit), press: d && sendPress(d) }
  }

  async send({ draft, press, text }: { draft: string; press: string; text: string | null }): Promise<Did> {
    return this.did('send', async () => {
      const d = this.draft(draft)
      if (this.p.team.gone() || !d || sendPress(d) !== press) throw new Stopped('changed')
      const same = text === null || text === markCharacters(d.text)
      const leaves = same ? d.text : text
      if (!same) {
        if (leaves.trim() === '') return no(SAY.empty)
        const marked = markCharacters(leaves)
        if (marked !== leaves) return no(SAY.hidden, marked)
        checkText(leaves)
      }
      if (!(await this.p.outbox.press(d, leaves))) throw new Stopped('changed')
      return DONE
    })
  }

  /** That one, and no newer one that took its place */
  private dismiss(id: string): Promise<void> {
    const { mail, store, changes, team } = this.p
    const n = noticesOf(this.p).find((x) => x.id === id && x.act === 'dismiss')
    if (!n) throw new Stopped('changed')
    if (n.kind === 'lost_page') return store.dismissLost()
    if (n.kind === 'invites_cancelled') return changes.dismissCancelled()
    if (n.kind === 'stopped') return changes.dismiss()
    if (n.kind === 'missed') return mail.dismissMissed(id.slice('missed '.length))
    if (n.kind === 'refused') return mail.dismiss(Number(id.slice('refused '.length)))
    const warned = team.warnings()
    const its = n.kind === 'two_logs' ? [...proofs(warned)].find(([person, all]) => proofId(person, all) === id)?.[1] : warned.filter((w) => w.repaired && id === `bad_key_repaired ${w.seq}`)
    return Promise.all((its ?? []).map((w) => team.dismiss(w))).then(() => {})
  }

  private async rowPress(message: string, title: string | null, r: Row): Promise<Press | null> {
    const [i, c] = [this.p.mail.item(message), await this.p.mail.content(message)]
    return i && !i.mine && c ? pressOf('hand', message, title, c.text, r.terminal, r.agent, r.session, r.workspace.id, r.workspace.project.id) : null
  }

  async rows({ message }: { message: string }): Promise<Rows> {
    const { rows, cut, on } = await (this.listing ??= this.list().finally(() => { this.listing = null }))
    const i = this.p.mail.item(message)
    // Only of a question that left from here: who answers chooses what they answer
    const from = i?.inReplyTo ? this.p.outbox.asker(i.conversation, i.inReplyTo) : null
    const title = await this.p.mail.titleOf(message)
    const project = i && this.p.talks.project(i.conversation)
    const its = rows.filter((r) => r.workspace.project.id === project?.id)
    const all = (await Promise.all(its.map(async (r): Promise<RowView | null> => {
      const press = await this.rowPress(message, title, r)
      return press === null ? null : {
        terminal: r.terminal, name: shown(r.title), where: shown(r.workspace.alone), state: r.state,
        since: r.showSince && r.since !== null ? new Date(r.since).toISOString() : null, coordinator: r.coordinator, off: offReason(r, on), press,
      }
    }))).filter((r) => r !== null)
    const asked = from && rows.find((r) => r.terminal === from.terminal && r.agent === from.agent && r.session === from.session)
    const chosen = asked && all.find((r) => r.terminal === asked.terminal && r.off === null)
    return { project: project ? this.p.nameOf(project) : null, title: shownOr(title), rows: all, chosen: chosen?.terminal ?? null, gone: from && !asked && from.workspace ? shown(from.workspace.name) : null, cut }
  }

  /** The page asks for every message at once: Orca is asked one time */
  private async list() {
    const listed = await this.p.rows()
    return { ...listed, on: await this.on() }
  }

  /** What Set up wrote is looked at again, at each press and each list */
  private async on(): Promise<Parameters<typeof offReason>[1]> {
    const { hand } = await this.p.setup.check()
    // Set up may have ended a moment ago, or another Orca
    if (hand && !this.p.channel()?.ours()) await this.p.openChannel()
    return { hand, channel: this.p.channel()?.state ?? 'failed' }
  }

  async hand({ message, terminal, press }: { message: string; terminal: string; press: string }): Promise<Did> {
    return this.did('send', async () => {
      const on = await this.on()
      if (on.channel === 'other') return no(SAY.other)
      if (!on.hand || !this.p.channel()?.ours()) return no(SAY.hand)
      const { rows, cut } = await this.p.rows()
      const row = rows.find((r) => r.terminal === terminal)
      if (!row) return no(cut ? SAY.orca : SAY.changed)
      const title = await this.p.mail.titleOf(message)
      if (this.p.team.gone() || (await this.rowPress(message, title, row)) !== press || offReason(row, on) !== null) throw new Stopped('changed')
      const { deliveries, mail, talks } = this.p
      const conversation = mail.item(message)?.conversation ?? ''
      // The person may choose another project at any moment until an agent is told
      const there = () => mail.item(message) !== null && !this.changing.has(conversation) && talks.project(conversation)?.id === row.workspace.project.id
      if (!there()) throw new Stopped('changed')
      // One that was set aside or read once is again one that waits, until an agent reads it
      if (!(await mail.hold(message))) {
        const i = mail.item(message)
        return no(i && !mail.over(i.id, i.receivedAt) ? NOTICE.full : SAY.changed)
      }
      const handed = await handOver({
        message, conversation, received: mail.item(message)?.receivedAt ?? null, title, row, deliveries, program: this.p.setup.program(), there, send: (f) => this.p.run(f),
      })
      // The agent that had it may have ended its reading in between, and then it stayed no more. Orca was told: when the disk refuses, the sweep does it
      if (deliveries.of(message)?.readAt === null && mail.item(message) !== null) await mail.stay(message).catch(() => {})
      return handed.state === 'waiting' ? DONE : no(handed.reason === null ? SAY.changed : shown(handed.reason))
    })
  }

  /** Those that the conversation can go to: every other one of this computer, the ones with an agent first */
  async projects({ conversation }: { conversation: string }): Promise<Choices> {
    const { cut } = await this.p.rows()
    const { talks, deliveries } = this.p
    const now = talks.project(conversation)
    const others = this.p.listed().filter((x) => x.id !== now?.id)
    return {
      projects: [...others.filter((x) => x.agents > 0), ...others.filter((x) => x.agents === 0)].map((x) => ({
        id: x.id, name: this.p.nameOf(x), folder: this.p.folderOf(x), agents: x.agents, press: pressOf('project', conversation, now?.id ?? null, x.id),
      })),
      now: now && { name: this.p.nameOf(now) }, held: deliveries.held(conversation, this.messagesOf(conversation)), cut,
    }
  }

  /** Those that are here, and those that left the disk while an agent may still answer them */
  private messagesOf(conversation: string): string[] {
    return [...new Set([...this.p.mail.conversation(conversation).map((i) => i.id), ...this.p.talks.known(conversation)])]
  }

  async project({ conversation, project, press }: { conversation: string; project: string; press: string }): Promise<Did> {
    return this.did('send', async () => {
      const { projects, cut } = await this.p.rows()
      const { talks, deliveries, mail } = this.p
      const to = projects.find((x) => x.id === project)
      if (!to) return no(cut ? SAY.orca : SAY.changed)
      const now = talks.project(conversation)
      if (this.p.team.gone() || !mail.conversation(conversation).length || this.changing.has(conversation) || to.id === now?.id || pressOf('project', conversation, now?.id ?? null, to.id) !== press) throw new Stopped('changed')
      this.changing.add(conversation)
      try {
        // Its old agents first: a stop in between leaves the message with nobody, never with one of another project
        await deliveries.move(conversation, this.messagesOf(conversation))
        // Read again: the last one may have been deleted meanwhile
        const here = mail.conversation(conversation)
        if (!here.length) throw new Stopped('changed')
        await talks.choose(conversation, { id: to.id, name: to.name }, here)
      } finally {
        this.changing.delete(conversation)
      }
      return DONE
    })
  }

  /** Of rows that the page keeps, each `id receivedAt` in a line of its own */
  async gone({ rows }: { rows: string }): Promise<{ ids: string[] }> {
    const all = rows.split('\n').map((r) => r.split(' '))
    return { ids: all.filter(([id, at]) => at !== undefined && this.p.mail.over(id, at)).map(([id]) => id) }
  }

  async history({ words, before }: { words: string; before: number | null }): Promise<{ items: FoundView[]; before: number | null; say: string | null; here: boolean }> {
    let found: Awaited<ReturnType<Plugin['mail']['search']>>
    try {
      found = await this.p.mail.search(words, before)
    } catch (e) {
      return { items: [], before, say: why(e, 'preview', null, this.p.now()), here: false }
    }
    const who = names(this.p.team.state())
    const newest = new Map<string, Item>()
    for (const i of found.items) if ((newest.get(i.conversation)?.at ?? '') < i.at) newest.set(i.conversation, i)
    const items = await Promise.all([...newest.values()].sort((a, b) => (a.at < b.at ? 1 : -1)).map(async (i): Promise<FoundView> => {
      return { conversation: i.conversation, person: who(i.mine ? i.to : i.from), title: shownOr(await this.p.mail.title(i.conversation)), state: this.stateIn(i), at: i.at, id: i.id, receivedAt: i.receivedAt, event: this.p.mail.eventOf(i.id) }
    }))
    return { items, before: found.before, say: null, here: found.here }
  }

  /**
   * The newest `count` messages, the oldest first. With `older` 1 the service is asked for more once those that are here end.
   * `more`: it may hold others, or does.
   */
  async conversation({ id, count, older }: { id: string; count: number; older: number }): Promise<Talk> {
    let all = this.p.mail.conversation(id)
    let [more, say] = [all.length > 0, null as string | null]
    // The service knows nothing of a draft, also of one that was sent or discarded while its page is open
    if (draftsOf(this.p).some((d) => d.id === id && conversationOf(this.p, d) === null)) this.begun.add(id)
    if (older === 1 && all.length <= count && (all.length > 0 || !this.begun.has(id))) {
      try {
        more = (await this.p.mail.older(id)).more
      } catch (e) {
        say = why(e, 'preview', null, this.p.now())
      }
      all = this.p.mail.conversation(id)
    }
    const items = all.slice(Math.max(0, all.length - count))
    const { deliveries, mail, outbox, talks, team } = this.p
    const state = team.state()
    const who = names(state)
    const last = all.at(-1)
    // One that begins a conversation is read by its own id
    const drafts = draftsOf(this.p).filter((d) => (conversationOf(this.p, d) ?? d.id) === id)
    const leaving = outbox.waiting().filter((l) => l.conversation === id)
    const told = await mail.title(id)
    // One that begins a conversation leaves with its own title, whatever else has that id
    const begins = drafts.find((d) => conversationOf(this.p, d) === null)
    const project = this.p.projectOf(id) ?? drafts.find((d) => d.id === id)?.origin.workspace?.project ?? null
    const open = new Set(mail.toHand().map((i) => i.id))
    const other = last ? (last.mine ? last.to : last.from) : (drafts[0] ?? leaving[0])?.to
    return {
      title: shownOr(begins?.title ?? told ?? drafts.find((d) => d.title !== null)?.title ?? null), told: shownOr(told), person: other === undefined ? null : who(other), project: project && this.p.nameOf(project),
      more: all.length > items.length || more, say,
      drafts: drafts.map((d) => draftView(this.p, state, who, d)), leaving: await Promise.all(leaving.map((l) => leavingView(this.p, who, l))),
      items: await Promise.all(items.map(async (i) => {
        const c = await this.p.mail.content(i.id)
        const d = i.mine ? null : deliveries.of(i.id)
        const waits = i.mine ? null : deliveries.waiting(i.id)
        const w = i.mine ? talks.writer(i.id, id) : null
        const at = (d: Delivery) => ({ by: shown(d.tab), place: placeIn(project?.id, { project: d.project, alone: d.place, whole: d.where }) })
        return {
          id: i.id, mine: i.mine, from: who(i.from), at: i.at, counts: c && countsOf(c.text), canHand: !i.mine && c !== null, closed: c ? null : NOTICE.no_key,
          press: i.mine ? this.deletePress(i) : null, state: stateOf(i),
          by: w && w.tab !== null ? { agent: shown(w.tab), place: project && w.project === project.id ? null : shownOr(w.where || null) } : null,
          read: d && d.readAt !== null ? { ...at(d), at: new Date(d.readAt).toISOString() } : null,
          waits: waits && { ...at(waits), note: shownOr(waits.reason) }, hand: open.has(i.id) ? handView(this.p, state, who, i) : null,
        }
      })),
    }
  }

  /** Of a conversation, by its newest message */
  private stateIn(i: Item): SentState {
    return !i.mine && this.p.mail.conversation(i.conversation).some((x) => x.mine) ? 'answered' : stateOf(i)
  }

  private deletePress(i: Item): Press {
    return pressOf('delete', i.id, i.conversation)
  }

  async remove({ message, press }: { message: string; press: string }): Promise<Did> {
    return this.did('delete-message', async () => {
      const i = this.p.mail.item(message)
      if (!i?.mine || this.deletePress(i) !== press) throw new Stopped('changed')
      await this.p.changes.press({ act: 'delete-message', target: message, seen: this.p.changes.view('delete-message', message) })
      return DONE
    })
  }

  // The team

  async code({ code }: { code: string }): Promise<{ kind: string | null; label: string }> {
    return { kind: await this.p.entering.whatIs(code), label: UNNAMED }
  }

  async enter(i: { code: string | null; teamName: string | null; name: string | null; label: string | null; recovery: string | null; person: string | null }): Promise<Did> {
    if ([i.label, i.name, i.teamName].some((s) => s !== null && s.trim() === '')) return no(SAY.names)
    const kind = i.code === null ? 'team' : await this.p.entering.whatIs(i.code)
    const during = kind === 'team' ? 'create' : kind === 'owner' ? 'recover' : 'join'
    return this.did(during, async () => {
      const { code, name, teamName, recovery, person } = i
      const label = i.label ?? UNNAMED
      if (kind === 'team' && name !== null && teamName !== null) await this.p.create({ code, teamName, name, label })
      else if (code === null) return no(SAY.code)
      else if (kind === 'invite' && name !== null) await this.p.join({ code, name, label })
      else if (kind === 'machine') await this.p.join({ code, name: null, label })
      else if (kind === 'owner' && recovery !== null) await this.p.recover({ code, recovery, label, ...(person !== null && { person }) })
      else return no(SAY.code)
      return DONE
    }, kind === 'machine' ? SAY.computers : kind === 'invite' ? SAY.full_team : null)
  }

  saved({ code }: { code: string }): Promise<Did> {
    return this.did('send', async () => {
      await this.p.recovery.saved(code)
      return DONE
    })
  }

  async act(i: { act: string; target: string | null; press: string; typed: string | null; days: number | null }): Promise<Did> {
    const act = one(i.act, ACTS)
    const { changes, team } = this.p
    return this.did(act, async () => {
      const [state, seen] = [team.state(), changes.view(act, i.target)]
      if (!state || pressOf('act', seen) !== i.press) throw new Stopped('changed')
      if (needsName(act, i.target, state) && !sameName(i.typed, state.teamName)) return no(SAY.typed)
      await changes.press({ act, target: i.target, seen, days: i.days })
      return DONE
    }, limitOf(this.p, act, i.target))
  }

  erase({ press }: { press: string }): Promise<Did> {
    return this.did('send', async () => {
      const still = () => gonePress(this.p) === press
      if (!still()) throw new Stopped('changed')
      await this.p.erase(still)
      this.p.forget()
      return DONE
    })
  }

  async preview({ days }: { days: number }): Promise<{ count: number | null; say: string | null }> {
    try {
      return { count: await this.p.changes.preview(days), say: null }
    } catch (e) {
      return { count: null, say: why(e, 'preview', null, this.p.now()) }
    }
  }

  /** By computer. Without an answer nothing is said of any. */
  async lastSeen(): Promise<Record<string, string | null>> {
    return this.p.changes.lastSeen().catch(() => ({}))
  }

  async changes({ before }: { before: number | null }): Promise<{ items: ChangeView[]; before: number | null }> {
    const state = this.p.team.state()
    const who = names(state)
    const all = this.p.team.changes().filter((c) => TOLD.includes(c.type)).reverse()
    const from = before ?? 0
    const items = all.slice(from, from + LIST).map((c) => changeView(c, who, state))
    return { items, before: from + LIST < all.length ? from + LIST : null }
  }

  // This computer

  /** `seen`: the hash of the Node and the folders on the card */
  async setup({ act, seen }: { act: string; seen: string }): Promise<{ did: Did; ruleToDelete: string | null; kept: string[] }> {
    const which = one(act, ['install', 'update', 'remove'])
    let ruleToDelete: string | null = null
    let kept: string[] = []
    const did = await this.did('send', async () => {
      const { setup } = this.p
      const now = await setup.check()
      if (setupPress(now) !== seen) throw new Stopped('changed')
      const { node, folders } = now
      if (which === 'remove') {
        await this.p.closeChannel()
        const gone = await setup.remove().catch(async (e) => {
          await this.p.openChannel()
          if (e instanceof Stopped) throw e
          return null
        })
        if (gone === null) return no(SAY.files_stay)
        // A folder that leads elsewhere now is not followed
        if (gone.look.ours) return no(SAY.files_stay)
        ruleToDelete = gone.ruleToDelete
        kept = gone.look.notes.filter((n) => n.why === 'edited').map((n) => shown(setup.fromHome(n.path)))
        return DONE
      }
      const look = await setup[which]({ node, folders })
      if (look.hand) await this.p.openChannel()
      // Another reason is on the card
      return look.state === 'ready' ? DONE : no(look.notes.some((n) => n.why === 'disk') ? SAY.files : null)
    })
    return { did, ruleToDelete, kept }
  }

  later({ card }: { card: string }): Promise<Did> {
    const which = one(card, ['setup', 'rule', 'update'])
    return this.did('send', async () => {
      const { cards } = this.p.store
      await cards.put({ ...cards.get(), [which]: which === 'update' ? this.p.version : true })
      return DONE
    })
  }

  tryAgain(): Promise<Did> {
    return this.did('send', async () => {
      await this.p.retry()
      return DONE
    })
  }

  check(): Promise<Did> {
    return this.did('preview', async () => {
      // The service refuses this computer: only another connection asks it again
      if (this.p.team.warnings().some((w) => w.kind === 'unproved')) await this.p.retry()
      else await this.p.mail.check()
      return DONE
    })
  }

  // What each has in common

  private does(during: During, work: (i: { id: string }) => Promise<void>, input: unknown): Promise<Did> {
    const i = read(input, { id: 'string' })
    return this.did(during, async () => {
      await work(i)
      return DONE
    })
  }

  private async did(during: During, work: () => Promise<Did>, limit: string | null = null): Promise<Did> {
    try {
      return await work()
    } catch (e) {
      if (e instanceof Invalid) throw e
      if (e instanceof WhichOwner) return { ...no(null), owners: { team: shown(e.team), people: whoOf(e.owners) } } as Did
      return no(why(e, during, limit, this.p.now()))
    }
  }
}

/** As the panel shows it, marks included, whatever its form in Unicode and the spaces at its ends */
export function sameName(typed: string | null, name: string): boolean {
  const form = (s: string) => s.normalize('NFC').trim()
  return typed !== null && form(typed) === form(shown(name))
}
