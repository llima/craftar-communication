// The inbox (Spec 69 sections 4 and 5): what waits for the person, and what went out today.

import { h, type Kid, type Node_ } from './dom'
import { agentCard, asks, notices } from './panel-cards'
import { AGAIN, agents, forget, hold, long, textOf, texts } from './panel-hand'
import { KINDS, line, note, oneAtATime, quiet, row, sec, state, time, turn, who, type Ui } from './ui'
import type { DraftView, HandView, Inbox, Sent } from './view'

/** A draft in *Edit*. `fresh` counts how often the worker put its own text in the field. */
const edits = new Map<string, { text: string; fresh: number }>()
let timers: ReturnType<typeof setTimeout>[] = []

/** After each reading of the view: what it does not hold is asked for, and what it no longer names is forgotten */
export const inboxRead = oneAtATime(async (ui: Ui): Promise<void> => {
  const { inbox, screen } = ui.view
  timers.forEach(clearTimeout)
  timers = []
  // Only for a moment: what is being typed waits
  if (screen === 'loading' || screen === 'locked') return
  const drafts = inbox?.drafts.map((d) => d.id) ?? []
  const stuck = inbox?.leaving.filter((l) => l.stuck !== null).map((l) => l.id) ?? []
  const hand = inbox?.toHand.filter((m) => m.closed === null).map((m) => m.id) ?? []
  for (const id of edits.keys()) if (!drafts.includes(id)) edits.delete(id)
  const here = new Set([...drafts.map((id) => 'draft ' + id), ...hand.map((id) => 'hand ' + id), ...(inbox?.leaving ?? []).map((l) => 'leaving ' + l.id)])
  ui.keep((at) => !/^(draft|hand|leaving) /.test(at) || here.has(at))
  await hold(ui, 'inbox', { drafts: [...drafts, ...stuck], messages: hand, hand })

  // Only while it is looked at
  const later = (ms: number) => timers.push(setTimeout(() => { if (document.visibilityState === 'visible') void ui.read() }, ms))
  if (hand.length > 0) later(AGAIN)
  const until = Math.min(...(inbox?.drafts ?? []).flatMap((d) => (d.until === null ? [] : [Date.parse(d.until)])))
  if (Number.isFinite(until)) later(Math.min(Math.max(0, until - Date.now()) + 50, 3_600_000))
})

const sent = (s: Sent): Node_ => row(s.conversation, s.title, `${who(s.person)} \u00b7 ${time(s.at)}`, state(s.state, KINDS[s.state]))

export function inbox(ui: Ui, i: Inbox): Kid[] {
  const nothing = i.drafts.length + i.leaving.length + i.toHand.length + i.waiting.length === 0
    // It can neither read nor send
    && !ui.view.notices.some((n) => n.kind === 'no_keys')
  const list = (title: string, n: number, all: Node_[], more: number, together = false): Kid[] => (all.length === 0 ? [] : [
    sec(title, n), ...(together ? [h('div', { class: 'card rows', key: 'rows ' + title }, ...all)] : all),
    more > 0 && h('p', { class: 'm', key: 'more ' + title }, `and ${more} more`),
  ])
  const { more } = i
  const going = i.leaving.filter((l) => l.stuck === null)
  return [
    ...notices(ui, ui.view.notices),
    agentCard(ui),
    ...list('To send', i.drafts.length + more.drafts, i.drafts.map((d) => draft(ui, d)), more.drafts),
    ...list('Leaves when connected', 0, [
      ...(going.length === 0 ? [] : [h('div', { class: 'card rows', key: 'going' }, ...going.map((l) => leaving(ui, l)))]),
      ...i.leaving.filter((l) => l.stuck !== null).map((l) => stopping(ui, l)),
    ], more.leaving),
    ...list('To hand over', i.toHand.length + more.toHand, i.toHand.map((m) => incoming(ui, m)), more.toHand),
    nothing && h('p', { class: 'm', key: 'empty' }, 'Nothing waits for you. Ask a coordinator to write to someone in your team, and the message shows up here for you to send.'),
    ...list('With your coordinators', 0, i.withAgents.map((w) => row(w.id, w.title, `${who(w.from)} \u00b7 ${w.where}`, state('waiting', 'attn'))), more.withAgents, true),
    // Each reason once: many may wait for the same one
    ...[...new Set(i.withAgents.flatMap((w) => (w.note === null ? [] : [w.note])))].map((n) => note(n, false, 'why ' + n)),
    ...list('Waiting for an answer', 0, i.waiting.map(sent), more.waiting, true),
    ...list('Today', 0, i.today.map(sent), more.today, true),
  ]
}

const lines = (n: number) => `${n} ${n === 1 ? 'line' : 'lines'}`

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
      else if (edit && did.marked !== null) {
        // What was typed since it left is not lost, and shows no codes: the next Send looks at it again
        if (edit.text === sent) edits.set(d.id, { text: did.marked, fresh: edit.fresh + 1 })
        else ui.say(at, null)
      }
      forget(ui, d.id)(did)
      ui.redraw()
    },
  })
  if (edit) {
    const field = 'field ' + d.id
    return h('div', { class: 'card', key: at }, ...head, why,
      h('label', {}, 'Message', h('textarea', { key: 'field', value: edit.text, fresh: String(edit.fresh), read: field, input: (v) => { edit.text = v } })),
      t !== undefined && t.runs > 0 && h('p', { class: 'm', key: 'runs' }, `Long runs of spaces or empty lines: ${t.runs}. They are shown whole here.`),
      ui.said(at),
      h('div', { class: 'fr', key: 'edit' }, send(() => edit.text, field, `edit ${t?.press} ${edit.fresh}`), turn('Cancel', () => { edits.delete(d.id); ui.say(at, null) })))
  }
  return h('div', { class: 'card', key: at }, ...head, textOf(d.id),
    long.has(d.id) && h('p', { class: 'm', key: 'long' }, `${lines(d.counts.lines)}. Scroll to the end to send.`),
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

/** The service fails with it: the person may have its text back */
function stopping(ui: Ui, l: Inbox['leaving'][number]): Node_ {
  const at = 'leaving ' + l.id
  return h('div', { class: 'card', key: at },
    h('div', { class: 't' }, h('b', {}, `To ${who(l.to)}`)), l.title !== null && quiet(l.title), textOf(l.id),
    l.stuck !== null && note(l.stuck, true, 'stuck'), ui.said(at),
    line(asks(ui, 'Stop trying', { at, name: 'cc.stop', input: { id: l.id }, target: l.id })))
}

// To hand over

function incoming(ui: Ui, m: HandView): Node_ {
  const at = 'hand ' + m.id
  const head = h('div', { class: 't' }, h('b', {}, who(m.from)), h('span', { class: 'm' }, time(m.at)))
  if (m.closed !== null) return h('div', { class: 'card', key: at }, head, note(m.closed))
  return h('div', { class: 'card', key: at }, head,
    m.title !== null && quiet(m.title),
    textOf(m.id), m.orphan !== null && note(m.orphan, false, 'orphan'), m.alike !== null && note(m.alike, false, 'alike'), m.failed !== null && note(m.failed, true, 'failed'), ui.said(at, m.failed),
    long.has(m.id) && m.counts !== null && h('p', { class: 'm', key: 'long' }, `${lines(m.counts.lines)}. Scroll to the end to hand over.`),
    ...agents(ui, m.id, at),
    asks(ui, 'Set aside, without handing over', { at, name: 'cc.aside', input: { id: m.id }, target: m.id, kind: 'lk' }))
}

