// The history (Spec 69 section 4.1): the conversations by month, and a search.

import { h, placeIn, type Kid, type Node_ } from './dom'
import { changesOnly, notices } from './panel-cards'
import { AGAIN, hold } from './panel-hand'
import { NEAR, PAGES, PAUSE, openTalk, talk, talkHidden, talkLeft, talkPlace, talkRead, talkScroll } from './panel-talk'
import { KINDS, day, note, row, sec, state, who, type Ui } from './ui'
import type { Sent, FoundView } from './view'

/** After the last key */
const TYPED = 300
/** Asked about at once: a request has a size limit */
const ROWS = 1_000

/** `here`: the service did not answer, and only this computer was searched */
type Found = { items: FoundView[]; before: number | null; say: string | null; here: boolean }
/** What was found for `words`. Other words are another list, and an answer to the one before finds it gone. */
type List = Found & { words: string; pages: number; readAt: number; asking: boolean }
const listOf = (words: string): List => ({ words, items: [], before: null, say: null, here: false, pages: 0, readAt: -Infinity, asking: false })
let list = listOf('')
const timers: Partial<Record<'typed' | 'later' | 'older', ReturnType<typeof setTimeout>>> = {}
function later(name: keyof typeof timers, ms: number, work: () => void): void {
  clearTimeout(timers[name])
  timers[name] = setTimeout(() => {
    delete timers[name]
    if (document.visibilityState === 'visible') work()
  }, ms)
}

/** What is on the page: another one starts at its top */
export const historyPlace = (ui: Ui): string => talkPlace(ui) ?? 'list'

/** Out of the team */
export function historyLeft(): void {
  historyHidden()
  talkLeft()
  list = listOf('')
}
/** Another tab, or a conversation: what comes next reads the first page again */
export function historyHidden(): void {
  talkHidden()
  for (const t of Object.values(timers)) clearTimeout(t)
  for (const name of Object.keys(timers)) delete timers[name as keyof typeof timers]
  list.readAt = -Infinity
}

export async function historyRead(ui: Ui): Promise<void> {
  if (talkPlace(ui) !== null) return talkRead(ui)
  await hold(ui, 'History')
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
  if (talkPlace(ui) !== null || ui.tab !== 'History') return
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

/** A change of the view reads the first page again, and the service answers each one. Older ones come while the end of the list is near. */
export function historyScroll(ui: Ui, byHand = false): void {
  if (ui.tab !== 'History') return
  if (talkPlace(ui) !== null) return talkScroll(ui, byHand)
  const [at, l] = [placeIn('page'), list]
  if (at === null || at.end >= NEAR || l.before === null || l.say !== null || l.asking) return
  if (byHand || l.pages < PAGES) {
    clearTimeout(timers.older)
    delete timers.older
    void find(ui, false)
  } else if (timers.older === undefined) later('older', PAUSE, () => { if (talkPlace(ui) === null && list === l) historyScroll(ui, true) })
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
  row(s.conversation, h('button', { class: 'nm', key: 'open', click: () => enter(ui, s.conversation) }, s.title ?? who(s.person)), `${who(s.person)} \u00b7 ${day(s.at)}`, state(s.state, KINDS[s.state]))

/** Its row goes with it. The list is read again. */
function enter(ui: Ui, id: string): void {
  historyHidden()
  openTalk(ui, id, (gone) => {
    if (gone) list.items = list.items.filter((s) => s.conversation !== id)
    historyHidden()
    void historyRead(ui)
  })
}

/** With no notice over it: a page that draws its own puts each once */
export const book = (ui: Ui): Kid[] => (talkPlace(ui) === null ? drawList(ui) : talk(ui))
export const history = (ui: Ui): Kid[] => [...notices(ui, changesOnly(ui.view.notices)), ...book(ui)]
