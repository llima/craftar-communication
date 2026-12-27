// The panel over a page and a worker of the tests' own, for the tabs that are read and pressed.

import assert from 'node:assert/strict'
import { button, fakePage, press, type, type FakeElement } from './dom'
import { WAIT, setClockForTests } from '../src/press'
import type { Choices, Rows, Text } from '../src/requests'
import type { Projects } from '../src/view-projects'
import type { Notice, Sent, SetupView, TeamView, View, Who } from '../src/view'

export const person = (name: string, short: string | null = null): Who => ({ id: name, name, short })
export const today = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString() }
export const RULE = 'Bash(/home/ana/.local/share/craftar/communication/craftar-message read *)'
export const READY: SetupView = { state: 'ready', hand: true, ours: true, node: '/usr/bin/node', folders: ['~/a', '~/b'], notes: [], rule: RULE, card: null, press: 'set' }
export const EMPTY: Projects = { none: [], waitsNone: 0, moreNone: 0, projects: [], other: 0, leaving: [], moreLeaving: 0 }
export const sent = (o: Partial<Sent> = {}): Sent => ({ conversation: 'c1', person: person('Ben'), title: 'one', state: 'delivered', at: today(10, 42), ...o })
export const notice = (o: Partial<Notice>): Notice => ({ id: String(o.kind), kind: 'offline', title: null, text: '', more: null, act: null, press: null, code: null, ...o })
type P = TeamView['people'][number]
export const computer = (id: string, label = 'Computer 1', o: object = {}) => ({ id, label, press: 'off ' + id, typed: false, pending: null, ...o })
export const someone = (name: string, o: Partial<P> = {}): P => ({
  who: person(name), me: false, role: 'member', since: null, pending: null, computers: [computer(name + '1')],
  press: { role: 'role ' + name, remove: 'remove ' + name, code: 'code ' + name }, removeTyped: false, ...o,
})
export const TEAM: TeamView = {
  owner: true, oneOwner: false, retentionDays: 365, busy: false,
  people: [someone('Ana', { me: true, role: 'owner', computers: [computer('a1', 'Office'), computer('a2', 'Laptop')] }), someone('Ben')],
  computers: [{ ...computer('a1', 'Office'), here: true }, { ...computer('a2', 'Laptop'), here: false }], invites: [],
  press: { invite: 'inv', addComputer: 'add', recovery: 'rec', retention: 'ret', deleteTeam: 'del' },
}

const page = fakePage()
let clock = 10_000
setClockForTests(() => clock)
const posted = new Map<string, () => void>()
export const settle = (ms = 4) => new Promise((r) => setTimeout(r, ms))

export const w = {
  page, asked: [] as [string, any][], copied: [] as string[], texts: {} as Record<string, string>, rows: {} as Record<string, Rows>, choices: null as Choices | null,
  /** Texts of messages on their way: they have no press */
  stuck: [] as string[],
  /** Long runs of spaces in every text */
  runs: 0,
  answer: (_: string, _input: any): unknown => ({ ok: true }),
  view: null as View | null,
  /** What was asked under this name */
  of: (name: string) => w.asked.filter(([n]) => n === name).map(([, i]) => i),
  async show(team: Partial<TeamView> = {}, o: Partial<View> = {}) {
    w.view = {
      screen: 'team', teamName: 'acme', count: 0, online: true, say: null, notices: [], enter: null, projects: EMPTY, team: { ...TEAM, ...team }, gone: null, setup: READY, ...o,
    }
    await w.read()
    clock += WAIT
  },
  /** The view again, with no time gone by */
  async read() {
    posted.get('cc.changed')?.()
    await settle()
  },
  place: () => page.body.all.find((e) => e.className === 'c')!,
  words: () => w.place().textContent,
  says: (...all: string[]) => { for (const x of all) assert.ok(w.words().includes(x), `"${x}" in: ${w.words()}`) },
  not: (...all: string[]) => { for (const x of all) assert.ok(!w.words().includes(x), `not "${x}" in: ${w.words()}`) },
  buttons: () => w.place().all.filter((e) => e.tagName === 'BUTTON').map((e) => (e.disabled ? '-' : '') + e.textContent),
  async click(name: string, root: FakeElement = w.place()) { press(button(root, name)); await settle(); clock += WAIT },
  async tab(name: string) { await w.click(name, page.body) },
  wait: () => { clock += WAIT },
  field: () => w.place().all.find((e) => e.tagName === 'INPUT')!,
  async types(value: string, ms = 4) { type(w.field(), value); await settle(ms); clock += WAIT },
}

const request = async (name: string, input: any) => {
  if (name === 'cc.view') return structuredClone(w.view)
  if (name === 'cc.text') return input.id in w.texts ? ({ body: w.texts[input.id], edit: w.texts[input.id], counts: { lines: 1, characters: 1, bytes: 1 }, runs: w.runs, press: input.kind === 'draft' && !w.stuck.includes(input.id) ? 't ' + w.texts[input.id] : null } satisfies Text) : null
  if (name === 'cc.rows') return w.rows[input.message] ?? { project: null, title: null, rows: [], chosen: null, gone: null, cut: false }
  if (name === 'cc.projects') return structuredClone(w.choices ?? { projects: [], now: null, held: false, cut: false })
  w.asked.push([name, input])
  // As JSON, never the test's own object
  return structuredClone(await w.answer(name, input))
}
Object.assign(globalThis, { document: page.document, window: page.window, orca: { plugin: { request, on: (n: string, f: () => void) => { posted.set(n, f) } } } })
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (t: string) => { w.copied.push(t) } } } })
