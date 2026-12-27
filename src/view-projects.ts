// The conversations by project, as the panel lists them (Spec 69 section 4.8). A title is opened only for a row that is answered.

import type { LogState } from '../protocol/index'
import type { Delivery, Project } from './deliveries'
import type { Draft } from './drafts'
import type { Item } from './mail'
import type { Plugin } from './plugin'
import { shown } from './shown-text'
import { LIST, conversationOf, draftsOf, leavingView, names, shownOr, type LeavingView, type Who } from './view'

/** `id`: the conversation, or the draft that begins one. `agent`: of `handed`. */
export type TalkRow = {
  id: string; title: string | null; person: Who; what: 'new' | 'answered you' | 'wrote' | 'asked' | 'with' | 'handed'; agent: string | null; at: string
  state: 'choose a project' | 'hand over' | 'send' | 'waiting' | 'answered' | 'received'
}
/** `folder`: only when another project shows the same name. `waits`: the presses that wait. `rows`: three when something waits, else none. */
export type ProjectView = { id: string; name: string; folder: string | null; waits: number; talks: number; rows: TalkRow[] }
/** `waitsNone`: the drafts and messages in *No project yet*, all of them. `moreNone`: its rows that are not here. `other`: what waits for nothing and has no project. */
export type Projects = { none: TalkRow[]; waitsNone: number; moreNone: number; projects: ProjectView[]; other: number; leaving: LeavingView[]; moreLeaving: number }

const OPEN = 3

/** `items`: the newest first, without those of this person that a restore lost. `first`: the message that has the title. `when`: the time of the newest that
 * waits, or else the place of its newest message at the service: two of one moment are never told apart by their times. */
type Conversation = { id: string; project: Project | null; items: Item[]; first: Item | null; drafts: Draft[]; toHand: Item[]; handed: Delivery | null; waits: number; when: number }

const time = (at: string) => Date.parse(at) || 0

/** Those that wait first, and then the newest */
const order = (a: Conversation, b: Conversation) => Number(b.waits > 0) - Number(a.waits > 0) || b.when - a.when

function conversations(p: Plugin): Conversation[] {
  const open = new Set(p.mail.toHand().map((i) => i.id))
  const all = new Map<string, Omit<Conversation, 'waits' | 'when' | 'project'>>()
  const of = (id: string) => all.get(id) ?? all.set(id, { id, items: [], first: null, drafts: [], toHand: [], handed: null }).get(id)!
  for (const i of p.mail.all()) {
    const c = of(i.conversation)
    if (i.inReplyTo === null) c.first = i
    if (i.sent === 'lost') continue
    c.items.push(i)
    if (open.has(i.id)) c.toHand.push(i)
    else if (!i.mine) c.handed ??= p.deliveries.waiting(i.id)
  }
  // One that begins a conversation has its agent's project, by the name of now
  const begun = new Map<string, Project>()
  for (const d of draftsOf(p)) {
    const its = conversationOf(p, d)
    of(its ?? d.id).drafts.push(d)
    const project = d.origin.workspace?.project
    if (its === null && project) begun.set(d.id, { id: project.id, name: p.listed().find((x) => x.id === project.id)?.name ?? project.name })
  }
  return [...all.values()].filter((c) => c.items.length + c.drafts.length > 0).map((c) => {
    const waits = [...c.toHand.map((i) => time(i.receivedAt)), ...c.drafts.map((d) => d.at)]
    return { ...c, project: begun.get(c.id) ?? p.talks.project(c.id), waits: waits.length, when: waits.length ? Math.max(...waits) : p.mail.eventOf(c.items[0].id) }
  })
}

/** Its line, by the first that applies */
function lineOf(c: Conversation): Pick<TalkRow, 'what' | 'state' | 'agent' | 'at'> & { person: string } {
  const [[hand], draft, d, last] = [c.toHand, c.drafts.at(-1), c.handed, c.items[0]]
  if (hand) return { what: hand.inReplyTo === null ? 'new' : 'answered you', state: c.project ? 'hand over' : 'choose a project', agent: null, at: hand.at, person: hand.from }
  if (draft) return { what: 'wrote', state: 'send', agent: null, at: new Date(draft.at).toISOString(), person: draft.to }
  const person = last.mine ? last.to : last.from
  if (d) return { what: 'handed', state: 'waiting', agent: shown(d.tab), at: new Date(d.at).toISOString(), person }
  if (last.mine && last.inReplyTo === null) return { what: 'asked', state: 'waiting', agent: null, at: last.at, person }
  return { what: 'with', state: c.items.some((i) => i.inReplyTo !== null) ? 'answered' : 'received', agent: null, at: last.at, person }
}

async function rowOf(p: Plugin, who: ReturnType<typeof names>, c: Conversation): Promise<TalkRow> {
  const title = c.first ? (await p.mail.content(c.first.id))?.title : c.drafts.at(-1)?.title
  const { person, ...line } = lineOf(c)
  return { id: c.id, title: shownOr(title ?? null), person: who(person), ...line }
}

export async function projectsView(p: Plugin, state: LogState | null): Promise<Projects> {
  // Read at one moment, before anything is waited for
  const who = names(state)
  const all = conversations(p).sort(order)
  const sending = p.outbox.waiting().reverse()
  const none = all.filter((c) => c.project === null && c.waits > 0)
  const by = new Map<string, Conversation[]>()
  // The first of each is its newest, or the newest that waits: so are the projects in order
  for (const c of all) if (c.project) by.set(c.project.id, [...(by.get(c.project.id) ?? []), c])
  const rows = (cs: Conversation[], most: number) => Promise.all(cs.slice(0, most).map((c) => rowOf(p, who, c)))
  const waits = (cs: Conversation[]) => cs.reduce((n, c) => n + c.waits, 0)
  const views = [...by.values()].map((cs) => ({ cs, waits: waits(cs), project: cs[0].project!, folder: p.folderOf(cs[0].project!) }))
  return {
    none: await rows(none, LIST), waitsNone: waits(none), moreNone: Math.max(0, none.length - LIST),
    projects: await Promise.all(views.map(async ({ cs, waits, project, folder }) => (
      { id: project.id, name: shown(project.name), folder, waits, talks: cs.length, rows: await rows(cs, waits ? OPEN : 0) }))),
    other: all.filter((c) => c.project === null && c.waits === 0).length,
    leaving: await Promise.all(sending.slice(0, LIST).map((l) => leavingView(p, who, l))), moreLeaving: Math.max(0, sending.length - LIST),
  }
}

/** Those of a project, folded or not. `null`: those of *Other*. */
export async function talkRows(p: Plugin, project: string | null): Promise<{ rows: TalkRow[]; more: number }> {
  const who = names(p.team.state())
  const its = conversations(p).filter((c) => (project === null ? c.project === null && c.waits === 0 : c.project?.id === project)).sort(order)
  return { rows: await Promise.all(its.slice(0, LIST).map((c) => rowOf(p, who, c))), more: Math.max(0, its.length - LIST) }
}
