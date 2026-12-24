import { test } from 'node:test'
import assert from 'node:assert/strict'
import { button, fakePage, press } from '../test-support/dom'
import type { View } from './view'

const bad = '<img src=x onerror=alert(1)>'
const inbox = { drafts: [], leaving: [], toHand: [], withAgents: [], waiting: [], today: [], more: { drafts: 0, leaving: 0, toHand: 0, withAgents: 0, waiting: 0, today: 0 } }
const base: View = {
  screen: 'team', teamName: 'acme', count: 0, online: true, say: null, notices: [], enter: null, inbox, team: null, gone: null,
  setup: { state: 'ready', hand: true, node: null, folders: [], notes: [], rule: null, card: null, press: '' },
}
const page = fakePage()
let view: View = { ...base, screen: 'loading', teamName: null, inbox: null }
let reads = 0
let hold: Promise<void> | null = null
const posted = new Map<string, () => void>()
Object.assign(globalThis, {
  document: page.document, window: page.window,
  orca: { plugin: { request: async () => { reads++; const v = view; await hold; return structuredClone(v) }, on: (n: string, f: () => void) => { posted.set(n, f) } } },
})
const settle = () => new Promise((r) => setTimeout(r, 2))
const changed = async (v: View) => { view = v; posted.get('cc.changed')!(); await settle() }

test('the panel starts when it is imported, and shows what the worker says', async () => {
  await import('./panel')
  await settle()
  assert.equal(reads, 1)
  assert.equal(page.body.textContent, 'Craftar Communication')
  await changed({ ...base, count: 2 })
  assert.ok(page.body.textContent.startsWith('Craftar CommunicationacmeInbox 2HistoryTeamNothing waits for you.'))
  const dot = page.body.all.find((e) => e.className.startsWith('dot'))!
  assert.equal(dot.getAttribute('aria-label'), 'Connected')
  await changed({ ...base, online: false })
  assert.deepEqual([dot.getAttribute('aria-label'), dot.className], ['Offline', 'dot off'])
  press(button(page.body, 'Team'))
  assert.deepEqual(['Inbox', 'Team'].map((t) => button(page.body, t).getAttribute('aria-pressed')), ['false', 'true'])
})

test('a screen with no team has no tabs, and says its sentence', async () => {
  await changed({ ...base, screen: 'locked', teamName: null, inbox: null, say: 'Offline. The key store does not answer.' })
  assert.equal(page.body.textContent, 'Craftar CommunicationOffline. The key store does not answer.')
})

test('a name with markup makes no element', async () => {
  await changed(base)
  const n = page.body.all.length
  await changed({ ...base, teamName: bad })
  assert.equal(page.body.all.length, n)
  assert.ok(page.body.textContent.includes(bad))
})

test('one reading at a time: what changes meanwhile is read once more, and the last answer stays', async () => {
  let go = () => {}
  hold = new Promise((r) => { go = r })
  const from = reads
  await changed(base)
  for (let i = 0; i < 5; i++) await changed({ ...base, teamName: 'last' })
  page.event('focus')
  assert.equal(reads - from, 1)
  hold = null
  go()
  await settle()
  assert.equal(reads - from, 2)
  assert.ok(page.body.textContent.includes('last'))
  page.event('visibilitychange')
  await settle()
  assert.equal(reads - from, 3)
})
