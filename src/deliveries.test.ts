import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Deliveries, type Delivery, type Live, type Table } from './deliveries'

const HOUR = 3_600_000
const HERE: Live = { answered: true, open: true, agent: 'claude', session: 's1' }
const row = { message: 'm1', terminal: 't1', agent: 'claude', session: 's1' as string | null, workspace: 'w1', tab: 'COORDINATOR acme', where: 'acme', title: null }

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
  await on.outcome(first.id, first.at, true, null)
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
  await on.outcome(first.id, first.at, false, 'no answer')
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
  assert.equal(table.get(second.id), null)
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

test('use marks nothing as read; opened does, once, and tells the mail at each reading', async () => {
  const { s, on, table } = setup()
  const d = await on.make(row)
  await on.use(d.id, 't1', 'read')
  assert.equal(table.get(d.id)?.readAt, null)
  s.now = 7
  assert.equal(await on.opened(d.id), true)
  s.now = 9
  assert.equal(await on.opened(d.id), true)
  assert.equal(table.get(d.id)?.readAt, 7)
  assert.deepEqual(s.read, ['m1', 'm1'])
})

/** A disk whose writes end only when told: seen at once, undone when they fail and nothing newer is there */
function slowDisk() {
  const data = new Map<string, Delivery>()
  const waiting: ((ok: boolean) => void)[] = []
  const write = (id: string, change: () => void) => {
    const before = data.get(id)
    change()
    const after = data.get(id)
    return new Promise<void>((done, fail) =>
      waiting.push((ok) => {
        if (ok) return done()
        if (data.get(id) === after) {
          if (before) data.set(id, before)
          else data.delete(id)
        }
        fail(new Error('disk'))
      })
    )
  }
  const table: Table<Delivery> = {
    get: (id) => data.get(id) ?? null,
    all: () => [...data.values()],
    put: (id, v) => write(id, () => void data.set(id, v)),
    remove: (id) => write(id, () => void data.delete(id)),
  }
  const tick = () => new Promise((r) => setImmediate(r))
  /** Ends every write asked for so far, and those they lead to; `ok` may tell them apart by their order */
  const end = async (ok: boolean | ((n: number) => boolean) = true) => {
    let n = 0
    for (await tick(); waiting.length > 0; await tick()) {
      for (const w of waiting.splice(0)) w(typeof ok === 'boolean' ? ok : ok(n++))
    }
  }
  /** Ends the first one asked for, alone */
  const one = async (ok = true) => { waiting.shift()!(ok); await tick() }
  return { table, data, end, tick, one }
}

async function onSlowDisk(read: () => Promise<void> = async () => {}) {
  const disk = slowDisk()
  const live = { now: HERE as Live }
  const on = new Deliveries(disk.table, () => 0, async () => live.now, read)
  const made = on.make(row)
  await disk.end()
  return { ...disk, on, live, d: await made }
}

test('another project is chosen while a reading is written: not printed, and it is not read. Once the mail was told, it is', async () => {
  const { on, d, data, tick, end } = await onSlowDisk()
  const opening = on.opened(d.id)
  await tick()
  const moving = on.move('c1', ['m1'])
  await end()
  await tick()
  await end()
  await tick()
  await end()
  assert.equal(await opening, false)
  await moving
  assert.deepEqual([data.get(d.id)?.readAt, data.get(d.id)?.cancelled], [null, 'moved'])
  const next: Deliveries = new Deliveries(memory<Delivery>(), () => 0, async () => HERE, () => next.move('c1', ['m1']))
  const e = await next.make(row)
  assert.equal(await next.opened(e.id), true)
  assert.deepEqual([next.of('m1')?.readAt, next.of('m1')?.cancelled], [0, 'moved'])
})

test('another project is chosen while the disk refuses the reading, or the worker stops then: it is not read', async () => {
  const { on, d, data, tick, end } = await onSlowDisk()
  const opening = on.opened(d.id).catch(() => 'failed')
  await tick()
  const moving = on.move('c1', ['m1'])
  await tick()
  // What the disk has if the worker stops as soon as the cancel is on it
  assert.deepEqual([data.get(d.id)?.readAt, data.get(d.id)?.cancelled], [null, 'moved'])
  await end((n) => n !== 0)
  assert.equal(await opening, 'failed')
  await moving
  assert.deepEqual([data.get(d.id)?.readAt, data.get(d.id)?.cancelled], [null, 'moved'])
})

test('the disk takes a reading and refuses the cancel that came meanwhile: nothing was printed, so it is not read', async () => {
  for (const by of ['move', 'make'] as const) {
    const { on, d, data, tick, end, one } = await onSlowDisk()
    const opening = on.opened(d.id)
    await tick()
    const other = (by === 'move' ? on.move('c1', ['m1']) : on.make({ ...row, terminal: 't2' })).then(() => 'done', () => 'failed')
    await tick()
    // The mark, then the cancel, and all that follows is taken
    await one()
    await one(false)
    await end()
    assert.deepEqual([await opening, await other], [false, 'failed'], by)
    assert.deepEqual([data.get(d.id)?.readAt, data.get(d.id)?.cancelled], [null, null], by)
    // What an agent did read keeps its time when a cancel fails
    const read = on.opened(d.id)
    await end()
    assert.equal(await read, true)
    const again = on.move('c1', ['m1']).catch(() => 'failed')
    await end((n) => n !== 0)
    assert.deepEqual([await again, data.get(d.id)?.readAt], ['failed', 0])
  }
})

test('nothing was printed and the disk refuses more than one write: it is unread at the next cancel, and at the sweep', async () => {
  for (const by of ['cancel', 'sweep', 'read'] as const) {
    const { on, d, data, tick, end, one } = await onSlowDisk()
    const opening = on.opened(d.id)
    await tick()
    const moving = on.move('c1', ['m1']).catch(() => 'failed')
    await tick()
    await one()
    // The cancel, and what puts it back
    await end(false)
    assert.deepEqual([await opening, await moving, data.get(d.id)?.readAt, data.get(d.id)?.cancelled], [false, 'failed', 0, null])
    if (by === 'read') {
      const read = on.opened(d.id)
      await end()
      assert.equal(await read, true)
    }
    const next = by === 'sweep' ? on.sweep() : on.move('c1', ['m1'])
    await end()
    await next
    assert.equal(data.get(d.id)?.readAt, by === 'read' ? 0 : null, by)
  }
})

test('a sweep while a reading is written leaves its mark', async () => {
  const { on, d, data, tick, end } = await onSlowDisk()
  const opening = on.opened(d.id)
  await tick()
  const sweeping = on.sweep()
  await end()
  await sweeping
  assert.deepEqual([await opening, data.get(d.id)?.readAt], [true, 0])
})

test('the mail could not be told, so nothing was printed: a cancel leaves it unread, before that failure or after', async () => {
  for (const when of ['after', 'before'] as const) {
    const told: { fail?: () => void } = {}
    const { on, d, data, end } = await onSlowDisk(() => new Promise((_, fail) => { told.fail = () => fail(new Error('inbox')) }))
    const opening = on.opened(d.id).catch(() => 'failed')
    await end()
    const move = async () => { const m = on.move('c1', ['m1']); await end(); await m }
    if (when === 'before') await move()
    told.fail!()
    await end()
    assert.equal(await opening, 'failed')
    if (when === 'after') await move()
    assert.deepEqual([data.get(d.id)?.readAt, data.get(d.id)?.cancelled], [null, 'moved'], when)
  }
})

test('two readers, and another project is chosen while one of them fails: the other printed it, so it was read', async () => {
  for (const when of ['before', 'after'] as const) {
    const told: { ok(): void; fail(): void }[] = []
    const { on, d, data, end } = await onSlowDisk(() => new Promise((ok, fail) => told.push({ ok, fail: () => fail(new Error('inbox')) })))
    const both = [on.opened(d.id), on.opened(d.id)].map((p) => p.catch(() => 'failed'))
    await end()
    const move = async () => { const m = on.move('c1', ['m1']); await end(); await m }
    if (when === 'before') await move()
    told[0].fail()
    await end()
    if (when === 'after') await move()
    told[1].ok()
    await end()
    assert.deepEqual([await Promise.all(both), data.get(d.id)?.readAt, data.get(d.id)?.cancelled], [['failed', true], 0, 'moved'], when)
  }
})

test('closed, or handed to another agent, while the mail is told: the reading came first, so it is printed', async () => {
  for (const act of ['closed', 'replaced', 'forgotten'] as const) {
    const told: { ok?: () => void } = {}
    const { on, d, data, live, end } = await onSlowDisk(() => new Promise((ok) => { told.ok = ok }))
    const opening = on.opened(d.id)
    await end()
    live.now = { answered: true, open: false, agent: null, session: null }
    const other: Promise<unknown> = act === 'closed' ? on.sweep() : act === 'replaced' ? on.make({ ...row, terminal: 't2' }) : on.forget('m1')
    await end()
    await other
    told.ok!()
    assert.equal(await opening, act !== 'forgotten', act)
    assert.deepEqual([data.get(d.id)?.readAt, data.get(d.id)?.cancelled], act === 'forgotten' ? [undefined, undefined] : [0, act])
  }
})

test('one that was marked and not printed is not answered, and it says that a sweep is due', async () => {
  let fail = true
  const { on, d, end } = await onSlowDisk(async () => { if (fail) throw new Error('inbox') })
  const first = on.opened(d.id).catch(() => 'failed')
  await end()
  assert.deepEqual([await first, on.marked(), await on.use(d.id, d.terminal, 'reply')], ['failed', true, 'read_first'])
  fail = false
  assert.equal(await on.opened(d.id), true)
  assert.equal(on.marked(), false)
  assert.notEqual(await on.use(d.id, d.terminal, 'reply'), 'read_first')
})

test('of two readers one is told and the other is not: it was read', async () => {
  for (const first of [true, false]) {
    let n = 0
    const { on, d, data, end } = await onSlowDisk(async () => { if ((n++ === 0) !== first) throw new Error('inbox') })
    const both = [on.opened(d.id), on.opened(d.id)].map((p) => p.catch(() => 'failed'))
    await end()
    assert.deepEqual(await Promise.all(both), first ? [true, 'failed'] : ['failed', true])
    const moving = on.move('c1', ['m1'])
    await end()
    await moving
    assert.equal(data.get(d.id)?.readAt, 0, String(first))
  }
})

test('forgotten or replaced while the reading is written: not printed', async () => {
  for (const act of ['forget', 'replace']) {
    const { on, d, data, tick, end } = await onSlowDisk()
    const opening = on.opened(d.id)
    await tick()
    const other = act === 'forget' ? on.forget('m1') : on.make({ ...row, terminal: 't2' })
    await end()
    await other
    assert.equal(await opening, false, act)
    if (act === 'replace') assert.deepEqual([data.get(d.id)?.readAt, data.get(d.id)?.cancelled], [null, 'replaced'])
  }
})

test('two first readings at once: neither prints before the disk has it, and neither when it fails', async () => {
  for (const ok of [true, false]) {
    const { on, d, data, tick, end } = await onSlowDisk()
    const results: unknown[] = []
    const both = [on.opened(d.id), on.opened(d.id)].map((p) => p.then((v) => results.push(v), () => results.push('failed')))
    await tick()
    assert.deepEqual(results, [])
    await end(ok)
    await Promise.all(both)
    assert.deepEqual(results, ok ? [true, true] : ['failed', 'failed'])
    assert.equal(data.get(d.id)?.readAt, ok ? 0 : null)
  }
})

test('when the mail cannot be told nothing is printed, and the next reading tells it again', async () => {
  let fail = true
  let told = 0
  const { on, d, data, end } = await onSlowDisk(async () => {
    if (fail) throw new Error('inbox')
    told++
  })
  const first = assert.rejects(on.opened(d.id))
  await end()
  await first
  assert.equal(data.get(d.id)?.readAt, 0)
  fail = false
  assert.equal(await on.opened(d.id), true)
  assert.equal(told, 1)
})

test('the mail is never told of a reading the disk refused, or of one replaced meanwhile', async () => {
  for (const why of ['disk', 'replaced']) {
    let told = 0
    const { on, d, tick, end } = await onSlowDisk(async () => void told++)
    const opening = on.opened(d.id).catch(() => 'failed')
    await tick()
    const other = why === 'replaced' ? on.make({ ...row, terminal: 't2' }) : null
    await end(why === 'replaced')
    await other
    assert.equal(await opening, why === 'replaced' ? false : 'failed')
    assert.equal(told, 0)
  }
})

test('forgotten while its reading is written, and that write fails: it does not come back', async () => {
  const { on, d, data, tick, end } = await onSlowDisk()
  const opening = on.opened(d.id).catch(() => 'failed')
  await tick()
  const forgetting = on.forget('m1')
  await end((n) => n !== 0)
  await forgetting
  assert.equal(await opening, 'failed')
  assert.equal(data.size, 0)
})

test('forget closes every delivery of the message at once, before the disk answers', async () => {
  const { on, d, tick, end } = await onSlowDisk()
  const reading = on.opened(d.id)
  await end()
  await reading
  const again = on.make({ ...row, terminal: 't2' })
  await end()
  const second = await again
  const forgetting = on.forget('m1')
  await tick()
  assert.equal(on.holds(d.id), false)
  assert.equal(on.holds(second.id), false)
  assert.equal(await on.use(second.id, 't2', 'read'), 'refused')
  await end()
  await forgetting
})

test('a press that waits its turn while its message is erased leaves nothing', async () => {
  const { on, data, tick, end } = await onSlowDisk()
  const before = on.make({ ...row, message: 'm2' })
  const press = on.make({ ...row, terminal: 't2' })
  await tick()
  const forgetting = on.forget('m1')
  await end()
  await Promise.all([before, press, forgetting])
  assert.deepEqual([...data.values()].map((d) => d.message), ['m2'])
})

test('the newest press is the one shown, also when several come in one instant', async () => {
  const { on } = setup()
  await on.make(row)
  await on.make(row)
  const last = await on.make({ ...row, terminal: 't2' })
  assert.equal(on.of('m1')?.id, last.id)
})

test('two presses at once, for two agents: one delivery holds', async () => {
  const { on, data, end } = await onSlowDisk()
  const both = [on.make({ ...row, terminal: 't2' }), on.make({ ...row, terminal: 't3' })]
  await end()
  await Promise.all(both)
  assert.deepEqual([...data.values()].filter((d) => d.cancelled === null).map((d) => d.terminal), ['t3'])
})

test('a press the disk refuses leaves the first delivery as it was', async () => {
  const { on, d, data, end, tick } = await onSlowDisk()
  const press = on.make({ ...row, terminal: 't2' })
  const refused = assert.rejects(press)
  await tick()
  await end((n) => n !== 0) // the first is not cancelled, though the second was written
  await refused
  assert.deepEqual([...data.values()].filter((x) => x.cancelled === null).map((x) => x.id), [d.id])
})

test('a second press for the same agent that the disk refuses leaves the notice that arrived working', async () => {
  const { on, d, end } = await onSlowDisk()
  const refused = assert.rejects(on.make(row))
  await end((n) => n !== 0) // the press alone fails, whatever follows it is written
  await refused
  assert.equal(((await on.use(d.id, 't1', 'read')) as Delivery).id, d.id)
})

test('two presses at once, and the first cannot cancel the earlier delivery: one still holds', async () => {
  const { on, data, end } = await onSlowDisk()
  const both = Promise.allSettled([on.make({ ...row, terminal: 't2' }), on.make({ ...row, terminal: 't3' })])
  await end((n) => n !== 0)
  assert.deepEqual((await both).map((r) => r.status), ['rejected', 'fulfilled'])
  assert.deepEqual([...data.values()].filter((d) => d.cancelled === null).map((d) => d.terminal), ['t3'])
})

test('two presses in the same instant are told apart', async () => {
  const { on, table } = setup()
  const first = await on.make(row)
  const second = await on.make(row)
  await on.outcome(second.id, second.at, true, null)
  await on.outcome(first.id, first.at, false, 'timeout')
  assert.equal(table.get(second.id)?.sent, 'sent')
})

test('the sweep asks Orca one question at a time, and one for each terminal', async () => {
  const table = memory<Delivery>()
  let now = 0
  let most = 0
  const terminals: string[] = []
  const look = async (terminal: string) => {
    terminals.push(terminal)
    most = Math.max(most, ++now)
    await new Promise((r) => setImmediate(r))
    now--
    return HERE
  }
  const on = new Deliveries(table, () => 0, look, async () => {})
  for (let i = 0; i < 9; i++) await on.make({ ...row, message: `m${i}`, terminal: `t${i % 3}` })
  await on.sweep()
  assert.deepEqual(terminals, ['t0', 't1', 't2'])
  assert.equal(most, 1)
})

test('a late answer about an earlier press changes nothing', async () => {
  const { s, on, table } = setup()
  const first = await on.make(row)
  s.now = 5
  const second = await on.make(row)
  await on.outcome(second.id, second.at, true, null)
  await on.outcome(first.id, first.at, false, 'timeout')
  assert.equal(table.get(second.id)?.sent, 'sent')
})

test('one write that fails stops neither the sweep nor a forget', async () => {
  for (const act of ['sweep', 'forget']) {
    const { s, on, table } = setup()
    const a = await on.make(row)
    const b = await on.make({ ...row, message: act === 'sweep' ? 'm2' : 'm1', terminal: 't2' })
    s.now = 24 * HOUR + 1
    const { put, remove } = table
    table.put = (id, v) => (id === a.id ? Promise.reject(new Error('disk')) : put(id, v))
    table.remove = (id) => (id === a.id ? Promise.reject(new Error('disk')) : remove(id))
    await assert.rejects(act === 'sweep' ? on.sweep() : on.forget('m1'))
    assert.equal(act === 'sweep' ? table.get(b.id)?.cancelled : table.get(b.id), act === 'sweep' ? 'unread' : null)
  }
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

test('forgotten while Orca answers: refused, and it does not come back', async () => {
  for (const session of ['s1', null]) {
    const { s, on, table } = setup()
    const d = await on.make({ ...row, session })
    s.live = async () => {
      await on.forget('m1')
      return HERE
    }
    assert.equal(await on.use(d.id, 't1', 'read'), 'refused')
    assert.equal(table.get(d.id), null)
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

test('forget erases every delivery of that message, read or not, and no other', async () => {
  const { on, table } = setup()
  const a = await on.make(row)
  await on.opened(a.id)
  await on.make({ ...row, terminal: 't2' })
  const other = await on.make({ ...row, message: 'm2' })
  await on.forget('m1')
  assert.deepEqual(table.all().map((d) => d.id), [other.id])
  assert.equal(on.of('m1'), null)
})

test('the sweep drops what was cancelled unread 7 days after its press, and keeps what was read, so its message does not come back', async () => {
  const { s, on, table } = setup()
  const unread = await on.make(row)
  const read = await on.make({ ...row, message: 'm2' })
  await on.opened(read.id)
  s.now = 25 * HOUR
  await on.sweep()
  assert.equal(table.get(unread.id)?.cancelled, 'unread')
  s.now = 7 * 24 * HOUR + 1
  await on.sweep()
  assert.deepEqual(table.all().map((d) => d.id), [read.id])
})

test('one that an agent read, and the next one did not: 7 days later it still waits for the person', async () => {
  const { s, on, table } = setup()
  const first = await on.make(row)
  await on.opened(first.id)
  s.now = HOUR
  const next = await on.make({ ...row, terminal: 't2' })
  s.now = 26 * HOUR
  await on.sweep()
  assert.equal(table.get(next.id)?.cancelled, 'unread')
  s.now = 9 * 24 * HOUR
  await on.sweep()
  assert.deepEqual([on.of(row.message)?.id, on.of(row.message)?.readAt], [next.id, null])
  await on.forget(row.message)
  assert.deepEqual(table.all(), [])
})

test('after a restart, a send nobody saw end is a failed one, and the next press keeps its id', async () => {
  const data = new Map<string, Delivery>()
  const table: Table<Delivery> = { get: (id) => data.get(id) ?? null, all: () => [...data.values()], put: async (id, v) => void data.set(id, v), remove: async (id) => void data.delete(id) }
  const worker = () => new Deliveries(table, () => 1, async () => ({ answered: false }), async () => {})
  const press = { message: 'm', terminal: 't', agent: 'claude', session: null, workspace: 'w', tab: '', where: '', title: null }
  const before = worker()
  const stopped = await before.make(press)
  const sent = await before.make({ ...press, message: 'm2' })
  await before.outcome(sent.id, sent.at, true, null)
  const after = worker()
  await after.restart('no answer')
  assert.deepEqual([table.get(stopped.id)!.sent, table.get(stopped.id)!.reason], ['failed', 'no answer'])
  assert.equal(after.waiting('m'), null)
  assert.equal(table.get(sent.id)!.sent, 'sent')
  assert.equal((await after.make(press)).id, stopped.id)
})

test('its conversation has another project: every delivery of it ends, read or not, and no other', async () => {
  const { s, on, table } = setup()
  const its = { conversation: 'c1' }
  const unread = await on.make({ ...row, ...its })
  const read = await on.make({ ...row, ...its, message: 'm2' })
  await on.opened(read.id)
  const failed = await on.make({ ...row, ...its, message: 'm3' })
  await on.outcome(failed.id, failed.at, false, 'busy')
  // What an earlier version kept names no conversation
  const old = await on.make({ ...row, message: 'm4' })
  const other = await on.make({ ...row, message: 'm5', conversation: 'c2' })
  const closed = await on.make({ ...row, ...its, message: 'm6' })
  s.live = { ...HERE, open: false } as Live
  await on.use(closed.id, 't1', 'read')
  s.live = HERE
  s.looks = 0
  await on.move('c1', ['m1', 'm4'])
  assert.deepEqual([unread, read, failed, old, other, closed].map((d) => table.get(d.id)!.cancelled), ['moved', 'moved', 'moved', 'moved', null, 'closed'])
  assert.ok(on.moved(read.id) && !on.moved(other.id) && !on.moved('none'))
  assert.deepEqual([await on.use(unread.id, 't1', 'read'), await on.use(read.id, 't1', 'reply'), await on.use(read.id, 't1', 'read')], ['refused', 'refused', 'refused'])
  assert.deepEqual([s.looks, on.waiting('m1'), on.of('m2')?.readAt], [0, null, 0], 'nobody is asked, and who read it is still known')
  // Handed over again: a new id, which the old agent does not have
  assert.notEqual((await on.make({ ...row, ...its })).id, unread.id)
})

test('a change of project and a press at once: the press that came first ends, and one that may not leaves all as it is', async () => {
  const { on, table } = setup()
  const [first] = await Promise.all([on.make({ ...row, conversation: 'c1' }), on.move('c1', [])])
  assert.equal(table.get(first.id)!.cancelled, 'moved')
  const held = await on.make({ ...row, terminal: 't2', conversation: 'c1' })
  assert.equal(await on.make({ ...row, conversation: 'c1' }, () => false), null)
  assert.deepEqual([on.holds(held.id), table.all().length], [true, 2])
  // It is asked in its turn, and not when it was pressed
  let may = true
  const move = on.move('c1', []).then(() => { may = false })
  assert.equal(await on.make({ ...row, terminal: 't3', conversation: 'c1' }, () => may), null)
  await move
})

test('one write that fails stops no other from ending, and is told', async () => {
  const { on, table } = setup()
  const a = await on.make({ ...row, conversation: 'c1' })
  const b = await on.make({ ...row, message: 'm2', conversation: 'c1' })
  const { put } = table
  table.put = (id, v) => (id === a.id ? Promise.reject(new Error('disk')) : put(id, v))
  await assert.rejects(on.move('c1', []))
  assert.equal(table.get(b.id)!.cancelled, 'moved')
  table.put = put
  await on.move('c1', [])
  assert.equal(table.get(a.id)!.cancelled, 'moved')
})

test('whether an agent has a message of a conversation that it can still use', async () => {
  const { s, on } = setup()
  const held = () => [on.held('c1', []), on.held('c9', ['m1']), on.held('c9', [])]
  assert.deepEqual(held(), [false, false, false])
  const d = await on.make({ ...row, conversation: 'c1' })
  assert.deepEqual(held(), [true, true, false])
  await on.outcome(d.id, d.at, false, 'busy')
  assert.deepEqual(held(), [true, true, false], 'its notice may have arrived')
  await on.outcome(d.id, d.at, true, null)
  s.now = 24 * HOUR + 1
  assert.deepEqual(held(), [false, false, false])
  s.now = HOUR
  await on.opened(d.id)
  s.now = 7 * 24 * HOUR
  assert.deepEqual(held(), [true, true, false])
  s.now += HOUR + 1
  assert.deepEqual(held(), [false, false, false])
})
