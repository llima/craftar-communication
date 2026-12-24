import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { EMPTY, notice, person, sent, settle, today, w } from '../test-support/panel'
import type { Talk } from './requests'

type Item = Talk['items'][number]
const item = (o: Partial<Item> = {}): Item => ({
  id: 'm1', mine: true, from: person('Ana'), at: '2026-01-24T10:42:00', counts: null, closed: null, read: null, canHand: false, press: 'del m1', ...o,
})
const talk = (items: Item[], o: Partial<Talk> = {}): Talk => ({ title: 'one', person: person('Ben'), state: 'answered', more: false, say: null, items, ...o })
let list: { items: unknown[]; before: number | null; say: string | null }
let talks: (i: any) => Talk
const nothing = { items: [], before: null, say: null }

after(async () => {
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
  Object.assign(w, { asked: [], texts: { m1: 'Hi', m2: 'Fine', m3: 'Old' }, rows: {} })
  w.answer = (name, i) => (name === 'cc.history' ? structuredClone(list) : name === 'cc.conversation' ? structuredClone(talks(i)) : name === 'cc.changes' ? { items: [], before: null } : { ok: true })
  await w.show()
})

test('the conversations by month, how long they stay, and none of what is not approved', async () => {
  const year = new Date().getFullYear()
  list = { ...nothing, items: [sent({ at: `${year}-03-24T10:00:00`, state: 'answered' }), sent({ conversation: 'c2', title: 'two', at: `${year}-03-02T10:00:00`, state: 'received' }), sent({ conversation: 'c3', title: null, at: '2020-12-01T10:00:00' })] }
  await w.tab('History')
  assert.equal(w.words(), 'SearchMarchone' + 'Ben \u00b7 24 MaransweredtwoBen \u00b7 2 MarDecember 2020BenBen \u00b7 1 DecdeliveredMessages are kept for 12 months, then deleted. The owner of the team can change this.')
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

test('the first page read again keeps the older ones, and does not ask for them again', async () => {
  w.answer = (name, i) => (name !== 'cc.history' ? { items: [], before: null }
    : i.before === null ? { items: [sent({ title: 'new' })], before: 9, say: null } : { items: [sent({ conversation: 'c2', title: 'old' })], before: null, say: null })
  await w.tab('History')
  await settle(20)
  await w.tab('Team')
  await w.tab('History')
  await settle(20)
  assert.deepEqual(w.of('cc.history').map((i) => i.before), [null, 9, null])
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
  talks = () => talk([item(), item({ id: 'm2', mine: false, from: person('Ben'), at: '2026-01-24T10:44:00', read: 'COORDINATOR in acme-api', canHand: true, press: null })])
  await w.tab('History')
  await w.click('one')
  assert.equal(w.words(), 'Back to HistoryoneansweredWith BenYou24 Jan, 10:42HiDelete for bothBen24 Jan, 10:44FineRead by COORDINATOR in acme-apiHand over again')
  assert.deepEqual(w.place().all.filter((e) => e.className.startsWith('card')).map((e) => e.className), ['card me', 'card'])
  w.rows.m2 = { rows: [{ terminal: 't1', name: 'COORDINATOR', where: 'acme-api', state: 'idle', since: null, coordinator: true, off: null, press: 'p1' }], chosen: null, gone: null, cut: false }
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
  w.says('Delete this message for both?', 'It disappears from your computers and from Ben\u2019s. A computer that is off deletes it when it connects again. What was already handed over to a coordinator stays in that conversation.', 'Hi')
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
  w.says('Old', 'Hi')
  const n = w.of('cc.conversation').filter((i) => i.older === 1).length
  await w.show()
  assert.equal(w.of('cc.conversation').filter((i) => i.older === 1).length, n, 'it ended')
})

test('nothing of a conversation stays once this computer is out of the team', async () => {
  list = { ...nothing, items: [sent()] }
  await w.tab('History')
  await w.click('one')
  await w.show({}, { screen: 'gone', team: null, inbox: null })
  w.not('Hi', 'one')
  list = nothing
  await w.show()
  w.not('Hi', 'one')
})
