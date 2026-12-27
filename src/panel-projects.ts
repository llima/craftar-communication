// The conversations by project (Spec 69 section 4.8): what waits for the person first, and the rest folded.

import { h, type Kid, type Node_ } from './dom'
import { agentCard, changesOnly, notices } from './panel-cards'
import { hold } from './panel-hand'
import { openTalk, sending, talk, talkHidden, talkPlace, talkRead } from './panel-talk'
import { brief, oneAtATime, sec, state, who, type Ui } from './ui'
import type { Projects, ProjectView, TalkRow } from './view-projects'

/** Three of its conversations, or all of them */
type Fold = 'folded' | 'three' | 'all'
const OTHER = ''
/** What the person left open or folded. Until then a project is open while something waits in it. */
const left = new Map<string, Fold>()
/** How much waited in one that the person folded: when more comes, it opens again */
const folded = new Map<string, number>()
/** Of those that are open, what the view does not hold */
const lists = new Map<string, { rows: TalkRow[]; more: number }>()

const foldOf = (p: ProjectView): Fold => {
  const own = left.get(p.id)
  return own === undefined || (own === 'folded' && p.waits > (folded.get(p.id) ?? 0)) ? (p.waits > 0 ? 'three' : 'folded') : own
}
/** The view holds the first three of a project where something waits */
const isListed = (view: Projects, id: string): boolean => {
  if (id === OTHER) return view.other > 0 && left.get(OTHER) === 'all'
  const p = view.projects.find((x) => x.id === id)
  return p !== undefined && (foldOf(p) === 'all' || (foldOf(p) === 'three' && p.rows.length === 0))
}

/** One stay in a team: an answer to the one before is dropped */
let stay = {}

/** Out of the team */
export function projectsLeft(): void {
  stay = {}
  left.clear()
  folded.clear()
  lists.clear()
}

export const projectsPlace = (ui: Ui): string => talkPlace(ui) ?? 'list'

/** A conversation that waits for Orca keeps no list waiting */
export const projectsRead = (ui: Ui): Promise<void> => (talkPlace(ui) !== null ? talkRead(ui) : listRead(ui))

const listRead = oneAtATime(async (ui: Ui): Promise<void> => {
  const view = ui.view.projects
  if (view === null || talkPlace(ui) !== null) return
  const mine = stay
  for (const p of view.projects) if (folded.has(p.id)) folded.set(p.id, Math.min(folded.get(p.id)!, p.waits))
  const leaving = new Set(view.leaving.map((l) => 'leaving ' + l.id))
  ui.keep((at) => !at.startsWith('leaving ') || leaving.has(at))
  await hold(ui, 'Projects', { drafts: [], leaving: view.leaving.filter((l) => l.stuck !== null).map((l) => l.id), messages: [], hand: [] })
  await Promise.all([OTHER, ...view.projects.map((p) => p.id)].filter((id) => isListed(view, id)).map(async (id) => {
    const got = await ui.ask<{ rows: TalkRow[]; more: number }>('cc.talks', { project: id === OTHER ? null : id }).catch(() => null)
    if (got !== null && stay === mine) lists.set(id, got)
  }))
  ui.redraw()
})

const enter = (ui: Ui, id: string): void => {
  openTalk(ui, id, () => {
    talkHidden()
    void projectsRead(ui)
  })
}
const fold = (ui: Ui, id: string, to: Fold, waits = 0): void => {
  left.set(id, to)
  if (to === 'folded') folded.set(id, waits)
  lists.delete(id)
  ui.redraw()
  if (to !== 'folded') void projectsRead(ui)
}

const LINES: Record<TalkRow['what'], (r: TalkRow) => string> = {
  new: (r) => `New from ${who(r.person)}`, 'answered you': (r) => `${who(r.person)} answered`, wrote: (r) => `Your agent wrote to ${who(r.person)}`,
  asked: (r) => `You asked ${who(r.person)}`, with: (r) => `With ${who(r.person)}`, handed: (r) => `Handed over to ${r.agent}`,
}
const KINDS: Record<TalkRow['state'], string> = { 'choose a project': 'attn', 'hand over': 'attn', send: 'attn', waiting: '', answered: 'ok', received: '' }

const rowOf = (ui: Ui, r: TalkRow): Node_ =>
  h('div', { class: 'row', key: r.id },
    h('div', {}, h('button', { class: 'nm', key: 'open', click: () => enter(ui, r.id) }, r.title ?? who(r.person)), h('small', {}, `${LINES[r.what](r)} \u00b7 ${brief(r.at)}`)),
    state(r.state === 'waiting' ? `waiting for ${r.what === 'handed' ? r.agent : who(r.person)}` : r.state, KINDS[r.state]))
const rowsOf = (ui: Ui, id: string, all: TalkRow[]): Kid => all.length > 0 && h('div', { class: 'card rows', key: 'rows ' + id }, ...all.map((r) => rowOf(ui, r)))
const more = (key: string, n: number): Kid => n > 0 && h('p', { class: 'm', key: 'more ' + key }, `and ${n} more`)
const many = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`

function project(ui: Ui, p: ProjectView): Kid[] {
  const [now, all] = [foldOf(p), lists.get(p.id)]
  const rows = now === 'folded' ? [] : now === 'three' ? (p.rows.length > 0 ? p.rows : all?.rows.slice(0, 3) ?? []) : all?.rows ?? p.rows
  return [
    h('button', { class: 'pj', key: 'project ' + p.id, expanded: now !== 'folded', click: () => fold(ui, p.id, now === 'folded' ? 'three' : 'folded', p.waits) }, p.name,
      p.waits > 0 ? h('i', {}, `${p.waits} for you`) : now === 'folded' && h('span', {}, many(p.talks, 'conversation')), p.folder !== null && h('small', {}, p.folder)),
    rowsOf(ui, p.id, rows),
    now === 'three' && rows.length > 0 && p.talks > rows.length
      && h('button', { class: 'lk', key: 'all ' + p.id, click: () => fold(ui, p.id, 'all') }, `and ${p.talks - rows.length} more in ${p.name}`),
    now === 'all' && all !== undefined && more(p.id, all.more),
  ]
}

function other(ui: Ui, n: number): Kid[] {
  const [open, all] = [left.get(OTHER) === 'all', lists.get(OTHER)]
  return [
    sec('Other'),
    h('button', { class: 'pj', key: 'other', expanded: open, click: () => fold(ui, OTHER, open ? 'folded' : 'all') }, 'No project', !open && h('span', {}, many(n, 'older conversation'))),
    open && all !== undefined && rowsOf(ui, OTHER, all.rows), open && all !== undefined && more(OTHER, all.more),
  ]
}

export function projects(ui: Ui, v: Projects): Kid[] {
  if (talkPlace(ui) !== null) return [...notices(ui, changesOnly(ui.view.notices)), ...talk(ui)]
  const nothing = v.none.length + v.projects.length + v.other + v.leaving.length === 0
    // It can neither read nor send
    && !ui.view.notices.some((n) => n.kind === 'no_keys')
  return [
    ...notices(ui, ui.view.notices),
    agentCard(ui),
    ...sending(ui, v.leaving), more('leaving', v.moreLeaving),
    ...(v.none.length === 0 ? [] : [sec('No project yet', v.waitsNone), rowsOf(ui, 'none', v.none), more('none', v.moreNone)]),
    ...(v.projects.length === 0 ? [] : [sec('Projects'), ...v.projects.flatMap((p) => project(ui, p))]),
    ...(v.other === 0 ? [] : other(ui, v.other)),
    nothing && h('p', { class: 'm', key: 'empty' }, 'No conversations yet. Ask a coordinator to write to someone in your team: the conversation shows up here, under its project, for you to send.'),
  ]
}
