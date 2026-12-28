import '../test-support/no-network'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { button, press, type FakeElement } from '../test-support/dom'
import { EMPTY, READY, RULE, notice, person, settle, today, w } from '../test-support/panel'
import type { Talk } from './requests'
import type { LeavingView, View } from './view'
import type { Projects, ProjectView, TalkRow } from './view-projects'

const T = 'Status of an unpaid invoice'
const DECEMBER = '2026-12-22T10:00:00'
const row = (id: string, title: string | null, what: TalkRow['what'], state: TalkRow['state'], at: string, o: Partial<TalkRow> = {}): TalkRow => ({ id, title, person: person('Ben'), what, agent: null, at, state, ...o })
const project = (name: string, waits: number, talks: number, rows: TalkRow[] = [], o: Partial<ProjectView> = {}): ProjectView => ({ id: 'id ' + name, name, folder: null, waits, talks, rows, ...o })
const ANSWERED = row('c1', T, 'answered you', 'hand over', today(10, 42))
const ASKED = row('c2', 'Price with tax in the cart', 'asked', 'waiting', today(9, 50), { person: person('Cora') })
const WITH = row('c3', 'Names of the sizes', 'with', 'answered', DECEMBER)
const WROTE = row('c4', 'Dates in the invoice file', 'wrote', 'send', today(10, 44))
const NEW = row('c5', 'Colours of the new shop', 'new', 'choose a project', today(10, 31))
const LIST: Partial<Projects> = {
  none: [NEW], waitsNone: 1, projects: [project('acme-shop', 1, 3, [ANSWERED, ASKED, WITH]), project('acme-billing', 1, 1, [WROTE]), project('acme-docs', 0, 2)],
}
const NOTHING = 'No conversations yet. Ask a coordinator to write to someone in your team: the conversation shows up here, under its project, for you to send.'
const LEAVES: LeavingView = { id: 'l1', to: person('Ben'), title: T, pressedAt: today(10, 42), canCancel: true, stuck: null }
const talkOf = (o: Partial<Talk> = {}): Talk => ({ title: T, told: T, person: person('Ben'), project: 'acme-shop', drafts: [], leaving: [], more: false, say: null, items: [
  { id: 'm1', mine: true, from: person('Ana'), at: today(10, 20), counts: null, closed: null, read: null, canHand: false, press: null, state: 'answered', by: null, waits: null, hand: null }], ...o })

const list = (p: Partial<Projects>, o: Partial<View> = {}) => w.show({}, { projects: { ...EMPTY, ...p }, ...o })
let talks: (i: any) => unknown
let clipboard = true
const browser = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!

after(async () => {
  Object.defineProperty(globalThis, 'navigator', browser)
  await w.show({}, { screen: 'closed', team: null, projects: null })
})
beforeEach(async () => {
  await import('./panel')
  // Another screen in between: what the person had open is gone
  await w.show({}, { screen: 'closed', team: null, projects: null })
  clipboard = true
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (t: string) => { if (!clipboard) throw new Error('no'); w.copied.push(t) } } } })
  talks = () => ({ rows: [], more: 0 })
  Object.assign(w, { asked: [], copied: [], texts: { m1: 'Hi' }, rows: {}, choices: null })
  w.answer = (name, i) => (name === 'cc.talks' ? talks(i) : name === 'cc.conversation' ? talkOf() : name === 'cc.history' ? { items: [], before: null, say: null, here: false } : name === 'cc.changes' ? { items: [], before: null } : { ok: true })
  await w.show()
})

test('no conversation yet (79A)', () => {
  assert.equal(w.words(), NOTHING)
  assert.deepEqual(w.buttons(), [])
})

test('the list: what waits first, each project by its name, and the number on the tab is their sum (73A)', async () => {
  await list(LIST, { count: 3 })
  assert.equal(w.words(), 'No project yet1Colours of the new shopNew from Ben \u00b7 10:31choose a project'
    + `Projectsacme-shop1 for you${T}Ben answered \u00b7 10:42hand overPrice with tax in the cartYou asked Cora \u00b7 09:50waiting for CoraNames of the sizesWith Ben \u00b7 22 Decanswered`
    + 'acme-billing1 for youDates in the invoice fileYour agent wrote to Ben \u00b7 10:44sendacme-docs2 conversations')
  assert.ok(button(w.page.body, 'Projects 3'))
  const kinds = w.place().all.filter((e) => /^st/.test(e.className)).map((e) => [e.textContent, e.className])
  assert.deepEqual(kinds, [['choose a project', 'st attn'], ['hand over', 'st attn'], ['waiting for Cora', 'st'], ['answered', 'st ok'], ['send', 'st attn']])
  assert.deepEqual(w.asked, [], 'what is folded, and what the view holds, asks for nothing')
})

test('many projects: three conversations of each, the rest one press away (78A)', async () => {
  const nine = Array.from({ length: 9 }, (_, n) => row('n' + n, 'n' + n, 'with', 'answered', DECEMBER))
  await list({ projects: [project('acme-shop', 2, 9, [ANSWERED, ASKED, WITH]), project('acme-site', 0, 1)], other: 12 })
  assert.ok(w.words().endsWith('answeredand 6 more in acme-shopacme-site1 conversationOtherNo project12 older conversations'), w.words())
  talks = () => ({ rows: nine, more: 12 })
  await w.click('and 6 more in acme-shop')
  assert.deepEqual(w.of('cc.talks'), [{ project: 'id acme-shop' }])
  w.says('n0', 'n8', 'and 12 more')
  w.not('in acme-shop')
  // Read again with the view, and it stays as the person left it
  await list({ projects: [project('acme-shop', 2, 9, [ANSWERED, ASKED, WITH])], other: 12 })
  assert.equal(w.of('cc.talks').length, 2)
  w.says('n8')
  await w.click('acme-shop2 for you')
  w.not('n0', T)
  await list({ projects: [project('acme-shop', 2, 9, [ANSWERED, ASKED, WITH])], other: 12 })
  assert.equal(w.of('cc.talks').length, 2)
  w.not(T)
  talks = () => ({ rows: [row('o1', 'An older one', 'with', 'received', DECEMBER)], more: 0 })
  await w.click('No project12 older conversations')
  assert.deepEqual(w.of('cc.talks').at(-1), { project: null })
  assert.ok(w.words().endsWith('OtherNo projectAn older oneWith Ben \u00b7 22 Decreceived'), w.words())
  await w.click('No project')
  w.not('An older one')
})

test('a folded project opens on its first three, with who has a message and did not read it (80, 81)', async () => {
  await list({ projects: [project('acme-docs', 0, 5)] })
  assert.equal(button(w.place(), 'acme-docs5 conversations').getAttribute('aria-expanded'), 'false')
  talks = () => ({ rows: [row('h', T, 'handed', 'waiting', today(10, 45), { agent: 'COORDINATOR' }), row('r', 'Colours', 'with', 'received', DECEMBER), WITH, ASKED, WROTE], more: 0 })
  await w.click('acme-docs5 conversations')
  assert.equal(w.words(), `Projectsacme-docs${T}Handed over to COORDINATOR \u00b7 10:45waiting for COORDINATORColoursWith Ben \u00b7 22 DecreceivedNames of the sizesWith Ben \u00b7 22 Decansweredand 2 more in acme-docs`)
  assert.equal(button(w.place(), 'acme-docs').getAttribute('aria-expanded'), 'true')
})

test('a list folded and opened again shows nothing until it is read again', async () => {
  let late: (v: unknown) => void = () => {}
  talks = () => new Promise((r) => { late = r })
  await list({ projects: [project('acme-docs', 0, 2)] })
  await w.click('acme-docs2 conversations')
  await w.click('acme-docs')
  late({ rows: [WITH], more: 0 })
  await settle()
  w.not('Names of the sizes')
  await w.click('acme-docs2 conversations')
  w.not('Names of the sizes')
  late({ rows: [ASKED], more: 0 })
  await settle()
  w.says('Price with tax in the cart')
  await w.click('acme-docs')
  await w.click('acme-docs2 conversations')
  w.not('Price with tax in the cart')
  late({ rows: [], more: 0 })
  await settle()
})

test('a project that was folded opens again when more waits in it, and not before', async () => {
  const at = (waits: number) => list({ projects: [project('acme-docs', waits, 3, waits > 0 ? [ANSWERED] : [])] })
  talks = () => ({ rows: [WITH], more: 0 })
  await at(0)
  await w.click('acme-docs3 conversations')
  await w.click('acme-docs')
  await at(1)
  w.says(T)
  await w.click('acme-docs1 for you')
  await at(1)
  assert.equal(w.words(), 'Projectsacme-docs1 for you')
  // That one was done, and another came
  await at(0)
  await at(1)
  w.says(T)
})

test('a list is read while the conversation that was open still waits for Orca', async () => {
  await list({ projects: [project('acme-shop', 1, 1, [ANSWERED]), project('acme-docs', 0, 2)] })
  const was = w.answer
  await w.click(T)
  let end: (v: unknown) => void = () => {}
  w.answer = (name, i) => (name === 'cc.conversation' ? new Promise((r) => { end = r }) : was(name, i))
  void w.read()
  await settle()
  await w.click('Back to Projects')
  talks = () => ({ rows: [WITH], more: 0 })
  w.wait()
  press(button(w.place(), 'acme-docs2 conversations'))
  await settle()
  const seen = w.words()
  end(talkOf())
  await settle()
  assert.ok(seen.includes('Names of the sizes'), seen)
})

test('what was asked for in the team before shows in no other', async () => {
  let late: (v: unknown) => void = () => {}
  talks = () => new Promise((r) => { late = r })
  await list({ projects: [project('acme-docs', 0, 2)] })
  await w.click('acme-docs2 conversations')
  await w.show({}, { screen: 'closed', team: null, projects: null })
  await list({ projects: [project('acme-docs', 0, 2)] })
  let end: (v: unknown) => void = () => {}
  talks = () => new Promise((r) => { end = r })
  w.wait()
  press(button(w.place(), 'acme-docs2 conversations'))
  await settle()
  late({ rows: [WITH], more: 0 })
  await settle()
  const seen = w.words()
  end({ rows: [], more: 0 })
  await settle()
  assert.ok(!seen.includes('Names of the sizes'), seen)
})

test('what a press said on one that waits to leave goes with it, and stays while it waits', async () => {
  await list({ leaving: [LEAVES] })
  w.answer = () => ({ ok: false, say: 'Not cancelled.', marked: null })
  await w.click('Cancel')
  await list({ leaving: [LEAVES] })
  w.says('Not cancelled.')
  await list({})
  await list({ leaving: [LEAVES] })
  w.not('Not cancelled.')
})

test('two projects of one name show their folders, and a conversation with no title its person', async () => {
  await list({ projects: [project('acme-shop', 1, 1, [row('c', null, 'answered you', 'hand over', today(10, 42))], { folder: '~/a/acme-shop' }), project('acme-shop', 0, 1, [], { id: 'b', folder: '~/b/acme-shop' })] })
  assert.equal(w.words(), 'Projectsacme-shop1 for you~/a/acme-shopBenBen answered \u00b7 10:42hand overacme-shop1 conversation~/b/acme-shop')
})

test('a conversation opens in its place, and goes back to the list as it was', async () => {
  await list(LIST, { notices: [notice({ kind: 'offline', text: 'Offline.' })] })
  talks = () => ({ rows: [WITH], more: 0 })
  await w.click('acme-docs2 conversations')
  await w.click(T)
  assert.ok(w.words().startsWith(`Back to Projects${T}acme-shop \u00b7 with BenYou10:20Hi`), w.words())
  assert.deepEqual(w.of('cc.conversation')[0], { id: 'c1', count: 50, older: 0 })
  // Each tab keeps its own
  await w.tab('History')
  w.says('Search')
  await w.tab('Projects')
  w.says('Back to Projects')
  await w.click('Back to Projects')
  w.says('Offline.', 'No project yet', 'Names of the sizes')
  // One that is gone goes back by itself
  await w.click(T)
  const was = w.answer
  w.answer = (name, i) => (name === 'cc.conversation' ? talkOf({ items: [] }) : was(name, i))
  await list(LIST)
  await settle()
  w.says('No project yet')
  w.not('Back to Projects')
})

test('out of the team nothing of the list stays, and what was open is folded in the next one', async () => {
  talks = () => ({ rows: [WITH], more: 0 })
  await list({ projects: [project('acme-docs', 0, 2)] })
  await w.click('acme-docs2 conversations')
  await w.show({}, { screen: 'closed', team: null, projects: null, say: 'Not open yet.' })
  assert.equal(w.words(), 'Not open yet.')
  await list({ projects: [project('acme-docs', 0, 2)] })
  assert.equal(w.words(), 'Projectsacme-docs2 conversations')
})

test('markup in any value of the list is only text', async () => {
  const bad = '<img src=x onerror=1>'
  const who = person(bad)
  await list({ none: [row('a', bad, 'new', 'choose a project', today(10, 0), { person: who })], waitsNone: 1, projects: [project(bad, 1, 9, [row('b', bad, 'handed', 'waiting', today(10, 0), { agent: bad, person: who })], { folder: bad })], leaving: [{ ...LEAVES, title: bad, to: who }] })
  assert.equal(w.words().split(bad).length, 11)
  assert.ok(!w.place().all.some((e) => e.tagName === 'IMG'))
})

test('offline: what was sent waits over the list, and may be taken back', async () => {
  await list({ leaving: [LEAVES, { ...LEAVES, id: 'l2', to: person('Cora'), title: 'x', pressedAt: today(10, 43), canCancel: false }], moreLeaving: 4, none: [NEW], waitsNone: 8, moreNone: 7 },
    { online: false, notices: [notice({ kind: 'offline', text: 'Offline. Trying again on its own.' })] })
  assert.equal(w.words(), `Offline. Trying again on its own.Leaves when connected${T}Ben \u00b7 you pressed Send at 10:42CancelxCora \u00b7 you pressed Send at 10:43and 4 moreNo project yet8Colours of the new shopNew from Ben \u00b7 10:31choose a projectand 7 more`)
  await w.click('Cancel')
  assert.deepEqual(w.asked, [['cc.cancel', { id: 'l1' }]])
})

test('one that the service never takes: its text, what may happen, and Stop trying', async () => {
  const stuck = 'The service does not take this message. If you stop and send it again, Ben may get it twice.'
  w.texts.l1 = 'Its text'
  await list({ leaving: [{ ...LEAVES, canCancel: false, stuck }] })
  assert.equal(w.words(), `Leaves when connectedTo Ben${T}Its text${stuck}Stop trying`)
  await w.click('Stop trying')
  assert.deepEqual(w.asked, [['cc.stop', { id: 'l1' }]])
})

test('another recovery code is another press', async () => {
  await w.show({}, { notices: [notice({ kind: 'recovery_code', act: 'saved', code: 'AAA' })] })
  w.view = { ...w.view!, notices: [notice({ kind: 'recovery_code', act: 'saved', code: 'BBB' })] }
  await w.read()
  await w.click('I saved it')
  assert.deepEqual(w.asked, [])
  await w.click('I saved it')
  assert.deepEqual(w.asked, [['cc.saved', { code: 'BBB' }]])
})

test('the cards of the agents\u2019 files', async () => {
  w.answer = (n) => (n === 'cc.setup' ? { did: { ok: true }, ruleToDelete: null, kept: [] } : { ok: true })
  await w.show({}, { setup: { ...READY, card: 'setup' } })
  w.says('Let your agents write to your team', 'The program runs with /usr/bin/node.')
  await w.click('Not now')
  assert.deepEqual(w.asked.pop(), ['cc.later', { card: 'setup' }])
  await w.show({}, { setup: { ...READY, card: 'setup', notes: [{ path: '~/a', why: 'Another program put a folder there.', folder: true }] } })
  w.says('Nothing was written. One of the folders cannot be used:~/aAnother program put a folder there.')
  await w.show({}, { setup: { ...READY, card: 'setup', notes: [{ path: '/x', why: 'That Node did not answer as version 22 or later. This one is next.', folder: false }] } })
  w.says('This one is next.')
  w.not('Nothing was written.')
  await w.show({}, { setup: { ...READY, card: 'update' } })
  await w.click('Update')
  assert.deepEqual(w.asked.pop(), ['cc.setup', { act: 'update', seen: 'set' }])
  await w.show({}, { setup: { ...READY, card: 'rule' } })
  w.says('Your agents are ready', RULE, 'Choose Yes, never \u201cdon\u2019t ask again\u201d:orca-ide orchestration check --terminal ...For an agent that coordinates a Run, it also has --run and an id.')
  await w.click('Copy rule')
  assert.deepEqual(w.copied, [RULE])
  clipboard = false
  await w.click('Copy rule')
  w.says('Could not copy. The text is selected: copy it with your keyboard.')
  assert.equal(w.page.selected.at(-1)?.textContent, RULE)
  await w.click('Keep asking')
  assert.deepEqual(w.asked.pop(), ['cc.later', { card: 'rule' }])
})

test('a refused clipboard: the older way puts the exact text there, and the page says nothing', async () => {
  const sets: [string, string][] = []
  let kept = 0
  const event = () => w.page.event('copy', { clipboardData: { setData: (type: string, text: string) => sets.push([type, text]) }, preventDefault: () => { kept++ } })
  const was = w.page.document.execCommand
  const browser = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!
  const chosen = w.page.selected.length
  clipboard = false
  try {
    w.page.document.execCommand = (name) => { if (name === 'copy') event(); return name === 'copy' }
    await w.show({}, { setup: { ...READY, card: 'rule' } })
    clipboard = true
    await w.click('Copy rule')
    assert.deepEqual([sets, w.copied], [[], [RULE]], 'the older way only after a refusal')
    clipboard = false
    w.copied.length = 0
    await w.click('Copy rule')
    assert.deepEqual([sets, kept, w.copied], [[['text/plain', RULE]], 1, []], 'without `preventDefault` the browser copies the selection instead')
    w.not('Could not copy.')
    assert.equal(w.page.selected.length, chosen)
    // The person's own copy, of anything else on the page, is theirs
    event()
    assert.deepEqual([sets.length, kept], [1, 1])

    const refusals: (() => boolean)[] = [() => false, () => true, () => { event(); return false }, () => { throw new Error('no') }]
    for (const [i, refuse] of refusals.entries()) {
      w.page.document.execCommand = refuse
      await w.click('Copy rule')
      w.says('Could not copy. The text is selected: copy it with your keyboard.')
      assert.equal(w.page.selected.length, chosen + i + 1)
      const n = sets.length
      event()
      assert.equal(sets.length, n, 'nothing stays listening')
    }
    w.page.document.execCommand = () => { event(); return true }
    await w.click('Copy rule')
    w.not('Could not copy.')
    // A page that has no clipboard at all
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} })
    sets.length = 0
    await w.click('Copy rule')
    assert.deepEqual(sets, [['text/plain', RULE]])
  } finally {
    Object.defineProperty(globalThis, 'navigator', browser)
    w.page.document.execCommand = was
  }
})

test('the notices, each with its button', async () => {
  const other = 'Another Orca on this computer already serves your agents. Hand messages over from there.'
  await w.show({}, {
    notices: [
      notice({ kind: 'refused', id: 'refused 1', text: 'A message was refused at 11:31.', act: 'dismiss' }), notice({ kind: 'hidden_change', text: 'hidden', act: 'check' }),
      notice({ kind: 'bad_key', text: 'bad', act: 'repair', press: 'k', more: 'Only owners see this button.' }), notice({ kind: 'other_orca', text: other }), notice({ kind: 'recovery_code', act: 'saved', code: 'CODE' }),
    ],
  })
  await w.click('Dismiss')
  await w.click('Check again')
  await w.click('Repair the team key')
  await w.click('Copy code')
  await w.click('I saved it')
  assert.deepEqual(w.asked, [
    ['cc.dismiss', { id: 'refused 1' }], ['cc.check', {}], ['cc.act', { act: 'repair', target: null, press: 'k', typed: null, days: null }], ['cc.saved', { code: 'CODE' }],
  ])
  assert.deepEqual(w.copied, ['CODE'])
  const plain = w.place().all.filter((e: FakeElement) => e.className === 'note').map((e: FakeElement) => e.textContent)
  assert.deepEqual(plain, [other])
})

test('in the team with no key: only that, and its copy goes after a question', async () => {
  const text = 'It cannot read or send.'
  await w.show({}, { online: false, notices: [notice({ kind: 'no_keys', text, act: 'erase', press: 'e' })] })
  assert.equal(w.words(), text + 'Delete this copy')
  await w.click('Delete this copy')
  await w.click('Delete this copy')
  assert.deepEqual(w.asked, [['cc.erase', { press: 'e' }]])
})
