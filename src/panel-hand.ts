// The texts on the page, and the agents that a message may be handed over to: what the inbox and the history share.

import { h, scrolls, type Kid, type Node_ } from './dom'
import { WINDOWS, asks, repairCard } from './panel-cards'
import type { Did, RowView, Rows, Text } from './requests'
import { note, quiet, state, time, turn, type Ui } from './ui'

const CHANGED = 'This changed while you were looking. Read it again.'
/** An agent starts to work, or stops, and nobody tells the panel */
export const AGAIN = 10_000

// A text comes once for each id, and the lists of agents again at each reading
export const texts = new Map<string, Text>()
const rows = new Map<string, Rows>()
const choosing = new Set<string>()
export const long = new Set<string>()
export const lines = (n: number): string => `${n} ${n === 1 ? 'line' : 'lines'}`
let settingUp: string | null = null
/** One stay in a team: an answer to the one before is dropped */
let stay = {}

/** `hand`: the messages whose agents are listed */
type Wants = { drafts: string[]; messages: string[]; hand: string[] }
const NONE: Wants = { drafts: [], messages: [], hand: [] }
const wants: Record<'inbox' | 'history', Wants> = { inbox: NONE, history: NONE }

/** What a tab no longer names is forgotten, unless the other one does, and what is not here is asked for */
export async function hold(ui: Ui, place: keyof typeof wants, w: Wants = NONE): Promise<void> {
  wants[place] = w
  const both = Object.values(wants)
  const [shown, hand] = [new Set(both.flatMap((x) => [...x.drafts, ...x.messages])), new Set(both.flatMap((x) => x.hand))]
  for (const held of [texts, long]) for (const id of held.keys()) if (!shown.has(id)) held.delete(id)
  for (const held of [rows, choosing]) for (const id of held.keys()) if (!hand.has(id)) held.delete(id)
  if (settingUp !== null && (!hand.has(settingUp) || ui.view.setup.hand)) settingUp = null

  const mine = stay
  const got = async <T>(name: string, input: Record<string, string>, put: (t: T) => void) => {
    const t = await ui.ask<T | null>(name, input).catch(() => null)
    if (t !== null && stay === mine) put(t)
  }
  const missing = [...w.drafts.map((id) => ['draft', id]), ...w.messages.map((id) => ['message', id])].filter(([, id]) => !texts.has(id))
  if (missing.length > 0) {
    await Promise.all(missing.map(([kind, id]) => got<Text>('cc.text', { kind, id }, (t) => texts.set(id, t))))
    ui.redraw()
  }
  if (w.hand.length > 0) await Promise.all(w.hand.map((id) => got<Rows>('cc.rows', { message: id }, (r) => rows.set(id, r))))
  ui.redraw()
}

/** Looks at the texts on the page. Whether another drawing is due. */
export function measure(): boolean {
  let other = false
  for (const id of texts.keys()) {
    const now = scrolls('text ' + id)
    if (now === null || now === long.has(id)) continue
    other = true
    if (now) long.add(id)
    else long.delete(id)
  }
  return other
}

export const textOf = (id: string): Kid => {
  const t = texts.get(id)
  return t !== undefined && h('p', { class: 'msg', key: 'text', read: 'text ' + id }, t.body)
}
/** What was on the page is no longer true: its text is read again too */
export const forget = (ui: Ui, id: string) => (did: Did): void => {
  if (did.ok || did.say !== CHANGED) return
  texts.delete(id)
  void ui.read()
}

/** Out of the team: nothing of it stays */
export function handLeft(): void {
  Object.assign(wants, { inbox: NONE, history: NONE })
  for (const held of [texts, rows, choosing, long]) held.clear()
  settingUp = null
  stay = {}
}

/** The agents that message `id` may go to. `at`: where a press says what failed. `done`: it was handed over. */
export function agents(ui: Ui, id: string, at: string, done = () => {}): Kid[] {
  const { setup, notices: said } = ui.view
  const other = said.some((n) => n.kind === 'other_orca')
  const r = rows.get(id)
  const windows = setup.state === 'unsupported'
  const off = !setup.hand && !other && !windows
  const out: Kid[] = []
  if (windows) out.push(note(WINDOWS, false, 'off'))
  // The card that is on the top of the inbox is not drawn twice
  const onTop = at === 'hand ' + id && setup.card !== null && setup.card !== 'rule'
  if (off && settingUp === id && !onTop) out.push(...repairCard(ui, () => { settingUp = null; ui.redraw() }))
  else if (off) out.push(note('Your agents cannot read messages yet.', false, 'off'), !onTop && turn('Set up', () => { settingUp = id; ui.redraw() }, 'b go'))
  if (!r) return out

  const chosen = r.rows.find((x) => x.terminal === r.chosen)
  if (chosen && !choosing.has(id)) {
    return [...out, hand(ui, id, chosen, at, done, `Hand over to ${chosen.name}`, 'b go w'),
      quiet(`It asked the question, in ${chosen.where} \u00b7 `, state(...STATES[chosen.state])),
      turn('Choose another coordinator', () => { choosing.add(id); ui.redraw() }, 'lk')]
  }
  if (r.gone !== null) out.push(note(`The coordinator that asked, in ${r.gone}, is closed. Choose another one, or open a new one and it shows up here.`, true, 'gone'))
  // Said alone, and only when nobody could be missing
  if (r.rows.length === 0 && r.gone === null && !r.cut && !off && !windows && !other) out.push(note('No agent is open on this computer. Open one and it shows up here.', false, 'none'))
  out.push(r.rows.length > 0 && h('div', { key: 'agents' }, ...r.rows.map((x) => agent(ui, id, x, at, done, off || other || windows))))
  out.push(r.cut && h('p', { class: 'm', key: 'cut' }, 'Some agents are not in this list.'))
  return out
}

const STATES: Record<RowView['state'], [string, string?]> = { idle: ['idle', 'ok'], working: ['working', 'run'], waits: ['waits for you', 'attn'], none: ['no status'] }

/** `known`: why each one is off was said once, above them */
function agent(ui: Ui, id: string, r: RowView, at: string, done: () => void, known: boolean): Node_ {
  const more = [
    r.since !== null && `since ${time(r.since)}`,
    r.off !== null ? !known && r.off : r.state === 'working' && r.since === null && 'It reads after this turn.',
  ].filter((x) => x !== false)
  return h('div', { class: 'row', key: r.terminal },
    h('div', {}, r.name, h('small', {}, `${r.where} \u00b7 `, state(...STATES[r.state]), ...more.flatMap((x) => [h('br'), x]))),
    hand(ui, id, r, at, done, 'Hand over', 'b', `Hand over to ${r.name} in ${r.where}`))
}

const hand = (ui: Ui, id: string, r: RowView, at: string, done: () => void, words: string, kind: string, label?: string): Node_ =>
  asks(ui, words, {
    at, name: 'cc.hand', input: { message: id, terminal: r.terminal, press: r.press }, target: r.press, kind, label, off: r.off !== null, seen: 'text ' + id, then: (did) => { if (did.ok) done(); forget(ui, id)(did) },
  })
