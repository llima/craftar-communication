// What more than one tab draws: the notices, the cards of the agents' files, and a text that is copied.

import { copied, h, select, type Kid, type Node_ } from './dom'
import type { Did } from './requests'
import { line, note, quiet, sec, turn, type Ui } from './ui'
import type { Notice, SetupView, View } from './view'

/** A press that asks the worker: through `guard`, and what it said is drawn by `ui.said(at)` */
type Input = Record<string, string | number | null>
/** `input` as a function is made when the button is pressed: what is typed draws nothing */
export type Ask = { at: string; name: string; input: Input | (() => Input); target: string; kind?: string; off?: boolean; seen?: string; label?: string; then?: (did: Did) => void; whole?: (answer: unknown) => void }
export const asks = (ui: Ui, words: string, a: Ask): Node_ =>
  h('button', {
    // By what it does: a coordinator that changes its name keeps its button, and the end that was read
    key: `${a.at} ${a.name} ${typeof a.input === 'function' ? '' : (a.input.act ?? a.input.terminal ?? a.input.project ?? '')}`, class: a.kind ?? 'b', label: a.label,
    press: { target: a.target, off: a.off, seen: a.seen, act: async () => { const did = await ui.act(a.at, a.name, typeof a.input === 'function' ? a.input() : a.input, a.whole); a.then?.(did) } },
  }, words)

export const NOT_COPIED = 'Could not copy. The text is selected: copy it with your keyboard.'
/** To the clipboard. Orca refuses a panel the newer way, and not the older one. When both are refused the text on the page is selected, for the person's keyboard. */
export async function copy(ui: Ui, at: string, text: string): Promise<boolean> {
  let did = true
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    did = copied(text)
  }
  // Said first: a text that is on the page only then is drawn by it
  ui.say(at, did ? null : NOT_COPIED)
  if (!did) select(at)
  return did
}
/** What `copy` copies, with the name it selects it by */
export const toCopy = (at: string, text: string, kind = 'msg'): Node_ => h(kind === 'msg' ? 'p' : 'div', { class: kind, key: 'copy ' + at, read: at }, text)

// Notices

const PLAIN: readonly Notice['kind'][] = ['other_orca', 'invites_cancelled']

/** Of a change that the person made, which every tab tells */
const OF_CHANGES: readonly Notice['kind'][] = ['recovery_code', 'invites_cancelled', 'pending', 'stopped', 'missed']
export const changesOnly = (of: Notice[]): Notice[] => of.filter((n) => OF_CHANGES.includes(n.kind))

/** The recovery code of a team that was just made, until it is saved. In the team it is a reminder. */
export const firstCode = (v: View): Notice | undefined => (v.screen === 'team' ? v.notices.find((n) => n.kind === 'recovery_code' && n.more !== null) : undefined)
/** Whether *Show the code* was pressed */
let codeOpen = false
export const codeRead = (v: View): void => { if (!firstCode(v)) codeOpen = false }

/** Whether the copy of a team that the service does not know, or that has no key, is to be deleted */
let asking = false

export const erase = (ui: Ui, at: string, words: string, press: string, then?: (did: Did) => void, kind = 'b go'): Node_ =>
  asks(ui, words, { at, name: 'cc.erase', input: { press }, target: press, kind, then })

export function eraseCard(ui: Ui, at: string, press: string, keep: () => void, kind?: string): Node_ {
  const team = ui.view.teamName
  return h('div', { class: 'card', key: 'erase' },
    h('b', {}, 'Delete the copy on this computer?'),
    quiet(`The messages and keys${team === null ? '' : ` of ${team}`} are deleted from here. This cannot be undone.${ui.view.alone ? '' : ' The other people keep theirs.'}`),
    ui.said(at), line(erase(ui, at, 'Delete this copy', press, undefined, kind), turn('Keep it', keep)))
}

export function notices(ui: Ui, of: Notice[]): Kid[] {
  if (!of.some((n) => n.act === 'erase')) asking = false
  const first = firstCode(ui.view)
  return of.map((n) => (n === first ? recoveryCard(ui, n) : h('div', { class: 'n', key: 'notice ' + n.id }, ...one(ui, n))))
}

const REMINDER = 'If you lose this computer without it, you may not be able to come back as the owner.'
export const recoveryCard = (ui: Ui, n: Notice): Node_ => h('div', { class: 'card', key: 'notice ' + n.id },
  h('b', {}, 'Save your recovery code'),
  ...(codeOpen ? recoveryCode(ui, n) : [quiet(REMINDER), line(turn('Show the code', () => { codeOpen = true; ui.redraw() }))]))

function recoveryCode(ui: Ui, n: Notice): Kid[] {
  const at = 'notice ' + n.id
  const code = n.code ?? ''
  return [
    quiet(n.text), toCopy(at, code, 'code'), ui.said(at),
    line(turn('Copy code', () => void copy(ui, at, code), 'b go'), asks(ui, 'I saved it', { at, name: 'cc.saved', input: { code }, target: `${at} ${n.press ?? ''} ${code}` })),
    n.more !== null && quiet(n.more),
  ]
}

function one(ui: Ui, n: Notice): Kid[] {
  const at = 'notice ' + n.id
  const press = (words: string, name: string, input: Input, kind = 'b') => asks(ui, words, { at, name, input, target: `${at} ${n.press ?? ''} ${n.code ?? ''}`, kind })
  if (n.kind === 'recovery_code') return [n.title !== null && sec(n.title), ...recoveryCode(ui, n)]
  if (n.act === 'erase' && asking) return [eraseCard(ui, at, n.press ?? '', () => { asking = false; ui.say(at, null) })]
  return [
    n.text !== '' && note(n.text, !PLAIN.includes(n.kind)),
    n.act === 'erase' && turn('Delete this copy', () => { asking = true; ui.say(at, null) }),
    n.act === 'check' && press('Check again', 'cc.check', {}, 'b go'),
    n.act === 'repair' && press('Repair the team key', 'cc.act', { act: 'repair', target: null, press: n.press ?? '', typed: null, days: null }, 'b go'),
    n.act === 'dismiss' && press('Dismiss', 'cc.dismiss', { id: n.id }),
    n.more !== null && quiet(n.more),
    ui.said(at),
  ]
}

// The agents' files

const title = (words: string) => h('b', {}, words)
const runsWith = (s: SetupView) => s.node !== null && quiet(`The program runs with ${s.node}.`)

/** The folders that cannot be used, and why */
function blocked(s: SetupView): Kid[] {
  const folders = s.notes.filter((n) => n.folder)
  return folders.length === 0 ? [] : [
    note('Nothing was written. One of the folders cannot be used:', true),
    ...folders.flatMap((n, i) => [h('p', { class: 'msg', key: `path ${i}` }, n.path), h('p', { class: 'm', key: `why ${i}` }, n.why)]),
  ]
}
/** The Node that was tried, or that there is none */
const nodeNotes = (s: SetupView): Kid[] => s.notes.filter((n) => !n.folder).map((n) => note(n.why, true, n.why))

export const setupAct = (ui: Ui, act: 'install' | 'update' | 'remove', words: string, whole?: Ask['whole']): Node_ => {
  const { setup } = ui.view
  return asks(ui, words, { at: 'setup', name: 'cc.setup', input: { act, seen: setup.press }, target: setup.press, kind: act === 'remove' ? 'b' : 'b go', whole })
}
const later = (ui: Ui, card: string, words: string): Node_ => asks(ui, words, { at: 'setup', name: 'cc.later', input: { card }, target: card })

/** The insides of the card of *Set up* */
function setupCard(ui: Ui, no: Node_): Kid[] {
  const { setup } = ui.view
  const stopped = blocked(setup)
  return [
    title('Let your agents write to your team'),
    ...(stopped.length > 0 ? stopped : [
      quiet('Set up adds a skill for your agents and a small program they call. It writes only here:'),
      h('p', { class: 'msg' }, setup.folders.join('\n')),
      ...nodeNotes(setup), runsWith(setup),
    ]),
    ui.said('setup'),
    line(setupAct(ui, 'install', 'Set up'), no),
  ]
}

function updateCard(ui: Ui, no: Node_): Kid[] {
  const { setup } = ui.view
  return [
    title('Update the agents\u2019 files'),
    setup.state !== 'no_node' && quiet('This version of Craftar Communication brings a new skill and program. It replaces only the files that Set up wrote and nobody changed.'),
    ...blocked(setup), ...nodeNotes(setup), setup.state === 'no_node' && runsWith(setup), ui.said('setup'),
    line(setupAct(ui, 'update', 'Update'), no),
  ]
}
/** Set up writes nothing over what is there: a Node that is gone, and files too old, are an update */
export const repairCard = (ui: Ui, no: () => void): Kid[] =>
  (['no_node', 'update'].includes(ui.view.setup.state) ? updateCard(ui, turn('Later', no)) : setupCard(ui, turn('Not now', no)))
export const WINDOWS = 'Agents cannot use Craftar Communication on Windows yet. You can still read your messages here.'

export function agentCard(ui: Ui): Node_ | null {
  const { setup } = ui.view
  const card = (...kids: Kid[]) => h('div', { class: 'card', key: 'card ' + setup.card }, ...kids)
  if (setup.card === 'setup') return card(...setupCard(ui, later(ui, 'setup', 'Not now')))
  if (setup.card === 'update') return card(...updateCard(ui, later(ui, 'update', 'Later')))
  if (setup.card === 'rule' && setup.rule !== null) {
    const { rule } = setup
    return card(
      title('Your agents are ready'),
      quiet('Claude Code asks before it reads a message. To stop that question for our command only, copy this rule to your settings.'),
      toCopy('rule', rule),
      quiet('It still asks once for each message, for this command of Orca. Choose Yes, never \u201cdon\u2019t ask again\u201d:'),
      h('p', { class: 'msg' }, 'orca-ide orchestration check --terminal ...'),
      quiet('For an agent that coordinates a Run, it also has --run and an id.'), ui.said('rule'),
      line(turn('Copy rule', () => void copy(ui, 'rule', rule), 'b go'), later(ui, 'rule', 'Keep asking')),
    )
  }
  return null
}

