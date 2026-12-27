import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { EMPTY, notice, person, sent, settle, today, w } from '../test-support/panel'
import type { Talk } from './requests'

type Item = Talk['items'][number]
const item = (o: Partial<Item> = {}): Item => ({
  id: 'm1', mine: true, from: person('Ana'), at: '2026-01-24T10:42:00', counts: null, closed: null, read: null, canHand: false, press: 'del m1', state: 'sent', by: null, waits: null, hand: null, ...o,
})
const talk = (items: Item[], o: Partial<Talk> = {}): Talk => ({ title: 'one', person: person('Ben'), project: null, drafts: [], leaving: [], state: 'answered', more: false, say: null, items, ...o })
let list: { items: unknown[]; before: number | null; say: string | null; here: boolean }
let talks: (i: any) => Talk
const nothing = { items: [], before: null, say: null, here: false }

after(async () => {
  await w.show()
  await w.tab('Inbox')
  await w.show({}, { screen: 'closed', team: null, inbox: null })
})
beforeEach(async () => {
  await import('./panel')
  await w.show()
  await w.tab('Inbox')
  // Another screen in between: what the tab held is gone
  await w.show({}, { screen: 'closed', team: null, inbox: null })
  ;[list, talks] = [nothing, () => talk([item()])]
  Object.assign(w, { asked: [], texts: { m1: 'Ask', m2: 'Fine', m3: 'Old' }, rows: {} })
  w.answer = (name, i) => (name === 'cc.history' ? structuredClone(list) : name === 'cc.conversation' ? structuredClone(talks(i)) : name === 'cc.changes' ? { items: [], before: null } : { ok: true })
  await w.show()
})

test('the conversations by month, how long they stay', async () => {
  const year = new Date().getFullYear()
  list = { ...nothing, items: [sent({ at: `${year}-03-24T10:00:00`, state: 'answered' }), sent({ conversation: 'c2', title: 'two', at: `${year}-03-02T10:00:00`, state: 'received' }), sent({ conversation: 'c3', title: null, at: '2020-12-01T10:00:00' })] }
  await w.tab('History')
  assert.equal(w.words(), 'SearchMarchone' + 'Ben \u00b7 24 MaransweredtwoBen \u00b7 2 MarreceivedDecember 2020BenBen \u00b7 1 DecdeliveredMessages are kept for 12 months, then deleted. The owner of the team can change this.')
  assert.equal(w.field().getAttribute('placeholder'), 'Person, title or text')
  await w.show({ retentionDays: null })
  w.not('Messages are kept')
  await w.show({ retentionDays: 90 })
  w.says('Messages are kept for 90 days, then deleted.')
})

test('the search waits for the typing to stop, and an answer to other words is dropped', async () => {
  await w.tab('History')
  let late: (v: unknown) => void = () => {}
  w.answer = (name, i) => (name !== 'cc.history' ? { items: [], before: null } : i.words === 'Be' ? new Promise((r) => { late = r }) : { ...nothing, items: [sent({ title: 'for ' + i.words })] })
  await w.types('B')
  await w.types('Be')
  assert.deepEqual(w.of('cc.history').map((i) => i.words), [''])
  await settle(330)
  assert.deepEqual(w.of('cc.history').map((i) => i.words), ['', 'Be'])
  await w.types('Ben', 330)
  w.says('for Ben')
  late({ ...nothing, items: [sent({ conversation: 'c9', title: 'late' })] })
  await settle()
  w.not('late')
  // One that was typed and not asked yet dies with the tab
  await w.types('Bent')
  await w.tab('Team')
  await settle(330)
  assert.ok(!w.of('cc.history').some((i) => i.words === 'Bent'))
})

test('older ones come by themselves while the page has room, once each, and stop when the service says why', async () => {
  let n = 0
  w.answer = (name, i) => (name !== 'cc.history' ? { ok: true } : ++n < 4 ? { items: [sent({ conversation: 'c' + n, title: 'n' + n })], before: 100 - n, say: null } : { items: [], before: 96, say: 'Too many requests. Try again at 11:20.' })
  await w.tab('History')
  await settle(20)
  assert.deepEqual(w.of('cc.history').map((i) => i.before), [null, 99, 98, 97])
  w.says('n1', 'n2', 'n3', 'Too many requests. Try again at 11:20.')
})

test('read again: as many pages as are here, and the older ones stay', async () => {
  w.answer = (name, i) => (name !== 'cc.history' ? { items: [], before: null }
    : i.before === null ? { items: [sent({ title: 'new' })], before: 9, say: null } : { items: [sent({ conversation: 'c2', title: 'old' })], before: null, say: null })
  await w.tab('History')
  await settle(20)
  await w.tab('Team')
  await w.tab('History')
  await settle(20)
  assert.deepEqual(w.of('cc.history').map((i) => i.before), [null, 9, null, 9])
  w.says('new', 'old')
})

test('a full page asks for more only near its end', async () => {
  w.answer = (name) => (name !== 'cc.history' ? { ok: true } : { items: [sent({ title: 'x'.repeat(400) })], before: 5, say: null })
  await w.tab('History')
  assert.equal(w.of('cc.history').length, 1)
  const c = w.place()
  c.scrollTop = 250
  w.answer = () => ({ ...nothing })
  c.dispatch('scroll')
  await settle()
  assert.deepEqual(w.of('cc.history').map((i) => i.before), [null, 5])
})

test('one conversation: who wrote what, who read it, and handing over again', async () => {
  list = { ...nothing, items: [sent()] }
  talks = () => talk([item(), item({ id: 'm2', mine: false, from: person('Ben'), at: '2026-01-24T10:44:00', read: { by: 'COORDINATOR', place: 'acme-api', at: '2026-01-24T10:45:00' }, canHand: true, press: null })])
  await w.tab('History')
  await w.click('one')
  assert.equal(w.words(), 'Back to HistoryoneansweredWith BenYou24 Jan, 10:42AskDelete for bothBen24 Jan, 10:44FineRead by COORDINATOR in acme-apiHand over again')
  assert.deepEqual(w.place().all.filter((e) => e.className.startsWith('card')).map((e) => e.className), ['card me', 'card'])
  w.rows.m2 = { project: 'acme-shop', rows: [{ terminal: 't1', name: 'COORDINATOR', where: 'acme-api', state: 'idle', since: null, coordinator: true, off: null, press: 'p1' }], chosen: null, gone: null, cut: false }
  await w.click('Hand over again')
  await w.click('Hand over to COORDINATOR in acme-api')
  assert.deepEqual(w.of('cc.hand'), [{ message: 'm2', terminal: 't1', press: 'p1' }])
  await w.click('Back to History')
  w.says('Search', 'one')
})

test('a message that waits in the inbox is handed over there, and one with no key says so', async () => {
  list = { ...nothing, items: [sent()] }
  const closed = 'This computer does not hold the key of this message yet. It opens by itself when the key arrives.'
  talks = () => talk([item({ id: 'm2', mine: false, canHand: true, press: null }), item({ id: 'm3', closed })])
  await w.show({}, { inbox: { ...EMPTY, toHand: [{ id: 'm2', from: person('Ben'), title: 'one', at: today(10, 44), counts: null, closed: null, orphan: null, alike: null, reply: false, failed: null }] } })
  await w.tab('History')
  await w.click('one')
  w.says(closed)
  w.not('Hand over again', 'Old')
})

test('Delete for both: asked with the text, off while another change waits, and never told as done before', async () => {
  list = { ...nothing, items: [sent()] }
  await w.tab('History')
  await w.click('one')
  await w.click('Delete for both')
  w.says('Delete this message for both?', 'It disappears from your computers and from Ben\u2019s. A computer that is off deletes it when it connects again. What was already handed over to a coordinator stays in that conversation.', 'Ask')
  assert.deepEqual(w.buttons(), ['Back to History', 'Delete for both', 'Keep it'])
  await w.click('Keep it')
  assert.deepEqual(w.of('cc.delete'), [])
  await w.click('Delete for both')
  const text = 'This message is not deleted yet. Ben still has it. Craftar Communication keeps trying.'
  await w.show({ busy: true }, { notices: [notice({ kind: 'pending', text })] })
  w.says(text)
  assert.ok(w.buttons().includes('-Delete for both'))
  await w.show()
  w.answer = (name) => (name === 'cc.delete' ? { ok: false, say: 'The service did not answer. Try again when you are connected.', marked: null } : name === 'cc.conversation' ? talks({}) : nothing)
  await w.click('Delete for both')
  assert.deepEqual(w.of('cc.delete'), [{ message: 'm1', press: 'del m1' }])
  w.says('The service did not answer.', 'Delete this message for both?')
  w.answer = (name) => (name === 'cc.conversation' ? talk([]) : name === 'cc.history' ? nothing : { ok: true })
  await w.click('Delete for both')
  w.says('Search')
  w.not('one')
})

test('a conversation brings its older messages, and says when it could not', async () => {
  list = { ...nothing, items: [sent()] }
  let fail = true
  talks = (i) => (i.older === 0 ? talk([item()], { more: true }) : fail ? talk([item()], { more: true, say: 'The service did not answer. Try again when you are connected.' }) : talk([item({ id: 'm3' }), item()]))
  await w.tab('History')
  await w.click('one')
  w.says('The service did not answer.')
  assert.deepEqual(w.of('cc.conversation').map((i) => i.older), [0, 1])
  w.place().dispatch('scroll')
  await settle()
  assert.equal(w.of('cc.conversation').length, 2, 'not at each scroll')
  fail = false
  await w.show()
  await settle(20)
  w.says('Old', 'Ask')
  const n = w.of('cc.conversation').filter((i) => i.older === 1).length
  await w.show()
  assert.equal(w.of('cc.conversation').filter((i) => i.older === 1).length, n, 'it ended')
})

test('nothing of a conversation stays once this computer is out of the team', async () => {
  list = { ...nothing, items: [sent()] }
  await w.tab('History')
  await w.click('one')
  await w.show({}, { screen: 'gone', team: null, inbox: null })
  w.not('Ask', 'one')
  list = nothing
  await w.show()
  await w.tab('History')
  w.not('Ask', 'one')
})

const LONG = 'a line of a long text\n'.repeat(20)
const history = (f: (i: any) => unknown) => { w.answer = (name, i) => (name === 'cc.history' ? f(i) : name === 'cc.conversation' ? talks(i) : name === 'cc.changes' ? { items: [], before: null } : name === 'cc.gone' ? { ids: [] } : { ok: true }) }

test('Delete for both waits for the end of a text that scrolls, and for the text itself', async () => {
  list = { ...nothing, items: [sent()] }
  w.texts = { m1: LONG }
  talks = () => talk([item({ counts: { lines: 21, characters: 9, bytes: 9 } })])
  await w.tab('History')
  await w.click('one')
  w.not('Scroll to the end')
  await w.click('Delete for both')
  assert.ok(w.buttons().includes('-Delete for both'))
  w.says('21 lines. Scroll to the end to delete.')
  const e = w.place().all.find((x) => x.className === 'msg')!
  e.scrollTop = 300
  e.dispatch('scroll', true)
  await w.click('Delete for both')
  assert.equal(w.of('cc.delete').length, 1)
  w.texts = {}
  talks = () => talk([item({ id: 'm7' })])
  await w.show()
  await w.click('Delete for both')
  assert.ok(w.buttons().includes('-Delete for both'), 'no text, no press')
})

test('what was found for some words never shows under others', async () => {
  history((i) => ({ ...nothing, items: [sent({ conversation: 'c' + i.words, title: 'for ' + (i.words || 'all') })] }))
  await w.tab('History')
  w.says('for all')
  await w.types('Cora')
  w.not('for all')
  await w.tab('Team')
  await w.tab('History')
  assert.equal(w.field().value, 'Cora')
  w.says('for Cora')
  w.not('for all')
})

test('read again: a conversation that is gone leaves, and one whose newest message was deleted says so', async () => {
  history(() => ({ ...nothing, items: [sent({ at: '2020-12-24T10:00:00' }), sent({ conversation: 'c2', title: 'two', at: '2020-12-20T10:00:00' })] }))
  await w.tab('History')
  history(() => ({ ...nothing, items: [sent({ at: '2020-12-02T10:00:00', state: 'answered' })] }))
  await w.tab('Inbox')
  await w.tab('History')
  w.says('2 Dec', 'answered')
  w.not('24 Dec', 'two')
})

test('a conversation that is not held here is asked for before it is called gone', async () => {
  list = { ...nothing, items: [sent()] }
  talks = (i) => talk(i.older === 1 ? [item()] : [])
  await w.tab('History')
  await w.click('one')
  w.says('Back to History', 'Ask')
  // The service does not answer: it is not gone
  talks = (i) => talk([], i.older === 1 ? { say: 'The service did not answer. Try again when you are connected.' } : {})
  await w.show()
  w.says('Back to History', 'The service did not answer.')
})

test('an answer about one conversation is never drawn in another', async () => {
  list = { ...nothing, items: [sent(), sent({ conversation: 'c2', title: 'two' })] }
  let late: (v: unknown) => void = () => {}
  w.answer = (name, i) => (name === 'cc.history' ? list : i.id === 'c1' ? new Promise((r) => { late = r }) : name === 'cc.conversation' ? talk([item({ id: 'm2' })], { title: 'two' }) : { ok: true })
  await w.tab('History')
  await w.click('one')
  await w.click('Back to History')
  await w.click('two')
  late(talk([item()]))
  await settle()
  w.says('two', 'Fine')
  w.not('Ask')
})

test('older messages are not asked for from another tab, and what is read stays where it was', async () => {
  list = { ...nothing, items: [sent()] }
  let n = 0
  talks = (i) => talk(i.older === 0 ? [item()] : Array.from({ length: ++n + 1 }, (_, k) => item({ id: 'o' + k })), { more: true })
  await w.tab('History')
  w.answer = (name, i) => (name === 'cc.conversation' ? (i.older === 1 ? settle(6).then(() => talks(i)) : talks(i)) : { items: [], before: null })
  await w.click('one')
  await w.tab('Team')
  const asked = w.of('cc.conversation').length
  await settle(60)
  assert.equal(w.of('cc.conversation').length, asked)

  await w.tab('Inbox')
  await w.show({}, { screen: 'closed', team: null, inbox: null })
  await w.show()
  talks = (i) => (i.older === 0 ? talk([item({ id: 'm1' })], { more: true }) : talk([item({ id: 'm3' }), item({ id: 'm1' })]))
  list = { ...nothing, items: [sent()] }
  history(() => list)
  await w.tab('History')
  w.answer = (name, i) => (name === 'cc.conversation' ? (i.older === 1 ? settle(8).then(() => talks(i)) : talks(i)) : { ok: true })
  await w.click('one')
  const c = w.place()
  Object.defineProperty(c, 'scrollHeight', { configurable: true, get: () => (c.textContent.includes('Old') || c.querySelectorAll('p').length > 3 ? 900 : 500) })
  c.scrollTop = 100
  await settle(20)
  assert.equal(c.scrollTop, 500)
})

test('a search that finds little walks the history with a pause, not all at once', async () => {
  let n = 0
  history(() => ({ items: [], before: 1000 - ++n, say: null }))
  await w.tab('History')
  await settle(100)
  assert.ok(n >= 3 && n <= 6, String(n))
})

test('handing over again, once done, closes its list', async () => {
  list = { ...nothing, items: [sent()] }
  talks = () => talk([item({ id: 'm2', mine: false, canHand: true, press: null })])
  w.rows.m2 = { project: 'acme-shop', rows: [{ terminal: 't1', name: 'COORDINATOR', where: 'acme-api', state: 'idle', since: null, coordinator: true, off: null, press: 'p1' }], chosen: null, gone: null, cut: false }
  await w.tab('History')
  await w.click('one')
  await w.click('Hand over again')
  await w.click('Hand over to COORDINATOR in acme-api')
  assert.ok(w.buttons().includes('Hand over again'))
})

test('the text of a conversation is dropped with the team', async () => {
  const { texts } = await import('./panel-hand')
  list = { ...nothing, items: [sent()] }
  await w.tab('History')
  await w.click('one')
  assert.ok(texts.has('m1'))
  await w.show({}, { screen: 'gone', team: null, inbox: null })
  assert.equal(texts.size, 0)
})

test('a conversation opens at its start, and a new message does not move the page', async () => {
  list = { ...nothing, items: [sent()] }
  await w.tab('History')
  w.answer = (name, i) => (name === 'cc.conversation' ? settle(8).then(() => talks(i)) : { ok: true })
  await w.click('one')
  const c = w.place()
  Object.defineProperty(c, 'scrollHeight', { configurable: true, get: () => 400 + 100 * c.querySelectorAll('p').length })
  await settle(30)
  w.says('Ask')
  assert.equal(c.scrollTop, 0)
  c.scrollTop = 50
  talks = () => talk([item(), item({ id: 'm2' })])
  await w.show()
  await settle(30)
  w.says('Fine')
  assert.equal(c.scrollTop, 50)
})

test('read again, what is far down stays, and the walk goes on from where it was', async () => {
  // One conversation in each page of ten events, the newest first
  let top = 200
  let without = 0
  history((i) => {
    const from = Math.max(0, (i.before ?? top) - 10)
    return { items: from === without ? [] : [sent({ conversation: 'c' + from, title: `<${from}>`, at: new Date(1e12 + from * 1e6).toISOString(), event: from + 1 } as object)], before: from || null, say: null }
  })
  await w.tab('History')
  const down = async () => {
    const c = w.place()
    c.scrollHeight = 9000
    c.scrollTop = 8900
    c.dispatch('scroll', true)
    await settle()
    c.scrollTop = 0
  }
  for (let i = 0; i < 8; i++) await down()
  const last = w.of('cc.history').at(-1).before
  assert.ok(last <= 120, String(last))
  await w.tab('Team')
  await w.tab('History')
  await settle(20)
  w.says('<190>', `<${last - 10}>`)
  await down()
  assert.equal(w.of('cc.history').at(-1).before, last - 10)
  // One that is gone from what was read again: what is below is looked at once more, and stays meanwhile
  without = 180
  await w.tab('Team')
  await w.tab('History')
  await settle(20)
  w.not('<180>')
  w.says('<190>', `<${last - 20}>`)
  await down()
  assert.equal(w.of('cc.history').at(-1).before, 150)
})

test('a conversation that cannot be read stays whole', async () => {
  list = { ...nothing, items: [sent()] }
  talks = () => talk([item()])
  await w.tab('History')
  await w.click('one')
  await w.click('Delete for both')
  talks = (i) => talk([], i.older === 1 ? { say: 'The service did not answer. Try again when you are connected.' } : {})
  await w.show()
  w.says('Delete this message for both?', 'Ask')
  await w.click('Keep it')
  w.says('Ask', 'The service did not answer.')
})

test('a text that comes after the team was left is not kept', async () => {
  const { hold, handLeft, texts } = await import('./panel-hand')
  let late: (v: unknown) => void = () => {}
  const ui = { view: w.view, ask: () => new Promise((r) => { late = r }), redraw() {} } as any
  const held = hold(ui, 'history', { drafts: [], messages: ['late'], hand: [] })
  handLeft()
  late({ body: 'x' })
  await held
  assert.ok(!texts.has('late'))
})

test('read again, one that is gone far down leaves too, and the walk looks for an earlier message of it', async () => {
  const gone = new Set<string>()
  history((i) => {
    const from = Math.max(0, (i.before ?? 200) - 10)
    return { items: gone.has('m' + from) ? [] : [sent({ conversation: 'c' + from, title: `<${from}>`, at: new Date(1e12 + from * 1e6).toISOString(), event: from + 1, id: 'm' + from, receivedAt: 'r' + from } as object)], before: from || null, say: null }
  })
  const answer = w.answer
  w.answer = (name, i) => (name === 'cc.gone' ? { ids: i.rows.split('\n').map((r: string) => r.split(' ')[0]).filter((id: string) => gone.has(id)) } : answer(name, i))
  await w.tab('History')
  for (let i = 0; i < 9; i++) {
    const c = w.place()
    c.scrollHeight = 9000
    c.scrollTop = 8900
    c.dispatch('scroll', true)
    await settle()
    c.scrollTop = 0
  }
  w.says('<90>')
  const again = async () => { await w.tab('Team'); await w.tab('History'); await settle(20) }
  await again()
  w.says('<90>', '<100>')
  const asked = w.of('cc.gone').map((i) => i.rows).join('\n')
  assert.ok(asked.includes('m90 r90') && !asked.includes('m190'))
  gone.add('m90')
  await again()
  w.not('<90>')
  w.says('<190>', '<100>')
  const c = w.place()
  c.scrollHeight = 9000
  c.scrollTop = 8900
  c.dispatch('scroll', true)
  await settle()
  assert.equal(w.of('cc.history').at(-1).before, 150)
})

test('a very long list is asked about in parts, and the last of them counts', async () => {
  const one = (n: number) => sent({ conversation: 'c' + n, title: `<${n}>`, at: new Date(1e12 + n * 1e6).toISOString(), event: n, id: 'm' + n, receivedAt: 'r' } as object)
  history((i) => {
    const top = i.before ?? 2006
    return top > 2001 ? { items: [one(top - 1)], before: top - 1, say: null } : { items: Array.from({ length: 1_500 }, (_, k) => one(2000 - k)), before: 400, say: null }
  })
  const answer = w.answer
  let gone: string[] = []
  w.answer = (name, i) => (name === 'cc.gone' ? { ids: gone.filter((id) => i.rows.split('\n').includes(`${id} r`)) } : answer(name, i))
  await w.tab('History')
  const c = w.place()
  c.scrollHeight = 90_000
  c.scrollTop = 89_900
  c.dispatch('scroll', true)
  await settle(20)
  c.scrollTop = 0
  w.says('<501>')
  gone = ['m501']
  await w.tab('Team')
  await w.tab('History')
  await settle(40)
  const parts = w.of('cc.gone').map((i) => i.rows.split('\n').length)
  assert.deepEqual(parts, [1_000, 500])
  w.not('<501>')
  w.says('<502>')
})

test('an empty history, a search that finds nothing, and one with no connection', async () => {
  const [none, no, here] = ['No conversations yet.', 'Nothing found.', 'Offline. Only the messages kept on this computer were searched.']
  await w.tab('History')
  w.says(none)
  w.not(no, here)
  await w.types('refund')
  w.not(none, no)
  await settle(320)
  w.says(no)
  w.not(none, here)
  list = { ...nothing, here: true, items: [sent({ state: 'answered' })] }
  await w.types('invoice', 330)
  w.says(here, 'answered')
  w.not(no)
  // Out of the team only this computer is ever searched
  await w.show({}, { screen: 'gone', team: null, inbox: null, online: false, gone: { how: 'removed', by: 'Ana', at: null, copy: 'here', stopped: null, press: 'g' } })
  await w.click('Read the history')
  await w.types('invoice', 330)
  w.says('answered')
  w.not(here)
  await w.show()
  await w.tab('History')
  // With no words nothing was searched, and with no connection the service may hold more
  list = { ...nothing, here: true }
  await w.types('', 330)
  w.not(none, no, here)
  list = { ...nothing, say: 'Too many requests. Try again at 11:20.' }
  await w.types('x', 330)
  w.not(none, no, here)
})

test('deleted here alone: said in the tab where it was deleted', async () => {
  await w.show({}, { notices: [notice({ kind: 'missed', id: 'missed m1', text: 'Ben may still have it.', act: 'dismiss' })] })
  await w.tab('History')
  w.says('Ben may still have it.')
  await w.click('Dismiss')
  assert.deepEqual(w.of('cc.dismiss'), [{ id: 'missed m1' }])
})

test('one that the service lost is not delivered', async () => {
  list = { ...nothing, items: [sent({ state: 'not delivered' })] }
  await w.tab('History')
  w.says('not delivered')
})
