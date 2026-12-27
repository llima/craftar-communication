// One conversation, where the person reads it and acts on it (Spec 69 section 4.8).

import { above, h, placeIn, type Kid, type Node_ } from './dom'
import { asks } from './panel-cards'
import { AGAIN, agents, choosesAgent, forget, forgetAgents, hold, inPlace, lines, long, ofDraft, ofLeaving, textOf, texts } from './panel-hand'
import type { Choice, Choices, Did, Talk } from './requests'
import { line, note, quiet, sec, time, turn, who, type Tab, type Ui } from './ui'
import type { DraftView, LeavingView } from './view'

export const PAGE = 50
/** Nearer than this to where more comes in, it is asked for */
export const NEAR = 200
/** So many pages come by themselves. Each one after them waits, unless the person scrolls. */
export const PAGES = 5
export const PAUSE = 1_000
/** After older messages did not come, until they are asked for again by themselves */
export const LATER = 60_000

type Item = Talk['items'][number]
/** `ended`: the service has no older message of it. `say`: why older ones did not come, and `failed`: when, and on which connection. `listed`: the page shows what changes with nobody saying so. `again`: it changed while it was read. `left`: back to the list, where it may be `gone`. */
type Open = {
  id: string; tab: Tab; left: (gone: boolean) => void; pages: number; ended: boolean; talk: Talk | null; say: string | null; failed: { at: number; online: boolean } | null; listed: boolean; asking: boolean; again: boolean
  deleting: string | null; handing: string | null; changing: boolean; choices: Choices | null
}
/** Each tab keeps its own */
const opens = new Map<Tab, Open>()
/** A draft in *Edit*. `fresh` counts how often the worker put its own text in the field. */
const edits = new Map<string, { text: string; fresh: number }>()
let timers: ReturnType<typeof setTimeout>[] = []
let pause: ReturnType<typeof setTimeout> | undefined

/** `id`: of the conversation, or of the draft that begins one */
export function openTalk(ui: Ui, id: string, left: Open['left'] = () => {}): void {
  talkHidden()
  opens.set(ui.tab, { id, tab: ui.tab, left, pages: 1, ended: false, talk: null, say: null, failed: null, listed: false, asking: false, again: false, deleting: null, handing: null, changing: false, choices: null })
  ui.redraw()
  void talkRead(ui)
}
/** What is on the page: another one starts at its top. `null`: none is open in the tab on the screen. */
export function talkPlace(ui: Ui): string | null {
  const o = opens.get(ui.tab)
  return o === undefined ? null : `${o.id} ${o.deleting ?? ''}`
}
/** Another tab: nothing more is asked for by itself */
export function talkHidden(): void {
  timers.forEach(clearTimeout)
  timers = []
  clearTimeout(pause)
  pause = undefined
}
/** Out of the team: nothing of it stays */
export function talkLeft(): void {
  talkHidden()
  opens.clear()
  edits.clear()
}

function leave(ui: Ui, o: Open, gone: boolean): void {
  talkHidden()
  opens.delete(o.tab)
  const its = new Set([o.id, ...(o.talk === null ? [] : [...o.talk.items, ...o.talk.drafts, ...o.talk.leaving].map((x) => x.id))])
  ui.keep((at) => !its.has(at.slice(at.indexOf(' ') + 1)))
  ui.redraw()
  o.left(gone)
}

// Read

export async function talkRead(ui: Ui): Promise<void> {
  const o = opens.get(ui.tab)
  if (o) await readTalk(ui, o, 0)
}

/** Its page is a draft's, which the service does not know */
const begins = (o: Open, t: Talk): boolean => t.drafts.some((d) => d.id === o.id)
const empty = (t: Talk): boolean => t.items.length + t.drafts.length + t.leaving.length === 0
/** With no project the choice is on the page by itself. A draft that begins a conversation has its agent's. */
const chooses = (ui: Ui, o: Open, t: Talk): boolean => ui.view.screen === 'team' && t.items.length > 0 && (t.project === null || o.changing)
/** Older messages did not come: not asked for at each reading, or what is on the page would move. Another connection asks at once, and the person's own scroll sooner. */
const holdsBack = (ui: Ui, o: Open, byHand = false): boolean => o.failed !== null && o.failed.online === ui.view.online && Date.now() - o.failed.at < (byHand ? AGAIN : LATER)
const waiting = (ui: Ui, t: Talk): Item[] => (ui.view.screen === 'team' ? t.items.filter((i) => i.hand !== null && i.closed === null) : [])

/** `older` 1 brings one page more. One reading at a time, for each conversation. */
async function readTalk(ui: Ui, o: Open, older: 0 | 1): Promise<void> {
  if (o.asking) {
    o.again = true
    return
  }
  o.asking = true
  const here = () => opens.get(o.tab) === o
  const had = o.talk?.items.length ?? 0
  const pages = o.pages + older
  const ask = (more: 0 | 1) => ui.ask<Talk>('cc.conversation', { id: o.id, count: pages * PAGE, older: more }).catch(() => null)
  let talk = await ask(older)
  // What this computer does not hold, the service may
  let asked = older === 1
  if (here() && !asked && ui.view.screen === 'team' && talk !== null && talk.items.length === 0 && !begins(o, talk) && !holdsBack(ui, o)) {
    const more = await ask(1)
    if (more !== null) [talk, asked] = [more, true]
  }
  if (!here()) return
  if (asked && talk !== null) {
    o.say = talk.say
    o.failed = talk.say === null ? null : { at: Date.now(), online: ui.view.online }
  }
  // Its last message was deleted, or its time came. Or its draft was sent, or discarded.
  if (talk !== null && empty(talk) && o.say === null) return leave(ui, o, true)
  if (talk !== null && empty(talk)) {
    // It could not be read: what is on the page stays
    ui.redraw()
  } else if (talk !== null) {
    const { items, more } = talk
    const inTeam = ui.view.screen === 'team'
    if (!items.some((i) => i.id === o.handing && i.closed === null)) o.handing = null
    const choice = chooses(ui, o, talk)
    const hand = talk.project === null ? [] : [...waiting(ui, talk).map((i) => i.id), ...(o.handing === null ? [] : [o.handing])]
    // The texts first: what is on the page moves once
    const [choices] = await Promise.all([
      choice ? ui.ask<Choices>('cc.projects', { conversation: o.id }).catch(() => null) : null,
      hold(ui, o.tab, {
        drafts: inTeam ? talk.drafts.map((d) => d.id) : [], leaving: inTeam ? talk.leaving.filter((l) => l.stuck !== null).map((l) => l.id) : [],
        messages: items.filter((i) => i.closed === null).map((i) => i.id), hand: [...new Set(hand)],
      }),
    ])
    if (!here()) return
    forgetGone(ui, o.talk, talk)
    const show = () => {
      Object.assign(o, { talk, pages, ended: o.ended || (asked && !more), choices: choices === null ? (choice ? o.choices : null) : { ...choices, projects: inPlace(o.choices?.projects, choices.projects, (x) => x.id) } })
      if (!items.some((i) => i.id === o.deleting)) o.deleting = null
      // Its question is off the page, and so is what it said
      if (!choice) ui.keep((at) => at !== 'project ' + o.id)
      ui.redraw()
    }
    if (older === 1) above('page', items.map((i) => 'item ' + i.id), show)
    else show()
    o.listed = choice || hand.length > 0
  }
  // One reading that failed is not the last one
  if (ui.tab === o.tab) again(ui, o)
  o.asking = false
  if (o.again) {
    o.again = false
    return readTalk(ui, o, 0)
  }
  if (talk !== null && (older === 0 || talk.items.length > had)) talkScroll(ui)
}

/** What a press said, and what was typed, leave with what they were on */
function forgetGone(ui: Ui, was: Talk | null, now: Talk): void {
  const on = (t: Talk) => [...t.drafts, ...t.leaving, ...t.items.filter((i) => i.hand !== null)].map((x) => x.id)
  const gone = new Set(was === null ? [] : on(was))
  for (const id of on(now)) gone.delete(id)
  for (const id of gone) edits.delete(id)
  if (gone.size > 0) ui.keep((at) => !gone.has(at.slice(at.indexOf(' ') + 1)))
}

/** Nobody tells the panel that an agent opened, or that a limit is over */
function again(ui: Ui, { talk: t, listed, failed }: Open): void {
  timers.forEach(clearTimeout)
  timers = []
  const later = (ms: number) => timers.push(setTimeout(() => { if (document.visibilityState === 'visible') void ui.read() }, ms))
  if (listed || t === null) later(AGAIN)
  else if (failed !== null) later(LATER)
  const until = Math.min(...(t?.drafts ?? []).flatMap((d) => (d.until === null ? [] : [Date.parse(d.until)])))
  if (Number.isFinite(until)) later(Math.min(Math.max(0, until - Date.now()) + 50, 3_600_000))
}

/** Older ones come while the start of the conversation is near. Out of the team, only what is here is read. */
export function talkScroll(ui: Ui, byHand = false): void {
  const [o, at] = [opens.get(ui.tab), placeIn('page')]
  if (!o || at === null || ui.view.screen !== 'team') return
  if (at.top >= NEAR || o.deleting !== null || o.ended || holdsBack(ui, o, byHand) || o.asking || (o.talk?.items.length ?? 0) === 0) return
  if (byHand || o.pages < PAGES) {
    clearTimeout(pause)
    pause = undefined
    void readTalk(ui, o, 1)
  } else pause ??= setTimeout(() => {
    pause = undefined
    if (document.visibilityState === 'visible' && opens.get(ui.tab) === o) talkScroll(ui, true)
  }, PAUSE)
}

// Drawn

export function talk(ui: Ui): Kid[] {
  const o = opens.get(ui.tab)
  if (!o) return []
  const { talk: t, say } = o
  const back = turn(`Back to ${ui.tab}`, () => leave(ui, o, false), 'lk')
  if (t === null) return [back, say !== null && note(say, true, 'say')]
  const asked = t.items.find((i) => i.id === o.deleting)
  if (asked) return [back, confirm(ui, o, t, asked)]
  const inTeam = ui.view.screen === 'team'
  const choice = chooses(ui, o, t)
  // The project is of the whole conversation: it is asked once, where the newest one waits
  const on = choice ? waiting(ui, t).at(-1)?.id : undefined
  return [
    back,
    t.title !== null && h('div', { class: 't', key: 'title' }, h('b', {}, t.title)),
    h('p', { class: 'm', key: 'project' }, t.project === null ? 'No project yet' : h('strong', {}, t.project), t.person !== null && ` \u00b7 with ${who(t.person)}`),
    say !== null && note(say, true, 'say'),
    ...t.items.map((i) => message(ui, o, t, i, choice, i.id === on)),
    ...(inTeam ? [
      ...sending(ui, t.leaving),
      ...t.drafts.map((d) => draftCard(ui, d, 'card me', [
        h('div', { class: 't' }, h('b', {}, 'Not sent yet'), h('span', { class: 'chip attn' }, `to ${who(d.to)}`)),
        d.agent !== null && quiet(`Written by your agent ${d.agent}`, d.place !== null && `, in ${d.place}`),
      ])),
      ...(choice ? (on === undefined ? pick(ui, o, t, 'card rows') : []) : t.items.length > 0 ? change(ui, o, t) : []),
    ] : []),
  ]
}

/** `choice`: the project is being chosen, and `here`: in this message. Until then no agent is offered. */
function message(ui: Ui, o: Open, t: Talk, i: Item, choice: boolean, here: boolean): Node_ {
  const at = 'again ' + i.id
  const inTeam = ui.view.screen === 'team'
  const { by, read, waits } = i
  const hand = inTeam && i.closed === null ? i.hand : null
  const listed = t.project !== null && !choice && (hand !== null || (inTeam && o.handing === i.id))
  return h('div', { class: i.mine ? 'card me' : 'card', key: i.id, read: 'item ' + i.id },
    h('div', { class: 't' }, h('b', {}, i.mine ? 'You' : who(i.from)), h('span', { class: 'm' }, time(i.at))),
    i.closed !== null ? note(i.closed) : textOf(i.id),
    i.mine && quiet(by === null ? 'Sent by you' : `Written by your agent ${by.agent}, ${by.place === null ? '' : `in ${by.place}, `}sent by you`, ` \u00b7 ${i.state}`),
    read !== null && quiet(`Read by your agent ${read.by}, in ${read.place} \u00b7 ${time(read.at)}`),
    waits !== null && quiet(`${waits.by}, in ${waits.place}, has not read it yet.`, waits.note !== null && h('br'), waits.note),
    inTeam && i.press !== null && turn('Delete for both', () => { o.deleting = i.id; ui.redraw() }, 'lk'),
    ...(hand === null ? [] : [
      hand.orphan !== null && note(hand.orphan, false, 'orphan'), hand.alike !== null && note(hand.alike, false, 'alike'), hand.failed !== null && note(hand.failed, true, 'failed'),
    ]),
    ui.said(at, hand?.failed),
    listed && long.has(i.id) && i.counts !== null && h('p', { class: 'm', key: 'long' }, `${lines(i.counts.lines)}. Scroll to the end to hand over.`),
    ...(here ? pick(ui, o, t) : []),
    ...(listed ? agents(ui, i.id, at, t.told, () => { o.handing = null; ui.redraw() }) : []),
    hand !== null && asks(ui, 'Set aside, without handing over', { at, name: 'cc.aside', input: { id: i.id }, target: i.id, kind: 'lk', then: (did) => { if (did.ok && o.handing === i.id) { o.handing = null; ui.redraw() } } }),
    inTeam && hand === null && !listed && !choice && i.canHand && t.project !== null && line(turn('Hand over again', () => { o.handing = i.id; ui.redraw(); void talkRead(ui) })))
}

/** Quiet while the agent that asked is one press away. Beside a list of agents the right one may be missing, and then it is a question. */
function change(ui: Ui, o: Open, t: Talk): Kid[] {
  const go = (kind?: string) => turn('Change project', () => { o.changing = true; ui.redraw(); void talkRead(ui) }, kind)
  const listed = [...waiting(ui, t).map((i) => i.id), o.handing].some((id) => id !== null && choosesAgent(id))
  return listed ? [h('p', { class: 'm', key: 'another' }, 'Is it about another project?'), go()] : [go('lk')]
}

/** Which project the conversation is about: nothing is handed over by it */
function pick(ui: Ui, o: Open, t: Talk, kind?: string): Kid[] {
  const [c, at] = [o.choices, 'project ' + o.id]
  return [
    h('b', { key: 'which' }, 'Which project is this about?'),
    c !== null && (c.held ? note('An agent that already has a message of this conversation can no longer read or answer it.', false, 'held')
      : t.project === null && h('p', { class: 'm', key: 'only' }, 'Only you see it. Nothing is handed over yet.')),
    c !== null && c.projects.length > 0 && h('div', { class: kind, key: 'projects' }, ...c.projects.map((x) => project(ui, o, t, x))),
    c !== null && c.projects.length === 0 && !c.cut && h('p', { class: 'm', key: 'none' }, 'No other project is in Orca. Add one and it shows up here.'),
    c?.cut === true && h('p', { class: 'm', key: 'cut' }, 'Some projects are not in this list.'),
    ui.said(at),
    t.project !== null && h('div', { class: 'fr', key: 'keep' }, turn(`Keep ${t.project}`, () => { Object.assign(o, { changing: false, choices: null }); ui.say(at, null) })),
  ]
}

function project(ui: Ui, o: Open, t: Talk, x: Choice): Node_ {
  const open = x.agents === 0 ? 'no agent open' : `${x.agents} ${x.agents === 1 ? 'agent' : 'agents'} open`
  return h('div', { class: 'row', key: x.id },
    h('div', {}, x.name, h('small', {}, x.folder, x.folder !== null && h('br'), open)),
    asks(ui, 'Choose', {
      at: 'project ' + o.id, name: 'cc.project', input: { conversation: o.id, project: x.id, press: x.press }, target: x.press, label: `Choose ${x.name}${x.folder === null ? '' : `, in ${x.folder}`}`,
      then: (did) => {
        if (!did.ok) return
        // The agents that were listed are of the project before
        forgetAgents(t.items.map((i) => i.id))
        Object.assign(o, { changing: false, choices: null, handing: null })
        ui.redraw()
        void talkRead(ui)
      },
    }))
}

function confirm(ui: Ui, o: Open, t: Talk, i: Item): Node_ {
  const at = 'delete ' + i.id
  const to = t.person ? who(t.person) : ''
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

// What waits for *Send*, or left and did not arrive

function draftCard(ui: Ui, d: DraftView, kind: string, head: Kid[]): Node_ {
  const at = 'draft ' + d.id
  const t = texts.get(ofDraft(d.id))
  const edit = edits.get(d.id)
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
      forget(ui, ofDraft(d.id))(did)
      ui.redraw()
    },
  })
  if (edit) {
    const field = 'field ' + d.id
    return h('div', { class: kind, key: at }, ...head, why,
      h('label', {}, 'Message', h('textarea', { key: 'field', value: edit.text, fresh: String(edit.fresh), read: field, input: (v) => { edit.text = v } })),
      t !== undefined && t.runs > 0 && h('p', { class: 'm', key: 'runs' }, `Long runs of spaces or empty lines: ${t.runs}. They are shown whole here.`),
      ui.said(at),
      h('div', { class: 'fr', key: 'edit' }, send(() => edit.text, field, `edit ${t?.press} ${edit.fresh}`), turn('Cancel', () => { edits.delete(d.id); ui.say(at, null) })))
  }
  return h('div', { class: kind, key: at }, ...head, textOf(ofDraft(d.id)),
    long.has(ofDraft(d.id)) && h('p', { class: 'm', key: 'long' }, `${lines(d.counts.lines)}. Scroll to the end to send.`),
    why, ui.said(at),
    line(send(() => null, 'text ' + ofDraft(d.id), `send ${t?.press}`),
      t !== undefined && turn('Edit', () => { edits.set(d.id, { text: t.edit, fresh: 0 }); ui.say(at, null) }),
      asks(ui, 'Discard', { at, name: 'cc.discard', input: { id: d.id }, target: d.id })))
}

export function sending(ui: Ui, all: LeavingView[]): Kid[] {
  const going = all.filter((l) => l.stuck === null)
  return all.length === 0 ? [] : [
    sec('Leaves when connected'),
    going.length > 0 && h('div', { class: 'card rows', key: 'going' }, ...going.map((l) => leaving(ui, l))),
    ...all.filter((l) => l.stuck !== null).map((l) => stopping(ui, l)),
  ]
}

function leaving(ui: Ui, l: LeavingView): Node_ {
  const at = 'leaving ' + l.id
  return h('div', { class: 'row', key: at },
    h('div', {}, l.title, h('small', {}, `${who(l.to)} \u00b7 you pressed Send at ${time(l.pressedAt)}`), ui.said(at)),
    l.canCancel && asks(ui, 'Cancel', { at, name: 'cc.cancel', input: { id: l.id }, target: l.id, label: `Cancel the message to ${who(l.to)}` }))
}

/** The service fails with it: the person may have its text back */
function stopping(ui: Ui, l: LeavingView): Node_ {
  const at = 'leaving ' + l.id
  return h('div', { class: 'card', key: at },
    h('div', { class: 't' }, h('b', {}, `To ${who(l.to)}`)), l.title !== null && quiet(l.title), textOf(ofLeaving(l.id)),
    l.stuck !== null && note(l.stuck, true, 'stuck'), ui.said(at),
    line(asks(ui, 'Stop trying', { at, name: 'cc.stop', input: { id: l.id }, target: l.id })))
}
