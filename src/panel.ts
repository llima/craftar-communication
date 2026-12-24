// Craftar Communication panel entry: Orca builds a page around this module and only imports it,
// with the global `orca` (OrcaFrameApi) already defined. The panel starts at its top level.
// It reaches no network and stores nothing.

import { draw, h, type Kid, type Node_ } from './dom'
import { PANEL_CSS } from './panel-styles'
import type { Did } from './requests'
import { inbox, inboxRead, measure } from './panel-inbox'
import { restart } from './press'
import { note, type Tab, type Ui } from './ui'
import type { View } from './view'

const TABS: Tab[] = ['Inbox', 'History', 'Team']

/** The mark, ours */
const logo = (): Node_ =>
  h('svg', { svg: { class: 'logo', viewBox: '0 0 64 64', 'aria-hidden': 'true' } },
    h('rect', { svg: { width: '64', height: '64', rx: '10', fill: '#0A0E13' } }),
    h('path', { svg: { d: 'M14 12h24a5 5 0 0 1 5 5v12a5 5 0 0 1-5 5H24l-8 7v-7h-2a5 5 0 0 1-5-5V17a5 5 0 0 1 5-5z', fill: '#E7ECF1' } }),
    h('path', { svg: { d: 'M47 26h3a5 5 0 0 1 5 5v11a5 5 0 0 1-5 5h-1v7l-8-7H31a5 5 0 0 1-5-5v-3h14a7 7 0 0 0 7-7z', fill: '#E9915A' } }))

let view: View | null = null
let tab: Tab = 'Inbox'
let reading = false
let again = false
const says = new Map<string, string>()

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
      view = now
      show()
      void inboxRead(ui)
    } while (again)
  } finally {
    reading = false
  }
}

const ui: Ui = {
  get view() { return view as View },
  ask: (name, input = {}) => orca.plugin.request(name, input) as Promise<never>,
  async act(at, name, input) {
    says.delete(at)
    let did: Did = { ok: false, say: 'The service did not answer. Try again when you are connected.', marked: null }
    try {
      const said = (await orca.plugin.request(name, input)) as Did | { did: Did }
      did = 'did' in said ? said.did : said
    } finally {
      if (!did.ok && did.say !== null) says.set(at, did.say)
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
    tab = to
    show()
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
  draw(document.body, [
    h('div', { class: 'p' },
      h('header', {},
        logo(), h('h1', {}, 'Craftar Communication', teamName !== null && inside && h('span', {}, teamName)),
        h('i', { class: online ? 'dot' : 'dot off', role: 'img', label: words, title: words })),
      inside && h('nav', { class: 'tabs' }, h('div', { class: 'vt' }, ...TABS.map((t) =>
        h('button', { key: t, pressed: t === tab, click: () => ui.go(t) }, t, t === 'Inbox' && count > 0 && h('i', {}, ` ${count}`))))),
      h('div', { class: 'c', key: inside ? tab : screen }, ...body())),
  ])
}

function body(): Kid[] {
  const { say } = view as View
  if (say !== null) return [note(say)]
  return view!.inbox !== null && tab === 'Inbox' ? inbox(ui, view!.inbox) : []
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
