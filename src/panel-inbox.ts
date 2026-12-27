// The inbox (Spec 69 sections 4 and 5): what waits for the person, and what went out today.

import { h, type Kid, type Node_ } from './dom'
import { agentCard, asks, notices } from './panel-cards'
import { AGAIN, agents, hold, lines, long, textOf } from './panel-hand'
import { draftCard, edits, sending } from './panel-talk'
import { KINDS, note, oneAtATime, quiet, row, sec, state, time, turn, who, type Ui } from './ui'
import type { DraftView, HandView, Inbox, Sent } from './view'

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
  await hold(ui, 'Inbox', { drafts: [...drafts, ...stuck], messages: hand, hand })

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
  return [
    ...notices(ui, ui.view.notices),
    agentCard(ui),
    ...list('To send', i.drafts.length + more.drafts, i.drafts.map((d) => draft(ui, d)), more.drafts),
    ...sending(ui, i.leaving),
    more.leaving > 0 && h('p', { class: 'm', key: 'more leaving' }, `and ${more.leaving} more`),
    ...list('To hand over', i.toHand.length + more.toHand, i.toHand.map((m) => incoming(ui, m)), more.toHand),
    nothing && h('p', { class: 'm', key: 'empty' }, 'Nothing waits for you. Ask a coordinator to write to someone in your team, and the message shows up here for you to send.'),
    ...list('With your coordinators', 0, i.withAgents.map((w) => row(w.id, w.title, `${who(w.from)} \u00b7 ${w.where}`, state('waiting', 'attn'))), more.withAgents, true),
    // Each reason once: many may wait for the same one
    ...[...new Set(i.withAgents.flatMap((w) => (w.note === null ? [] : [w.note])))].map((n) => note(n, false, 'why ' + n)),
    ...list('Waiting for an answer', 0, i.waiting.map(sent), more.waiting, true),
    ...list('Today', 0, i.today.map(sent), more.today, true),
  ]
}

// To send

const draft = (ui: Ui, d: DraftView): Node_ => draftCard(ui, d, 'card', [
  h('div', { class: 't' }, h('b', {}, `To ${who(d.to)}`), h('span', { class: 'chip attn' }, d.reply ? 'reply' : 'new')),
  (d.title !== null || d.by !== null) && quiet(d.title, d.title !== null && d.by !== null && h('br'), d.by !== null && `Written by ${d.by}`),
])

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

