// Craftar Communication panel entry: Orca builds a page around this module and only imports it,
// with the global `orca` (OrcaFrameApi) already defined. The panel starts at its top level.
// It reaches no network and stores nothing.

import { draw, h, type Kid, type Node_ } from './dom'
import { PANEL_CSS } from './panel-styles'
import type { Did } from './requests'
import { entry, entryLeft, entryRead, gone, gonePlace, locked, noStore, readsGone } from './panel-entry'
import { handLeft, measure } from './panel-hand'
import { NOT_COPIED, codeRead, firstCode, notices } from './panel-cards'
import { history, historyLeft, historyPlace, historyRead, historyScroll, historyHidden } from './panel-history'
import { projects, projectsLeft, projectsPlace, projectsRead } from './panel-projects'
import { talkHidden, talkScroll } from './panel-talk'
import { team, teamHidden, teamLeft, teamPlace, teamRead, teamScroll } from './panel-team'
import { restart } from './press'
import { note, type Tab, type Ui } from './ui'
import type { View } from './view'

const TABS: Tab[] = ['Projects', 'History', 'Team']

/** The mark, ours: the balloons of assets/icon.svg, with nothing inside, since at this size the drawings are only stains */
const logo = (): Node_ =>
  h('svg', { svg: { class: 'logo', viewBox: '0 0 64 64', 'aria-hidden': 'true' } },
    h('rect', { svg: { width: '64', height: '64', rx: '10', fill: '#0A0E13' } }),
    h('path', { svg: { d: 'M24 4h16a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5h-4.5l-3.5 6-3.5-6h-4.5a5 5 0 0 1-5-5V9a5 5 0 0 1 5-5z', fill: '#E7ECF1' } }),
    h('path', { svg: { d: 'M9 32h16a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5h-8l-7 7v-7h-1a5 5 0 0 1-5-5V37a5 5 0 0 1 5-5z', fill: '#E9915A' } }),
    h('path', { svg: { d: 'M39 32h16a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5h-1v7l-7-7h-8a5 5 0 0 1-5-5V37a5 5 0 0 1 5-5z', fill: '#B7A1E8' } }))

let view: View | null = null
let tab: Tab = 'Projects'
let reading = false
let again = false
/** Whether anything of a team may be in what the tabs hold */
let held = false
const says = new Map<string, string>()
/** Where a press has no answer yet */
const acting = new Set<string>()
/** The page that is on the screen */
let drawn = ''
/** One stay in a team: what a press of the one before says is dropped */
let stay = {}

/** One reading at a time. A change that comes meanwhile asks for one more. */
async function read(): Promise<void> {
  if (reading) {
    again = true
    return
  }
  reading = true
  try {
    do {
      again = false
      // The worker is starting, or gone: what is on the screen stays, and each press is checked by the worker
      const now = (await orca.plugin.request('cc.view', {}).catch(() => null)) as View | null
      if (now === null) continue
      // A team that was just made: its owner invites somebody next
      if (view?.screen === 'enter' && firstCode(now)) tab = 'Team'
      codeRead(now)
      view = now
      show()
      void readTab()
    } while (again)
  } finally {
    reading = false
  }
}

/** What the tab on the screen asks for by itself */
function readTab(): Promise<void> {
  const { screen } = view as View
  entryLeft(screen)
  const old = screen === 'gone' && readsGone()
  if (screen !== 'team' && !old) {
    // Not for a moment without an answer of the key store
    if (held && screen !== 'loading' && screen !== 'locked') {
      held = false
      // The next team starts at its first tab
      tab = 'Projects'
      projectsLeft()
      historyLeft()
      teamLeft()
      handLeft()
      says.clear()
      stay = {}
      show()
    }
    if (screen === 'enter') entryRead(ui)
    return Promise.resolve()
  }
  held = true
  if (old) return historyRead(ui)
  return tab === 'Projects' ? projectsRead(ui) : tab === 'History' ? historyRead(ui) : teamRead(ui)
}

const ui: Ui = {
  get view() { return view as View },
  get tab() { return tab },
  ask: (name, input = {}) => orca.plugin.request(name, input) as Promise<never>,
  acting: (at) => acting.has(at),
  async act(at, name, input, whole) {
    acting.add(at)
    says.delete(at)
    show()
    const mine = stay
    let did: Did = { ok: false, say: 'The service did not answer. Try again when you are connected.', marked: null }
    try {
      const said = (await orca.plugin.request(name, input)) as Did | { did: Did }
      whole?.(said)
      did = 'did' in said ? said.did : said
    } finally {
      if (!did.ok && did.say !== null && stay === mine) says.set(at, did.say)
      acting.delete(at)
      await read()
      show()
    }
    return did
  },
  said: (at, known = null) => { const s = says.get(at); return s === undefined || s === known ? null : note(s, true, 'said ' + at) },
  say(at, text) {
    if (text === null) says.delete(at)
    else says.set(at, text)
    show()
  },
  keep: (stays) => { for (const at of says.keys()) if (!stays(at)) says.delete(at) },
  redraw: show,
  read,
  go(to) {
    if (tab === 'History') historyHidden()
    if (tab === 'Projects') talkHidden()
    if (tab === 'Team' && to !== tab) teamHidden()
    tab = to
    show()
    if (view !== null) void readTab()
  },
}

function show(): void {
  if (view === null) return
  paint()
  // Which texts do not fit is known once they are drawn
  if (measure()) paint()
}

function paint(): void {
  const { screen, teamName, online, count } = view as View
  const inside = screen === 'team'
  const words = online ? 'Connected' : 'Offline'
  const key = inside ? `${tab} ${place()}` : screen === 'gone' && readsGone() ? `gone ${gonePlace(ui)}` : screen
  // Another page is drawn anew: nothing is selected there
  if (key !== drawn) for (const [at, said] of says) if (said === NOT_COPIED) says.delete(at)
  drawn = key
  draw(document.body, [
    h('div', { class: 'p' },
      h('header', {},
        logo(), h('h1', {}, 'Craftar Communication', teamName !== null && screen === 'team' && h('span', {}, teamName)),
        h('i', { class: online ? 'dot' : 'dot off', role: 'img', label: words, title: words })),
      (inside || screen === 'locked') && h('nav', { class: 'tabs' }, h('div', { class: 'vt' }, ...TABS.map((t) =>
        h('button', { key: t, pressed: t === tab, click: () => ui.go(t) }, t, t === 'Projects' && count > 0 && h('i', {}, ` ${count}`))))),
      h('div', { class: 'c', key, read: 'page', scroll: scrolled }, ...body())),
  ])
}

const place = () => (tab === 'History' ? historyPlace(ui) : tab === 'Team' ? teamPlace() : projectsPlace(ui))
const scrolled = () => {
  if (tab === 'History') historyScroll(ui, true)
  else if (tab === 'Team') teamScroll(ui)
  else talkScroll(ui, true)
}

function body(): Kid[] {
  const { say, screen, projects: waits, team: its, gone: left } = view as View
  if (screen === 'locked' && say !== null) return locked(ui, say)
  if (say !== null) return [note(say)]
  if (screen === 'no_store') return noStore(ui)
  if (screen === 'enter') return entry(ui)
  if (screen === 'gone') return left === null ? [] : gone(ui, left)
  if (screen !== 'team') return []
  if (tab === 'History') return history(ui)
  if (tab === 'Team') return its === null ? [] : team(ui, its)
  return waits === null ? [] : projects(ui, waits)
}

const style = document.createElement('style')
style.textContent = PANEL_CSS
document.head.appendChild(style)
orca.plugin.on('cc.changed', () => void read())
window.addEventListener('focus', () => void read())
window.addEventListener('resize', () => {
  show()
  restart(document.body)
})
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return
  restart(document.body)
  void read()
})
void read()
