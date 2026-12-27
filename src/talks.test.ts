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
  const rows = () => ['talks', 'projects', 'origins'].map((t) => store.table(t as 'talks').all().length)
  const never = () => false
  return { disk: disk.w, store, talks, rows, sweep: (over: (id: string, at: string) => boolean = never, held: string[] = []) => talks.sweep(over, new Set(held)), again: () => setup(data, secrets) }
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
  await s.talks.came({ conversation: 'c1', id: 'm3', receivedAt: day(3) })
  await s.talks.came({ conversation: 'c9', id: 'm9', receivedAt: day(3) })
  assert.deepEqual([s.talks.known('c1'), s.talks.known('c9')], [['m3', 'm2', 'm1'], []])
})

test('what is kept goes with its message, and the project and the coordinator with the last one', async () => {
  const s = await setup()
  const origins = s.store.table<object>('origins')
  for (const c of ['c1', 'c2']) {
    await s.talks.began({ conversation: c, id: c + 'a', at: day(1), first: true }, from(SHOP))
    await s.talks.began({ conversation: c, id: c + 'b', at: day(2), first: false }, from(SHOP, 'second'))
    await origins.put(c, { conversation: c, origin: from(SHOP), at: 1 })
  }
  await s.talks.gone('c1a', null)
  assert.deepEqual([s.talks.writer('c1a', 'c1'), s.talks.writer('c1b', 'c1')?.tab, s.talks.project('c1')], [null, 'second', SHOP])
  await s.talks.gone('c1b', null)
  assert.deepEqual([s.talks.project('c1'), s.talks.project('c2'), s.rows()], [null, SHOP, [1, 1, 1]], 'the name is of the other one too')
  await s.talks.gone('c2a', null)
  await s.talks.gone('c2b', null)
  assert.deepEqual(s.rows(), [0, 0, 0])
  // What an earlier version wrote has no record: the last message that is held takes it
  await origins.put('c3', { conversation: 'c3', origin: from(undefined), at: 1 })
  await s.talks.gone('c3a', null)
  assert.equal(origins.all().length, 1)
  await s.talks.gone('c3b', 'c3')
  assert.equal(origins.all().length, 0)
})

test('what the disk refused to erase goes at the next sweep, of messages that are not here too', async () => {
  const s = await setup()
  await s.talks.began({ conversation: 'c1', id: 'm1', at: day(1), first: true }, from(SHOP))
  await s.talks.choose('c2', BILLING, [{ id: 'm2', receivedAt: day(2) }])
  s.disk.instead = (method) => (method === 'set' || method === 'delete' ? new HostSays('action_failed') : null)
  await assert.rejects(s.talks.gone('m1', null), StoreFailed)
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
  await s.sweep(undefined, ['c7'])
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
  await s.talks.came({ conversation: 'c1', id: 'old', receivedAt: day(3) })
  await s.talks.came({ conversation: 'c1', id: 'new', receivedAt: day(99) })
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
  await s.talks.came({ conversation: 'c1', id: 'late', receivedAt: day(5_000) })
  await s.talks.choose('d1', SHOP, [{ id: 'y', receivedAt: day(6_000) }])
  assert.deepEqual([s.talks.project('c1'), s.talks.project('older')], [SHOP, null])
  await s.talks.gone('late', null)
  await s.talks.choose('d2', SHOP, [{ id: 'z', receivedAt: day(6_001) }])
  assert.equal(s.talks.project('c1'), null)
})

test('all of it takes 256 KiB at most', async () => {
  const s = await setup()
  const talks = s.store.table<object>('talks')
  const size = () => JSON.stringify(talks.all()).length
  for (let c = 0; c < 40; c++) {
    const messages = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`m${c}-${i}`, { at: day(c), by: { tab: 'T'.repeat(60), where: 'w'.repeat(120), alone: 'w', project: 'p:1' } }]))
    await talks.put('c' + c, { conversation: 'c' + c, project: 'p:1', messages })
  }
  assert.ok(size() > 256 * 1024)
  await s.talks.choose('last', SHOP, [{ id: 'x', receivedAt: day(99) }])
  assert.ok(size() < 256 * 1024 && size() > 200 * 1024, String(size()))
  assert.deepEqual([s.talks.project('last'), s.talks.project('c39'), s.talks.project('c0')], [SHOP, SHOP, null])
})

test('a row that lacks a part is no failure', async () => {
  const s = await setup()
  const talks = s.store.table<object>('talks')
  await talks.put('c1', { conversation: 'c1' })
  await talks.put('c2', { conversation: 'c2', project: 'p:9', messages: { m2: { at: day(1) } } })
  assert.deepEqual([s.talks.project('c1'), s.talks.known('c1'), s.talks.project('c2'), s.talks.writer('m2', 'c2')], [null, [], null, null])
  await s.talks.came({ conversation: 'c1', id: 'm1', receivedAt: day(1) })
  await s.talks.gone('m1', null)
  await s.sweep(() => true)
  assert.deepEqual(s.rows(), [0, 0, 0])
})

test('two changes at once lose nothing of each other', async () => {
  const s = await setup()
  await s.talks.choose('c1', SHOP, [])
  await Promise.all([1, 2, 3].map((n) => s.talks.came({ conversation: 'c1', id: 'm' + n, receivedAt: day(n) })))
  assert.deepEqual(s.talks.known('c1'), ['m3', 'm2', 'm1'])
})
