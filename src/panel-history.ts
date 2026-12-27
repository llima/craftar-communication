// The history (Spec 69 section 4.1): the conversations by month, a search, and one conversation open.

import { above, h, placeIn, type Kid, type Node_ } from './dom'
import { asks, changesOnly, notices } from './panel-cards'
import { agents, forget, hold, lines, long, textOf } from './panel-hand'
import type { Did, Talk } from './requests'
import { KINDS, day, hour, line, note, quiet, row, sec, state, turn, who, type Ui } from './ui'
import type { Sent, FoundView } from './view'

/** After the last key */
const TYPED = 300
/** A change of the view reads the first page again, and the service answers each one */
const AGAIN = 10_000
const PAGE = 50
/** Nearer than this to where more comes in, it is asked for */
const NEAR = 200

/** So many pages come by themselves. Each one after them waits, unless the person scrolls. */
const PAGES = 5
const PAUSE = 1_000
/** Asked about at once: a request has a size limit */
const ROWS = 1_000

/** `here`: the service did not answer, and only this computer was searched */
type Found = { items: FoundView[]; before: number | null; say: string | null; here: boolean }
/** What was found for `words`. Other words are another list, and an answer to the one before finds it gone. */
type List = Found & { words: string; pages: number; readAt: number; asking: boolean }
const listOf = (words: string): List => ({ words, items: [], before: null, say: null, here: false, pages: 0, readAt: -Infinity, asking: false })
let list = listOf('')
/** `ended`: the service has no older message of it. `again`: it changed while it was read. */
type Open = { id: string; pages: number; ended: boolean; talk: Talk | null; say: string | null; asking: boolean; again: boolean; deleting: string | null; handing: string | null }
let open: Open | null = null
const timers: Partial<Record<'typed' | 'later' | 'older', ReturnType<typeof setTimeout>>> = {}
function later(name: keyof typeof timers, ms: number, work: () => void): void {
  clearTimeout(timers[name])
  timers[name] = setTimeout(() => {
    delete timers[name]
    if (document.visibilityState === 'visible') work()
  }, ms)
}

/** What is on the page: another one starts at its top */
export const historyPlace = (): string => (open === null ? 'list' : `${open.id} ${open.deleting ?? ''}`)

/** Out of the team */
export function historyLeft(): void {
  historyHidden()
  ;[list, open] = [listOf(''), null]
}
/** Another tab, or a conversation: what comes next reads the first page again */
export function historyHidden(): void {
  for (const t of Object.values(timers)) clearTimeout(t)
  for (const name of Object.keys(timers)) delete timers[name as keyof typeof timers]
  list.readAt = -Infinity
}

export async function historyRead(ui: Ui): Promise<void> {
  if (open !== null) return readTalk(ui, 0)
  await hold(ui, 'history')
  if (timers.typed !== undefined) return
  const wait = list.readAt + AGAIN - Date.now()
  if (wait <= 0 && !list.asking) await find(ui, true)
  // What changed meanwhile is not lost
  else later('later', Math.max(wait, PAUSE), () => void historyRead(ui))
}

// The list

/** `first`: from the newest one on, as many pages as are here. What they no longer hold is gone. */
async function find(ui: Ui, first: boolean): Promise<void> {
  const l = list
  l.asking = true
  const all = new Map(first ? [] : l.items.map((s) => [s.conversation, s]))
  let [before, pages] = first ? [null, 0] : [l.before, l.pages]
  const last = first ? Math.min(Math.max(l.pages, 1), PAGES) : pages + 1
  let failed: Found | null | undefined
  let here = first ? false : l.here
  do {
    const found: Found | null = await ui.ask<Found>('cc.history', { words: l.words, before }).catch(() => null)
    if (list !== l) return
    if (found === null || found.say !== null) {
      failed = found
      break
    }
    // The newest message of a conversation speaks for it, whichever page it came in
    for (const s of found.items) if ((all.get(s.conversation)?.at ?? '') <= s.at) all.set(s.conversation, s)
    here ||= found.here
    ;[before, pages] = [found.before, pages + 1]
  } while (pages < last && before !== null)
  // Further down no page is read again: the worker knows what was deleted there, or is past its time
  const below = first && failed === undefined && before !== null ? l.items.filter((s) => s.event < (before as number)) : []
  const gone = new Set<string>()
  for (let i = 0; i < below.length; i += ROWS) {
    const rows = below.slice(i, i + ROWS).map((s) => `${s.id} ${s.receivedAt}`).join('\n')
    for (const id of await ui.ask<{ ids: string[] }>('cc.gone', { rows }).then((g) => g.ids, () => [])) gone.add(id)
  }
  if (list !== l) return
  l.asking = false
  if (first) l.readAt = Date.now()
  // What was here stays, and is asked for again
  if (failed !== undefined) l.say = failed?.say ?? null
  else {
    if (first && before !== null) {
      const from = before
      const lost = l.items.some((s) => (s.event >= from || gone.has(s.id)) && !all.has(s.conversation))
      for (const s of l.items) if (s.event < from && !all.has(s.conversation) && !gone.has(s.id)) all.set(s.conversation, s)
      // Further down nothing changed, and the walk goes on. One that is gone may have an earlier message there.
      if (!lost && l.pages > pages) [before, pages] = [l.before, l.pages]
    }
    Object.assign(l, { items: [...all.values()].sort((a, b) => (a.at < b.at ? 1 : -1)), before, pages, say: null, here })
  }
  if (open !== null || ui.tab !== 'History') return
  ui.redraw()
  if (failed === undefined) historyScroll(ui)
  else later('later', AGAIN, () => void historyRead(ui))
}

function search(ui: Ui, value: string): void {
  historyHidden()
  list = listOf(value)
  ui.redraw()
  later('typed', TYPED, () => void historyRead(ui))
}

/** Older ones come while the end of the list, or the start of a conversation, is near */
export function historyScroll(ui: Ui, byHand = false): void {
  if (ui.tab !== 'History') return
  const [at, o, l] = [placeIn('page'), open, list]
  if (at === null) return
  // Out of the team, only what is here is read
  if (o !== null && ui.view.screen !== 'team') return
  const near = o === null ? at.end < NEAR && l.before !== null && l.say === null && !l.asking
    : at.top < NEAR && o.deleting === null && !o.ended && o.say === null && o.talk !== null && !o.asking
  if (!near) return
  const go = () => void (o === null ? find(ui, false) : readTalk(ui, 1))
  if (byHand || (o ?? l).pages < PAGES) {
    clearTimeout(timers.older)
    delete timers.older
    go()
  } else if (timers.older === undefined) later('older', PAUSE, () => { if (open === o && list === l) historyScroll(ui, true) })
}

function drawList(ui: Ui): Kid[] {
  const months = new Map<string, FoundView[]>()
  const year = new Date().getFullYear()
  for (const s of list.items) {
    const d = new Date(s.at)
    const month = d.toLocaleDateString('en-GB', { month: 'long', ...(d.getFullYear() !== year && { year: 'numeric' }) })
    months.set(month, [...(months.get(month) ?? []), s])
  }
  const days = ui.view.team?.retentionDays ?? null
  const searched = list.words.trim() !== ''
  return [
    h('label', { key: 'search' }, 'Search', h('input', { placeholder: 'Person, title or text', value: list.words, input: (v) => search(ui, v) })),
    list.say !== null && note(list.say, true, 'say'),
    searched && list.here && ui.view.screen === 'team' && note('Offline. Only the messages kept on this computer were searched.', false, 'here'),
    // Read to its end, and nothing is there
    list.pages > 0 && list.items.length === 0 && list.before === null && list.say === null && (searched || !list.here)
      && h('p', { class: 'm', key: 'nothing' }, searched ? 'Nothing found.' : 'No conversations yet.'),
    ...[...months].flatMap(([month, all]) => [sec(month), h('div', { class: 'card rows', key: 'rows ' + month }, ...all.map((s) => talkRow(ui, s)))]),
    days !== null && list.items.length > 0 && h('p', { class: 'm', key: 'kept' }, `Messages are kept for ${kept(days)}, then deleted. The owner of the team can change this.`),
  ]
}
export const kept = (days: number): string => (days === 365 ? '12 months' : `${days} days`)

const talkRow = (ui: Ui, s: Sent): Node_ =>
  row(s.conversation, h('button', { class: 'nm', key: 'open', click: () => enter(ui, s.conversation) }, s.title ?? who(s.person)), `${who(s.person)} \u00b7 ${day(s.at)}`, its(s.state, 'st'))
const its = (s: Sent['state'], kind: 'st' | 'chip'): Kid => kind === 'st' ? state(s, KINDS[s]) : h('span', { class: `chip ${KINDS[s]}`.trim() }, s)

// One conversation

function enter(ui: Ui, id: string): void {
  historyHidden()
  open = { id, pages: 1, ended: false, talk: null, say: null, asking: false, again: false, deleting: null, handing: null }
  ui.redraw()
  void historyRead(ui)
}
function leave(ui: Ui): void {
  historyHidden()
  open = null
  ui.keep((at) => !/^(delete|again) /.test(at))
  ui.redraw()
  void historyRead(ui)
}

/** `older` 1 brings one page more. One reading at a time, for each conversation. */
async function readTalk(ui: Ui, older: 0 | 1): Promise<void> {
  const o = open as Open
  if (o.asking) {
    o.again = true
    return
  }
  o.asking = true
  const had = o.talk?.items.length ?? 0
  const pages = o.pages + older
  let talk = await ui.ask<Talk>('cc.conversation', { id: o.id, count: pages * PAGE, older }).catch(() => null)
  // What this computer does not hold, the service may
  if (open === o && older === 0 && ui.view.screen === 'team' && talk?.items.length === 0) talk = await ui.ask<Talk>('cc.conversation', { id: o.id, count: pages * PAGE, older: 1 }).catch(() => null)
  if (open !== o) return
  if (talk !== null && talk.items.length === 0 && talk.say === null) {
    // Its last message was deleted, or its time came
    list.items = list.items.filter((s) => s.conversation !== o.id)
    return leave(ui)
  }
  if (talk?.items.length === 0) {
    // It could not be read: what is on the page stays
    o.say = talk.say
    ui.redraw()
  } else if (talk !== null) {
    const { items, say, more } = talk
    if (!items.some((i) => i.id === o.handing)) o.handing = null
    // The texts first: what is on the page moves once
    await hold(ui, 'history', { drafts: [], messages: items.filter((i) => i.closed === null).map((i) => i.id), hand: o.handing === null ? [] : [o.handing] })
    if (open !== o) return
    const show = () => {
      Object.assign(o, { talk, pages, say, ended: o.ended || (older === 1 && !more) })
      if (!items.some((i) => i.id === o.deleting)) o.deleting = null
      ui.redraw()
    }
    if (older === 1) above('page', show)
    else show()
  }
  o.asking = false
  if (o.again) {
    o.again = false
    return readTalk(ui, 0)
  }
  if (talk !== null && (older === 0 || talk.items.length > had)) historyScroll(ui)
}

function drawTalk(ui: Ui, o: Open): Kid[] {
  const { talk, say } = o
  const back = turn('Back to History', () => leave(ui), 'lk')
  if (talk === null) return [back, say !== null && note(say, true, 'say')]
  const asked = talk.items.find((i) => i.id === o.deleting)
  if (asked) return [back, confirm(ui, o, talk, asked)]
  return [
    back,
    h('div', { class: 't', key: 'title' }, talk.title !== null && h('b', {}, talk.title), its(talk.state, 'chip')),
    talk.person !== null && quiet(`With ${who(talk.person)}`),
    say !== null && note(say, true, 'say'),
    ...talk.items.map((i) => message(ui, o, i)),
  ]
}

function message(ui: Ui, o: Open, i: Talk['items'][number]): Node_ {
  const at = 'again ' + i.id
  const inTeam = ui.view.screen === 'team'
  const waits = ui.view.inbox?.toHand.some((m) => m.id === i.id)
  return h('div', { class: i.mine ? 'card me' : 'card', key: i.id },
    h('div', { class: 't' }, h('b', {}, i.mine ? 'You' : who(i.from)), h('span', { class: 'm' }, `${day(i.at)}, ${hour(i.at)}`)),
    i.closed !== null ? note(i.closed) : textOf(i.id),
    i.read !== null && quiet(`Read by ${i.read.by} in ${i.read.place}`),
    inTeam && i.press !== null && turn('Delete for both', () => { o.deleting = i.id; ui.redraw() }, 'lk'),
    ui.said(at),
    ...(o.handing === i.id ? agents(ui, i.id, at, () => { o.handing = null; ui.redraw() })
      : [inTeam && i.canHand && !waits && turn('Hand over again', () => { o.handing = i.id; ui.redraw(); void historyRead(ui) })]))
}

function confirm(ui: Ui, o: Open, talk: Talk, i: Talk['items'][number]): Node_ {
  const at = 'delete ' + i.id
  const to = talk.person ? who(talk.person) : ''
  return h('div', { class: 'card', key: at },
    h('b', {}, 'Delete this message for both?'),
    quiet(`It disappears from your computers and from ${to}\u2019s. A computer that is off deletes it when it connects again. What was already handed over to a coordinator stays in that conversation.`),
    i.closed !== null ? note(i.closed) : textOf(i.id),
    i.closed === null && i.counts !== null && long.has(i.id) && h('p', { class: 'm', key: 'long' }, `${lines(i.counts.lines)}. Scroll to the end to delete.`), ui.said(at),
    line(asks(ui, 'Delete for both', {
      at, name: 'cc.delete', input: { message: i.id, press: i.press }, target: i.press ?? '', kind: 'b go',
      seen: i.closed === null ? 'text ' + i.id : undefined,
      // Another change is not done yet
      off: i.press === null || ui.view.team?.busy === true,
      then: (did: Did) => {
        if (did.ok && o.deleting === i.id) o.deleting = null
        forget(ui, i.id)(did)
        ui.redraw()
      },
    }), turn('Keep it', () => { o.deleting = null; ui.say(at, null) })))
}

/** With no notice over it: a page that draws its own puts each once */
export const book = (ui: Ui): Kid[] => (open === null ? drawList(ui) : drawTalk(ui, open))
export const history = (ui: Ui): Kid[] => [...notices(ui, changesOnly(ui.view.notices)), ...book(ui)]
