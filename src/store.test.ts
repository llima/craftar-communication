import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { fakeSecrets, fakeStorage, HostSays, TOTAL_BYTES, VALUE_BYTES } from '../test-support/fake-host'
import { randomBytes, toB64 } from '../protocol/index'
import { setWaitForTests, StoreFailed } from './host'
import { Store, type Kept } from './store'
import { Vault } from './vault'

afterEach(() => setWaitForTests(null))
const soon = (ms = 5) => new Promise((r) => setTimeout(r, ms))
const seed = () => toB64(randomBytes(32))
const MB = 1024 * 1024

async function setup(data = new Map<string, string>(), secrets = fakeSecrets()) {
  const disk = fakeStorage(data)
  const vault = new Vault(secrets.api, secrets.protection)
  const said: string[] = []
  const store = new Store(disk.api, vault, (e) => said.push(e))
  if ((await vault.open((await store.look()) === 'sealed')) === 'none')
    await vault.create({ v: 1, epochs: 0, team: 't1', machine: { id: 'm1', sign: seed(), box: seed() }, storage: seed() })
  await store.open()
  return { disk: disk.w, data, secrets, vault, store, said, again: () => setup(data, secrets) }
}
const message = (n: number, bytes = 100, over: Partial<Kept> = {}): Kept => ({
  id: 'm' + n, event: n, receivedAt: new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString(), deliveredAt: null,
  conversation: 'c' + (n % 2), from: 'p1', to: 'p2', wire: { payload: 'x'.repeat(bytes), sig: 's' }, ...over,
})

test('nothing of a text, title, name, coordinator or draft is in clear, in a value or in the name of an entry', async () => {
  const s = await setup()
  for (const name of ['drafts', 'deliveries', 'outbox', 'aside', 'origins', 'returned', 'talks', 'projects'] as const) await s.store.table<object>(name).put('MARKER-id', { a: 'MARKER' })
  for (const name of ['log', 'records', 'cursor', 'ids', 'refusals', 'clock', 'pending', 'recovery', 'notices'] as const) await s.store.blob<string>(name).put('MARKER')
  await s.store.messages.put(message(1, 9, { id: 'MARKER', from: 'MARKER' }), true)
  await s.store.cards.put({ setup: true, rule: false, update: null })
  assert.ok(!JSON.stringify([...s.data]).includes('MARKER'))
  for (const [name, value] of s.data) assert.match(name + value, /^[a-z]+\/\d+(\/\d+)?"v1\.[A-Za-z0-9_-]+"$/)
  const again = (await s.again()).store
  assert.deepEqual(again.table('origins').all(), [{ a: 'MARKER' }])
  assert.equal(again.blob('recovery').get(), 'MARKER')
  assert.equal(again.messages.get('MARKER')!.from, 'MARKER')
  assert.equal(again.cards.get().setup, true)
})

test('a table: seen at once, there after a restart, and gone when removed', async () => {
  const s = await setup()
  const t = s.store.table<number>('drafts')
  const writing = [t.put('a', 1), t.put('b', 2), t.put('a', 3), t.remove('b')]
  assert.deepEqual([t.get('a'), t.get('b'), t.all()], [3, null, [3]])
  await Promise.all(writing)
  assert.deepEqual((await s.again()).store.table('drafts').all(), [3])
  await t.remove('a')
  await t.remove('never')
  assert.deepEqual([...s.data.keys()], [])
})

test('what a table was given does not change with the object', async () => {
  const s = await setup()
  const t = s.store.table<{ a: number }>('drafts')
  const value = { a: 1 }
  const writing = t.put('x', value)
  value.a = 2
  await writing
  assert.deepEqual((await s.again()).store.table('drafts').get('x'), { a: 1 })
})

test('a write that fails is undone, never over a newer one, and never on the disk by the next', async () => {
  const s = await setup()
  const t = s.store.table<number>('drafts')
  await t.put('a', 1)
  let fails = 1
  s.disk.instead = (m) => (m === 'set' && fails-- > 0 ? new HostSays('action_failed') : null)
  await assert.rejects(t.put('a', 2), (e) => e instanceof StoreFailed && !String(e).includes('MARKER'))
  assert.equal(t.get('a'), 1)
  assert.deepEqual(s.said, ['store_failed'])

  fails = 1
  const [bad, gone] = [t.put('a', 2), t.remove('a')]
  await assert.rejects(bad)
  await gone
  assert.equal(t.get('a'), null)
  assert.deepEqual((await s.again()).store.table('drafts').all(), [])

  fails = 1
  const [lost, kept] = [t.put('b', 5), t.put('c', 6)]
  await assert.rejects(lost)
  await kept
  assert.deepEqual([t.get('b'), t.get('c')], [null, 6])
  assert.deepEqual((await s.again()).store.table('drafts').all(), [6])

  // The newer one fails too: what the disk has, not the one before it
  s.disk.instead = (m) => (m === 'set' ? new HostSays('action_failed') : null)
  await Promise.allSettled([t.put('c', 7), t.put('c', 8)])
  assert.equal(t.get('c'), 6)
})

test('a table larger than a value is in pages, one written for each change', async () => {
  const s = await setup()
  const t = s.store.table<string>('outbox')
  for (let i = 0; i < 12; i++) await t.put('i' + i, String(i).padEnd(50_000, 'é'))
  assert.ok(s.disk.largest <= VALUE_BYTES)
  assert.ok(s.data.size >= 4)
  s.disk.writes.length = 0
  await t.put('i3', 'small')
  assert.equal(s.disk.writes.length, 1)
  // One that no longer fits its page moves, and there is one of it
  await t.put('i3', 'y'.repeat(170_000))
  const again = (await s.again()).store.table<string>('outbox')
  assert.equal(again.all().length, 12)
  assert.equal(again.get('i3')![0], 'y')
  await again.remove('i3')
  assert.equal((await s.again()).store.table('outbox').get('i3'), null)
  await assert.rejects(t.put('big', 'x'.repeat(180_000)), StoreFailed)
  assert.equal(t.get('big'), null)
})

test('stopped at any write while an item moves page, it is the old or the new one, and a removal is for good', async () => {
  for (let left = 0; left < 3; left++) {
    const s = await setup()
    const t = s.store.table<string>('outbox')
    await t.put('a', 'a'.repeat(90_000))
    await t.put('b', 'b'.repeat(80_000))
    s.disk.left = left
    void t.put('b', 'c'.repeat(150_000))
    await new Promise((r) => setTimeout(r, 40))
    const next = await s.again()
    const again = next.store.table<string>('outbox')
    assert.equal(again.get('b')![0], left === 0 ? 'b' : 'c')
    assert.equal(again.all().length, 2)
    await again.remove('b')
    assert.equal((await s.again()).store.table('outbox').get('b'), null, String(left))
  }
})

test('a blob as large as a record comes back whole', async () => {
  const s = await setup()
  const big = 'é\u{1F600}'.repeat(120_000)
  await s.store.blob('records').put({ big })
  assert.ok(s.disk.largest <= VALUE_BYTES)
  assert.deepEqual((await s.again()).store.blob('records').get(), { big })
  await s.store.blob('records').put(null)
  assert.equal(s.data.size, 0)
})

test('stopped after any single write of a blob, it is the old or the new one, whole, and nothing else stays', async () => {
  const [old, next] = ['o'.repeat(400_000), 'n'.repeat(500_000)]
  let writes = 1
  for (let left = 0; left < writes; left++) {
    const s = await setup()
    await s.store.blob('log').put(old)
    if (left === 0) {
      const counted = await setup()
      await counted.store.blob('log').put(old)
      counted.disk.writes.length = 0
      await counted.store.blob('log').put(next)
      writes = counted.disk.writes.length
      assert.ok(writes >= 7)
    }
    s.disk.left = left
    void s.store.blob('log').put(next)
    await new Promise((r) => setTimeout(r, 60))
    const again = await s.again()
    const got = again.store.blob<string>('log').get()
    assert.ok(got === old || got === next, String(left))
    assert.equal(s.data.size, got === old ? 4 : 4, String(left))
  }
})

test('a blob whose write failed keeps what it had, here and after a restart', async () => {
  const s = await setup()
  const b = s.store.blob<string>('ids')
  await b.put('old')
  for (const at of [1, 2]) {
    let n = 0
    s.disk.instead = (m) => (m === 'set' && ++n === at ? new HostSays('action_failed') : null)
    await assert.rejects(b.put('new'), StoreFailed)
    assert.equal(b.get(), 'old')
    assert.equal((await s.again()).store.blob('ids').get(), 'old')
  }
  s.disk.instead = () => null
  await b.put('newer')
  assert.equal((await s.again()).store.blob('ids').get(), 'newer')
  assert.equal(s.data.size, 2)
})

test('messages: by conversation, newest first, replaced, and gone when removed', async () => {
  const s = await setup()
  for (const n of [2, 1, 3]) assert.equal(await s.store.messages.put(message(n), false), true)
  assert.deepEqual(s.store.messages.newest().map((k) => k.id), ['m3', 'm2', 'm1'])
  await s.store.messages.put(message(2, 10, { deliveredAt: 'now' }), false)
  await s.store.messages.remove('m1')
  await s.store.messages.remove('never')
  const { store } = await s.again()
  assert.deepEqual(store.messages.newest().map((k) => [k.id, k.deliveredAt]), [['m3', null], ['m2', 'now']])
  assert.equal(store.messages.get('m1'), null)
})

test('messages have 4 MiB: the oldest leave first, never a pinned one', async () => {
  const s = await setup()
  // About 100 KB each once sealed
  for (let n = 1; n <= 50; n++) assert.equal(await s.store.messages.put(message(n, 75_000), n === 2), true)
  const ids = s.store.messages.newest().map((k) => k.id)
  assert.equal(ids.at(-1), 'm2')
  assert.ok(!ids.includes('m1') && !ids.includes('m3') && ids.includes('m50'))
  const { messages } = s.store.size()
  assert.ok(messages <= 4 * MB && messages > 3.8 * MB, String(messages))
  assert.deepEqual((await s.again()).store.messages.newest().map((k) => k.id), ids)
  // One older than all the others makes no room for itself, and that is not a full store
  assert.equal(await s.store.messages.put(message(0, 75_000), false), true)
  assert.equal(s.store.messages.get('m0'), null)
  assert.equal(s.store.size().full, false)
})

test('when what is not handed over fills it, a new one is not kept, and nothing leaves', async () => {
  const s = await setup()
  let n = 0
  while (await s.store.messages.put(message(++n, 75_000), true)) assert.ok(n < 60)
  assert.equal(s.store.messages.newest().length, n - 1)
  assert.equal(s.store.size().full, true)
  const { store } = await s.again()
  await store.messages.unpin('m1')
  assert.equal(await store.messages.put(message(n, 75_000), true), true)
  assert.equal(store.messages.newest().length, n, 'the one that may leave borrows the log\'s room')
  assert.equal(store.size().full, false)
})

test('one that may leave again borrows the log\'s room, and gives it back', async () => {
  const s = await setup()
  let n = 0
  while (await s.store.messages.put(message(++n, 75_000), true)) assert.ok(n < 60)
  assert.equal(await s.store.messages.put(message(99, 75_000), false), true)
  assert.equal(await s.store.messages.put(message(98, 75_000), true), false)
  for (const size of [600_000, 640_000, 680_000, 720_000]) if (s.store.messages.get('m99')) await s.store.blob('log').put('l'.repeat(size))
  assert.deepEqual([s.store.messages.get('m99'), s.store.messages.newest().length], [null, n - 1])
})

test('the log, the ids and the tables take what they need first', async () => {
  const s = await setup()
  for (let n = 1; n <= 50; n++) await s.store.messages.put(message(n, 75_000), false)
  await s.store.blob('records').put('r'.repeat(720_000))
  await s.store.blob('records').put('s'.repeat(720_000))
  await s.store.blob('log').put('l'.repeat(400_000))
  for (let i = 0; i < 8; i++) await s.store.table('drafts').put('d' + i, 'd'.repeat(60_000))
  assert.equal(s.store.blob<string>('records').get()![0], 's')
  assert.ok(s.disk.used() <= TOTAL_BYTES)
  await s.store.messages.put(message(51, 75_000), false)
  assert.equal(s.store.messages.newest()[0].id, 'm51')
  assert.ok(s.store.size().messages < 3.8 * MB)
  assert.deepEqual(s.said, [])
})

test('a page that does not open loses that page only, is said, and is deleted only on a press', async () => {
  const s = await setup()
  const t = s.store.table<string>('drafts')
  await t.put('a', 'a'.repeat(100_000))
  await t.put('b', 'b'.repeat(100_000))
  await s.store.messages.put(message(1), true)
  s.data.set('drafts/1', s.data.get('drafts/2')!)
  const again = await s.again()
  assert.deepEqual(again.store.table<string>('drafts').all().map((x) => x[0]), ['b'])
  assert.deepEqual(again.said, ['store_failed'])
  assert.equal(again.store.lost(), true)
  await again.store.table('drafts').put('c', 'c'.repeat(100_000))
  assert.ok(s.data.has('drafts/1'))
  assert.equal(s.data.get('drafts/1'), (await s.again(), s.data.get('drafts/1')))
  await again.store.dismissLost()
  assert.ok(!s.data.has('drafts/1'))
  const last = await s.again()
  assert.equal(last.store.lost(), false)
  assert.equal(last.store.table('drafts').all().length, 2)
  assert.equal(last.store.messages.newest().length, 1)
})

test('a blob that does not open is as if it was never there, and the next one replaces it', async () => {
  const s = await setup()
  await s.store.blob('cursor').put(1)
  const part = [...s.data.keys()].find((k) => k.startsWith('cursor/') && k.split('/').length === 3)!
  s.data.set(part, '"v1.AAAA"')
  const again = await s.again()
  assert.equal(again.store.blob('cursor').get(), null)
  assert.equal(again.store.lost(), false)
  await again.store.blob('cursor').put(2)
  assert.equal((await s.again()).store.blob('cursor').get(), 2)
})

test('a read that Orca refuses is not a page that is lost: the store stays closed', async () => {
  const s = await setup()
  await s.store.table('drafts').put('a', 1)
  const disk = fakeStorage(s.data)
  const store = new Store(disk.api, s.vault, () => {})
  disk.w.instead = (m, key) => (m === 'get' && key === 'drafts/1' ? new HostSays('unavailable') : null)
  await assert.rejects(store.open(), StoreFailed)
  await assert.rejects(store.table('drafts').put('b', 2), StoreFailed)
  await assert.rejects(store.blob('log').put(2), StoreFailed)
  assert.equal(store.table('drafts').get('b'), null)
  disk.w.instead = () => null
  await store.open()
  assert.equal(store.table('drafts').get('a'), 1)
})

test('rate limited, it waits as long as Orca says and writes once more', async () => {
  const s = await setup()
  let times = 2
  s.disk.instead = (m) => (m === 'set' && times-- > 0 ? new HostSays('rate_limited', 40) : null)
  const from = Date.now()
  await s.store.table('drafts').put('a', 1)
  assert.ok(Date.now() - from >= 75)
  assert.deepEqual(s.said, [])
  assert.equal(s.data.size, 1)
})

test('the cards before a team are kept in memory, and what Set up did is in clear', async () => {
  const disk = fakeStorage()
  const secrets = fakeSecrets()
  const vault = new Vault(secrets.api, secrets.protection)
  const store = new Store(disk.api, vault, () => {})
  assert.equal(await store.look(), 'nothing')
  assert.deepEqual(store.cards.get(), { setup: false, rule: false, update: null })
  await store.cards.put({ setup: true, rule: false, update: null })
  assert.equal(disk.data.size, 0)
  const record = { node: { path: '/acme/node', asOrca: false }, protocol: 1, version: '1.0.0', files: [], folders: [] } as never
  await store.setup.save(record)
  assert.deepEqual(await store.setup.load(), record)
  assert.equal(await store.look(), 'nothing')
  await vault.open(false)
  await vault.create({ v: 1, epochs: 0, team: null, machine: { id: 'm1', sign: seed(), box: seed() }, storage: seed() })
  await store.open()
  assert.equal(store.cards.get().setup, true)
  for (const name of ['drafts', 'talks', 'projects'] as const) await store.table(name).put('a', 1)
  assert.equal(await store.look(), 'sealed')
  await store.erase(async () => {})
  assert.deepEqual([...disk.data.keys()], ['setup'])
  for (const name of ['drafts', 'talks', 'projects'] as const) assert.deepEqual(store.table(name).all(), [])
  await assert.rejects(store.table('drafts').put('a', 1), StoreFailed)
  await store.setup.save(null)
  assert.equal(await store.setup.load(), null)
})

test('erased with writes on their way: nothing comes back', async () => {
  const s = await setup()
  const writes = [s.store.table('drafts').put('a', 1), s.store.blob('log').put('x'), s.store.messages.put(message(1), true)]
  const erased = s.store.erase(async () => {})
  await Promise.allSettled(writes)
  await erased
  assert.equal(s.data.size, 0)
  assert.deepEqual([s.store.table('drafts').all(), s.store.blob('log').get(), s.store.messages.newest()], [[], null, []])
})

test('an item that moved to another page leaves no copy in the first one', async () => {
  const s = await setup()
  const t = s.store.table<string>('outbox')
  await t.put('a', 'a'.repeat(90_000))
  await t.put('b', 'b'.repeat(80_000))
  await t.put('b', 'c'.repeat(150_000))
  s.disk.writes.length = 0
  await t.remove('b')
  assert.deepEqual(s.disk.writes, ['outbox/2'])
})

test('an erase that Orca stops in the middle says so, and the next one ends it', async () => {
  const s = await setup()
  await s.store.table('drafts').put('a', 1)
  await s.store.blob('log').put('x')
  s.disk.instead = (m, key) => (m === 'delete' && key === 'drafts/1' ? new HostSays('action_failed') : null)
  await assert.rejects(s.store.erase(async () => {}), StoreFailed)
  assert.ok(s.data.has('drafts/1'))
  assert.equal(await s.store.look(), 'erasing')
  s.disk.instead = () => null
  await s.store.erase(async () => {})
  assert.equal(s.data.size, 0)
})

/** The next write of this kind is refused although it took effect */
const although = (s: { disk: ReturnType<typeof fakeStorage>['w'] }, times = 1) =>
  void (s.disk.although = (m) => (m === 'set' && times-- > 0 ? new HostSays('action_failed') : null))

test('a write that was refused although it landed does not come back once its item is removed', async () => {
  const s = await setup()
  const t = s.store.table<string>('deliveries')
  although(s)
  await assert.rejects(t.put('a', 'a'))
  await t.remove('a')
  await t.put('b', 'b')
  although(s)
  await assert.rejects(t.put('c', 'c'))
  await t.remove('c')
  // On its way to another page
  await t.put('d', 'd'.repeat(100_000))
  although(s)
  await assert.rejects(t.put('d', 'e'.repeat(179_000)))
  await t.remove('d')
  assert.deepEqual((await s.again()).store.table('deliveries').all(), ['b'])

  although(s)
  await assert.rejects(s.store.messages.put(message(1), true))
  await s.store.messages.put(message(1), true)
  await s.store.messages.remove('m1')
  assert.deepEqual((await s.again()).store.messages.newest(), [])
})

test('a failed write is made good at once, so that a stop right after it brings nothing back', async () => {
  const s = await setup()
  await s.store.table('drafts').put('a', 1)
  although(s)
  await assert.rejects(s.store.table('drafts').put('a', 2))
  although(s)
  await assert.rejects(s.store.messages.put(message(1), true))
  although(s)
  await assert.rejects(s.store.blob('ids').put('x'))
  const { store } = await s.again()
  assert.deepEqual([store.table('drafts').all(), store.messages.newest(), store.blob('ids').get()], [[1], [], null])
  assert.deepEqual([...s.data.keys()], ['drafts/1'])
})

test('a delete that was refused although it landed: what was not removed is still there', async () => {
  const s = await setup()
  await s.store.table('drafts').put('a', 1)
  await s.store.messages.put(message(1), true)
  await s.store.blob('log').put('x')
  for (const act of [() => s.store.table('drafts').remove('a'), () => s.store.messages.remove('m1'), () => s.store.blob('log').put(null)]) {
    let once = 1
    s.disk.although = (m) => (m === 'delete' && once-- > 0 ? new HostSays('action_failed') : null)
    await assert.rejects(act())
  }
  const { store } = await s.again()
  assert.deepEqual([store.table('drafts').all(), store.messages.newest().length, store.blob('log').get()], [[1], 1, 'x'])
})

test('refused writes take no room: no message leaves for them, and the next one is kept', async () => {
  const s = await setup()
  for (let n = 1; n <= 10; n++) await s.store.messages.put(message(n, 75_000), false)
  const before = s.store.size().messages
  let left = 60
  s.disk.instead = (m, key) => (m === 'set' && key !== 'log/0' && left-- > 0 ? new HostSays('action_failed') : null)
  for (let n = 11; n <= 70; n++) await assert.rejects(s.store.messages.put(message(n, 75_000), false))
  s.disk.instead = (m, key) => (m === 'set' && key === 'log/0' ? new HostSays('action_failed') : null)
  for (let i = 0; i < 6; i++) await assert.rejects(s.store.blob('log').put('l'.repeat(700_000)))
  assert.equal(s.store.messages.newest().length, 10)
  assert.deepEqual(s.store.size(), { log: 0, messages: before, full: false })
  s.disk.instead = () => null
  assert.equal(await s.store.messages.put(message(99), true), true)
  assert.equal(s.data.size, 11)
})

test('a write that lands late changes nothing written after it, since nothing is until it is settled', async () => {
  for (const what of ['page', 'blob', 'erase'] as const) {
    const s = await setup()
    const t = s.store.table<number>('drafts')
    const b = s.store.blob<string>('cursor')
    await t.put('a', 1)
    await b.put('one')
    setWaitForTests(30)
    let land = () => {}
    const landing = new Promise<void>((r) => (land = r))
    let once = 1
    s.disk.late = (m, key) => (m === 'set' && key === (what === 'blob' ? 'cursor/0' : 'drafts/1') && once-- > 0 ? landing : null)
    await assert.rejects(what === 'blob' ? b.put('two') : t.put('b', 2))
    const writes = s.disk.writes.length
    await assert.rejects(t.put('c', 3))
    await assert.rejects(b.put('three'))
    await assert.rejects(s.store.erase(async () => {}))
    await assert.rejects(s.store.open(), StoreFailed, 'nor read')
    assert.equal(s.disk.writes.length, writes)
    land()
    await soon()
    if (what === 'erase') {
      await s.store.erase(async () => {})
      assert.equal(s.data.size, 0)
      continue
    }
    await s.store.open()
    if (what === 'blob') await b.put('three')
    else await t.remove('b')
    await t.put('c', 3)
    const { store } = await s.again()
    assert.deepEqual([store.table('drafts').all(), store.blob('cursor').get()], [[1, 3], what === 'blob' ? 'three' : 'one'])
  }
})

test('two changes of one item at once, the first of them failing: the second one holds', async () => {
  const s = await setup()
  const t = s.store.table<number>('drafts')
  await t.put('a', 1)
  let fails = 1
  s.disk.instead = (m) => (m === 'delete' && fails-- > 0 ? new HostSays('action_failed') : null)
  const [bad, good] = [t.remove('a'), t.remove('a')]
  await assert.rejects(bad)
  await good
  assert.deepEqual([t.get('a'), s.data.size], [null, 0])
  const b = s.store.blob<string>('ids')
  let sets = 1
  s.disk.instead = (m) => (m === 'set' && sets-- > 0 ? new HostSays('action_failed') : null)
  const [first, second] = [b.put('one'), b.put('two')]
  await assert.rejects(first)
  assert.equal(b.get(), 'two')
  await second
  assert.equal((await s.again()).store.blob('ids').get(), 'two')
})

test('messages that may not leave always leave room for the team\'s log to be written again', async () => {
  const s = await setup()
  await s.store.table('outbox').put('mark', 'o'.repeat(65_000))
  await s.store.blob('log').put('r'.repeat(650_000))
  let n = 0
  while (await s.store.messages.put(message(++n, 75_000), true)) assert.ok(n < 60)
  assert.ok(n > 15)
  // Also once it has grown
  for (const x of 'st') await s.store.blob('log').put(x.repeat(740_000))
  // Nor do many drafts, or the records kept for a restore, which wait for room
  let m = 0
  await assert.rejects(async () => { for (;;) await s.store.table('outbox').put('o' + m++, 'o'.repeat(65_000)) })
  await assert.rejects(s.store.blob('records').put('r'.repeat(50_000)))
  await s.store.blob('log').put('u'.repeat(740_000))
  // What only marks an item, or takes one out, goes on
  await s.store.table('outbox').put('mark', 'o'.repeat(65_100))
  await s.store.table('outbox').remove('mark')
  // And a message kept already is written again whatever the room
  assert.equal(await s.store.messages.put(message(1, 75_000, { deliveredAt: '2026-01-01T00:00:00Z' }), true), true)
  assert.equal(s.store.messages.newest().length, n - 1)
  assert.ok(s.disk.used() <= TOTAL_BYTES)
})

test('what cannot fit is refused before anything leaves for it', async () => {
  const s = await setup()
  for (let n = 1; n <= 5; n++) await s.store.messages.put(message(n, 75_000), false)
  const writes = s.disk.writes.length
  await assert.rejects(s.store.blob('log').put('x'.repeat(4_000_000)))
  assert.equal(s.disk.writes.length, writes)
  assert.equal(s.store.messages.newest().length, 5)
})

test('stopped inside an erase, the next start ends it and says so', async () => {
  for (let left = 1; left < 6; left++) {
    const s = await setup()
    await s.store.table('drafts').put('a', 1)
    await s.store.blob('cursor').put(1)
    await s.store.messages.put(message(1), true)
    s.disk.left = left
    void s.store.erase(async () => {})
    await soon(20)
    const disk = fakeStorage(s.data)
    const next = new Store(disk.api, s.vault, () => {})
    assert.equal(await next.look(), 'erasing')
    await assert.rejects(next.open(), StoreFailed)
    await next.erase(async () => {})
    assert.equal(s.data.size, 0)
    await assert.rejects(next.table('drafts').put('a', 1), StoreFailed)
  }
})

test('nothing is stored that could not be read again, and an item that changes goes last, here and after a restart', async () => {
  const s = await setup()
  const t = s.store.table<unknown>('drafts')
  await assert.rejects(t.put('a', undefined), StoreFailed)
  await assert.rejects(s.store.blob('ids').put(undefined), StoreFailed)
  assert.deepEqual(t.all(), [])
  for (const x of ['a', 'b', 'a']) await t.put(x, x)
  assert.deepEqual(t.all(), ['b', 'a'])
  assert.deepEqual((await s.again()).store.table('drafts').all(), ['b', 'a'])
})

test('Orca without an answer, or always asking for a pause, is a failure in the end', async () => {
  const s = await setup()
  setWaitForTests(20)
  s.disk.instead = () => new HostSays('rate_limited', 1)
  await assert.rejects(s.store.table('drafts').put('a', 1), StoreFailed)
  s.disk.instead = () => null
  s.disk.left = 0
  const from = Date.now()
  await assert.rejects(s.store.table('drafts').put('a', 1), StoreFailed)
  assert.ok(Date.now() - from < 1_000)
})

test('what a failed write left is made good before the next one, when it could not be at once', async () => {
  const s = await setup()
  although(s)
  let refused = 1
  s.disk.instead = (m) => (m === 'delete' && refused-- > 0 ? new HostSays('action_failed') : null)
  await assert.rejects(s.store.messages.put(message(1), true))
  assert.ok(s.data.has('messages/1'))
  await s.store.table('drafts').put('a', 1)
  assert.deepEqual([...s.data.keys()], ['drafts/1'])
})

test('one message in two entries is one, and its removal is for good', async () => {
  const s = await setup()
  for (const at of [1, 2]) s.data.set(`messages/${at}`, JSON.stringify(await s.vault.seal(`messages/${at}`, JSON.stringify([message(1), true]))))
  const next = await s.again()
  assert.equal(next.store.messages.newest().length, 1)
  assert.equal(s.data.size, 1)
  await next.store.messages.remove('m1')
  assert.deepEqual((await next.again()).store.messages.newest(), [])
})

test('an erase after which something is still there is not one', async () => {
  const s = await setup()
  await s.store.table('drafts').put('a', 1)
  s.data.delete = () => false
  await assert.rejects(s.store.erase(async () => {}), StoreFailed)
  Reflect.deleteProperty(s.data, 'delete')
  await s.store.erase(async () => {})
  assert.equal(s.data.size, 0)
})

test('stopped at any write, at a new head that Orca refused although it landed: what was there is not lost', async () => {
  for (const blob of ['log', 'recovery'] as const) for (const refuse of [false, true]) for (let left = 1; left < 9; left++) {
    const s = await setup()
    await s.store.blob(blob).put('old'.repeat(100_000))
    s.disk.writes.length = 0
    let heads = 1
    s.disk.although = (m, key) => (m === 'set' && key === `${blob}/0` && heads-- > 0 ? new HostSays('action_failed') : null)
    // Refused once more: the head is not made good at once
    s.disk.instead = (m, key) => (refuse && m === 'set' && key === `${blob}/0` && heads < 1 ? new HostSays('action_failed') : null)
    s.disk.left = left
    let done = false
    void s.store.blob(blob).put('new'.repeat(130_000)).catch(() => {}).finally(() => (done = true))
    while (!done && s.disk.left > 0) await soon(1)
    await soon()
    const { store } = await s.again()
    assert.match(String(store.blob<string>(blob).get()).slice(0, 3), /^(old|new)$/, `${blob} ${refuse} ${left}`)
  }
})

test('a blob taken out leaves nothing of it, also when a stop came after its head was gone', async () => {
  const s = await setup()
  await s.store.blob('recovery').put('MARKER')
  s.disk.left = 1
  void s.store.blob('recovery').put(null)
  await soon()
  assert.deepEqual([...s.data.keys()], ['recovery/1/1'])
  assert.equal((await s.again()).store.blob('recovery').get(), null)
  assert.equal(s.data.size, 0)
  // One whose head only does not open is left as it is
  await (await s.again()).store.blob('recovery').put('MARKER')
  s.data.set('recovery/0', '"v1.x"')
  const { data } = await s.again()
  assert.equal(data.size, 2)
})

test('stopped after an erase and before the key went: the erase goes on, and no team is back', async () => {
  const s = await setup()
  await s.store.table('drafts').put('a', 1)
  await assert.rejects(s.store.erase(async () => { throw new StoreFailed() }), StoreFailed)
  assert.deepEqual([...s.data.keys()], ['erasing'])
  const next = new Store(fakeStorage(s.data).api, s.vault, () => {})
  assert.equal(await next.look(), 'erasing')
  await next.erase(() => s.vault.erase())
  assert.deepEqual([await next.look(), s.data.size, s.secrets.w.data.size], ['nothing', 0, 0])
})

test('an erase takes out all it can, also after an entry that stays', async () => {
  const s = await setup()
  for (const x of ['drafts', 'outbox', 'aside'] as const) await s.store.table(x).put('a', 1)
  s.disk.instead = (m, key) => (m === 'delete' && key === 'drafts/1' ? new HostSays('action_failed') : null)
  await assert.rejects(s.store.erase(async () => assert.fail('not before all of it is gone')), StoreFailed)
  assert.deepEqual([...s.data.keys()].sort(), ['drafts/1', 'erasing'])
})

test('opened again with changes on their way: what everyone sees is what the disk has', async () => {
  const s = await setup()
  const [t, b] = [s.store.table<number>('drafts'), s.store.blob<number>('ids')]
  for (const x of ['a', 'b']) await t.put(x, 1)
  await b.put(1)
  const again = s.store.open()
  await Promise.all([again, t.put('a', 2), t.remove('b'), b.put(2)])
  assert.deepEqual([t.get('a'), t.all(), b.get()], [2, [2], 2])
})

test('a part that Orca never deletes stops no other write', async () => {
  const s = await setup()
  await s.store.blob('ids').put(1)
  s.disk.instead = (m, key) => (m === 'delete' && key === 'ids/1/1' ? new HostSays('action_failed') : null)
  await s.store.blob('ids').put(2)
  await s.store.table('drafts').put('a', 1)
  const { store } = await s.again()
  assert.deepEqual([store.blob('ids').get(), store.table('drafts').get('a')], [2, 1])
})

test('an item whose change was refused keeps its place, as after a restart', async () => {
  const s = await setup()
  const t = s.store.table<string>('drafts')
  for (const x of ['a', 'b', 'c']) await t.put(x, x)
  s.disk.instead = (m) => (m === 'set' ? new HostSays('action_failed') : null)
  await assert.rejects(t.put('a', 'z'))
  assert.deepEqual(t.all(), ['a', 'b', 'c'])
})

test('an item in two pages is taken out of the older one first', async () => {
  const s = await setup()
  const t = s.store.table<string>('drafts')
  await t.put('a', 'old')
  await t.put('b', 'b'.repeat(100_000))
  // It moves to a page of its own, and the older one stays
  s.disk.instead = (m, key) => (m === 'set' && key === 'drafts/1' ? new HostSays('action_failed') : null)
  await t.put('a', 'n'.repeat(100_000))
  s.disk.instead = () => null
  const { store, disk, again } = await s.again()
  disk.left = 1
  void store.table('drafts').remove('a')
  await soon()
  assert.notEqual((await again()).store.table('drafts').get('a'), 'old')
})

test('the room that is used stays under what Orca takes, with a margin', async () => {
  const s = await setup()
  for (let n = 1; n <= 45; n++) await s.store.messages.put(message(n, 75_000), false)
  await s.store.blob('log').put('l'.repeat(900_000))
  await s.store.blob('log').put('m'.repeat(900_000)).catch(() => {})
  assert.ok(s.disk.most() <= TOTAL_BYTES - 60_000, String(s.disk.most()))
})

test('that Orca does not answer can be told', async () => {
  const s = await setup()
  assert.equal(s.store.stuck(), false)
  s.disk.instead = () => new HostSays('timeout')
  await assert.rejects(s.store.table('drafts').put('a', 1))
  assert.equal(s.store.stuck(), true)
})

/** Messages that may not leave, until no more are taken */
async function fill(s: Awaited<ReturnType<typeof setup>>) {
  let n = 0
  for (const size of [75_000, 5_000]) while (await s.store.messages.put(message(++n, size), true)) assert.ok(n < 200)
}

test('with the room full of messages the person still writes, and what moves to another page is only marked', async () => {
  const s = await setup()
  await s.store.blob('log').put('l'.repeat(300_000))
  const outbox = s.store.table<{ state: string; text: string }>('outbox')
  for (let i = 0; i < 4; i++) await outbox.put('o' + i, { state: 'sending', text: 'o'.repeat(44_900) })
  await fill(s)
  for (let i = 0; i < 4; i++) await s.store.table('drafts').put('d' + i, 'd'.repeat(33_000))
  // Its page has no room for one letter more
  for (let i = 0; i < 4; i++) await outbox.put('o' + i, { state: 'sent and stored', text: 'o'.repeat(44_900) })
  assert.deepEqual((await s.again()).store.table<{ state: string }>('outbox').all().map((x) => x.state), Array(4).fill('sent and stored'))
})

test('when long drafts take no more, a mark still can, and the log has its room', async () => {
  const s = await setup()
  await s.store.blob('log').put('l'.repeat(300_000))
  await fill(s)
  const drafts = s.store.table<string>('drafts')
  await assert.rejects(async () => { for (let i = 0; i < 60; i++) await drafts.put('d' + i, 'd'.repeat(33_000)) }, StoreFailed)
  const free = TOTAL_BYTES - 64 * 1024 - s.disk.used()
  assert.ok(free > 400_000 + 2 * 768 * 1024 - 1_000, String(free))
  await assert.rejects(drafts.put('more', 'd'.repeat(45_000)), StoreFailed)
  for (let i = 0; i < 20; i++) await drafts.put('mark' + i, 'm'.repeat(2_500))
})

test('many small items, or a blob that grows by what others send, leave the log its room', async () => {
  for (const how of ['items', 'ids'] as const) {
    const s = await setup()
    await s.store.blob('log').put('l'.repeat(300_000))
    await fill(s)
    await assert.rejects(async () => {
      for (let i = 1; i < 400; i++) await (how === 'ids' ? s.store.blob('ids').put('i'.repeat(i * 20_000)) : s.store.table('drafts').put('d' + i, 'd'.repeat(2_900)))
    }, StoreFailed)
    await s.store.blob('log').put('m'.repeat(390_000))
  }
})

test('a team made after an erase that did not end is not erased by the next start', async () => {
  const s = await setup()
  await s.store.table('drafts').put('a', 1)
  s.disk.instead = (method, key) => (method === 'delete' && key === 'erasing' ? new HostSays('action_failed') : null)
  await assert.rejects(s.store.erase(() => s.vault.erase()), StoreFailed)
  await assert.rejects(s.vault.create({ v: 1, epochs: 0, team: 't2', machine: { id: 'm1', sign: seed(), box: seed() }, storage: seed() }), StoreFailed)
})

test('a change made while the store opens again is newer than what it reads', async () => {
  const s = await setup()
  const t = s.store.table<string>('drafts')
  for (const x of ['a', 'b', 'c']) await t.put('x', x)
  await t.put('y', 'other')
  const opening = s.store.open()
  const first = t.put('x', 'd').catch(() => {})
  await opening
  await first
  s.disk.instead = (method) => (method === 'set' ? new HostSays('action_failed') : null)
  await assert.rejects(t.put('x', 'e'))
  s.disk.instead = () => null
  assert.equal(t.get('x'), (await s.again()).store.table('drafts').get('x'))
})

test('a head that failed and is still there holds back every other write', async () => {
  const s = await setup()
  s.disk.although = (method, key) => (method === 'set' && key === 'notices/0' ? new HostSays('action_failed') : null)
  s.disk.instead = (method, key) => (method === 'delete' && key === 'notices/0' ? new HostSays('action_failed') : null)
  await assert.rejects(s.store.blob('notices').put('new'))
  assert.ok(s.data.has('notices/0'))
  await assert.rejects(s.store.table('drafts').put('a', 1), StoreFailed)
  s.disk.instead = () => null
  await s.store.table('drafts').put('a', 1)
  assert.deepEqual([s.store.blob('notices').get(), (await s.again()).store.blob('notices').get()], [null, null])
})

test('a storage with no room for the team\u2019s log or keys says so, until they fit', async () => {
  const { store } = await setup()
  const big = 'x'.repeat(3_300_000)
  await store.blob<string>('log').put(big)
  assert.equal(store.size().full, false)
  await assert.rejects(store.keys.put(['y'.repeat(1_600_000)]))
  assert.equal(store.size().full, true, 'not a disk that fails')
  await store.blob<string>('log').put('x')
  await store.keys.put(['y'.repeat(1_600_000)])
  assert.equal(store.size().full, false)
})
