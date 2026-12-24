import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Deliveries, type Delivery, type Live, type Table } from './deliveries'

const HOUR = 3_600_000
const HERE: Live = { answered: true, open: true, agent: 'claude', session: 's1' }
const row = { message: 'm1', terminal: 't1', agent: 'claude', session: 's1' as string | null, workspace: 'w1', tab: 'COORDINATOR acme', where: 'acme' }

function memory<T>(): Table<T> {
  const data = new Map<string, T>()
  return {
    get: (id) => data.get(id) ?? null,
    all: () => [...data.values()],
    put: async (id, v) => void data.set(id, v),
    remove: async (id) => void data.delete(id),
  }
}

function setup() {
  const s = { now: 0, live: HERE as Live | (() => Promise<Live>), looks: 0, read: [] as string[] }
  const table = memory<Delivery>()
  const look = async () => {
    s.looks++
    return typeof s.live === 'function' ? s.live() : s.live
  }
  const on = new Deliveries(table, () => s.now, look, async (m) => void s.read.push(m))
  return { s, table, on }
}

test('a delivery is stored with an id of 32 hex characters', async () => {
  const { on, table } = setup()
  const d = await on.make(row)
  assert.match(d.id, /^[0-9a-f]{32}$/)
  assert.deepEqual(table.get(d.id), { ...row, id: d.id, sent: 'sending', reason: null, at: 0, readAt: null, cancelled: null })
})

test('pressed again for the same agent, unread: the same id and a new time', async () => {
  const { s, on, table } = setup()
  const first = await on.make(row)
  await on.outcome(first.id, true, null)
  s.now = 5
  const second = await on.make(row)
  assert.equal(second.id, first.id)
  assert.equal(second.at, 5)
  assert.equal(second.sent, 'sending')
  assert.equal(table.all().length, 1)
})

test('a failed send leaves nothing waiting, and the next press has the same id', async () => {
  const { on } = setup()
  const first = await on.make(row)
  assert.equal(on.waiting('m1')?.id, first.id)
  await on.outcome(first.id, false, 'no answer')
  assert.equal(on.waiting('m1'), null)
  assert.equal(on.of('m1')?.reason, 'no answer')
  const second = await on.make(row)
  assert.equal(second.id, first.id)
  assert.equal(second.reason, null)
  assert.equal(on.waiting('m1')?.id, first.id)
})

test('another terminal, session, agent or workspace replaces the first', async () => {
  for (const other of [{ terminal: 't2' }, { session: 's2' }, { agent: 'codex' }, { workspace: 'w2' }]) {
    const { on, table } = setup()
    const first = await on.make(row)
    const second = await on.make({ ...row, ...other })
    assert.notEqual(second.id, first.id)
    assert.equal(table.get(first.id)?.cancelled, 'replaced')
    assert.equal(on.of('m1')?.id, second.id)
  }
})

test('handed over again after it was read, or after it was cancelled: a new id', async () => {
  const { on, table } = setup()
  const first = await on.make(row)
  await on.opened(first.id)
  const second = await on.make(row)
  assert.notEqual(second.id, first.id)
  assert.equal(table.get(first.id)?.cancelled, 'replaced')
  await on.forget('m1')
  const third = await on.make(row)
  assert.notEqual(third.id, second.id)
  assert.equal(table.get(second.id)?.cancelled, 'gone')
})

test('only its own terminal, and only a delivery that exists', async () => {
  const { s, on } = setup()
  const d = await on.make(row)
  assert.equal(await on.use(d.id, 't2', 'read'), 'refused')
  assert.equal(await on.use(d.id, null, 'read'), 'refused')
  assert.equal(await on.use('0'.repeat(32), 't1', 'read'), 'refused')
  assert.equal(s.looks, 0)
  assert.equal(((await on.use(d.id, 't1', 'read')) as Delivery).id, d.id)
})

test('use marks nothing as read; opened does, and tells the inbox once', async () => {
  const { s, on, table } = setup()
  const d = await on.make(row)
  await on.use(d.id, 't1', 'read')
  assert.equal(table.get(d.id)?.readAt, null)
  s.now = 7
  assert.equal(await on.opened(d.id), true)
  s.now = 9
  assert.equal(await on.opened(d.id), true)
  assert.equal(table.get(d.id)?.readAt, 7)
  assert.deepEqual(s.read, ['m1'])
})

test('two first readings at once tell the inbox once', async () => {
  const { s, on } = setup()
  const d = await on.make(row)
  await Promise.all([on.opened(d.id), on.opened(d.id)])
  assert.deepEqual(s.read, ['m1'])
})

test('when the inbox could not be told, the next reading tells it again', async () => {
  const table = memory<Delivery>()
  let fail = true
  let told = 0
  const on = new Deliveries(table, () => 0, async () => HERE, async () => {
    if (fail) throw new Error('disk')
    told++
  })
  const d = await on.make(row)
  await assert.rejects(on.opened(d.id))
  assert.equal(table.get(d.id)?.readAt, null)
  fail = false
  assert.equal(await on.opened(d.id), true)
  assert.equal(told, 1)
})

test('unread: usable for 24 hours, then cancelled, with no sweep in between', async () => {
  const { s, on, table } = setup()
  const d = await on.make(row)
  s.now = 24 * HOUR - 1000
  assert.notEqual(await on.use(d.id, 't1', 'read'), 'refused')
  s.now = 24 * HOUR + 1000
  assert.equal(await on.use(d.id, 't1', 'read'), 'refused')
  assert.equal(table.get(d.id)?.cancelled, 'unread')
})

test('read again for 24 hours after the first reading, answered for 7 days', async () => {
  const { s, on, table } = setup()
  const d = await on.make(row)
  assert.equal(await on.use(d.id, 't1', 'reply'), 'read_first')
  s.now = HOUR
  await on.opened(d.id)
  s.now = 25 * HOUR - 1000
  assert.notEqual(await on.use(d.id, 't1', 'read'), 'refused')
  s.now = 25 * HOUR + 1000
  assert.equal(await on.use(d.id, 't1', 'read'), 'refused')
  assert.notEqual(await on.use(d.id, 't1', 'reply'), 'refused')
  s.now = HOUR + 7 * 24 * HOUR - 1000
  assert.notEqual(await on.use(d.id, 't1', 'reply'), 'refused')
  s.now += 2000
  assert.equal(await on.use(d.id, 't1', 'reply'), 'refused')
  assert.equal(table.get(d.id)?.cancelled, null)
})

const TABLE: [string, string | null, Live, 'goes on' | 'unsure' | 'closed' | 'changed', string | null][] = [
  ['no answer', 's1', { answered: false }, 'unsure', 's1'],
  ['the terminal is not open', 's1', { answered: true, open: false, agent: null, session: null }, 'closed', 's1'],
  ['another agent kind', 's1', { ...HERE, agent: 'codex' } as Live, 'changed', 's1'],
  ['no session recorded, one now', null, HERE, 'goes on', 's1'],
  ['no session recorded, none now', null, { ...HERE, session: null } as Live, 'goes on', null],
  ['the recorded session', 's1', HERE, 'goes on', 's1'],
  ['another session', 's1', { ...HERE, session: 's2' } as Live, 'changed', 's1'],
  ['one recorded, none now', 's1', { ...HERE, session: null } as Live, 'unsure', 's1'],
  ['no agent named there now', 's1', { ...HERE, agent: null } as Live, 'unsure', 's1'],
]
for (const [name, session, live, result, kept] of TABLE) {
  test(`what Orca says, ${name}: ${result}, for use and for the sweep`, async () => {
    const cancelled = result === 'closed' || result === 'changed' ? result : null
    const { s, on, table } = setup()
    const d = await on.make({ ...row, session })
    s.live = live
    const got = await on.use(d.id, 't1', 'read')
    assert.equal(typeof got === 'string' ? got : 'goes on', cancelled ? 'refused' : result)
    assert.equal(table.get(d.id)?.cancelled, cancelled)
    assert.equal(table.get(d.id)?.session, kept)

    const again = setup()
    const e = await again.on.make({ ...row, session })
    again.s.live = live
    await again.on.sweep()
    assert.equal(again.table.get(e.id)?.cancelled, cancelled)
    assert.equal(again.table.get(e.id)?.session, kept)
  })
}

test('no session, then one, then another: kept, then cancelled', async () => {
  const { s, on, table } = setup()
  const d = await on.make({ ...row, session: null })
  assert.equal(((await on.use(d.id, 't1', 'read')) as Delivery).session, 's1')
  s.live = { ...HERE, session: 's2' } as Live
  assert.equal(await on.use(d.id, 't1', 'read'), 'refused')
  assert.equal(table.get(d.id)?.cancelled, 'changed')
})

test('a look that fails is no answer', async () => {
  const { s, on, table } = setup()
  const d = await on.make(row)
  s.live = () => Promise.reject(new Error('acme'))
  assert.equal(await on.use(d.id, 't1', 'read'), 'unsure')
  assert.equal(table.get(d.id)?.cancelled, null)
})

test('cancelled while Orca answers: refused, and it stays cancelled', async () => {
  for (const session of ['s1', null]) {
    const { s, on, table } = setup()
    const d = await on.make({ ...row, session })
    s.live = async () => {
      await on.forget('m1')
      return HERE
    }
    assert.equal(await on.use(d.id, 't1', 'read'), 'refused')
    assert.equal(table.get(d.id)?.cancelled, 'gone')
    assert.equal(await on.opened(d.id), false)
    assert.deepEqual(s.read, [])
  }
})

test('the sweep cancels what is unread after 24 hours, and asks nothing about what can no longer be used', async () => {
  const { s, on, table } = setup()
  const old = await on.make(row)
  const read = await on.make({ ...row, message: 'm2' })
  await on.opened(read.id)
  s.now = 24 * HOUR + 1
  await on.sweep()
  assert.equal(table.get(old.id)?.cancelled, 'unread')
  assert.equal(table.get(read.id)?.cancelled, null)
  assert.equal(s.looks, 1)
  s.now = 8 * 24 * HOUR
  await on.sweep()
  assert.equal(s.looks, 1)
})

test('forget closes every delivery of that message, read or not, and no other', async () => {
  const { on, table } = setup()
  const a = await on.make(row)
  const b = await on.make({ ...row, message: 'm2' })
  await on.opened(a.id)
  await on.forget('m1')
  assert.equal(table.get(a.id)?.cancelled, 'gone')
  assert.equal(table.get(b.id)?.cancelled, null)
  assert.equal(on.of('m3'), null)
})
