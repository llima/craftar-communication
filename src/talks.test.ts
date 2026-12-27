import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes, toB64 } from '../protocol/index'
import { fakeSecrets, fakeStorage, HostSays } from '../test-support/fake-host'
import type { Origin, Project } from './deliveries'
import { StoreFailed } from './host'
import { Store } from './store'
import { Talks } from './talks'
import { Vault } from './vault'

const seed = () => toB64(randomBytes(32))
const SHOP: Project = { id: 'p:1', name: 'acme-shop' }
const BILLING: Project = { id: 'p:2', name: 'acme-billing' }
const from = (project: Project | undefined, tab = 'COORDINATOR'): Origin =>
  ({ terminal: 't1', agent: 'claude', session: 's', tab, workspace: { id: 'w', name: `${project?.name ?? 'acme'} \u00b7 main`, alone: 'main', ...(project && { project }) } })
const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString()

async function setup(data = new Map<string, string>(), secrets = fakeSecrets()) {
  const disk = fakeStorage(data)
  const vault = new Vault(secrets.api, secrets.protection)
  const store = new Store(disk.api, vault, () => {})
  if ((await vault.open((await store.look()) === 'sealed')) === 'none')
    await vault.create({ v: 1, epochs: 0, team: 't1', machine: { id: 'm1', sign: seed(), box: seed() }, storage: seed() })
  await store.open()
  const talks = new Talks(store)
  talks.here = () => Object.entries(here).flatMap(([conversation, its]) => its.map((m) => ({ ...m, conversation })))
  const rows = () => ['talks', 'projects', 'origins'].map((t) => store.table(t as 'talks').all().length)
  const never = () => false
  /** What is on this computer of each conversation */
  const here: Record<string, { id: string; receivedAt: string }[]> = {}
  const held = (c: string) => here[c] ?? []
  return { disk: disk.w, store, talks, rows, here, gone: (id: string, of: string | null = null) => talks.gone(id, of, held), sweep: (over: (id: string, at: string) => boolean = never) => talks.sweep(over, held), again: () => setup(data, secrets) }
}

test('the first message brings its agent\u2019s project, once, and it is there after a restart', async () => {
  const s = await setup()
  await s.talks.began({ conversation: 'c1', id: 'm1', at: day(1), first: true }, from(SHOP))
  await s.talks.began({ conversation: 'c1', id: 'm1', at: day(1), first: true }, from(BILLING, 'other'))
  await s.talks.began({ conversation: 'c1', id: 'm2', at: day(2), first: true }, from(BILLING, 'other'))
  const { talks, rows } = await s.again()
  assert.deepEqual(talks.project('c1'), SHOP)
  assert.deepEqual(talks.writer('m1', 'c1'), { tab: 'COORDINATOR', where: 'acme-shop \u00b7 main', alone: 'main', project: 'p:1' })
  assert.equal(talks.writer('m2', 'c1')?.project, 'p:2')
  assert.deepEqual([talks.known('c1'), rows()], [['m2', 'm1'], [1, 1, 0]])
  const written = s.disk.writes.length
  await s.talks.began({ conversation: 'c1', id: 'm1', at: day(1), first: true }, from(SHOP))
  assert.equal(s.disk.writes.length, written, 'told twice, it writes nothing')
})

test('an answer says who wrote it and chooses no project, and an origin of an earlier version has none', async () => {
  const s = await setup()
  await s.talks.began({ conversation: 'c1', id: 'm1', at: day(1), first: false }, from(SHOP))
  assert.deepEqual([s.talks.project('c1'), s.talks.writer('m1', 'c1')?.project, s.rows()], [null, 'p:1', [1, 0, 0]])
  await s.talks.began({ conversation: 'c2', id: 'm2', at: day(1), first: true }, { terminal: 't1', agent: 'claude', session: null, tab: 'COORDINATOR', workspace: { id: 'w', name: 'acme' } })
  assert.deepEqual([s.talks.project('c2'), s.talks.writer('m2', 'c2')], [null, { tab: 'COORDINATOR', where: 'acme', alone: 'acme', project: null }])
  await s.talks.began({ conversation: 'c3', id: 'm3', at: day(1), first: true }, { terminal: null, agent: null, session: null, tab: null, workspace: null })
  assert.deepEqual([s.talks.writer('m3', 'c3'), s.rows()[0]], [null, 2], 'nothing to keep')
})

test('the person\u2019s choice counts over the agent\u2019s, and the name that no conversation has goes', async () => {
  const s = await setup()
  await s.talks.began({ conversation: 'c1', id: 'm1', at: day(1), first: true }, from(SHOP))
  await s.talks.choose('c1', BILLING, [{ id: 'm1', receivedAt: day(1) }, { id: 'm2', receivedAt: day(2) }])
  assert.deepEqual([s.talks.project('c1'), s.talks.writer('m1', 'c1')?.tab, s.talks.known('c1')], [BILLING, 'COORDINATOR', ['m2', 'm1']])
  assert.deepEqual(s.store.table('projects').all(), [BILLING])
  s.here.c1 = [{ id: 'm3', receivedAt: day(3) }]
  s.here.c9 = [{ id: 'm9', receivedAt: day(3) }]
  await s.sweep()
  assert.deepEqual([s.talks.known('c1'), s.talks.known('c9'), s.rows()[0]], [['m3', 'm2', 'm1'], [], 1])
  assert.ok(s.talks.has('m3') && s.talks.has('m1') && !s.talks.has('m9'))
  const written = s.disk.writes.length
  await s.sweep()
  assert.equal(s.disk.writes.length, written, 'nothing new, nothing written')
})

test('what is kept goes with its message, and the project and the coordinator with the last one', async () => {
  const s = await setup()
  const origins = s.store.table<object>('origins')
  for (const c of ['c1', 'c2']) {
    await s.talks.began({ conversation: c, id: c + 'a', at: day(1), first: true }, from(SHOP))
    await s.talks.began({ conversation: c, id: c + 'b', at: day(2), first: false }, from(SHOP, 'second'))
    await origins.put(c, { conversation: c, origin: from(SHOP), at: 1 })
  }
  await s.gone('c1a')
  assert.deepEqual([s.talks.writer('c1a', 'c1'), s.talks.writer('c1b', 'c1')?.tab, s.talks.project('c1')], [null, 'second', SHOP])
  await s.gone('c1b')
  assert.deepEqual([s.talks.project('c1'), s.talks.project('c2'), s.rows()], [null, SHOP, [1, 1, 1]], 'the name is of the other one too')
  await s.gone('c2a')
  await s.gone('c2b')
  assert.deepEqual(s.rows(), [0, 0, 0])
  // What an earlier version wrote has no record: the last message that is held takes it
  await origins.put('c3', { conversation: 'c3', origin: from(undefined), at: 1 })
  await s.gone('c3a')
  assert.equal(origins.all().length, 1)
  await s.gone('c3b', 'c3')
  assert.equal(origins.all().length, 0)
})

test('what the disk refused to erase goes at the next sweep, of messages that are not here too', async () => {
  const s = await setup()
  await s.talks.began({ conversation: 'c1', id: 'm1', at: day(1), first: true }, from(SHOP))
  await s.talks.choose('c2', BILLING, [{ id: 'm2', receivedAt: day(2) }])
  s.disk.instead = (method) => (method === 'set' || method === 'delete' ? new HostSays('action_failed') : null)
  await assert.rejects(s.gone('m1'), StoreFailed)
  s.disk.instead = () => null
  assert.deepEqual(s.talks.project('c1'), SHOP, 'as it was')
  await s.sweep((id) => id === 'm1')
  assert.deepEqual([s.rows(), s.talks.project('c2')], [[1, 1, 0], BILLING])
  await s.sweep((_, at) => at <= day(2))
  assert.deepEqual(s.rows(), [0, 0, 0])
  // A name alone, and a coordinator of a conversation that is nowhere. One that waits to leave, or is held, keeps its own.
  await s.store.table<object>('projects').put('p:1', SHOP)
  for (const c of ['c5', 'c6', 'c7']) await s.store.table<object>('origins').put(c, { conversation: c, origin: from(SHOP), at: 1 })
  await s.store.table<object>('outbox').put('m6', { id: 'm6', conversation: 'c6' })
  s.here.c7 = [{ id: 'm7', receivedAt: day(1) }]
  await s.sweep()
  assert.deepEqual([s.rows(), s.store.table<{ conversation: string }>('origins').all().map((o) => o.conversation)], [[0, 0, 2], ['c6', 'c7']])
})

test('a write that the disk refuses leaves what was there', async () => {
  const s = await setup()
  await s.talks.choose('c1', SHOP, [{ id: 'm1', receivedAt: day(1) }])
  s.disk.instead = (method, key) => (method === 'set' && key.startsWith('talks/') ? new HostSays('action_failed') : null)
  await assert.rejects(s.talks.choose('c1', BILLING, []), StoreFailed)
  s.disk.instead = () => null
  assert.deepEqual([s.talks.project('c1'), s.talks.known('c1')], [SHOP, ['m1']])
  await s.sweep()
  assert.deepEqual((await s.again()).talks.project('c1'), SHOP)
  assert.deepEqual(s.store.table('projects').all(), [SHOP])
})

test('a project is renamed in every conversation, and only one that is ours', async () => {
  const s = await setup()
  await s.talks.choose('c1', SHOP, [{ id: 'm1', receivedAt: day(1) }])
  assert.equal(await s.talks.seen([SHOP, BILLING]), false)
  assert.equal(await s.talks.seen([{ id: 'p:1', name: 'acme-store' }, BILLING]), true)
  assert.deepEqual([s.talks.project('c1')?.name, s.rows()], ['acme-store', [1, 1, 0]])
})

test('no name is kept longer than it is shown', async () => {
  const s = await setup()
  const long = '\u{1F600}'.repeat(300)
  await s.talks.began({ conversation: 'c1', id: 'm1', at: day(1), first: true }, { ...from({ id: 'p:1', name: long }, long), workspace: { id: 'w', name: long, alone: long, project: { id: 'p:1', name: long } } })
  const w = s.talks.writer('m1', 'c1')!
  assert.deepEqual([w.tab, w.where, w.alone, s.talks.project('c1')!.name].map((x) => [...x!].length), [60, 120, 60, 60])
  assert.equal(await s.talks.seen([{ id: 'p:1', name: long }]), false, 'it did not change')
})

test('the 50 newest messages of a conversation, whatever order they come in', async () => {
  const s = await setup()
  await s.talks.choose('c1', SHOP, Array.from({ length: 60 }, (_, i) => ({ id: 'm' + i, receivedAt: day(i) })))
  assert.deepEqual([s.talks.known('c1').length, s.talks.known('c1')[0], s.talks.known('c1').at(-1)], [50, 'm59', 'm10'])
  s.here.c1 = [{ id: 'old', receivedAt: day(3) }, { id: 'new', receivedAt: day(99) }]
  await s.sweep()
  assert.deepEqual([s.talks.known('c1').length, s.talks.known('c1')[0], s.talks.known('c1').at(-1)], [50, 'new', 'm11'])
})

test('past a limit the conversation that was silent for longest has no project, never the one just chosen', async () => {
  const s = await setup()
  const talks = s.store.table<object>('talks')
  await s.store.table<object>('projects').put('p:1', SHOP)
  await Promise.all(Array.from({ length: 2_000 }, (_, i) => talks.put('c' + i, { conversation: 'c' + i, project: 'p:1', messages: { ['m' + i]: { at: day(i), by: null } } })))
  await s.talks.choose('older', BILLING, [{ id: 'x', receivedAt: day(-9) }])
  assert.deepEqual([talks.all().length, s.talks.project('older'), s.talks.project('c0'), s.talks.project('c1')], [2_000, BILLING, null, SHOP])
  // By its newest message, once that one is gone
  await s.talks.began({ conversation: 'c1', id: 'late', at: day(5_000), first: false }, from(SHOP))
  await s.talks.choose('d1', SHOP, [{ id: 'y', receivedAt: day(6_000) }])
  assert.deepEqual([s.talks.project('c1'), s.talks.project('older')], [SHOP, null])
  await s.gone('late')
  await s.talks.choose('d2', SHOP, [{ id: 'z', receivedAt: day(6_001) }])
  assert.equal(s.talks.project('c1'), null)
})

test('all of it takes 256 KiB at most', async () => {
  const s = await setup()
  const talks = s.store.table<object>('talks')
  const size = () => Buffer.byteLength(JSON.stringify(talks.all()))
  for (let c = 0; c < 40; c++) {
    const messages = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`m${c}-${i}`, { at: day(c), by: { tab: '\u4e00'.repeat(40), where: 'w'.repeat(120), alone: 'w', project: 'p:1' } }]))
    await talks.put('c' + c, { conversation: 'c' + c, project: 'p:1', messages })
  }
  assert.ok(size() > 256 * 1024)
  await s.talks.choose('last', SHOP, [{ id: 'x', receivedAt: day(99) }])
  assert.ok(size() < 256 * 1024 && size() > 200 * 1024, String(size()))
  assert.deepEqual([s.talks.project('last'), s.talks.project('c39'), s.talks.project('c0')], [SHOP, SHOP, null])
})

test('a sweep that needs room takes the oldest, and does not bring it back', async () => {
  const s = await setup()
  const talks = s.store.table<object>('talks')
  const size = () => Buffer.byteLength(JSON.stringify([...talks.all(), ...s.store.table('projects').all()]))
  await s.talks.choose('c0', SHOP, [{ id: 'm0', receivedAt: day(1_000) }])
  // The oldest is the last of the table
  let c = 1
  for (; size() < 256 * 1024 - 700; c++) await talks.put('c' + c, { conversation: 'c' + c, project: 'p:1', messages: { ['m' + c]: { at: day(1_000 - c), by: { tab: 't'.repeat(200), where: 'w', alone: 'w', project: 'p:1' } } } })
  for (let n = 0; n < 5; n++) s.here['c' + n] = Array.from({ length: 9 }, (_, i) => ({ id: `n${n}-${i}`, receivedAt: day(1_001) }))
  await s.sweep()
  const left = Array.from({ length: c }, (_, n) => 'c' + n).filter((id) => !talks.get(id))
  assert.ok(left.length > 0 && left.length < 10, String(left.length))
  assert.deepEqual(left, Array.from({ length: left.length }, (_, n) => 'c' + (c - left.length + n)), 'the oldest ones, and no other')
  assert.ok(size() <= 256 * 1024 + 1_000, String(size()))
})

test('what makes room looks at the messages that no record knows yet', async () => {
  for (const by of ['sweep', 'choose'] as const) {
    const s = await setup()
    const talks = s.store.table<object>('talks')
    const size = () => Buffer.byteLength(JSON.stringify([...talks.all(), ...s.store.table('projects').all()]))
    await s.talks.choose('grows', SHOP, [{ id: 'g', receivedAt: day(1_000) }])
    let c = 1
    for (; size() < 256 * 1024 - 400; c++) await talks.put('c' + c, { conversation: 'c' + c, project: 'p:1', messages: { ['m' + c]: { at: day(c), by: { tab: 't'.repeat(200), where: 'w', alone: 'w', project: 'p:1' } } } })
    // The oldest record had a message today
    s.here.c1 = [{ id: 'today', receivedAt: day(2_000) }]
    s.here.grows = Array.from({ length: 30 }, (_, i) => ({ id: 'g' + i, receivedAt: day(1_001) }))
    if (by === 'sweep') await s.sweep()
    else await s.talks.choose('grows', SHOP, s.here.grows)
    assert.deepEqual([s.talks.project('c1'), s.talks.project('c2'), s.talks.project('grows')], [SHOP, null, SHOP], by)
  }
})

test('a row that lacks a part is no failure', async () => {
  const s = await setup()
  const talks = s.store.table<object>('talks')
  await talks.put('c1', { conversation: 'c1' })
  await talks.put('c2', { conversation: 'c2', project: 'p:9', messages: { m2: { at: day(1) } } })
  assert.deepEqual([s.talks.project('c1'), s.talks.known('c1'), s.talks.project('c2'), s.talks.writer('m2', 'c2')], [null, [], null, null])
  s.here.c1 = [{ id: 'm1', receivedAt: day(1) }]
  await s.sweep()
  assert.deepEqual([s.talks.known('c1'), s.talks.has('m2')], [['m1'], true])
  s.here.c1 = []
  await s.gone('m1')
  await s.sweep(() => true)
  assert.deepEqual(s.rows(), [0, 0, 0])
})

test('a conversation keeps its project and its coordinator while a message of it is here, also one that no record knew', async () => {
  const s = await setup()
  const origins = s.store.table<object>('origins')
  await s.talks.choose('c1', SHOP, [{ id: 'm1', receivedAt: day(1) }])
  await origins.put('c1', { conversation: 'c1', origin: from(SHOP), at: 1 })
  s.here.c1 = [{ id: 'm9', receivedAt: day(9) }]
  await s.gone('m1', 'c1')
  assert.deepEqual([s.talks.project('c1'), s.talks.known('c1'), s.rows()], [SHOP, ['m9'], [1, 1, 1]])
  s.here.c2 = [{ id: 'n2', receivedAt: day(1) }]
  await origins.put('c2', { conversation: 'c2', origin: from(SHOP), at: 1 })
  await s.gone('n1', 'c2')
  assert.equal(origins.all().length, 2)
  // Past its time, and the other one is not
  await s.talks.choose('c1', SHOP, [{ id: 'm0', receivedAt: day(0) }])
  s.here.c1 = []
  await s.sweep((id) => id === 'm0')
  assert.deepEqual([s.talks.project('c1'), s.talks.known('c1')], [SHOP, ['m9']])
  await s.gone('m9', 'c1')
  assert.deepEqual([s.rows(), origins.all().length], [[0, 0, 1], 1])
})

test('a name that the disk refuses waits for the next time, and the others change', async () => {
  const s = await setup()
  await s.talks.choose('c1', SHOP, [{ id: 'm1', receivedAt: day(1) }])
  await s.talks.choose('c2', BILLING, [{ id: 'm2', receivedAt: day(1) }])
  let first = true
  s.disk.instead = (method, key) => (method === 'set' && key.startsWith('projects/') && first ? ((first = false), new HostSays('action_failed')) : null)
  const now = [{ id: 'p:1', name: 'one' }, { id: 'p:2', name: 'two' }]
  assert.equal(s.talks.differ(now), true)
  assert.equal(await s.talks.seen(now), true)
  assert.equal(s.talks.differ(now), true)
  assert.deepEqual([s.talks.project('c1')!.name, s.talks.project('c2')!.name], ['acme-shop', 'two'])
  assert.equal(await s.talks.seen(now), true)
  assert.equal(s.talks.project('c1')!.name, 'one')
  assert.equal(s.talks.differ([...now, { id: 'p:9', name: 'nobody has it' }]), false)
})

test('two changes at once lose nothing of each other', async () => {
  const s = await setup()
  await s.talks.choose('c1', SHOP, [])
  await Promise.all([1, 2, 3].map((n) => s.talks.began({ conversation: 'c1', id: 'm' + n, at: day(n), first: false }, from(SHOP))))
  assert.deepEqual(s.talks.known('c1'), ['m3', 'm2', 'm1'])
})
