import '../test-support/no-network'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { button, press, type, type FakeElement } from '../test-support/dom'
import { EMPTY, READY, notice, person, sent, settle, today, w } from '../test-support/panel'
import type { Choice, Choices, Did, RowView, Rows, Talk } from './requests'
import type { DraftView, HandView, SetupView, View } from './view'

const T = 'Status of an unpaid invoice'
const Q = 'Hi Ben, which status does the API return for an unpaid invoice older than 30 days?'
const A = 'It returns "overdue". The field due_since holds the date it became overdue.'
const D = 'Thanks. Is due_since in UTC, or in the time zone of the shop?'
const SAID = 'This changed while you were looking. Read it again.'
const LOST = 'An agent that already has a message of this conversation can no longer read or answer it.'
type Item = Talk['items'][number]
const item = (o: Partial<Item>): Item => ({
  id: 'm1', mine: true, from: person('Ana'), at: today(10, 20), counts: { lines: 1, characters: 80, bytes: 80 }, closed: null, read: null, canHand: false, press: null, state: 'answered', by: null, waits: null, hand: null, ...o,
})
const asked = (o: Partial<Item> = {}) => item({ press: 'del m1', by: { agent: 'COORDINATOR', place: null }, ...o })
const handing = (o: Partial<HandView> = {}): HandView => ({
  orphan: null, alike: null, failed: null, ...o,
})
const answered = (o: Partial<Item> = {}) => item({ id: 'm2', mine: false, from: person('Ben'), at: today(10, 42), canHand: true, state: 'received', ...o })
const waits = (o: Partial<HandView> = {}, i: Partial<Item> = {}) => answered({ hand: handing(o), ...i })
const read = (place = 'main') => ({ by: 'COORDINATOR', place, at: today(10, 43) })
const draft = (o: Partial<DraftView> = {}): DraftView => ({
  id: 'd1', to: person('Ben'), counts: { lines: 1, characters: 60, bytes: 60 }, why: null, canSend: true, until: null, agent: 'COORDINATOR', place: 'main', at: today(10, 44), ...o,
})
const agent = (o: Partial<RowView> = {}): RowView => ({ terminal: 't1', name: 'COORDINATOR', where: 'main', state: 'idle', since: null, coordinator: true, off: null, press: 'p ' + (o.terminal ?? 't1'), ...o })
const listed = (rows: RowView[], o: Partial<Rows> = {}): Rows => ({ project: 'acme-shop', title: T, rows, chosen: null, gone: null, cut: false, ...o })
const choice = (name: string, agents: number, o: Partial<Choice> = {}): Choice => ({ id: 'id ' + name, name, folder: null, agents, press: 'c ' + name, ...o })
const choices = (projects: Choice[], o: Partial<Choices> = {}): Choices => ({ projects, now: null, held: false, cut: false, ...o })
const talkOf = (items: Item[], o: Partial<Talk> = {}): Talk => ({ title: T, told: o.title === undefined ? T : o.title, person: person('Ben'), project: 'acme-shop', drafts: [], leaving: [], more: false, say: null, items, ...o })
const TOP = `Back to History${T}acme-shop \u00b7 with Ben`
const MINE = `You10:20${Q}Written by your agent COORDINATOR, sent by you \u00b7 answeredDelete for both`

let talk: Talk
let press_: (name: string, input: any) => unknown = () => ({ ok: true })
async function open(t: Talk, o: Partial<View> = {}) {
  talk = t
  await w.show({}, o)
  await w.tab('History')
  await w.click('list')
}
/** What the worker answers from now on */
const now = async (t: Talk, o: Partial<View> = {}) => { talk = t; await w.show({}, o) }
const field = () => w.place().all.find((e) => e.tagName === 'TEXTAREA')
const cards = () => w.place().all.filter((e) => /^card( |$)/.test(e.className))

after(async () => {
  await w.show()
  await w.tab('Projects')
  await w.show({}, { screen: 'closed', team: null, projects: null })
})
beforeEach(async () => {
  await import('./panel')
  await w.show()
  await w.tab('Projects')
  await w.show({}, { screen: 'closed', team: null, projects: null })
  press_ = () => ({ ok: true })
  Object.assign(w, { asked: [], texts: { m1: Q, m2: A, m3: 'Older', d1: D }, rows: {}, choices: null, stuck: [], runs: 0 })
  w.answer = (name, i) => (name === 'cc.history' ? { items: [sent({ title: 'list' })], before: null, say: null, here: false } : name === 'cc.conversation' ? talk : name === 'cc.changes' ? { items: [], before: null } : press_(name, i))
})

test('an answer to hand over, to the one that asked (74A)', async () => {
  w.rows.m2 = listed([agent()], { chosen: 't1' })
  await open(talkOf([asked(), waits()]))
  assert.equal(w.words(), `${TOP}${MINE}Ben10:42${A}Hand over to COORDINATORIt asked the question, in main \u00b7 idleChoose another agent of acme-shopSet aside, without handing overChange project`)
  assert.equal(w.place().all.find((e) => e.tagName === 'STRONG')?.textContent, 'acme-shop')
  assert.deepEqual(cards().map((e) => e.className), ['card me', 'card'])
  const change = button(w.place(), 'Change project')
  assert.equal(change.className, 'lk')
  await w.click('Hand over to COORDINATOR')
  assert.deepEqual(w.of('cc.hand'), [{ message: 'm2', terminal: 't1', press: 'p t1' }])
})

test('the first message of the other person: the project first, and it hands nothing over (75A)', async () => {
  w.choices = choices([choice('acme-shop', 2), choice('acme-billing', 1), choice('acme-mobile', 0)])
  await open(talkOf([waits()], { title: 'Colours of the new shop', project: null }))
  assert.equal(w.words(), `Back to HistoryColours of the new shopNo project yet \u00b7 with BenBen10:42${A}Which project is this about?Only you see it. Nothing is handed over yet.`
    + 'acme-shop2 agents openChooseacme-billing1 agent openChooseacme-mobileno agent openChooseSet aside, without handing over')
  assert.ok(cards()[0].textContent.includes('Which project is this about?'))
  // The list is drawn for the project from then on, and only then
  press_ = (name) => {
    if (name === 'cc.project') {
      talk = talkOf([waits()])
      w.rows.m2 = listed([agent({ state: 'working' })])
    }
    return { ok: true }
  }
  await w.click('Choose acme-shop')
  await settle()
  assert.deepEqual(w.of('cc.project'), [{ conversation: 'c1', project: 'id acme-shop', press: 'c acme-shop' }])
  assert.deepEqual(w.of('cc.hand'), [])
  w.says('Hand over to an agent of acme-shopCOORDINATORmain \u00b7 working')
  w.not('Which project is this about?')
  await w.click('Hand over to COORDINATOR in main')
  assert.deepEqual(w.of('cc.hand'), [{ message: 'm2', terminal: 't1', press: 'p t1' }])
})

test('only the agents of the project, and the question beside them (76A)', async () => {
  w.rows.m2 = listed([agent({ state: 'working' }), agent({ terminal: 't2', name: 'Buttons and colours', coordinator: false })], { chosen: 't1' })
  await open(talkOf([asked(), waits()]))
  await w.click('Choose another agent of acme-shop')
  assert.equal(w.words(), `${TOP}${MINE}Ben10:42${A}Hand over to an agent of acme-shopCOORDINATORmain \u00b7 workingIt reads after this turn.Hand over`
    + 'Buttons and coloursmain \u00b7 idleHand overSet aside, without handing overIs it about another project?Change project')
  assert.equal(button(w.place(), 'Change project').className, 'b')
  await w.click('Set aside, without handing over')
  assert.deepEqual(w.of('cc.aside'), [{ id: 'm2' }])
  assert.deepEqual(w.of('cc.hand'), [])
})

test('a draft at the end of its conversation (77A)', async () => {
  await open(talkOf([asked(), answered({ read: read(), canHand: false })], { drafts: [draft()] }))
  assert.equal(w.words(), `${TOP}${MINE}Ben10:42${A}Read by your agent COORDINATOR, in main \u00b7 10:43Not sent yetto BenWritten by your agent COORDINATOR, in main${D}SendEditDiscardChange project`)
  assert.deepEqual(cards().map((e) => e.className), ['card me', 'card', 'card me'])
  await w.click('Send')
  assert.deepEqual(w.of('cc.send'), [{ draft: 'd1', press: 't ' + D, text: null }])
})

test('handed over and not read: who has it, why, and handing over again (80)', async () => {
  const has = { by: 'COORDINATOR', place: 'main', note: 'It reads after this turn.' }
  w.rows.m2 = listed([agent()], { chosen: 't1' })
  await open(talkOf([asked(), answered({ waits: has })]))
  assert.equal(w.words(), `${TOP}${MINE}Ben10:42${A}COORDINATOR, in main, has not read it yet.It reads after this turn.Hand over againChange project`)
  await now(talkOf([asked(), answered({ waits: { ...has, note: null } })]))
  w.says('has not read it yet.Hand over again')
  await w.click('Hand over again')
  w.says('Hand over to COORDINATORIt asked the question, in main \u00b7 idle')
  assert.deepEqual(w.of('cc.hand'), [])
  await w.click('Hand over to COORDINATOR')
  assert.deepEqual(w.of('cc.hand'), [{ message: 'm2', terminal: 't1', press: 'p t1' }])
  w.says('Hand over again')
  // Out of its project nobody may have it
  await now(talkOf([answered()], { project: null }))
  w.not('Hand over')
})

test('an agent of another project is named with its whole place, and one that nobody knows is not named (82, 83)', async () => {
  await open(talkOf([asked({ by: { agent: 'COORDINATOR', place: 'acme-billing \u00b7 main' } }), answered({ canHand: false, read: read('acme-billing \u00b7 main') })]))
  w.says('Written by your agent COORDINATOR, in acme-billing \u00b7 main, sent by you \u00b7 answered', 'Read by your agent COORDINATOR, in acme-billing \u00b7 main \u00b7 10:43')
  await now(talkOf([asked({ by: null, state: 'delivered' })]))
  assert.equal(w.words(), `${TOP}You10:20${Q}Sent by you \u00b7 deliveredDelete for bothChange project`)
})

test('a draft that begins a conversation: its project stays its agent\u2019s, and its page closes once it is sent (85)', async () => {
  // Its page is known by the draft's own id
  w.texts.c1 = D
  const one = draft({ id: 'c1' })
  await open(talkOf([], { title: 'Dates in the invoice file', project: 'acme-billing', drafts: [one] }))
  assert.equal(w.words(), `Back to HistoryDates in the invoice fileacme-billing \u00b7 with BenNot sent yetto BenWritten by your agent COORDINATOR, in main${D}SendEditDiscard`)
  assert.deepEqual(w.of('cc.conversation').map((i) => i.older), [0], 'the service is not asked about a draft')
  await now(talkOf([], { title: 'Dates in the invoice file', project: null, drafts: [draft({ id: 'c1', agent: null, place: null })] }))
  assert.equal(w.words(), `Back to HistoryDates in the invoice fileNo project yet \u00b7 with BenNot sent yetto Ben${D}SendEditDiscard`)
  press_ = () => { talk = talkOf([]); return { ok: true } }
  await w.click('Send')
  await settle()
  w.says('Search', 'list')
})

test('no agent of the project is open (86)', async () => {
  const no = 'No agent of acme-shop is open. Open one and it shows up here.'
  w.rows.m2 = listed([])
  await open(talkOf([asked(), waits()]))
  assert.equal(w.words(), `${TOP}${MINE}Ben10:42${A}${no}Set aside, without handing overIs it about another project?Change project`)
  for (const other of [listed([], { cut: true }), listed([], { gone: 'acme-shop \u00b7 main' })]) {
    w.rows.m2 = other
    await now(talk)
    w.not(no)
  }
  w.rows.m2 = listed([])
  await now(talk, { setup: { ...READY, state: 'none', hand: false, rule: null } })
  w.not(no)
  w.says('Your agents cannot read messages yet.')
})

test('Change project: in the message that waits, and back again (87)', async () => {
  w.rows.m2 = listed([agent()])
  await open(talkOf([asked(), waits()]))
  await w.click('Change project')
  await settle()
  const none = `${TOP}${MINE}Ben10:42${A}Which project is this about?No other project is in Orca. Add one and it shows up here.Keep acme-shopSet aside, without handing over`
  assert.equal(w.words(), none)
  w.choices = choices([choice('acme-billing', 1), choice('acme-docs', 0)], { cut: true, now: { name: 'acme-shop' } })
  await now(talk)
  assert.equal(w.words(), `${TOP}${MINE}Ben10:42${A}Which project is this about?acme-billing1 agent openChooseacme-docsno agent openChooseSome projects are not in this list.Keep acme-shopSet aside, without handing over`)
  w.choices = choices([], { cut: true })
  await now(talk)
  w.says('Some projects are not in this list.')
  w.not('No other project')
  assert.deepEqual(w.of('cc.project'), [])
  await w.click('Keep acme-shop')
  w.says('Hand over to an agent of acme-shop', 'Is it about another project?')
  assert.deepEqual(w.of('cc.project'), [])
})

test('Change project while an agent has a message says first what it takes away', async () => {
  w.choices = choices([choice('acme-billing', 1)], { held: true, now: { name: 'acme-shop' } })
  await open(talkOf([asked(), answered({ read: read(), canHand: false })]))
  await w.click('Change project')
  await settle()
  assert.equal(w.words(), `${TOP}${MINE}Ben10:42${A}Read by your agent COORDINATOR, in main \u00b7 10:43Which project is this about?${LOST}acme-billing1 agent openChooseKeep acme-shop`)
  press_ = () => { talk = talkOf([asked()], { project: 'acme-billing' }); return { ok: true } }
  await w.click('Choose acme-billing')
  await settle()
  assert.equal(w.of('cc.project').length, 1)
  w.says('acme-billing \u00b7 with Ben')
  w.not('Which project')
})

test('a conversation with no project that an agent already has (90)', async () => {
  w.choices = choices([choice('acme-shop', 2), choice('acme-billing', 1)], { held: true })
  await open(talkOf([answered({ read: read('acme-shop \u00b7 main') })], { title: 'Colours of the new shop', project: null }))
  assert.equal(w.words(), `Back to HistoryColours of the new shopNo project yet \u00b7 with BenBen10:42${A}Read by your agent COORDINATOR, in acme-shop \u00b7 main \u00b7 10:43`
    + `Which project is this about?${LOST}acme-shop2 agents openChooseacme-billing1 agent openChoose`)
  assert.deepEqual(cards().map((e) => e.className), ['card', 'card rows'])
})

test('two projects of one name show where each one is, also to who does not see the page', async () => {
  w.choices = choices([choice('acme-shop', 1, { id: 'a', folder: '~/a/acme-shop' }), choice('acme-shop', 0, { id: 'b', folder: '~/b/acme-shop' })])
  await open(talkOf([waits()], { project: null }))
  w.says('acme-shop~/a/acme-shop1 agent openChooseacme-shop~/b/acme-shopno agent openChoose')
  await w.click('Choose acme-shop, in ~/b/acme-shop')
  assert.equal(w.of('cc.project')[0].project, 'b')
})

test('a message that waits for a connection is at the end of its conversation too (88)', async () => {
  const l = { id: 'l1', to: person('Ben'), title: T, pressedAt: today(10, 51), canCancel: true, stuck: null }
  await open(talkOf([asked()], { leaving: [l] }), { online: false })
  assert.equal(w.words(), `${TOP}${MINE}Leaves when connected${T}Ben \u00b7 you pressed Send at 10:51CancelChange project`)
  await w.click('Cancel the message to Ben')
  assert.deepEqual(w.of('cc.cancel'), [{ id: 'l1' }])
  w.texts.l1 = 'Stuck text'
  const stuck = 'The service does not take this message. If you stop and send it again, Ben may get it twice.'
  await now(talkOf([asked()], { leaving: [{ ...l, canCancel: false, stuck }] }))
  w.says(`To Ben${T}Stuck text${stuck}Stop trying`)
  await w.click('Stop trying')
  assert.deepEqual(w.of('cc.stop'), [{ id: 'l1' }])
})

test('a draft and two messages to hand over in one conversation: the project is asked once, by the newest', async () => {
  const two = [waits({}, { id: 'm3', at: today(10, 30) }), waits()]
  w.choices = choices([choice('acme-shop', 1)])
  await open(talkOf(two, { project: null, drafts: [draft()] }))
  assert.equal(w.words().split('Which project is this about?').length, 2)
  assert.ok(cards()[1].textContent.includes('Which project is this about?'))
  assert.deepEqual(w.buttons(), ['Back to History', 'Set aside, without handing over', 'Choose', 'Set aside, without handing over', 'Send', 'Edit', 'Discard'])
  w.rows.m2 = w.rows.m3 = listed([agent()])
  await now(talkOf(two, { drafts: [draft()] }))
  assert.equal(w.words().split('Hand over to an agent of acme-shop').length, 3)
  assert.equal(w.words().split('Is it about another project?').length, 2)
})

test('once another project is chosen no agent of the one before is on the page, not even for a moment', async () => {
  w.rows.m2 = listed([agent()])
  w.choices = choices([choice('acme-billing', 1)])
  await open(talkOf([waits()]))
  await w.click('Change project')
  await settle()
  const was = w.answer
  // The conversation is slow to come again
  w.answer = (name, i) => (name === 'cc.conversation' ? new Promise(() => {}) : was(name, i))
  await w.click('Choose acme-billing')
  assert.equal(w.of('cc.project').length, 1)
  assert.ok(!w.buttons().includes('Hand over'), w.words())
})

test('a change that comes while the conversation is read is read too', async () => {
  await open(talkOf([asked()]))
  const was = w.answer
  let late: (v: unknown) => void = () => {}
  w.answer = (name, i) => (name === 'cc.conversation' ? new Promise((r) => { late = r }) : was(name, i))
  await w.read()
  await w.read()
  w.answer = was
  late(talk)
  talk = talkOf([asked(), answered()])
  await settle(10)
  w.says(A)
})

test('a press on a row of the project before is refused and said', async () => {
  w.rows.m2 = listed([agent()])
  await open(talkOf([waits()]))
  press_ = (): Did => ({ ok: false, say: SAID, marked: null })
  await w.click('Hand over to COORDINATOR in main')
  w.says(SAID)
  w.choices = choices([choice('acme-billing', 1)])
  await w.click('Change project')
  await settle()
  await w.click('Choose acme-billing')
  assert.equal(w.words().split(SAID).length, 3, 'one by the message, and one by the choice')
  await w.click('Keep acme-shop')
  assert.equal(w.words().split(SAID).length, 2)
})

test('what the page lists is asked for again after 10 seconds, and by nothing once the tab is left', async (t) => {
  w.rows.m2 = listed([agent()])
  await open(talkOf([waits()]))
  const n = () => w.of('cc.conversation').length
  const go = await later(t)
  await go(5)
  const before = n()
  // The reading that plans it
  const reading = w.read()
  await go(5)
  await reading
  assert.equal(n(), before + 1)
  await go(9_990)
  assert.equal(n(), before + 1)
  await go(20)
  assert.equal(n(), before + 2)
  // Read again in between: one plan, not two
  await go(6_000)
  const again = w.read()
  await go(5)
  await again
  await go(5_000)
  assert.equal(n(), before + 3)
  // A draft that may leave again at some moment
  talk = talkOf([asked()], { drafts: [draft({ canSend: false, until: new Date(Date.now() + 3_000).toISOString() })] })
  await go(6_000)
  const planned = n()
  await go(3_100)
  assert.equal(n(), planned + 1)
  talk = talkOf([waits()])
  await go(10_000)
  const last = n()
  press(button(w.page.body, 'Team'))
  await go(1)
  await go(30_000)
  assert.equal(n(), last)
})

/** Time goes by when the test says so, `date` too. What was planned before is dropped: another tab clears it, and this one is read again by its own press. */
async function later(t: any, date = false) {
  await w.tab('Team')
  t.mock.timers.enable({ apis: ['setTimeout', ...(date ? ['Date'] : [])], now: Date.now() })
  press(button(w.page.body, 'History'))
  return async (ms: number) => { t.mock.timers.tick(ms); for (let i = 0; i < 80; i++) await Promise.resolve() }
}
const older = () => w.of('cc.conversation').filter((i) => i.older === 1).length

test('older messages that did not come: said once, the page holds still, and they are asked for later', async (t) => {
  const why = 'Too many requests. Try again at 11:20.'
  let fail = true
  w.rows.m2 = listed([agent()])
  const was = w.answer
  w.answer = (name, i) => (name !== 'cc.conversation' ? was(name, i) : i.older === 0 ? talkOf([waits()], { more: true }) : fail ? talkOf([waits()], { more: true, say: why }) : talkOf([item({ id: 'm3' }), waits()]))
  await open(talk)
  const go = await later(t, true)
  void w.read()
  await go(5)
  w.says(why)
  const [n, all] = [older(), w.of('cc.conversation').length]
  for (let i = 0; i < 5; i++) {
    await go(10_000)
    w.says(why)
  }
  assert.equal(older(), n)
  assert.ok(w.of('cc.conversation').length >= all + 5)
  // The person's own scroll asks sooner, and by itself it is once a minute
  w.place().dispatch('scroll')
  await go(1)
  assert.equal(older(), n + 1)
  w.place().dispatch('scroll')
  await go(1)
  assert.equal(older(), n + 1)
  fail = false
  await go(59_000)
  w.says(why)
  await go(11_000)
  w.says('Older')
  w.not(why)
})

test('one reading that fails is not the last one', async (t) => {
  w.rows.m2 = listed([])
  await open(talkOf([waits()]))
  const was = w.answer
  w.answer = (name, i) => { if (name === 'cc.conversation') throw new Error('no'); return was(name, i) }
  // Also the one that would plan the next
  const go = await later(t)
  await go(5)
  w.answer = was
  w.rows.m2 = listed([agent()])
  await go(10_010)
  w.says('Hand over to an agent of acme-shop')
})

test('a conversation whose messages left the disk brings them, also with a draft of an answer in it', async () => {
  const was = w.answer
  let come = false
  w.answer = (name, i) => {
    if (name !== 'cc.conversation') return was(name, i)
    come ||= i.older === 1
    return talkOf(come ? [waits()] : [], { drafts: [draft()] })
  }
  await open(talk)
  w.says(A, 'Not sent yet')
  assert.equal(older(), 1)
})

test('set aside after handing over again failed: its agents leave the page, and so they do when it closes', async () => {
  w.rows.m2 = listed([agent()])
  await open(talkOf([answered()]))
  await w.click('Hand over again')
  await now(talkOf([waits()]))
  press_ = () => { talk = talkOf([answered()]); return { ok: true } }
  await w.click('Set aside, without handing over')
  await settle()
  w.not('Hand over to an agent')
  await w.click('Hand over again')
  w.says('Hand over to an agent')
  await now(talkOf([answered({ closed: 'No key.', canHand: false })]))
  w.not('Hand over')
})

test('while the project is chosen no message offers its agents', async () => {
  w.rows = { m2: listed([agent()]), m3: listed([agent()]) }
  await open(talkOf([waits(), waits({}, { id: 'm3' })]))
  assert.equal(w.words().split('Hand over to an agent of').length, 3)
  w.choices = choices([choice('acme-billing', 1)])
  await w.click('Change project')
  await settle()
  w.not('Hand over')
  assert.equal(w.words().split('Which project').length, 2)
})

test('leaving a conversation forgets what was said in it, and in no other', async () => {
  press_ = (name) => ({ ok: name !== 'cc.send', say: 'Not sent.', marked: null })
  const one = { drafts: [draft()] }
  talk = talkOf([asked()], one)
  await w.show({}, { projects: { ...EMPTY, none: [{ id: 'c1', title: 'mine', person: person('Ben'), what: 'wrote', agent: null, at: today(10, 0), state: 'send' }], waitsNone: 1 } })
  await w.click('mine')
  await w.click('Send')
  w.says('Not sent.')
  await w.tab('History')
  talk = talkOf([asked({ id: 'm9' })], { drafts: [draft({ id: 'd9' })] })
  await w.click('list')
  await w.click('Back to History')
  talk = talkOf([asked()], one)
  await w.tab('Projects')
  w.says('Not sent.')
  await w.click('Back to Projects')
  await w.click('mine')
  w.not('Not sent.')
})

test('what changes under the pointer takes no press for a moment: another press of the same agent, project or text', async () => {
  w.rows.m2 = listed([agent()])
  await open(talkOf([waits()], { drafts: [draft()] }))
  const quick = async (name: string) => { press(button(w.place(), name)); await settle() }
  // Drawn again with what it says now, and no time gone by
  w.rows.m2 = listed([agent({ press: 'p new' })])
  await w.read()
  await quick('Hand over to COORDINATOR in main')
  assert.deepEqual(w.of('cc.hand'), [])
  w.choices = choices([choice('acme-billing', 1)])
  await w.click('Change project')
  await settle()
  w.wait()
  w.choices = choices([choice('acme-billing', 1, { press: 'c new' })])
  await w.read()
  await quick('Choose acme-billing')
  assert.deepEqual(w.of('cc.project'), [])
  await w.click('Edit')
  press_ = (): Did => ({ ok: false, say: 'Codes.', marked: 'x[U+200B]' })
  press(button(w.place(), 'Send'))
  await settle()
  await quick('Send')
  assert.equal(w.of('cc.send').length, 1)
  w.wait()
  await quick('Send')
  assert.equal(w.of('cc.send').length, 2)
})

test('the projects are read again too while they are on the page, and by nothing while it is hidden', async (t) => {
  w.choices = choices([])
  await open(talkOf([answered()], { project: null }))
  const go = await later(t)
  void w.read()
  await go(5)
  w.choices = choices([choice('acme-billing', 1)])
  await go(10_010)
  w.says('acme-billing')
  const n = w.of('cc.conversation').length
  Object.assign(document, { visibilityState: 'hidden' })
  await go(30_000)
  Object.assign(document, { visibilityState: 'visible' })
  assert.equal(w.of('cc.conversation').length, n)
})

test('agents and projects that open meanwhile go after those on the page', async () => {
  const order = (says: string[]) => { const all = w.words(); const at = says.map((s) => all.indexOf(s)); assert.ok(at.every((n, i) => n >= 0 && (i === 0 || n > at[i - 1])), all) }
  w.rows.m2 = listed([agent({ name: 'One' }), agent({ terminal: 't2', name: 'Two' })])
  await open(talkOf([waits()]))
  w.rows.m2 = listed([agent({ terminal: 't3', name: 'Three' }), agent({ terminal: 't2', name: 'Two' }), agent({ name: 'One' })])
  await now(talk)
  order(['One', 'Two', 'Three'])
  w.choices = choices([choice('acme-billing', 1), choice('acme-docs', 0)])
  await w.click('Change project')
  await settle()
  w.choices = choices([choice('acme-mobile', 2), choice('acme-docs', 1), choice('acme-billing', 0)])
  await now(talk)
  order(['acme-billing', 'acme-docs', 'acme-mobile'])
  // Asked again, the order is the worker's
  await w.click('Keep acme-shop')
  await settle()
  await w.click('Change project')
  await settle()
  order(['acme-mobile', 'acme-docs', 'acme-billing'])
})

test('what a refused choice said goes when the question does', async () => {
  w.choices = choices([choice('acme-billing', 1)])
  await open(talkOf([waits()], { project: null }))
  press_ = () => ({ ok: false, say: 'Not chosen.', marked: null })
  await w.click('Choose acme-billing')
  w.says('Not chosen.')
  await now(talkOf([waits()]))
  await w.click('Change project')
  await settle()
  w.says('Which project')
  w.not('Not chosen.')
})

test('with nothing else to read again, older messages that did not come are asked for once more a minute later', async (t) => {
  let fail = true
  const was = w.answer
  w.answer = (name, i) => (name !== 'cc.conversation' ? was(name, i) : i.older === 0 ? talkOf([asked()], { more: true }) : fail ? talkOf([asked()], { more: true, say: 'No.' }) : talkOf([item({ id: 'm3' }), asked()]))
  await open(talk)
  const go = await later(t, true)
  void w.read()
  await go(5)
  w.says('No.')
  fail = false
  await go(50_000)
  w.says('No.')
  await go(12_000)
  w.says('Older')
})

test('opened from the list: older messages come at the start of the page, and nothing is planned once its tab is left', async (t) => {
  const was = w.answer
  let [slow, end]: [boolean, (v: unknown) => void] = [false, () => {}]
  w.rows.m2 = listed([agent()])
  w.answer = (name, i) => (name !== 'cc.conversation' ? was(name, i) : slow ? new Promise((r) => { end = r }) : i.older === 0 ? talkOf([waits()], { more: true }) : talkOf([item({ id: 'm3' }), waits()], { more: true }))
  await w.show({}, { projects: { ...EMPTY, none: [{ id: 'c1', title: 'mine', person: person('Ben'), what: 'new', agent: null, at: today(10, 0), state: 'hand over' }], waitsNone: 1 } })
  await w.click('mine')
  const n = older()
  w.place().dispatch('scroll')
  await settle()
  assert.ok(older() > n)
  w.says('Older')
  // With a plan made, and in the middle of a reading
  for (const middle of [false, true]) {
    await w.tab('Team')
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const go = async (ms: number) => { t.mock.timers.tick(ms); for (let i = 0; i < 80; i++) await Promise.resolve() }
    slow = middle
    press(button(w.page.body, 'Projects'))
    await go(5)
    w.wait()
    press(button(w.page.body, 'Team'))
    await go(5)
    end(talkOf([waits()], { more: true }))
    slow = false
    await go(5)
    const all = w.asked.length
    await go(30_000)
    assert.equal(w.asked.length, all, String(middle))
    t.mock.timers.reset()
  }
})

test('a message that the service lost, and its draft of the same id: it can be sent again', async () => {
  await open(talkOf([asked({ state: 'not delivered' })], { drafts: [draft({ id: 'm1' })] }))
  await w.click('Send')
  assert.deepEqual(w.of('cc.send'), [{ draft: 'm1', press: 't ' + Q, text: null }])
})

test('after Stop trying its text is a draft again, on the same page, with its own press', async () => {
  w.texts.l1 = D
  w.stuck = ['l1']
  await open(talkOf([asked()], { leaving: [{ id: 'l1', to: person('Ben'), title: T, pressedAt: today(10, 51), canCancel: false, stuck: 'Not taken.' }] }))
  press_ = () => {
    w.stuck = []
    talk = talkOf([asked()], { drafts: [draft({ id: 'l1' })] })
    return { ok: true }
  }
  await w.click('Stop trying')
  await settle()
  await w.click('Send')
  assert.deepEqual(w.of('cc.send'), [{ draft: 'l1', press: 't ' + D, text: null }])
})

test('nothing is handed over while the title on the page is not the one that the agent would read', async () => {
  w.rows.m2 = listed([agent()], { title: null })
  await open(talkOf([waits()]))
  assert.ok(w.buttons().includes('-Hand over'))
  await now(talkOf([waits()], { title: null }))
  await w.click('Hand over to COORDINATOR in main')
  assert.equal(w.of('cc.hand').length, 1)
  // That of a draft is only on the page
  await now(talkOf([waits()], { title: 'Of a draft', told: null }))
  assert.ok(w.buttons().includes('Hand over'))
  // One of that id that somebody else sent is not on the page
  w.rows.m2 = listed([agent()], { title: 'Never shown' })
  await now(talkOf([waits()], { title: 'Of a draft', told: 'Never shown' }))
  assert.ok(w.buttons().includes('-Hand over'))
})

test('out of the team it is only read', async () => {
  w.choices = choices([choice('acme-shop', 1)])
  const team = { how: 'removed' as const, by: 'Ben', at: today(9, 0), copy: 'here' as const, stopped: null, press: 'g' }
  talk = talkOf([asked(), waits()], { project: null, drafts: [draft()] })
  await w.show({}, { screen: 'gone', team: null, projects: null, gone: team })
  await w.click('Read the history')
  await w.click('list')
  assert.deepEqual(w.buttons().filter((b) => !/^(Back to History|Delete this copy|Remove)/.test(b)), [])
  w.says(Q, A)
  w.not('Which project', 'Not sent yet')
})

test('markup in any value is only text', async () => {
  const bad = '<img src=x onerror=1>'
  w.texts = { m1: bad, m2: bad, d1: bad }
  w.choices = choices([choice(bad, 1, { folder: bad })])
  const who = person(bad)
  await open(talkOf([asked({ by: { agent: bad, place: bad } }), waits({ orphan: bad, alike: bad, failed: bad }, { from: who }), answered({ id: 'm3', waits: { by: bad, place: bad, note: bad } })],
    { title: bad, person: who, project: null, drafts: [draft({ to: who, agent: bad, place: bad, why: bad })] }))
  assert.equal(w.words().split(bad).length, 21)
  assert.ok(!w.place().all.some((e) => e.tagName === 'IMG'))
})

// The draft

test('Edit: exactly what is in the field, and hidden characters are shown first', async () => {
  await open(talkOf([asked()], { drafts: [draft()] }))
  await w.click('Edit')
  assert.equal(field()!.value, D)
  type(field()!, 'mine\u200b')
  // Another reading of the worker leaves it alone
  await now(talk)
  assert.equal(field()!.value, 'mine\u200b')
  press_ = (): Did => ({ ok: false, say: 'This text has hidden characters.', marked: 'mine[U+200B]' })
  await w.click('Send')
  assert.deepEqual(w.of('cc.send'), [{ draft: 'd1', press: 't ' + D, text: 'mine\u200b' }])
  assert.equal(field()!.value, 'mine[U+200B]')
  w.says('This text has hidden characters.')
  press_ = () => ({ ok: true })
  await w.click('Send')
  assert.equal(w.of('cc.send')[1].text, 'mine[U+200B]')
  await w.click('Edit')
  await w.click('Cancel')
  assert.equal(field(), undefined)
})

test('Edit: what leaves is what is in the field when Send is pressed, with no other drawing between', async () => {
  await open(talkOf([asked()], { drafts: [draft()] }))
  await w.click('Edit')
  type(field()!, 'my corrected text')
  press_ = (): Did => {
    type(field()!, 'my corrected text, and more')
    return { ok: false, say: 'Codes.', marked: 'my corrected text[U+200B]' }
  }
  await w.click('Send')
  assert.equal(w.of('cc.send')[0].text, 'my corrected text')
  assert.equal(field()!.value, 'my corrected text, and more')
  w.not('Codes.')
})

test('Edit: a moment without the team forgets nothing, and leaving the team, or the draft, does', async () => {
  await open(talkOf([asked()], { drafts: [draft()] }))
  const typed = async () => { await w.click('Edit'); type(field()!, 'mine') }
  await typed()
  for (const screen of ['locked', 'loading'] as const) await now(talk, { screen, team: null, projects: null })
  await now(talk)
  assert.equal(field()?.value, 'mine')
  await now(talkOf([asked()]))
  await now(talkOf([asked()], { drafts: [draft()] }))
  assert.equal(field(), undefined)
  await typed()
  await now(talk, { screen: 'closed', team: null, projects: null })
  await open(talkOf([asked()], { drafts: [draft()] }))
  assert.equal(field(), undefined)
})

test('Edit: runs that the page showed as a mark are counted under the field', async () => {
  w.runs = 2
  await open(talkOf([asked()], { drafts: [draft()] }))
  w.not('Long runs')
  await w.click('Edit')
  w.says('Long runs of spaces or empty lines: 2. They are shown whole here.')
})

test('a long text: how many lines it has, and its end first', async () => {
  const text = 'a line of a long text\n'.repeat(20)
  Object.assign(w.texts, { d1: text, m2: text })
  w.rows.m2 = listed([agent()])
  const counts = { lines: 20, characters: 440, bytes: 440 }
  await open(talkOf([waits({}, { counts })], { drafts: [draft({ counts })] }))
  w.says('20 lines. Scroll to the end to send.', '20 lines. Scroll to the end to hand over.')
  assert.deepEqual(w.buttons().filter((b) => b.startsWith('-')), ['-Hand over', '-Send'])
  for (const e of w.place().all.filter((x) => x.textContent === text)) {
    e.scrollTop = 300
    e.dispatch('scroll', true)
  }
  assert.deepEqual(w.buttons().filter((b) => b.startsWith('-')), [])
})

test('why a text came back is beside it, and Send says what it can', async () => {
  const why = 'Not sent. You reached 60 messages in one hour. You can send it again at 11:20.'
  await open(talkOf([asked()], { drafts: [draft({ why, canSend: false })] }))
  w.says(why)
  assert.ok(w.buttons().includes('-Send'))
  await now(talkOf([asked()], { drafts: [draft()] }))
  press_ = () => ({ ok: false, say: SAID, marked: null })
  w.texts.d1 = 'newer'
  await w.click('Send')
  w.says('newer', SAID)
})

// Handing over

test('what a press said leaves with what it was pressed on, and is said once', async () => {
  const say = 'Orca did not answer. Try again.'
  w.rows.m2 = listed([agent()])
  press_ = () => ({ ok: false, say, marked: null })
  await open(talkOf([waits()]))
  await w.click('Hand over to COORDINATOR in main')
  w.says(say)
  // The worker gives the same reason for the delivery
  await now(talkOf([waits({ failed: say })]))
  assert.equal(w.words().split(say).length, 2)
  await now(talkOf([answered()]))
  await now(talkOf([waits()]))
  w.not(say)
})

test('a tab that changes its name keeps its button', async () => {
  w.rows.m2 = listed([agent()], { chosen: 't1' })
  await open(talkOf([waits()]))
  const was = button(w.place(), 'Hand over to COORDINATOR')
  w.rows.m2 = listed([agent({ name: 'COORDINATOR 2' })], { chosen: 't1' })
  await now(talk)
  assert.equal(button(w.place(), 'Hand over to COORDINATOR 2'), was)
})

test('the one that asked is closed, and names that look alike', async () => {
  const alike = 'Two people in your team have names that look like Ben. This is the one who joined on 24 Dec.'
  w.rows.m2 = listed([agent({ terminal: 't2', name: 'Buttons and colours' })], { gone: 'acme-shop' })
  await open(talkOf([waits({ alike, orphan: 'The message it answers is no longer kept.', failed: 'COORDINATOR did not read it in 24 hours. Choose again.' }, { from: person('Ben', '7kq2') })]))
  w.says('Ben \u00b7 7kq2', alike, 'The message it answers is no longer kept.', 'did not read it in 24 hours', 'The coordinator that asked, in acme-shop, is closed. Choose another one, or open a new one and it shows up here.Hand over to an agent of acme-shop')
})

test('a message with no key is not handed over, and its project may still be chosen', async () => {
  const closed = 'This computer does not hold the key of this message yet. It opens by itself when the key arrives.'
  w.choices = choices([choice('acme-shop', 1)])
  await open(talkOf([waits({}, { closed, canHand: false })], { project: null }))
  assert.equal(w.words(), `Back to History${T}No project yet \u00b7 with BenBen10:42${closed}Which project is this about?Only you see it. Nothing is handed over yet.acme-shop1 agent openChoose`)
})

test('agents that cannot be handed to say why, and same looking ones since when', async () => {
  w.rows.m2 = listed([agent({ since: today(9, 12) }), agent({ terminal: 't2', state: 'waits', off: 'Answer its question first.' }), agent({ terminal: 't3', state: 'none', off: 'Orca cannot notify it.' })], { cut: true })
  await open(talkOf([waits()]))
  w.says('main \u00b7 idlesince 09:12', 'waits for youAnswer its question first.', 'no statusOrca cannot notify it.', 'Some agents are not in this list.')
  assert.deepEqual(w.buttons().slice(1, 4), ['Hand over', '-Hand over', '-Hand over'])
})

test('another Orca serves the agents: each row says it, since the notice is on the list', async () => {
  const off = 'Another Orca on this computer already serves your agents.'
  w.rows.m2 = listed([agent({ off })])
  await open(talkOf([waits()]), { notices: [notice({ kind: 'other_orca', text: off + ' Hand messages over from there.' })] })
  w.says(`main \u00b7 idle${off}`)
  assert.ok(w.buttons().includes('-Hand over'))
})

test('agents not set up: Set up shows its card before its press, and what failed is said', async () => {
  const off = 'Your agents cannot read messages yet.'
  w.rows.m2 = listed([agent({ off }), agent({ terminal: 't2', off })])
  const setup: SetupView = { ...READY, state: 'none', hand: false, rule: null, card: 'setup' }
  await open(talkOf([waits()]), { setup })
  assert.equal(w.words().split(off).length, 2)
  await w.click('Set up')
  assert.deepEqual(w.of('cc.setup'), [])
  w.says('It writes only here:~/a\n~/bThe program runs with /usr/bin/node.')
  press_ = () => ({ did: { ok: false, say: 'Second.', marked: null }, ruleToDelete: null, kept: [] })
  await w.click('Set up')
  assert.deepEqual(w.of('cc.setup'), [{ act: 'install', seen: 'set' }])
  w.says('Second.')
  await w.click('Not now')
  for (const state of ['no_node', 'update'] as const) {
    await now(talk, { setup: { ...setup, state } })
    await w.click('Set up')
    w.says('Update the agents\u2019 files')
    await w.click('Later')
  }
  await now(talk, { setup: { ...setup, state: 'unsupported', card: null } })
  w.says('Agents cannot use Craftar Communication on Windows yet. You can still read your messages here.')
  w.not(off)
  assert.ok(!w.buttons().includes('Set up'))
})

test('what is read stays where it was when older messages come, also with a new one in the same answer', async () => {
  let late: (v: unknown) => void = () => {}
  const first = talkOf([asked()], { more: true })
  const was = w.answer
  w.answer = (name, i) => (name === 'cc.conversation' && i.older === 1 ? new Promise((r) => { late = r }) : was(name, i))
  await open(first)
  const c = w.place()
  // Each message is 300 high, one after another, under a head of 100
  const mine = () => c.all.filter((e: FakeElement) => /^card( |$)/.test(e.className))
  const lay = () => { for (const e of mine()) if (!Object.hasOwn(e, 'laid')) Object.defineProperties(e, { laid: { value: true }, clientHeight: { value: 300 }, top: { get: () => 100 + 300 * mine().indexOf(e) - c.scrollTop } }) }
  lay()
  c.scrollTop = 150
  const at = mine()[0].getBoundingClientRect().top
  const one = mine()[0]
  late(talkOf([asked({ id: 'm3' }), asked(), answered()], { more: false }))
  await settle(20)
  lay()
  assert.equal(mine().length, 3)
  assert.equal(one.getBoundingClientRect().top, at)
  assert.equal(c.scrollTop, 450)
})
