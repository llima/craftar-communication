// The history (Spec 69 section 4.1): the conversations by month, a search, and one conversation open.

import { above, h, placeIn, type Kid, type Node_ } from './dom'
import { asks, changesOnly, notices } from './panel-cards'
import { agents, forget, hold, texts, textOf } from './panel-hand'
import type { Did, Talk } from './requests'
import { KINDS, day, hour, line, note, oneAtATime, quiet, row, sec, state, turn, who, type Ui } from './ui'
import type { Sent } from './view'

/** After the last key */
const TYPED = 300
/** A change of the view reads the first page again, and the service answers each one */
const AGAIN = 10_000
const PAGE = 50
/** Nearer than this to where more comes in, it is asked for */
const NEAR = 200

type Found = { items: Sent[]; before: number | null; say: string | null }
const nothing = (): Found => ({ items: [], before: null, say: null })
let words = ''
let list = nothing()
let readAt = -Infinity
/** Another search, or another tab: what comes back for the one before is dropped */
let turnOf = 0
let asking = false
let typed: ReturnType<typeof setTimeout> | undefined
let later: ReturnType<typeof setTimeout> | undefined

/** `ended`: the service has no older message of it */
type Open = { id: string; count: number; ended: boolean; talk: Talk | null; say: string | null }
let open: Open | null = null
let deleting: string | null = null
let handing: string | null = null

/** What is on the page: another one starts at its top */
export const historyPlace = (): string => (open === null ? 'list' : `${open.id} ${deleting ?? ''}`)

/** Out of the team, or of the tab for good */
export function historyLeft(): void {
  stopSearch()
  ;[words, list, open, deleting, handing] = ['', nothing(), null, null, null]
}
/** What comes next reads the first page again */
export function stopSearch(): void {
  clearTimeout(typed)
  clearTimeout(later)
  readAt = -Infinity
  turnOf++
  asking = false
}

export const historyRead = oneAtATime(async (ui: Ui): Promise<void> => {
  if (open !== null) return readTalk(ui, 0)
  await hold(ui, 'history')
  clearTimeout(later)
  const wait = readAt + AGAIN - Date.now()
  if (wait <= 0) await find(ui, null)
  // What changed meanwhile is not lost
  else later = setTimeout(() => { if (document.visibilityState === 'visible') void historyRead(ui) }, wait)
})

// The list

/** `before`: the page before that event, or the first one */
async function find(ui: Ui, before: number | null): Promise<void> {
  const mine = ++turnOf
  asking = true
  const found = await ui.ask<Found>('cc.history', { words, before }).catch(() => null)
  if (mine !== turnOf) return
  asking = false
  if (found === null) return
  if (before === null) readAt = Date.now()
  // The newest message of a conversation speaks for it, whichever page it came in
  const all = new Map(list.items.map((s) => [s.conversation, s]))
  for (const s of found.items) if ((all.get(s.conversation)?.at ?? '') <= s.at) all.set(s.conversation, s)
  // The first page, read again, says nothing of those that came after it
  const deeper = before === null && list.items.length > 0 && found.say === null
  list = { items: [...all.values()].sort((a, b) => (a.at < b.at ? 1 : -1)), before: deeper ? list.before : found.before, say: found.say }
  ui.redraw()
  historyScroll(ui)
}

function search(ui: Ui, value: string): void {
  stopSearch()
  words = value
  typed = setTimeout(() => {
    list = nothing()
    void find(ui, null)
  }, TYPED)
}

/** Older ones come while the end of the list, or the start of a conversation, is near */
export function historyScroll(ui: Ui): void {
  const at = placeIn('page')
  if (at === null || asking) return
  if (open === null) {
    if (at.end < NEAR && list.before !== null && list.say === null) void find(ui, list.before)
  } else if (deleting === null && at.top < NEAR && !open.ended && open.say === null && open.talk) void readTalk(ui, 1)
}

function drawList(ui: Ui): Kid[] {
  const months = new Map<string, Sent[]>()
  const year = new Date().getFullYear()
  for (const s of list.items) {
    const d = new Date(s.at)
    const month = d.toLocaleDateString('en-GB', { month: 'long', ...(d.getFullYear() !== year && { year: 'numeric' }) })
    months.set(month, [...(months.get(month) ?? []), s])
  }
  const days = ui.view.team?.retentionDays ?? null
  return [
    h('label', { key: 'search' }, 'Search', h('input', { placeholder: 'Person, title or text', value: words, input: (v) => search(ui, v) })),
    list.say !== null && note(list.say, true, 'say'),
    ...[...months].flatMap(([month, all]) => [sec(month), h('div', { class: 'card rows', key: 'rows ' + month }, ...all.map((s) => talkRow(ui, s)))]),
    days !== null && list.items.length > 0 && h('p', { class: 'm', key: 'kept' }, `Messages are kept for ${kept(days)}, then deleted. The owner of the team can change this.`),
  ]
}
export const kept = (days: number): string => (days === 365 ? '12 months' : `${days} days`)

const talkRow = (ui: Ui, s: Sent): Node_ =>
  row(s.conversation, h('button', { class: 'nm', key: 'open', click: () => enter(ui, s.conversation) }, s.title ?? who(s.person)), `${who(s.person)} \u00b7 ${day(s.at)}`, its(s.state, 'st'))
/** The word for one that nobody here answered is not approved yet */
const its = (s: Sent['state'], kind: 'st' | 'chip'): Kid => s !== 'received' && (kind === 'st' ? state(s, KINDS[s]) : h('span', { class: `chip ${KINDS[s]}`.trim() }, s))

// One conversation

function enter(ui: Ui, id: string): void {
  stopSearch()
  ;[open, deleting, handing] = [{ id, count: PAGE, ended: false, talk: null, say: null }, null, null]
  ui.redraw()
  void historyRead(ui)
}
function leave(ui: Ui): void {
  ;[open, deleting, handing] = [null, null, null]
  ui.keep((at) => !/^(delete|again) /.test(at))
  ui.redraw()
  void historyRead(ui)
}

async function readTalk(ui: Ui, older: 0 | 1): Promise<void> {
  const o = open as Open
  if (older === 1) asking = true
  const count = older === 1 ? Math.max(o.count, (o.talk?.items.length ?? 0) + PAGE) : o.count
  const talk = await ui.ask<Talk>('cc.conversation', { id: o.id, count, older }).catch(() => null)
  if (older === 1) asking = false
  if (open !== o) return
  if (talk === null) return
  // Its last message was deleted, or its time came
  if (talk.items.length === 0) {
    list.items = list.items.filter((s) => s.conversation !== o.id)
    return leave(ui)
  }
  const more = talk.items.length > (o.talk?.items.length ?? 0)
  above('page', () => {
    Object.assign(o, { talk, count, say: talk.say, ended: o.ended || (older === 1 && !talk.more) })
    if (deleting !== null && !talk.items.some((i) => i.id === deleting)) deleting = null
    if (handing !== null && !talk.items.some((i) => i.id === handing)) handing = null
    ui.redraw()
  })
  await hold(ui, 'history', { drafts: [], messages: talk.items.filter((i) => i.closed === null).map((i) => i.id), hand: handing === null ? [] : [handing] })
  if (older === 0 || more) historyScroll(ui)
}

function drawTalk(ui: Ui, { talk, say }: Open): Kid[] {
  const back = turn('Back to History', () => leave(ui), 'lk')
  if (talk === null) return [back]
  const asked = talk.items.find((i) => i.id === deleting)
  if (asked) return [back, confirm(ui, talk, asked)]
  return [
    back,
    h('div', { class: 't', key: 'title' }, talk.title !== null && h('b', {}, talk.title), its(talk.state, 'chip')),
    talk.person !== null && quiet(`With ${who(talk.person)}`),
    say !== null && note(say, true, 'say'),
    ...talk.items.map((i) => message(ui, i)),
  ]
}

function message(ui: Ui, i: Talk['items'][number]): Node_ {
  const at = 'again ' + i.id
  const waits = ui.view.inbox?.toHand.some((m) => m.id === i.id)
  return h('div', { class: i.mine ? 'card me' : 'card', key: i.id },
    h('div', { class: 't' }, h('b', {}, i.mine ? 'You' : who(i.from)), h('span', { class: 'm' }, `${day(i.at)}, ${hour(i.at)}`)),
    i.closed !== null ? note(i.closed) : textOf(i.id),
    i.read !== null && quiet(`Read by ${i.read}`),
    i.press !== null && turn('Delete for both', () => { deleting = i.id; ui.redraw() }, 'lk'),
    ui.said(at),
    ...(handing === i.id ? agents(ui, i.id, at)
      : [i.canHand && !waits && turn('Hand over again', () => { handing = i.id; ui.redraw(); void historyRead(ui) })]))
}

function confirm(ui: Ui, talk: Talk, i: Talk['items'][number]): Node_ {
  const at = 'delete ' + i.id
  const to = talk.person ? who(talk.person) : ''
  return h('div', { class: 'card', key: at },
    h('b', {}, 'Delete this message for both?'),
    quiet(`It disappears from your computers and from ${to}\u2019s. A computer that is off deletes it when it connects again. What was already handed over to a coordinator stays in that conversation.`),
    i.closed !== null ? note(i.closed) : textOf(i.id), ui.said(at),
    line(asks(ui, 'Delete for both', {
      at, name: 'cc.delete', input: { message: i.id, press: i.press }, target: i.press ?? '', kind: 'b go',
      // Another change is not done yet, or its text is not on the page
      off: i.press === null || ui.view.team?.busy === true || (i.closed === null && !texts.has(i.id)),
      then: (did: Did) => {
        if (did.ok) deleting = null
        forget(ui, i.id)(did)
        ui.redraw()
      },
    }), turn('Keep it', () => { deleting = null; ui.say(at, null) })))
}

export const history = (ui: Ui): Kid[] => [...notices(ui, changesOnly(ui.view.notices)), ...(open === null ? drawList(ui) : drawTalk(ui, open))]
