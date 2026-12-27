import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { button, fakePage, press, type, type FakeElement } from '../test-support/dom'
import { WAIT, setClockForTests } from './press'
import type { Did, RowView, Rows, Text } from './requests'
import type { DraftView, HandView, Inbox, Notice, Sent, SetupView, View, Who } from './view'

const Q = 'Hi Ben, which status does the API return for an unpaid invoice?'
const A = 'It returns "overdue".'
const TITLE = 'Status of an unpaid invoice'
const today = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString() }
const person = (name: string, short: string | null = null): Who => ({ id: name, name, short })
const counts = (lines = 1) => ({ lines, characters: 60, bytes: 60 })
const none = { drafts: 0, leaving: 0, toHand: 0, withAgents: 0, waiting: 0, today: 0 }
const empty: Inbox = { drafts: [], leaving: [], toHand: [], withAgents: [], waiting: [], today: [], more: none }
const RULE = 'Bash(/home/ana/.local/share/craftar/communication/craftar-message read *)'
const ready: SetupView = { state: 'ready', hand: true, ours: true, node: '/usr/bin/node', folders: ['~/a', '~/b'], notes: [], rule: RULE, card: null, press: 'set' }
const draft = (o: Partial<DraftView> = {}): DraftView => ({
  id: 'd1', to: person('Ben'), reply: false, title: TITLE, by: 'COORDINATOR in acme-shop', counts: counts(), why: null, canSend: true, until: null, agent: 'COORDINATOR', place: 'main', at: today(10, 44), ...o,
})
const incoming = (o: Partial<HandView> = {}): HandView => ({
  id: 'm1', from: person('Ana'), title: TITLE, at: today(10, 42), counts: counts(), closed: null, orphan: null, alike: null, reply: false, failed: null, ...o,
})
const agent = (o: Partial<RowView> = {}): RowView => ({
  terminal: 't1', name: 'COORDINATOR', where: 'acme-api', state: 'idle', since: null, coordinator: true, off: null, press: 'p ' + (o.terminal ?? 't1') + (o.state ?? ''), ...o,
})
const listed = (...rows: RowView[]): Rows => ({ project: 'acme-shop', rows, chosen: null, gone: null, cut: false })
const sent = (o: Partial<Sent> = {}): Sent => ({ conversation: 'c1', person: person('Ben'), title: TITLE, state: 'delivered', at: today(10, 42), ...o })
const notice = (o: Partial<Notice>): Notice => ({ id: String(o.kind), kind: 'offline', title: null, text: '', more: null, act: null, press: null, code: null, ...o })

let clock = 10_000
setClockForTests(() => clock)
const page = fakePage()
const { body } = page
let view: View = { screen: 'loading', teamName: null, count: 0, online: false, say: null, notices: [], enter: null, inbox: null, projects: null, team: null, gone: null, setup: ready }
let texts: Record<string, string> = {}
let rows: Record<string, Rows> = {}
let asked: [string, any][] = []
let answer: (name: string, input: any) => unknown = () => ({ ok: true })
let copied: string[] = []
let clipboard = true
let runs = 0
const posted = new Map<string, () => void>()
const seen = (text: string): Text => ({ body: text, edit: text, counts: counts(), runs, press: 'h ' + text })
const request = async (name: string, input: any) => {
  if (name === 'cc.view') return structuredClone(view)
  if (name === 'cc.text') return input.id in texts ? seen(texts[input.id]) : null
  if (name === 'cc.rows') return rows[input.message] ?? listed()
  asked.push([name, input])
  return answer(name, input)
}
Object.assign(globalThis, { document: page.document, window: page.window, orca: { plugin: { request, on: (n: string, f: () => void) => { posted.set(n, f) } } } })
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (t: string) => { if (!clipboard) throw new Error('no'); copied.push(t) } } } })

const settle = () => new Promise((r) => setTimeout(r, 4))
async function show(i: Partial<Inbox>, o: Partial<View> = {}) {
  const inbox = { ...empty, ...i }
  view = {
    screen: 'team', teamName: 'acme', count: inbox.drafts.length + inbox.toHand.length, online: true, say: null, notices: [], enter: null, inbox, projects: null, team: null, gone: null, setup: ready, ...o,
  }
  posted.get('cc.changed')?.()
  await settle()
  clock += WAIT
}
const place = () => body.all.find((e) => e.className === 'c')!
const words = () => place().textContent
const says = (...all: string[]) => { for (const w of all) assert.ok(words().includes(w), `"${w}" in: ${words()}`) }
const not = (...all: string[]) => { for (const w of all) assert.ok(!words().includes(w), `not "${w}" in: ${words()}`) }
const buttons = () => place().all.filter((e) => e.tagName === 'BUTTON').map((e) => (e.disabled ? '-' : '') + e.textContent)
const click = async (w: string) => { press(button(place(), w)); await settle(); clock += WAIT }
const read = (w: string) => { const e = place().all.find((x) => x.className === 'msg' && x.textContent === w); assert.ok(e, w); return e }

after(() => show({}))
beforeEach(async () => {
  await import('./panel')
  ;[texts, rows, asked, copied, clipboard] = [{ d1: Q, m1: Q }, { m1: listed(agent()) }, [], [], true]
  answer = () => ({ ok: true })
  await show({})
})
const NOTHING = 'Nothing waits for you. Ask a coordinator to write to someone in your team, and the message shows up here for you to send.'

test('nothing waits', () => {
  assert.equal(words(), NOTHING)
  assert.deepEqual(buttons(), [])
})

test('four clicks from the question to the answer', async () => {
  // Ana sends
  await show({ drafts: [draft()] })
  assert.equal(words(), `To send1To Bennew${TITLE}Written by COORDINATOR in acme-shop${Q}SendEditDiscard`)
  await click('Send')
  assert.deepEqual(asked, [['cc.send', { draft: 'd1', press: 'h ' + Q, text: null }]])
  await show({ waiting: [sent()] })
  assert.equal(words(), `Waiting for an answer${TITLE}Ben \u00b7 10:42delivered`)
  // Ben picks one of two, and that is the click
  rows.m1 = listed(agent(), agent({ terminal: 't2', where: 'acme-docs', state: 'working' }))
  await show({ toHand: [incoming()] })
  assert.equal(words(), `To hand over1Ana10:42${TITLE}${Q}Hand over to an agent of acme-shopCOORDINATORacme-api \u00b7 idleHand overCOORDINATORacme-docs \u00b7 workingIt reads after this turn.Hand overSet aside, without handing over`)
  await click('Hand over to COORDINATOR in acme-docs')
  assert.deepEqual(asked.at(-1), ['cc.hand', { message: 'm1', terminal: 't2', press: 'p t2working' }])
  // Ben answers
  texts.d1 = A
  await show({ drafts: [draft({ id: 'd2', to: person('Ana'), reply: true, by: 'COORDINATOR in acme-docs' })] })
  says('To Anareply')
  // The one that asked is chosen already
  texts.m1 = A
  rows.m1 = { ...listed(agent({ where: 'acme-shop' }), agent({ terminal: 't2' })), chosen: 't1' }
  await show({ toHand: [incoming({ from: person('Ben'), reply: true })] })
  says(`Hand over to COORDINATORIt asked the question, in acme-shop \u00b7 idleChoose another agent of acme-shopSet aside`)
  await click('Hand over to COORDINATOR')
  assert.deepEqual(asked.at(-1), ['cc.hand', { message: 'm1', terminal: 't1', press: 'p t1' }])
  await show({ today: [sent({ state: 'answered', at: today(10, 44) })] })
  assert.equal(words(), `${NOTHING}Today${TITLE}Ben \u00b7 10:44answered`)
})

test('another coordinator than the one that asked', async () => {
  rows.m1 = { ...listed(agent({ where: 'acme-shop' }), agent({ terminal: 't2' })), chosen: 't1' }
  await show({ toHand: [incoming()] })
  await click('Choose another agent of acme-shop')
  assert.deepEqual(buttons(), ['Hand over', 'Hand over', 'Set aside, without handing over'])
  rows.m1 = { ...listed(agent()), gone: 'acme-shop' }
  await show({ toHand: [incoming()] })
  says('The coordinator that asked, in acme-shop, is closed. Choose another one, or open a new one and it shows up here.')
})

test('a long text: how many lines it has, and its end first', async () => {
  texts.d9 = texts.m9 = 'a line of a long text\n'.repeat(20)
  rows.m9 = listed(agent())
  await show({ drafts: [draft({ id: 'd9', counts: counts(20) }), draft()], toHand: [incoming({ id: 'm9' })] })
  says('20 lines. Scroll to the end to send.')
  assert.deepEqual(buttons(), ['-Send', 'Edit', 'Discard', 'Send', 'Edit', 'Discard', '-Hand over', 'Set aside, without handing over'])
  for (const e of place().all.filter((x) => x.textContent === texts.d9)) {
    e.scrollTop = 300
    e.dispatch('scroll', true)
  }
  assert.deepEqual(buttons().filter((b) => b.startsWith('-')), [])
})

test('Edit: exactly what is in the field, and hidden characters are shown first', async () => {
  await show({ drafts: [draft()] })
  await click('Edit')
  assert.deepEqual(buttons(), ['Send', 'Cancel'])
  const field = () => place().all.find((e) => e.tagName === 'TEXTAREA')!
  assert.equal(field().value, Q)
  type(field(), 'mine\u200b')
  // Another reading of the worker leaves it alone
  await show({ drafts: [draft()] })
  assert.equal(field().value, 'mine\u200b')
  answer = (): Did => ({ ok: false, say: 'This text has hidden characters. They are now shown as codes. Read it again, then send.', marked: 'mine[U+200B]' })
  await click('Send')
  assert.deepEqual(asked, [['cc.send', { draft: 'd1', press: 'h ' + Q, text: 'mine\u200b' }]])
  assert.equal(field().value, 'mine[U+200B]')
  says('This text has hidden characters.')
  answer = () => ({ ok: true })
  await click('Send')
  assert.equal(asked[1][1].text, 'mine[U+200B]')
  await click('Edit')
  assert.equal(field().value, Q)
  await click('Cancel')
  assert.deepEqual(buttons(), ['Send', 'Edit', 'Discard'])
})

test('Edit: what leaves is what is in the field when Send is pressed, with no other drawing between', async () => {
  await show({ drafts: [draft()] })
  await click('Edit')
  const field = () => place().all.find((e) => e.tagName === 'TEXTAREA')!
  type(field(), 'my corrected text')
  answer = (): Did => {
    // It goes on being typed while the answer is on its way
    type(field(), 'my corrected text, and more')
    return { ok: false, say: 'Codes.', marked: 'my corrected text[U+200B]' }
  }
  await click('Send')
  assert.equal(asked[0][1].text, 'my corrected text')
  assert.equal(field().value, 'my corrected text, and more')
  not('Codes.')
})

test('Edit: a moment without the inbox forgets nothing, and leaving the team does', async () => {
  await show({ drafts: [draft()] })
  await click('Edit')
  type(place().all.find((e) => e.tagName === 'TEXTAREA')!, 'mine')
  const without = async (screen: View['screen']) => { view = { ...view, screen, inbox: null }; posted.get('cc.changed')?.(); await settle() }
  await without('locked')
  await without('loading')
  await show({ drafts: [draft()] })
  assert.equal(place().all.find((e) => e.tagName === 'TEXTAREA')?.value, 'mine')
  await without('gone')
  await show({ drafts: [draft()] })
  assert.deepEqual(buttons(), ['Send', 'Edit', 'Discard'])
})

test('what a press said leaves with what it was pressed on', async () => {
  answer = () => ({ ok: false, say: 'Orca did not answer. Try again.', marked: null })
  await show({ toHand: [incoming()] })
  await click('Hand over to COORDINATOR in acme-api')
  says('Orca did not answer. Try again.')
  await show({})
  await show({ toHand: [incoming()] })
  not('Orca did not answer. Try again.')
  // The worker gives the same reason for the delivery: it is said once
  await click('Hand over to COORDINATOR in acme-api')
  await show({ toHand: [incoming({ failed: 'Orca did not answer. Try again.' })] })
  assert.equal(words().split('Orca did not answer. Try again.').length, 2)
})

test('a tab that changes its name keeps its button', async () => {
  rows.m1 = { ...listed(agent()), chosen: 't1' }
  await show({ toHand: [incoming()] })
  const was = button(place(), 'Hand over to COORDINATOR')
  rows.m1 = { ...listed(agent({ name: 'COORDINATOR 2' })), chosen: 't1' }
  await show({ toHand: [incoming()] })
  assert.equal(button(place(), 'Hand over to COORDINATOR 2'), was)
})

test('offline: what was sent waits, and may be taken back', async () => {
  await show(
    { leaving: [{ id: 'l1', to: person('Ben'), title: TITLE, pressedAt: today(10, 42), canCancel: true, stuck: null }, { id: 'l2', to: person('Cora'), title: 'x', pressedAt: today(10, 43), canCancel: false, stuck: null }] },
    { online: false, notices: [notice({ kind: 'offline', text: 'Offline. Trying again on its own.' })] })
  assert.equal(words(), `Offline. Trying again on its own.Leaves when connected${TITLE}Ben \u00b7 you pressed Send at 10:42CancelxCora \u00b7 you pressed Send at 10:43`)
  await click('Cancel')
  assert.deepEqual(asked, [['cc.cancel', { id: 'l1' }]])
})

test('handed over, and not read yet: the reason once', async () => {
  const note = 'That terminal has text you typed and did not send. The message goes in once you send or clear it.'
  const w = (id: string) => ({ id, from: person('Ana'), title: TITLE, where: 'COORDINATOR in acme-api', note })
  await show({ withAgents: [w('a'), w('b')], more: { ...none, withAgents: 12 } })
  says(`With your coordinators${TITLE}Ana \u00b7 COORDINATOR in acme-apiwaiting`, 'and 12 more')
  assert.equal(words().split(note).length, 2)
})

test('why a text came back is beside it, and Send says what it can', async () => {
  for (const why of [
    'Not delivered. The service lost it in a restore. Send it again if you still want to.',
    'That conversation no longer exists on the server. This would start a new one.',
    'Not sent. You reached 60 messages in one hour. You can send it again at 11:20.',
  ]) {
    await show({ drafts: [draft({ why, canSend: !why.startsWith('Not sent') })] })
    says(why)
    assert.equal(buttons()[0], why.startsWith('Not sent') ? '-Send' : 'Send')
  }
  // A changed text is read again, and said in its place
  answer = () => ({ ok: false, say: 'This changed while you were looking. Read it again.', marked: null })
  await show({ drafts: [draft()] })
  texts.d1 = 'newer'
  await click('Send')
  says('newer', 'This changed while you were looking. Read it again.')
})

test('a message with no key, one whose question is gone, and names that look alike', async () => {
  const closed = 'This computer does not hold the key of this message yet. It opens by itself when the key arrives.'
  const alike = 'Two people in your team have names that look like Ana. This is the one who joined on 24 Dec.'
  texts.m2 = A
  await show({ toHand: [incoming({ closed }), incoming({ id: 'm2', from: person('Ana', '7kq2'), alike, orphan: 'The message it answers is no longer kept.', failed: 'COORDINATOR in acme-api did not read it in 24 hours. Choose again.' })] })
  says(`Ana10:42${closed}`, 'Ana \u00b7 7kq2', alike, 'The message it answers is no longer kept.', 'did not read it in 24 hours')
  not(Q)
})

test('agents that cannot be handed to say why, and same looking ones since when', async () => {
  rows.m1 = {
    ...listed(agent({ since: today(9, 12) }), agent({ terminal: 't2', state: 'waits', off: 'Answer its question first.' }), agent({ terminal: 't3', state: 'none', off: "Orca cannot notify it. Turn on agent status in Orca\u2019s settings." })), cut: true,
  }
  await show({ toHand: [incoming()] })
  says('acme-api \u00b7 idlesince 09:12', 'waits for youAnswer its question first.', 'no statusOrca cannot notify it.', 'Some agents are not in this list.')
  assert.deepEqual(buttons().slice(0, 3), ['Hand over', '-Hand over', '-Hand over'])
})

test('agents not set up: everything is read, and Set up shows its card before its press', async () => {
  const off = 'Your agents cannot read messages yet.'
  rows.m1 = listed(agent({ off }), agent({ terminal: 't2', off }))
  const setup: SetupView = { ...ready, state: 'none', hand: false, rule: null }
  await show({ toHand: [incoming()] }, { setup })
  assert.equal(words().split(off).length, 2)
  assert.deepEqual(buttons(), ['Set up', '-Hand over', '-Hand over', 'Set aside, without handing over'])
  await click('Set up')
  assert.deepEqual(asked, [])
  says('It writes only here:~/a\n~/bThe program runs with /usr/bin/node.')
  await click('Set up')
  assert.deepEqual(asked, [['cc.setup', { act: 'install', seen: 'set' }]])
  // The same card comes to the top of the tab: it is not drawn twice
  await show({ toHand: [incoming()] }, { setup: { ...setup, card: 'setup' } })
  assert.equal(words().split('Let your agents write to your team').length, 2)
})

test('two presses that failed in one message are both said', async () => {
  const setup: SetupView = { ...ready, state: 'none', hand: false, rule: null }
  answer = (n) => (n === 'cc.setup' ? { did: { ok: false, say: 'Second.', marked: null }, ruleToDelete: null, kept: [] } : { ok: false, say: 'First.', marked: null })
  await show({ toHand: [incoming()] })
  await click('Hand over to COORDINATOR in acme-api')
  await show({ toHand: [incoming()] }, { setup })
  await click('Set up')
  await click('Set up')
  says('First.', 'Second.')
  await show({ drafts: [draft()], toHand: [incoming()] }, { setup })
  says('To send')
})

test('a Node that is gone, or files too old: the message opens the card that repairs them', async () => {
  for (const state of ['no_node', 'update'] as const) {
    await show({ toHand: [incoming()] }, { setup: { ...ready, state, hand: false, rule: null } })
    await click('Set up')
    says('Update the agents\u2019 files')
    assert.ok(buttons().includes('Later') && !buttons().includes('Not now'))
    await click('Update')
    assert.deepEqual(asked.pop(), ['cc.setup', { act: 'update', seen: 'set' }])
    await show({})
  }
})

test('on Windows it says that agents cannot use it, once, and offers no Set up', async () => {
  const off = 'Your agents cannot read messages yet.'
  rows.m1 = listed(agent({ off }), agent({ terminal: 't2', off }))
  await show({ toHand: [incoming()] }, { setup: { ...ready, state: 'unsupported', hand: false, rule: null } })
  says('Agents cannot use Craftar Communication on Windows yet. You can still read your messages here.')
  not(off)
  assert.deepEqual(buttons(), ['-Hand over', '-Hand over', 'Set aside, without handing over'])
})

test('another recovery code is another press', async () => {
  await show({}, { notices: [notice({ kind: 'recovery_code', act: 'saved', code: 'AAA' })] })
  view = { ...view, notices: [notice({ kind: 'recovery_code', act: 'saved', code: 'BBB' })] }
  posted.get('cc.changed')?.()
  await settle()
  await click('I saved it')
  assert.deepEqual(asked, [])
  await click('I saved it')
  assert.deepEqual(asked, [['cc.saved', { code: 'BBB' }]])
})

test('the cards of the agents\u2019 files', async () => {
  answer = (n) => (n === 'cc.setup' ? { did: { ok: true }, ruleToDelete: null, kept: [] } : { ok: true })
  await show({}, { setup: { ...ready, card: 'setup' } })
  says('Let your agents write to your team', 'The program runs with /usr/bin/node.')
  await click('Not now')
  assert.deepEqual(asked.pop(), ['cc.later', { card: 'setup' }])
  await show({}, { setup: { ...ready, card: 'setup', notes: [{ path: '~/a', why: 'Another program put a folder there.', folder: true }] } })
  says('Nothing was written. One of the folders cannot be used:~/aAnother program put a folder there.')
  await show({}, { setup: { ...ready, card: 'setup', notes: [{ path: '/x', why: 'That Node did not answer as version 22 or later. This one is next.', folder: false }] } })
  says('This one is next.')
  not('Nothing was written.')
  await show({}, { setup: { ...ready, card: 'update' } })
  await click('Update')
  assert.deepEqual(asked.pop(), ['cc.setup', { act: 'update', seen: 'set' }])
  await show({}, { setup: { ...ready, card: 'rule' } })
  says('Your agents are ready', RULE, 'Choose Yes, never \u201cdon\u2019t ask again\u201d:orca-ide orchestration check --terminal ...For an agent that coordinates a Run, it also has --run and an id.')
  await click('Copy rule')
  assert.deepEqual(copied, [RULE])
  clipboard = false
  await click('Copy rule')
  says('Could not copy. The text is selected: copy it with your keyboard.')
  assert.equal(page.selected.at(-1)?.textContent, RULE)
  await click('Keep asking')
  assert.deepEqual(asked.pop(), ['cc.later', { card: 'rule' }])
})

/** What a page of Orca is refused by the newer way, and gets by the older one (measured in Orca 1.4.320) */
test('a refused clipboard: the older way puts the exact text there, and the page says nothing', async () => {
  const sets: [string, string][] = []
  let kept = 0
  const event = () => page.event('copy', { clipboardData: { setData: (type: string, text: string) => sets.push([type, text]) }, preventDefault: () => { kept++ } })
  const was = page.document.execCommand
  const browser = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!
  const chosen = page.selected.length
  clipboard = false
  try {
    page.document.execCommand = (name) => { if (name === 'copy') event(); return name === 'copy' }
    await show({}, { setup: { ...ready, card: 'rule' } })
    clipboard = true
    await click('Copy rule')
    assert.deepEqual([sets, copied], [[], [RULE]], 'the older way only after a refusal')
    ;[clipboard, copied] = [false, []]
    await click('Copy rule')
    assert.deepEqual([sets, kept, copied], [[['text/plain', RULE]], 1, []], 'without `preventDefault` the browser copies the selection instead')
    not('Could not copy.')
    assert.equal(page.selected.length, chosen)
    // The person's own copy, of anything else on the page, is theirs
    event()
    assert.deepEqual([sets.length, kept], [1, 1])

    const refusals: (() => boolean)[] = [() => false, () => true, () => { event(); return false }, () => { throw new Error('no') }]
    for (const [i, refuse] of refusals.entries()) {
      page.document.execCommand = refuse
      await click('Copy rule')
      says('Could not copy. The text is selected: copy it with your keyboard.')
      assert.equal(page.selected.length, chosen + i + 1)
      const n = sets.length
      event()
      assert.equal(sets.length, n, 'nothing stays listening')
    }
    page.document.execCommand = () => { event(); return true }
    await click('Copy rule')
    not('Could not copy.')
    // A page that has no clipboard at all
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} })
    sets.length = 0
    await click('Copy rule')
    assert.deepEqual(sets, [['text/plain', RULE]])
  } finally {
    Object.defineProperty(globalThis, 'navigator', browser)
    page.document.execCommand = was
  }
})

test('the notices, each with its button', async () => {
  const other = 'Another Orca on this computer already serves your agents. Hand messages over from there.'
  const off = 'Another Orca on this computer already serves your agents.'
  rows.m1 = listed(agent({ off }))
  await show({ toHand: [incoming()] }, {
    notices: [
      notice({ kind: 'refused', id: 'refused 1', text: 'A message was refused at 11:31.', act: 'dismiss' }), notice({ kind: 'hidden_change', text: 'hidden', act: 'check' }),
      notice({ kind: 'bad_key', text: 'bad', act: 'repair', press: 'k', more: 'Only owners see this button.' }), notice({ kind: 'other_orca', text: other }), notice({ kind: 'recovery_code', act: 'saved', code: 'CODE' }),
    ],
  })
  await click('Dismiss')
  await click('Check again')
  await click('Repair the team key')
  await click('Copy code')
  await click('I saved it')
  assert.deepEqual(asked, [
    ['cc.dismiss', { id: 'refused 1' }], ['cc.check', {}], ['cc.act', { act: 'repair', target: null, press: 'k', typed: null, days: null }], ['cc.saved', { code: 'CODE' }],
  ])
  assert.deepEqual(copied, ['CODE'])
  assert.equal(words().split(off).length, 2, 'why each agent is off is said once')
  const plain = body.all.filter((e: FakeElement) => e.className === 'note').map((e: FakeElement) => e.textContent)
  assert.deepEqual(plain, [other])
})

test('one that the service never takes: its text, what may happen, and Stop trying', async () => {
  const stuck = 'The service does not take this message. If you stop and send it again, Ben may get it twice.'
  texts.l1 = Q
  const l = { id: 'l1', to: person('Ben'), title: TITLE, pressedAt: today(10, 42), canCancel: false, stuck }
  await show({ leaving: [{ ...l, id: 'l2', stuck: null, canCancel: true }, l], more: { ...none, leaving: 3 } })
  assert.equal(words(), `Leaves when connected${TITLE}Ben \u00b7 you pressed Send at 10:42CancelTo Ben${TITLE}${Q}${stuck}Stop tryingand 3 more`)
  await click('Stop trying')
  assert.deepEqual(asked, [['cc.stop', { id: 'l1' }]])
})

test('no agent is open, said alone, and never when the list may be short', async () => {
  const none = 'No agent of acme-shop is open. Open one and it shows up here.'
  rows.m1 = listed()
  await show({ toHand: [incoming()] })
  says(none)
  rows.m1 = { ...listed(), cut: true }
  await show({ toHand: [incoming()] })
  not(none)
  rows.m1 = { ...listed(), gone: 'acme-shop' }
  await show({ toHand: [incoming()] })
  not(none)
  rows.m1 = listed()
  await show({ toHand: [incoming()] }, { setup: { ...ready, state: 'none', hand: false, rule: null } })
  not(none)
})

test('a long text to hand over: how many lines it has, and its end first', async () => {
  texts.m9 = 'a line of a long text\n'.repeat(20)
  rows.m9 = listed(agent())
  await show({ toHand: [incoming()] })
  not('Scroll to the end')
  await show({ toHand: [incoming({ id: 'm9', counts: counts(11) })] })
  says('11 lines. Scroll to the end to hand over.')
  assert.ok(buttons().includes('-Hand over'), buttons().join())
})

test('Edit: runs that the page showed as a mark are counted under the field', async () => {
  runs = 2
  await show({ drafts: [draft()] })
  not('Long runs')
  await click('Edit')
  says('Long runs of spaces or empty lines: 2. They are shown whole here.')
  runs = 0
})

test('in the team with no key: only that, and its copy goes after a question', async () => {
  const text = 'It cannot read or send.'
  await show({}, { online: false, notices: [notice({ kind: 'no_keys', text, act: 'erase', press: 'e' })] })
  assert.equal(words(), text + 'Delete this copy')
  await click('Delete this copy')
  await click('Delete this copy')
  assert.deepEqual(asked, [['cc.erase', { press: 'e' }]])
})
