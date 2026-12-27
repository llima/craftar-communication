import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { stubOrcaCli, type StubOptions } from '../test-support/stub-orca-cli'
import { removeTempDirs } from '../test-support/tmp'
import type { Row } from './coordinators'
import { Deliveries, type Delivery, type Table } from './deliveries'
import { handOver } from './hand-over'
import { notice, runOrca, type Ran, type SendForm } from './orca-cli'

afterEach(removeTempDirs)

const PROGRAM = '/acme/craftar-message'
const ROW: Row = {
  terminal: 'term_1', workspace: { id: 'w1', name: 'MARKER workspace', alone: 'MARKER', project: { id: 'p:1', name: 'MARKER project' } }, title: 'MARKER tab', agent: 'claude', session: 'MARKER-session',
  state: 'idle', since: 1, coordinator: true, showSince: false,
}

function setup() {
  const data = new Map<string, Delivery>()
  const w = { fails: false }
  const table: Table<Delivery> = {
    get: (id) => data.get(id) ?? null,
    all: () => [...data.values()],
    put: async (id, v) => {
      if (w.fails) throw new Error('disk')
      data.set(id, v)
    },
    remove: async (id) => void data.delete(id),
  }
  const deliveries = new Deliveries(table, () => 0, async () => ({ answered: false }), async () => {})
  const press = (send: (f: SendForm) => Promise<Ran>, row = ROW, there = () => true) => handOver({ message: 'MARKER message', conversation: 'MARKER conversation', received: null, title: null, row, deliveries, program: PROGRAM, there, send })
  return { w, table, deliveries, press }
}
const by = (opts: StubOptions, wait?: number) => {
  const stub = stubOrcaCli(opts)
  return { stub, send: (f: SendForm) => runOrca(stub.bin, f, process.env, wait) }
}

test('the delivery is stored before the child runs, and nothing else is in its arguments', async () => {
  const { table, press } = setup()
  const { stub, send } = by({})
  let seen: Delivery[] = []
  const done = await press((f) => ((seen = structuredClone(table.all())), send(f)))
  assert.equal(seen.length, 1)
  assert.equal(seen[0].sent, 'sending')
  assert.deepEqual(done, { state: 'waiting', delivery: seen[0].id, reason: null })
  assert.equal(table.get(done.delivery)!.sent, 'sent')
  const args = stub.calls()[0]
  assert.equal(args[args.indexOf('--body') + 1], notice(PROGRAM, done.delivery))
  assert.equal(args[args.indexOf('--to') + 1], 'term_1')
  assert.ok(!JSON.stringify([args, stub.env()]).includes('MARKER'))
})

test('the one warning a person can act on is said and kept, any other is not', async () => {
  const says = async (warnings: unknown) => {
    const { table, press } = setup()
    const done = await press(by({ send: { ok: true, result: { warnings } } }).send)
    assert.equal(done.state, 'waiting')
    assert.equal(table.get(done.delivery)!.reason, done.reason)
    return done.reason
  }
  const typed = 'That terminal has text you typed and did not send. The message goes in once you send or clear it.'
  assert.equal(await says(['the mailbox', "Queued. acme's terminal has typed text that is not sent yet; delivery is held."]), typed)
  for (const other of [['the mailbox'], [], undefined, 'typed text that is not sent', [7, null]]) assert.equal(await says(other), null)
})

test('a send that fails or is unclear: its reason, and the next press keeps the id', async () => {
  const { table, press } = setup()
  const no = await press(by({ send: { ok: false, error: { message: 'no such terminal' } }, exit: 1 }).send)
  assert.deepEqual([no.state, no.reason], ['failed', 'no such terminal'])
  const late = await press(by({ delayMs: 2_000 }, 100).send)
  assert.deepEqual([late.state, late.reason, late.delivery], ['failed', 'Orca did not answer. Try again.', no.delivery])
  assert.equal(table.get(no.delivery)!.sent, 'failed')
  const yes = await press(by({}).send)
  assert.deepEqual([yes.state, yes.reason, yes.delivery], ['waiting', null, no.delivery])
  assert.equal(table.all().length, 1)
})

test('another coordinator cancels the first', async () => {
  const { table, press, deliveries } = setup()
  const one = await press(by({}).send)
  const two = await press(by({}).send, { ...ROW, terminal: 'term_2' })
  assert.equal(table.get(one.delivery)!.cancelled, 'replaced')
  assert.equal(deliveries.holds(two.delivery), true)
})

test('two presses at once: only the last one holds, and it is sent', async () => {
  const { press, deliveries } = setup()
  const a = by({})
  const b = by({})
  const [one, two] = await Promise.all([press(a.send), press(b.send, { ...ROW, terminal: 'term_2' })])
  assert.equal(b.stub.calls().length, 1)
  assert.deepEqual([deliveries.holds(one.delivery), deliveries.holds(two.delivery)], [false, true])
})

test('a message deleted, or its delivery, while it is stored: nothing is sent', async () => {
  for (const how of ['there', 'forget']) {
    const { press, deliveries } = setup()
    const { stub, send } = by({})
    const make = deliveries.make.bind(deliveries)
    deliveries.make = async (d) => {
      const made = await make(d)
      if (how === 'forget') await deliveries.forget(d.message)
      return made
    }
    const done = await press(send, ROW, () => how !== 'there')
    assert.deepEqual([done.state, done.reason], ['failed', null], how)
    assert.equal(stub.calls().length, 0)
  }
})

test('a disk that refuses the delivery sends nothing; one that refuses what Orca said changes nothing', async () => {
  const first = setup()
  first.w.fails = true
  const { stub, send } = by({})
  await assert.rejects(first.press(send))
  assert.equal(stub.calls().length, 0)
  const second = setup()
  const done = await second.press((f) => ((second.w.fails = true), send(f)))
  assert.equal(done.state, 'waiting')
  assert.equal(second.deliveries.waiting('MARKER message')!.id, done.delivery)
})

test('a send that throws is a failed one, never one that waits', async () => {
  const { table, press, deliveries } = setup()
  const thrown = await press(async () => { throw new Error('MARKER') })
  assert.deepEqual([thrown.state, thrown.reason], ['failed', 'Orca did not answer. Try again.'])
  assert.equal(deliveries.waiting('MARKER message'), null)
  // A terminal that the runner refuses
  const refused = await press(by({}).send, { ...ROW, terminal: '--from' })
  assert.equal(refused.state, 'failed')
  assert.equal(table.get(refused.delivery)!.sent, 'failed')
})

test('the same row pressed twice at once is one send, and both get its answer', async () => {
  const { press } = setup()
  const { stub, send } = by({ delayMs: 100 })
  const [one, two] = await Promise.all([press(send), press(send)])
  assert.deepEqual(one, two)
  assert.equal(stub.calls().length, 1)
  await press(send)
  assert.equal(stub.calls().length, 2)
})

test('one row, another, and the first again: the last one holds, and was sent', async () => {
  const { press, deliveries } = setup()
  const a = by({ delayMs: 100 })
  const b = by({ delayMs: 100 })
  const all = await Promise.all([press(a.send), press(b.send, { ...ROW, terminal: 'term_2' }), press(a.send)])
  assert.deepEqual(all.map((x) => deliveries.holds(x.delivery)), [false, false, true])
  assert.equal(all[2].state, 'waiting')
})

test('a notice that did arrive still counts when the next one for it fails', async () => {
  const { table, press } = setup()
  await press(by({}).send)
  const again = await press(by({ send: { ok: false, error: { message: 'busy' } } }).send)
  assert.deepEqual([again.state, again.reason], ['waiting', 'busy'])
  assert.deepEqual([table.get(again.delivery)!.sent, table.get(again.delivery)!.reason], ['sent', 'busy'])
})

test('a message deleted while a second press is stored does not wait, though its first notice arrived', async () => {
  const { press } = setup()
  await press(by({}).send)
  const { stub, send } = by({})
  assert.equal((await press(send, ROW, () => false)).state, 'failed')
  assert.deepEqual(stub.calls(), [])
})

test('another project is chosen while Orca takes the notice: it is not said to be done, whatever is pressed after', async () => {
  const { press, deliveries, table } = setup()
  const { stub, send } = by({ delayMs: 60 })
  const going = press(send)
  while (table.all().length === 0 || stub.calls().length === 0) await new Promise((r) => setTimeout(r, 5))
  await deliveries.move('MARKER conversation', [])
  const next = press(by({}).send, { ...ROW, terminal: 'term_2' })
  assert.deepEqual([(await going).state, (await going).reason, (await next).state], ['failed', null, 'waiting'])
})
