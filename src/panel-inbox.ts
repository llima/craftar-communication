// The inbox (Spec 69 sections 4 and 5): what waits for the person, and what went out today.

import { h, scrolls, type Kid, type Node_ } from './dom'
import { WINDOWS, agentCard, asks, notices, repairCard } from './panel-cards'
import type { Did, RowView, Rows, Text } from './requests'
import { line, note, quiet, sec, turn, type Ui } from './ui'
import type { DraftView, HandView, Inbox, SentState, Sent, Who } from './view'

const CHANGED = 'This changed while you were looking. Read it again.'
/** An agent starts to work, or stops, and nobody tells the panel */
const AGAIN = 10_000

// What the page holds of its own. A text comes once for each id, and the lists of agents again at each reading.
const texts = new Map<string, Text>()
const rows = new Map<string, Rows>()
/** A draft in *Edit*. `fresh` counts how often the worker put its own text in the field. */
const edits = new Map<string, { text: string; fresh: number }>()
const choosing = new Set<string>()
const long = new Set<string>()
let settingUp: string | null = null
let reading = false
let again = false
let timers: ReturnType<typeof setTimeout>[] = []

/** After each reading of the view: what it does not hold is asked for, and what it no longer names is forgotten */
export async function inboxRead(ui: Ui): Promise<void> {
  if (reading) {
    again = true
    return
  }
  reading = true
  try {
    do {
      again = false
      await load(ui)
    } while (again)
  } finally {
    reading = false
  }
}

async function load(ui: Ui): Promise<void> {
  const { inbox, screen } = ui.view
  timers.forEach(clearTimeout)
  timers = []
  // Only for a moment: what is being typed waits
  if (screen === 'loading' || screen === 'locked') return
  const drafts = inbox?.drafts.map((d) => d.id) ?? []
  const hand = inbox?.toHand.filter((m) => m.closed === null).map((m) => m.id) ?? []
  const wanted = new Set([...drafts, ...hand])
  for (const held of [texts, rows, edits]) for (const id of held.keys()) if (!wanted.has(id)) held.delete(id)
  for (const held of [choosing, long]) for (const id of held) if (!wanted.has(id)) held.delete(id)
  const here = new Set([...drafts.map((id) => 'draft ' + id), ...hand.map((id) => 'hand ' + id), ...(inbox?.leaving ?? []).map((l) => 'leaving ' + l.id)])
  ui.keep((at) => !/^(draft|hand|leaving) /.test(at) || here.has(at))
  if (settingUp !== null && (!wanted.has(settingUp) || ui.view.setup.hand)) settingUp = null

  const got = async <T>(name: string, input: Record<string, string>, put: (t: T) => void) => {
    const t = await ui.ask<T | null>(name, input).catch(() => null)
    if (t !== null) put(t)
  }
  const missing = [...drafts.map((id) => ['draft', id]), ...hand.map((id) => ['message', id])].filter(([, id]) => !texts.has(id))
  if (missing.length > 0) {
    await Promise.all(missing.map(([kind, id]) => got<Text>('cc.text', { kind, id }, (t) => texts.set(id, t))))
    ui.redraw()
  }
  if (hand.length > 0) await Promise.all(hand.map((id) => got<Rows>('cc.rows', { message: id }, (r) => rows.set(id, r))))
  ui.redraw()

  // Only while it is looked at
  const later = (ms: number) => timers.push(setTimeout(() => { if (document.visibilityState === 'visible') void ui.read() }, ms))
  if (hand.length > 0) later(AGAIN)
  const until = Math.min(...(inbox?.drafts ?? []).flatMap((d) => (d.until === null ? [] : [Date.parse(d.until)])))
  if (Number.isFinite(until)) later(Math.min(Math.max(0, until - Date.now()) + 50, 3_600_000))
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

export function inbox(ui: Ui, i: Inbox): Kid[] {
  const nothing = i.drafts.length + i.leaving.length + i.toHand.length + i.waiting.length === 0
  const list = (title: string, n: number, all: Node_[], more: number, together = false): Kid[] => (all.length === 0 ? [] : [
    sec(title, n), ...(together ? [h('div', { class: 'card rows', key: 'rows ' + title }, ...all)] : all),
    more > 0 && h('p', { class: 'm', key: 'more ' + title }, `and ${more} more`),
  ])
  const { more } = i
  return [
    ...notices(ui, ui.view.notices),
    agentCard(ui),
    ...list('To send', i.drafts.length + more.drafts, i.drafts.map((d) => draft(ui, d)), more.drafts),
    ...list('Leaves when connected', 0, i.leaving.map((l) => leaving(ui, l)), more.leaving, true),
    ...list('To hand over', i.toHand.length + more.toHand, i.toHand.map((m) => incoming(ui, m)), more.toHand),
    nothing && h('p', { class: 'm', key: 'empty' }, 'Nothing waits for you. Ask a coordinator to write to someone in your team, and the message shows up here for you to send.'),
    ...list('With your coordinators', 0, i.withAgents.map((w) => row(w.id, w.title, `${who(w.from)} \u00b7 ${w.where}`, state('waiting', 'attn'))), more.withAgents, true),
    // Each reason once: many may wait for the same one
    ...[...new Set(i.withAgents.flatMap((w) => (w.note === null ? [] : [w.note])))].map((n) => note(n, false, 'why ' + n)),
    ...list('Waiting for an answer', 0, i.waiting.map(sent), more.waiting, true),
    ...list('Today', 0, i.today.map(sent), more.today, true),
  ]
}

// Pieces

export const who = (w: Who): string => (w.short === null ? w.name : `${w.name} \u00b7 ${w.short}`)
const two = (n: number) => String(n).padStart(2, '0')
/** The hour, and the day before it when it is not today */
export function time(at: string): string {
  const d = new Date(at)
  const hour = `${two(d.getHours())}:${two(d.getMinutes())}`
  return d.toDateString() === new Date().toDateString() ? hour : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${hour}`
}
const state = (words: string, kind = ''): Node_ => h('span', { class: `st ${kind}`.trim() }, words)
const row = (key: string, title: string | null, small: string, end: Kid): Node_ =>
  h('div', { class: 'row', key }, h('div', {}, title, h('small', {}, small)), end)
const KINDS: Record<SentState, string> = { sent: '', delivered: 'run', answered: 'ok', 'answer delivered': 'run', received: '' }
const sent = (s: Sent): Node_ => row(s.conversation, s.title, `${who(s.person)} \u00b7 ${time(s.at)}`, state(s.state, KINDS[s.state]))
const textOf = (id: string): Kid => {
  const t = texts.get(id)
  return t !== undefined && h('p', { class: 'msg', key: 'text', read: 'text ' + id }, t.body)
}

/** What was on the page is no longer true: its text is read again too */
const forget = (ui: Ui, id: string) => (did: Did) => {
  if (did.ok || did.say !== CHANGED) return
  texts.delete(id)
  void inboxRead(ui)
}

// To send

function draft(ui: Ui, d: DraftView): Node_ {
  const at = 'draft ' + d.id
  const t = texts.get(d.id)
  const edit = edits.get(d.id)
  const head = [
    h('div', { class: 't' }, h('b', {}, `To ${who(d.to)}`), h('span', { class: 'chip attn' }, d.reply ? 'reply' : 'new')),
    (d.title !== null || d.by !== null) && quiet(d.title, d.title !== null && d.by !== null && h('br'), d.by !== null && `Written by ${d.by}`),
  ]
  let sent: string | null = null
  const why = d.why !== null && note(d.why, true, 'why')
  const send = (text: () => string | null, seen: string, target: string) => asks(ui, 'Send', {
    at, name: 'cc.send', input: () => ({ draft: d.id, press: t?.press ?? '', text: sent = text() }), target, seen, kind: 'b go', off: !d.canSend || !t?.press,
    then: (did) => {
      if (did.ok) edits.delete(d.id)
      // What was typed since it left is not lost
      else if (edit && did.marked !== null && edit.text === sent) edits.set(d.id, { text: did.marked, fresh: edit.fresh + 1 })
      forget(ui, d.id)(did)
      ui.redraw()
    },
  })
  if (edit) {
    const field = 'field ' + d.id
    return h('div', { class: 'card', key: at }, ...head, why,
      h('label', {}, 'Message', h('textarea', { key: 'field', value: edit.text, fresh: String(edit.fresh), read: field, input: (v) => { edit.text = v } })),
      ui.said(at),
      h('div', { class: 'fr', key: 'edit' }, send(() => edit.text, field, `edit ${t?.press} ${edit.fresh}`), turn('Cancel', () => { edits.delete(d.id); ui.say(at, null) })))
  }
  return h('div', { class: 'card', key: at }, ...head, textOf(d.id),
    long.has(d.id) && h('p', { class: 'm', key: 'long' }, `${d.counts.lines} ${d.counts.lines === 1 ? 'line' : 'lines'}. Scroll to the end to send.`),
    why, ui.said(at),
    line(send(() => null, 'text ' + d.id, `send ${t?.press}`),
      t !== undefined && turn('Edit', () => { edits.set(d.id, { text: t.edit, fresh: 0 }); ui.say(at, null) }),
      asks(ui, 'Discard', { at, name: 'cc.discard', input: { id: d.id }, target: d.id })))
}

function leaving(ui: Ui, l: Inbox['leaving'][number]): Node_ {
  const at = 'leaving ' + l.id
  return h('div', { class: 'row', key: at },
    h('div', {}, l.title, h('small', {}, `${who(l.to)} \u00b7 you pressed Send at ${time(l.pressedAt)}`), ui.said(at)),
    l.canCancel && asks(ui, 'Cancel', { at, name: 'cc.cancel', input: { id: l.id }, target: l.id, label: `Cancel the message to ${who(l.to)}` }))
}

// To hand over

function incoming(ui: Ui, m: HandView): Node_ {
  const at = 'hand ' + m.id
  const head = h('div', { class: 't' }, h('b', {}, who(m.from)), h('span', { class: 'm' }, time(m.at)))
  if (m.closed !== null) return h('div', { class: 'card', key: at }, head, note(m.closed))
  return h('div', { class: 'card', key: at }, head,
    m.title !== null && quiet(m.title),
    textOf(m.id), m.orphan !== null && note(m.orphan, false, 'orphan'), m.alike !== null && note(m.alike, false, 'alike'), m.failed !== null && note(m.failed, true, 'failed'), ui.said(at, m.failed),
    ...agents(ui, m, at),
    asks(ui, 'Set aside, without handing over', { at, name: 'cc.aside', input: { id: m.id }, target: m.id, kind: 'lk' }))
}

function agents(ui: Ui, m: HandView, at: string): Kid[] {
  const { setup, notices: said } = ui.view
  const other = said.some((n) => n.kind === 'other_orca')
  const r = rows.get(m.id)
  const windows = setup.state === 'unsupported'
  const off = !setup.hand && !other && !windows
  const out: Kid[] = []
  if (windows) out.push(note(WINDOWS, false, 'off'))
  if (off && settingUp === m.id) out.push(...repairCard(ui, 'Not now', () => { settingUp = null; ui.redraw() }))
  else if (off) out.push(note('Your agents cannot read messages yet.', false, 'off'), setup.card !== 'setup' && setup.card !== 'update' && turn('Set up', () => { settingUp = m.id; ui.redraw() }, 'b go'))
  if (!r) return out

  const chosen = r.rows.find((x) => x.terminal === r.chosen)
  if (chosen && !choosing.has(m.id)) {
    return [...out, hand(ui, m, chosen, at, `Hand over to ${chosen.name}`, 'b go w'),
      quiet(`It asked the question, in ${chosen.where} \u00b7 `, state(...STATES[chosen.state])),
      turn('Choose another coordinator', () => { choosing.add(m.id); ui.redraw() }, 'lk')]
  }
  if (r.gone !== null) out.push(note(`The coordinator that asked, in ${r.gone}, is closed. Choose another one, or open a new one and it shows up here.`, true, 'gone'))
  out.push(r.rows.length > 0 && h('div', { key: 'agents' }, ...r.rows.map((x) => agent(ui, m, x, at, off || other || windows))))
  out.push(r.cut && h('p', { class: 'm', key: 'cut' }, 'Some agents are not in this list.'))
  return out
}

const STATES: Record<RowView['state'], [string, string?]> = { idle: ['idle', 'ok'], working: ['working', 'run'], waits: ['waits for you', 'attn'], none: ['no status'] }

/** `known`: why each one is off was said once, above them */
function agent(ui: Ui, m: HandView, r: RowView, at: string, known: boolean): Node_ {
  const more = [
    r.since !== null && `since ${time(r.since)}`,
    r.off !== null ? !known && r.off : r.state === 'working' && r.since === null && 'It reads after this turn.',
  ].filter((x) => x !== false)
  return h('div', { class: 'row', key: r.terminal },
    h('div', {}, r.name, h('small', {}, `${r.where} \u00b7 `, state(...STATES[r.state]), ...more.flatMap((x) => [h('br'), x]))),
    hand(ui, m, r, at, 'Hand over', 'b', `Hand over to ${r.name} in ${r.where}`))
}

const hand = (ui: Ui, m: HandView, r: RowView, at: string, words: string, kind: string, label?: string): Node_ =>
  asks(ui, words, {
    at, name: 'cc.hand', input: { message: m.id, terminal: r.terminal, press: r.press }, target: r.press, kind, label, off: r.off !== null, seen: 'text ' + m.id, then: forget(ui, m.id),
  })
