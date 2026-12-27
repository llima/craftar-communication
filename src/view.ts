// What the panel draws (Spec 69 section 4), made here whole and read again after each change. Every string that a person
// wrote is `shown` already, and no text of a message is in it: each comes alone, by `cc.text`.

import { createHash } from 'node:crypto'
import { MACHINES, OPEN_INVITES, PERSONS, openInvites, type LogState } from '../protocol/index'
import type { Act, Changes } from './changes'
import type { Delivery } from './deliveries'
import type { Draft } from './drafts'
import type { Item } from './mail'
import type { Plugin } from './plugin'
import { NOTICE, SAY, cameBack, leftTeam, lostAndLeft, changeWords, notDone, notRead, refusedMessage, why, whyStopped } from './sentences'
import { ServiceError } from './connection'
import type { Change } from './team'
import { service } from './service'
import { WHY } from './setup'
import type { Look } from './setup'
import { addresses, alike, counts, shown, type Address } from './shown-text'
import { projectsView, type Projects } from './view-projects'

/** A hash of what a button stands on, as it was drawn (Spec 69 section 6.4) */
export type Press = string
export type Who = { id: string; name: string; short: string | null }
export type Counts = { lines: number; characters: number; bytes: number }
export type Screen = 'loading' | 'no_store' | 'locked' | 'closed' | 'enter' | 'gone' | 'team'
export type NoticeKind =
  | 'restoring' | 'update' | 'two_logs' | 'hidden_change' | 'bad_key' | 'offline' | 'full' | 'other_orca' | 'channel_failed' | 'lost_page'
  | 'bad_log' | 'unproved' | 'bad_key_repaired' | 'not_saving' | 'no_keys' | 'missed'
  | 'recovery_code' | 'invites_cancelled' | 'pending' | 'stopped' | 'refused' | 'offer_stopped' | 'not_known'
export type Notice = {
  id: string; kind: NoticeKind; title: string | null; text: string; more: string | null; act: 'dismiss' | 'check' | 'repair' | 'saved' | 'invite' | 'erase' | null; press: Press | null; code: string | null
}
export type SentState = 'sent' | 'delivered' | 'answered' | 'answer delivered' | 'received' | 'not delivered'
export type Sent = { conversation: string; person: Who; title: string | null; state: SentState; at: string }
/** `id`: its newest message that was found, and `event` the place of that one */
export type FoundView = Sent & { id: string; receivedAt: string; event: number }
export type DraftView = {
  id: string; to: Who; reply: boolean; title: string | null; by: string | null; counts: Counts; why: string | null; canSend: boolean; until: string | null
  /** Its agent, and where that one is: the workspace alone in the conversation's own project */
  agent: string | null; place: string | null; at: string
}
/** `stuck`: the service fails with it for more than a day, and the person may stop it */
export type LeavingView = { id: string; to: Who; title: string | null; pressedAt: string; canCancel: boolean; stuck: string | null }
export type HandView = {
  id: string; from: Who; title: string | null; at: string; counts: Counts | null; closed: string | null; orphan: string | null; alike: string | null; reply: boolean; failed: string | null
}
export type Inbox = {
  drafts: DraftView[]
  leaving: LeavingView[]
  toHand: HandView[]
  withAgents: { id: string; from: Who; title: string | null; where: string; note: string | null }[]
  waiting: Sent[]
  today: Sent[]
  more: Record<'drafts' | 'leaving' | 'toHand' | 'withAgents' | 'waiting' | 'today', number>
}
export type TeamView = {
  owner: boolean; oneOwner: boolean; retentionDays: number | null; busy: boolean
  people: {
    who: Who; me: boolean; role: 'owner' | 'member'; since: string | null; pending: string | null
    computers: { id: string; label: string; press: Press; typed: boolean; pending: string | null }[]
    /** `null` for who is not an owner */
    press: { role: Press; remove: Press; code: Press } | null
    removeTyped: boolean
  }[]
  computers: { id: string; label: string; here: boolean; press: Press; typed: boolean; pending: string | null }[]
  invites: { id: string; kind: 'member' | 'machine'; person: Who | null; until: string; code: string | null; press: Press }[]
  press: { invite: Press; addComputer: Press; recovery: Press; retention: Press; deleteTeam: Press }
}
/** `lost`: what the team's log lacks, and `owner` what an owner does about it */
/** `mine`: this person did it, on another computer of theirs */
export type GoneView = { mine?: boolean; lost?: ChangeView[]; owner?: string | null; how: 'removed' | 'deleted' | 'unknown' | 'left_out' | 'not_known'; by: string | null; at: string | null; /** What was here: still, being erased (or it was not), or no more */ copy: 'here' | 'going' | 'gone'; /** Why its copy is not erased yet, when only the person can end that */ stopped: string | null; press: Press }
/** `text`: `null` for one that *Changes* does not tell. `by`: empty when nobody else did it. */
export type ChangeView = { seq: number; at: string; type: string; text: string | null; by: string | null }
export type SetupView = {
  state: Look['state']; hand: boolean; /** Files that Set up wrote are there */ ours: boolean; node: string | null; folders: string[]; notes: { path: string; why: string; folder: boolean }[]; rule: string | null; card: 'setup' | 'rule' | 'update' | null; press: Press
}
export type EnterView = { waiting: 'create' | 'join' | 'recover' | null; text: string | null; stopped: string | null }
export type View = {
  screen: Screen; teamName: string | null; count: number; online: boolean; notices: Notice[]; say: string | null
  enter: EnterView | null; inbox: Inbox | null; projects: Projects | null; team: TeamView | null; gone: GoneView | null; setup: SetupView
}

export const LIST = 50
/** Of the service (Spec 70), and not of the protocol: codes that are open for people's own computers, and the epochs that a member begins in so many days */
const [OWN_CODES, ALL_OWN_CODES, EPOCHS, EPOCHS_MS] = [5, 10, 10, 30 * 24 * 60 * 60_000]

export const pressOf = (...values: (string | null)[]): Press => createHash('sha256').update(JSON.stringify(values), 'utf8').digest('base64url')
export const countsOf = (text: string): Counts => ({ ...counts(text), bytes: Buffer.byteLength(text, 'utf8') })
export const sendPress = (d: Pick<Draft, 'id' | 'to' | 'conversation' | 'title' | 'text'>): Press => pressOf('send', d.id, d.to, d.conversation, d.title, d.text)
export const actPress = (changes: Changes, act: Act, target: string | null): Press => pressOf('act', changes.view(act, target))
/** A folder that cannot be used hides the rest of the card: once it can, the whole card is shown before anything is written */
export const setupPress = (s: Pick<Look, 'node' | 'folders' | 'notes'>): Press =>
  pressOf('setup', s.node?.path ?? null, ...s.folders, ...s.notes.filter(ofFolder).flatMap((n) => [n.path, n.why]))
const ofFolder = (n: Look['notes'][number]) => n.why !== 'old' && n.why !== 'node'
/** *Delete this copy*, of that team and for that reason. `null` while the team is there. */
export function gonePress(p: Plugin): Press | null {
  const last = p.farewell()
  if (last) return screenOf(p) === 'gone' ? pressOf('farewell', last.how, last.team, last.by?.name ?? null, last.at) : null
  const [g, s] = [p.team.gone(), p.team.state()]
  if (screenOf(p) === 'team' && (p.stranger() || p.entering.noKeys())) return pressOf('erase', s?.team ?? null, s?.hash ?? null, 'not_known')
  return screenOf(p) === 'gone' && g ? pressOf('erase', s?.team ?? null, s?.hash ?? null, g.how, g.by, g.at) : null
}
export const shownOr = (s: string | null): string | null => (s === null ? null : shown(s))

/** Everybody the log names, with a short id where two would read the same */
export function names(state: LogState | null): (id: string | null | undefined) => Who {
  const all: Map<string, Address> = addresses(state?.persons ?? [])
  return (id) => {
    const a = all.get(id ?? '')
    return { id: id ?? '', name: a?.name ?? '', short: a?.short ?? null }
  }
}
/** One person in a sentence */
export const called = (w: Who): string => (w.short === null ? w.name : `${w.name} \u00b7 ${w.short}`)

/** A change that waits for its answer, by whom it touches */
function pendingText(state: LogState | null, w: ReturnType<Changes['waiting']>, who: ReturnType<typeof names>, p: Plugin): string | null {
  if (!w) return null
  if (w.act === 'delete-message') return notDone(w.act, called(who(p.mail.item(w.target ?? '')?.to)))
  const m = state?.machines.find((x) => x.id === w.target)
  return m ? notDone(w.act, called(who(m.person)), shown(m.label)) : notDone(w.act, called(who(w.target)))
}

/** The first that applies */
export function screenOf(p: Plugin): Screen {
  if (!p.started()) return 'loading'
  // Also while its keys do not go: what they opened is not here any more
  if (p.farewell()) return 'gone'
  const vault = p.vault.state()
  if (vault === 'locked') return 'locked'
  const inTeam = p.entering.inTeam()
  if (service() === null && !inTeam) return 'closed'
  if (vault === 'missing') return 'no_store'
  // One that comes back enters by a computer that the log does not name yet
  if (inTeam && p.entering.waiting() === null) return p.team.gone() ? 'gone' : 'team'
  return 'enter'
}

export async function makeView(p: Plugin, look: Look): Promise<View> {
  p.lookAtProjects()
  const screen = screenOf(p)
  const state = p.team.state()
  const who = names(state)
  // Everything that a button stands on is read at one moment, before anything is waited for
  const setup = setupView(p, look)
  const last = p.farewell()
  const gone = screen !== 'gone' ? null : last ? { how: last.how, mine: last.mine, by: last.by && called({ id: '', ...last.by }), at: last.at, copy: last.erased ? 'gone' as const : 'going' as const }
    : ((g) => g && { ...g, mine: g.by !== null && g.by === p.team.me().person, by: g.by === null ? null : called(who(g.by)), copy: 'here' as const })(p.team.gone())
  const says: Partial<Record<Screen, string>> = { closed: NOTICE.closed, locked: NOTICE.locked }
  // The code that opens the team again if it comes back, before its copy goes. It is not said to be ready then.
  const code = () => noticesOf(p).filter((n) => n.kind === 'recovery_code').map((n) => ({ ...n, title: null }))
  const notices = screen === 'team' ? noticesOf(p) : gone?.how === 'unknown' ? code() : []
  const enter = screen === 'enter' ? enterView(p) : null
  const team = screen === 'team' && state ? teamView(p, state, who) : null
  const online = p.online() && !p.entering.noKeys()
  const erase = gonePress(p)
  const stopped = STOPPED[(gone?.copy === 'going' && p.eraseStopped()) || 'no']
  const [inbox, projects] = screen === 'team' ? await Promise.all([inboxView(p, state, who), projectsView(p, state)]) : [null, null]
  return {
    screen,
    teamName: screen === 'team' || screen === 'gone' ? shownOr(last?.team ?? state?.teamName ?? null) : null,
    count: inbox ? inbox.drafts.length + inbox.more.drafts + inbox.toHand.length + inbox.more.toHand : 0,
    online,
    say: says[screen] ?? null,
    notices,
    enter,
    inbox,
    projects,
    team,
    gone: gone && erase !== null ? { ...gone, stopped, press: erase, ...(gone.how === 'left_out' && gone.copy === 'here' && leftOut(p, state, who)) } : null,
    setup,
  }
}

const STOPPED = { no: null, restart: NOTICE.erase_stopped, saving: NOTICE.not_saving, locked: NOTICE.erase_locked }
const notSaving = (p: Plugin): boolean => p.store.stuck() || p.vault.stuck()

/** Which records the team's log lacks, and what an owner does first */
function leftOut(p: Plugin, state: LogState | null, who: ReturnType<typeof names>): Pick<GoneView, 'lost' | 'owner'> {
  const all = p.team.changes().filter((c) => c.seq > (p.team.out() ?? 0))
  const me = p.team.me().person
  const out = all.filter((c) => c.type === 'remove')
  const persons = out.filter((c) => c.machine === null).map((c) => c.person)
  // One of somebody who is back too goes with them
  const computers = out.filter((c) => c.machine !== null && !persons.includes(c.person)).map((c) => `${labelOf(state, c.machine)} of ${called(who(c.person))}`)
  return { lost: all.filter((c) => [...TOLD, 'invite', 'invite-revoked'].includes(c.type)).map((c) => changeView(c, who, state)), owner: state?.persons.some((x) => x.id === me && x.role === 'owner') ? NOTICE.left_out_owner(persons.map((x) => called(who(x))), computers) : null }
}

const labelOf = (state: LogState | null, machine: string | null): string => shown(state?.machines.find((m) => m.id === machine)?.label ?? '')

export const TOLD: readonly string[] = ['join', 'role', 'remove', 'rekey', 'settings', 'recover', 'team-deleted']
export const changeView = (c: Change, who: ReturnType<typeof names>, state: LogState | null): ChangeView =>
  ({ seq: c.seq, at: c.at, type: c.type, ...(changeWords(c, called(who(c.person)), called(who(c.by)), labelOf(state, c.machine)) ?? { text: null, by: null }) })

function enterView(p: Plugin): EnterView {
  const waiting = p.entering.waiting()
  const stopped = p.entering.stopped()
  return { waiting, text: waiting && notDone(waiting), stopped: stopped && why(new ServiceError(stopped.code), stopped.kind) }
}

export function noticesOf(p: Plugin): Notice[] {
  const state = p.team.state()
  const who = names(state)
  const out: Notice[] = []
  const add = (kind: NoticeKind, text: string, o: Partial<Omit<Notice, 'kind' | 'text'>> = {}) =>
    out.push({ id: o.id ?? kind, kind, title: o.title ?? null, text, more: o.more ?? null, act: o.act ?? null, press: o.press ?? null, code: o.code ?? null })
  const me = p.team.me().person
  const owner = state?.persons.some((x) => x.id === me && x.role === 'owner' && x.to === null) ?? false
  const warned = p.team.warnings()
  const w = (kind: string) => warned.find((x) => x.kind === kind)

  // Before every warning: it is shown only now
  const code = p.recovery.pending()
  // Whom this person took out of the team, when that made the code and closed the invitations
  const outBy = (made: (c: Change) => boolean) => {
    const c = p.team.changes().filter(made).at(-1)
    return c?.type === 'remove' && c.machine === null && c.by === me ? called(who(c.person)) : null
  }
  if (code) {
    const gone = outBy((c) => c.is === 'recovery' || c.is === 'member')
    if (p.recovery.first()) add('recovery_code', NOTICE.created, { act: 'saved', code, title: NOTICE.ready(shown(state?.teamName ?? '')), more: NOTICE.created_more })
    else add('recovery_code', gone === null ? NOTICE.recovery : NOTICE.recovery_removed(gone), { act: 'saved', code, title: gone && NOTICE.removed(gone) })
  }

  const restoring = w('restoring')
  const own = state ? NOTICE.operator_stopped(state.seq, state.hash) : null
  if (w('not_known')) add('not_known', NOTICE.not_known, { act: 'erase', press: gonePress(p) })
  else if (p.restorer.stopped()) add('offer_stopped', NOTICE.offer_stopped, { more: own })
  else if (restoring) add('restoring', NOTICE.restoring, { more: owner && restoring.seq && restoring.hash ? NOTICE.operator(restoring.seq, restoring.hash) : null })
  if (w('update')) add('update', NOTICE.update)
  for (const [person, all] of proofs(warned)) add('two_logs', NOTICE.two_logs(called(who(person))), { id: proofId(person, all), act: 'dismiss' })
  if (w('bad_log')) add('bad_log', NOTICE.bad_log, { act: 'check' })
  if (w('unproved')) add('unproved', NOTICE.unproved, { act: 'check' })
  const keyless = p.entering.noKeys()
  if (keyless && !w('not_known')) add('no_keys', NOTICE.no_keys, { act: 'erase', press: gonePress(p) })
  if (w('hidden_change')) add('hidden_change', NOTICE.hidden_change, { act: 'check' })
  const bad = warned.find((x) => x.kind === 'bad_key' && !x.repaired)
  if (bad && !keyless) add('bad_key', NOTICE.bad_key(called(who(bad.person))), owner ? { act: 'repair', press: actPress(p.changes, 'repair', null), more: NOTICE.bad_key_owner } : {})
  for (const x of warned) if (x.repaired) add('bad_key_repaired', NOTICE.bad_key_repaired(called(who(x.person))), { id: `bad_key_repaired ${x.seq}`, act: 'dismiss' })
  if (notSaving(p)) add('not_saving', NOTICE.not_saving)
  if (p.offline() && !restoring && !keyless && !w('not_known') && !w('update') && !w('unproved')) add('offline', NOTICE.offline)
  if (p.store.size().full) add('full', NOTICE.full)
  const channel = p.channel()?.state
  if (channel === 'other') add('other_orca', NOTICE.other_orca)
  if (channel === 'failed') add('channel_failed', NOTICE.channel_failed)
  if (p.store.lost()) add('lost_page', NOTICE.lost_page, { act: 'dismiss' })
  const cancelled = p.changes.cancelled()
  if (cancelled.length) {
    const gone = code || new Set(cancelled.map((x) => x.seq)).size > 1 ? null : outBy((c) => cancelled.some((x) => x.seq === c.seq))
    add('invites_cancelled', (gone === null ? '' : NOTICE.removed(gone) + '. ') + NOTICE.cancelled(cancelled.length), { id: 'invites_cancelled ' + pressOf(JSON.stringify(cancelled)), act: 'dismiss' })
  }
  const pending = pendingText(state, p.changes.waiting(), who, p)
  if (pending) add('pending', pending)
  const stopped = p.changes.stopped()
  const text = stopped && whyStopped(stopped.why, stopped.act, limitOf(p, stopped.act, stopped.target))
  if (stopped && text) add('stopped', text, { id: 'stopped ' + pressOf(stopped.act, stopped.target, stopped.why), act: 'dismiss' })
  for (const m of p.mail.missed()) add('missed', NOTICE.missed(called(who(m.to))), { id: `missed ${m.id}`, act: 'dismiss' })
  for (const r of p.mail.refusals()) add('refused', refusedMessage(r.at, r.why), { id: `refused ${r.id}`, act: 'dismiss' })
  return out
}

type Warned = ReturnType<Plugin['team']['warnings']>[number]
/** What proved another history, by who wrote it: many computers of one person say the same */
export function proofs(all: Warned[]): Map<string, Warned[]> {
  const by = new Map<string, Warned[]>()
  for (const w of all) if (w.kind === 'two_logs' && w.person) by.set(w.person, [...(by.get(w.person) ?? []), w])
  return by
}
export const proofId = (person: string, all: Warned[]): string => 'two_logs ' + pressOf(person, ...all.map((w) => `${w.seq} ${w.hash}`))

/** The sentence of the limit that the team's log shows as reached */
export function limitOf(p: Plugin, act: Act, target: string | null): string | null {
  const [s, me] = [p.team.state(), p.team.me().person]
  if (!s) return null
  const now = p.now()
  if (act === 'computer' && s.machines.filter((m) => m.person === target && m.to === null).length >= MACHINES) return target === me ? SAY.computers : NOTICE.has_computers(called(names(s)(target)))
  if (act === 'turn-off' && s.persons.some((x) => x.id === me && x.role === 'member')) {
    const began = new Set(s.epochs.map((e) => e.seq))
    const mine = new Set(p.team.changes().filter((c) => c.by === me && c.seq > 1 && began.has(c.seq) && Date.parse(c.at) > now - EPOCHS_MS).map((c) => c.seq))
    if (mine.size >= EPOCHS) return SAY.epochs
  }
  // One whose time passed is still open in the log, which knows no clock
  const open = openInvites(s).filter((i) => Date.parse(i.expiresAt) > now)
  if (act === 'invite' && s.persons.filter((x) => x.to === null).length >= PERSONS) return SAY.full_team
  if ((act === 'invite' || act === 'computer') && open.length >= OPEN_INVITES) return SAY.invites
  const own = open.filter((i) => i.kind === 'machine' && i.by === i.person)
  return act === 'computer' && target === me && (own.length >= ALL_OWN_CODES || own.filter((i) => i.person === me).length >= OWN_CODES) ? SAY.own_codes : null
}

// Inbox

const iso = (ms: number) => new Date(ms).toISOString()
const isToday = (at: string, now: number) => new Date(at).toDateString() === new Date(now).toDateString()

function cut<T>(all: T[]): [T[], number] {
  return [all.slice(0, LIST), Math.max(0, all.length - LIST)]
}

async function inboxView(p: Plugin, state: LogState | null, who: ReturnType<typeof names>): Promise<Inbox> {
  const title = async (conversation: string) => shownOr(await p.mail.title(conversation))
  const [drafts, moreDrafts] = cut(draftsOf(p))
  const [leaving, moreLeaving] = cut(p.outbox.waiting().reverse())
  const [toHand, moreToHand] = cut(p.mail.toHand().sort((a, b) => (a.receivedAt < b.receivedAt ? -1 : a.receivedAt > b.receivedAt ? 1 : 0)))
  const all = p.mail.all()
  const [held, moreHeld] = cut(all.flatMap((i) => {
    const d = i.mine ? null : p.deliveries.waiting(i.id)
    return d ? [{ i, d }] : []
  }))
  const open = new Set(p.mail.toHand().map((i) => i.id))
  // One that the service lost is above, with its Send
  const sent = conversations(all, open).filter((s) => s.state !== 'not delivered')
  const [waiting, moreWaiting] = cut(sent.filter((s) => s.waits))
  const [today, moreToday] = cut(sent.filter((s) => !s.waits && isToday(s.last.at, p.now())))
  const sentView = async (s: Talk): Promise<Sent> => ({ conversation: s.last.conversation, person: who(s.other), title: await title(s.last.conversation), state: s.state, at: s.last.at })

  return {
    drafts: await Promise.all(drafts.map((d) => draftView(p, state, who, d))),
    leaving: await Promise.all(leaving.map((l) => leavingView(p, who, l))),
    toHand: await Promise.all(toHand.map((i) => handView(p, state, who, i))),
    withAgents: await Promise.all(held.map(async ({ i, d }) => ({
      id: i.id, from: who(i.from), title: await title(i.conversation), where: `${shown(d.tab)} in ${shown(d.where)}`, note: shownOr(d.reason),
    }))),
    waiting: await Promise.all(waiting.map(sentView)),
    today: await Promise.all(today.map(sentView)),
    more: { drafts: moreDrafts, leaving: moreLeaving, toHand: moreToHand, withAgents: moreHeld, waiting: moreWaiting, today: moreToday },
  }
}

/** What waits for *Send*, the oldest first: the drafts, and the texts that came back */
export function draftsOf(p: Plugin): Draft[] {
  const back = p.outbox.back()
  const unsent = new Set(back.map((b) => b.draft.id))
  return [...p.drafts.all().filter((d) => !unsent.has(d.id)), ...back.map((b) => b.draft)].sort((a, b) => a.at - b.at)
}

/** `null` for one that begins a conversation. One that the service lost is in its own already. */
export function conversationOf(p: Plugin, d: Draft): string | null {
  const sent = p.mail.item(d.id)
  return d.conversation ?? (sent?.mine ? sent.conversation : null)
}

/** The workspace alone in the conversation's own project, and else with its project: one that nobody can name is never taken for the same */
export const placeIn = (project: string | null | undefined, its: { project?: string | null; alone?: string; whole: string }): string =>
  shown((project && its.project === project && its.alone) || its.whole)

export async function leavingView(p: Plugin, who: ReturnType<typeof names>, l: ReturnType<Plugin['outbox']['waiting']>[number]): Promise<LeavingView> {
  return {
    id: l.id, to: who(l.to), title: l.title === null ? shownOr(await p.mail.title(l.conversation)) : shown(l.title), pressedAt: iso(l.pressedAt), canCancel: !l.tried,
    stuck: l.failing ? NOTICE.not_taken(called(who(l.to))) : null,
  }
}

export async function draftView(p: Plugin, state: LogState | null, who: ReturnType<typeof names>, d: Draft): Promise<DraftView> {
  const b = p.outbox.back().find((x) => x.draft.id === d.id) ?? null
  const { tab, workspace } = d.origin
  const here = state?.persons.some((x) => x.id === d.to && x.to === null) ?? false
  const its = conversationOf(p, d)
  const until = b?.until && Date.parse(b.until) > p.now() ? b.until : null
  return {
    id: d.id, to: who(d.to), reply: d.inReplyTo !== null,
    title: d.title === null ? (d.conversation && shownOr(await p.mail.title(d.conversation))) || null : shown(d.title),
    by: workspace ? `${shown(tab ?? '')} in ${shown(workspace.name)}`.trim() : null,
    counts: countsOf(d.text), // One that may have left is not said to be unsent
    why: !here && b?.why !== 'unconfirmed' ? (p.mail.isLost(d.id) || b?.why === 'not_delivered' ? lostAndLeft : leftTeam)(called(who(d.to))) : b && cameBack(b, called(who(d.to))),
    canSend: here && b?.why !== 'recipient_left' && until === null, until,
    agent: shownOr(tab), at: iso(d.at),
    place: workspace && (placeIn(its === null ? workspace.project?.id : p.talks.project(its)?.id, { project: workspace.project?.id, alone: workspace.alone, whole: workspace.name }) || null),
  }
}

export async function handView(p: Plugin, state: LogState | null, who: ReturnType<typeof names>, i: Item): Promise<HandView> {
  const c = i.key === 'open' ? await p.mail.content(i.id) : null
  const d: Delivery | null = p.deliveries.of(i.id)
  const from = who(i.from)
  const joined = from.short === null ? null : joinedAt(p, i.from)
  return {
    id: i.id, from, title: shownOr(await p.mail.title(i.conversation)), at: i.at, counts: c && countsOf(c.text),
    closed: c ? null : NOTICE.no_key, orphan: i.orphan ? NOTICE.orphan : null,
    alike: joined && looksLikeAnother(state, i.from) ? NOTICE.alike(from.name, day(joined)) : null,
    reply: i.inReplyTo !== null && p.outbox.origin(i.conversation) !== null,
    failed: d === null ? null : d.cancelled !== null ? notRead(d.cancelled, shown(d.tab), shown(d.where)) : d.sent === 'failed' ? shownOr(d.reason) : null,
  }
}

const day = (at: string) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
export const joinedAt = (p: Plugin, person: string): string | null => p.team.changes().find((c) => (c.type === 'join' || c.type === 'genesis') && c.person === person)?.at ?? null

/** A short id is also given to a name that a shell could not take: only another person's name, who is in the team too, makes two of them alike */
function looksLikeAnother(state: LogState | null, person: string): boolean {
  const people = state?.persons.filter((x) => x.to === null) ?? []
  const its = people.find((x) => x.id === person)
  return its !== undefined && people.some((x) => x.id !== person && alike(x.name, its.name))
}

export type Talk = { last: Item; other: string; state: SentState; waits: boolean }

/** Each conversation by its newest message, the newest first. One that has a message to hand over is there, and not here. */
function conversations(all: Item[], open: Set<string>): Talk[] {
  const seen = new Map<string, Item[]>()
  for (const i of all) seen.set(i.conversation, [...(seen.get(i.conversation) ?? []), i])
  return [...seen.values()].flatMap((items): Talk[] => {
    if (items.some((i) => open.has(i.id))) return []
    const [last] = items
    if (last.mine) return [{ last, other: last.to, state: stateOf(last), waits: last.inReplyTo === null }]
    return items.some((i) => i.mine) ? [{ last, other: last.from, state: 'answered', waits: false }] : []
  })
}

/** As its sender reads it */
export function stateOf(i: Item): SentState {
  if (!i.mine) return 'received'
  if (i.sent === 'lost') return 'not delivered'
  return i.sent === 'delivered' && i.inReplyTo !== null ? 'answer delivered' : (i.sent ?? 'sent')
}

// Team

/** Whether the name of the team is typed for it: an owner goes out, or an owner's last computer */
export function needsName(act: Act, target: string | null, s: LogState): boolean {
  if (act === 'delete-team') return true
  const isOwner = (id: string | undefined) => s.persons.some((x) => x.id === id && x.role === 'owner')
  if (act === 'remove') return isOwner(target ?? undefined)
  if (act !== 'turn-off') return false
  const person = s.machines.find((m) => m.id === target)?.person
  return isOwner(person) && s.machines.filter((m) => m.person === person && m.to === null).length === 1
}

function teamView(p: Plugin, s: LogState, who: ReturnType<typeof names>): TeamView {
  const { person: me, machine } = p.team.me()
  const press = (act: Act, target: string | null = null) => actPress(p.changes, act, target)
  const people = s.persons.filter((x) => x.to === null)
  const owner = people.some((x) => x.id === me && x.role === 'owner')
  const waiting = p.changes.waiting()
  const computers = (person: string | null) => s.machines.filter((m) => m.person === person && m.to === null).map((m) => ({
    id: m.id, label: shown(m.label), press: press('turn-off', m.id), typed: needsName('turn-off', m.id, s),
    pending: waiting?.act === 'turn-off' && waiting.target === m.id ? 'still on' : null,
  }))
  return {
    owner, oneOwner: people.filter((x) => x.role === 'owner').length === 1, retentionDays: s.retentionDays, busy: waiting !== null,
    people: people.map((x) => ({
      who: who(x.id), me: x.id === me, role: x.role, since: joinedAt(p, x.id),
      pending: waiting?.act === 'remove' && waiting.target === x.id ? 'still in the team' : null,
      computers: computers(x.id),
      press: owner ? { role: press(x.role === 'owner' ? 'member' : 'owner', x.id), remove: press('remove', x.id), code: press('computer', x.id) } : null,
      removeTyped: needsName('remove', x.id, s),
    })),
    computers: computers(me).map((c) => ({ ...c, here: c.id === machine })),
    invites: openInvites(s).filter((i) => i.expiresAt > iso(p.now()) && (owner || i.person === me)).map((i) => ({
      id: i.id, kind: i.kind, person: i.person === null ? null : who(i.person), until: i.expiresAt, code: p.changes.code(i.id)?.code ?? null, press: press('cancel', i.id),
    })),
    press: { invite: press('invite'), addComputer: press('computer', me), recovery: press('recovery'), retention: press('retention'), deleteTeam: press('delete-team') },
  }
}

// Your agents

function setupView(p: Plugin, look: Look): SetupView {
  const { setup, rule, update } = p.store.cards.get()
  const { state } = look
  const card = state === 'broken' || (state === 'none' && !setup) ? 'setup'
    : state === 'no_node' || (state === 'update' && update !== p.version) ? 'update'
    : state === 'ready' && look.rule !== null && !rule ? 'rule' : null
  return {
    state, hand: look.hand, ours: look.ours, node: look.node && shown(look.node.path), folders: look.folders.map((f) => shown(p.setup.fromHome(f))),
    notes: look.notes.map((n) => ({ path: shown(p.setup.fromHome(n.path)), why: WHY[n.why], folder: ofFolder(n) })), rule: look.rule,
    // With no key there is nothing to read or to write
    card: p.entering.inTeam() && !p.entering.noKeys() ? card : null, press: setupPress(look),
  }
}
