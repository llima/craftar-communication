import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fakeSecrets, fakeStorage, HostSays } from '../test-support/fake-host'
import { fromB64, keyCheck, randomBytes, toB64 } from '../protocol/index'
import { StoreFailed } from './host'
import { Keys } from './keys'
import { Store, type Kept } from './store'
import { Vault } from './vault'

const seed = () => toB64(randomBytes(32))
const checksOf = (keys: string[]) => Promise.all(keys.map((k, i) => keyCheck(fromB64(k), i + 1)))
async function setup(data = new Map<string, string>(), secrets = fakeSecrets(), known: string[] = []) {
  const disk = fakeStorage(data)
  const vault = new Vault(secrets.api, secrets.protection)
  const store = new Store(disk.api, vault, () => {})
  if ((await vault.open((await store.look()) === 'sealed')) === 'none') await vault.create({ v: 1, epochs: 0, team: 't1', machine: { id: 'm1', sign: seed(), box: seed() }, storage: seed() })
  await store.open()
  const log = { checks: known }
  const keys = new Keys({ vault, store, checks: () => log.checks })
  await keys.add([])
  return { data, secrets, disk: disk.w, vault, store, keys, log, again: () => setup(new Map(data), secrets, log.checks) }
}

test('the key store does not grow with the epochs, and no key is on the disk in clear', async () => {
  const s = await setup()
  const before = [...s.secrets.w.data.values()]
  const all = Array.from({ length: 5 }, seed)
  s.log.checks = await checksOf(all)
  for (let i = 0; i < all.length; i++) await s.keys.add([...Array(i).fill(null), all[i]])
  assert.deepEqual([...s.secrets.w.data.values()], before)
  assert.ok(!all.some((k) => [...s.data.values(), ...before].join().includes(k)))
  const t = await s.again()
  assert.deepEqual(all.map((_, i) => toB64(t.keys.get(i + 1)!)), all)
  assert.equal(t.keys.get(6), null)
  // Thousands of them, which the key store could not hold
  const many = Array.from({ length: 5_000 }, seed)
  s.log.checks = await checksOf(many)
  await s.keys.add(many)
  assert.deepEqual((await s.again()).keys.all().length, 5_000)
})

test('a write that fails, that the disk only says it did, or that a stop cuts: every earlier key is there, and the new one is not told', async () => {
  for (const how of ['refused', 'refused after', 'not written', 'stopped'] as const) for (let n = 1; n <= 4; n++) {
    const s = await setup()
    const [a, b] = [seed(), seed()]
    await s.keys.add([a])
    let k = 0
    const real = s.data.set.bind(s.data)
    if (how === 'refused') s.disk.instead = (m) => (m !== 'get' && m !== 'keys' && ++k === n ? new HostSays('action_failed') : null)
    if (how === 'refused after') s.disk.although = () => (++k === n ? new HostSays('action_failed') : null)
    if (how === 'not written') s.data.set = ((key: string, v: string) => (++k === n ? s.data : real(key, v))) as never
    if (how === 'stopped') s.disk.left = n - 1
    const r = await Promise.race([s.keys.add([null, b]).then(() => 'kept', () => 'failed'), new Promise((x) => setTimeout(x, 30, 'stopped'))])
    s.data.set = real as never
    const name = how + ' ' + n
    const t = await s.again()
    assert.equal(t.keys.all()[0], a, name)
    assert.equal(s.keys.all()[0], a, name)
    if (r === 'kept') assert.deepEqual([s.keys.all(), t.keys.all()], [[a, b], [a, b]], name)
    else assert.equal(s.keys.get(2), null, name)
    if (r === 'failed') {
      s.disk.instead = () => null
      s.disk.although = () => null
      await s.keys.add([null, b])
      assert.deepEqual((await s.again()).keys.all(), [a, b], name)
    }
  }
})

test('two changes at once are both kept, a wrong one goes, and a new team starts with its own', async () => {
  const s = await setup()
  const [a, b, wrong] = [seed(), seed(), seed()]
  await Promise.all([s.keys.add([a]), s.keys.add([null, wrong])])
  assert.deepEqual([s.keys.all(), s.keys.get(1), s.keys.get(2)], [[a, wrong], null, null], 'no log yet: they wait, and open nothing')
  s.log.checks = await checksOf([a, b])
  await s.keys.add([])
  assert.deepEqual([s.keys.all(), toB64(s.keys.get(1)!), s.keys.get(2)], [[a], a, null])
  await Promise.all([s.keys.add([null, wrong]), s.keys.add([null, b])])
  assert.deepEqual(s.keys.all(), [a, b])
  const writes = s.disk.writes.length
  await s.keys.add([wrong, wrong])
  await s.keys.add([a])
  assert.equal(s.disk.writes.length, writes, 'nothing new')
  await s.keys.replace([b])
  assert.deepEqual([s.keys.all(), s.keys.get(1), (await s.again()).keys.get(1)], [[b], null, null])
  await s.keys.replace([])
  assert.equal([...s.data.keys()].filter((k) => k.startsWith('keys/')).length, 0)
})

test('a key store that does not answer gives no key', async () => {
  const s = await setup()
  const one = [seed()]
  s.log.checks = await checksOf(one)
  await s.keys.add(one)
  assert.ok(s.keys.get(1))
  s.secrets.w.fails = true
  await s.vault.keep((x) => x).catch(() => {})
  assert.throws(() => s.keys.get(1), StoreFailed)
})

test('an entry that does not open is not deleted when the person dismisses what was lost', async () => {
  const s = await setup()
  const one = seed()
  await s.keys.add([one])
  s.data.set('keys/0', '"v1.AAAA"')
  s.data.set('drafts/1', '"v1.AAAA"')
  const t = await s.again()
  assert.deepEqual([t.store.lost(), t.keys.all()], [true, [one]], 'its part was whole')
  await t.store.dismissLost()
  assert.deepEqual([[...t.data.keys()].some((k) => k.startsWith('keys/')), t.data.has('drafts/1')], [true, false])
})

test('with the disk full of what may not leave, the keys and the log go on for many epochs', async () => {
  const s = await setup()
  const log = s.store.blob<unknown>('log')
  const held = (n: number) => ({ hashes: Array(n).fill(seed()), epochs: Array.from({ length: n }, (_, i) => ({ number: i, seq: i, check: seed() })), changes: Array.from({ length: n }, (_, i) => ({ seq: i, at: '2026-01-01T00:00:00.000Z', type: 'remove', by: seed().slice(0, 22), person: null, machine: seed().slice(0, 22) })) })
  await log.put(held(1))
  const at = '2026-01-01T00:00:00.000Z'
  for (let i = 1; ; i++) {
    const k: Kept = { id: 'm' + i, event: i, receivedAt: at, deliveredAt: null, conversation: 'c', from: 'p', to: 'q', wire: { payload: 'A'.repeat(90_000), sig: 'x' } }
    if (!(await s.store.messages.put(k, true))) break
  }
  for (let i = 0; ; i++) if (await s.store.table('drafts').put('d' + i, 'x'.repeat(30_000)).then(() => false, () => true)) break
  for (const n of [500, 1_000, 1_500, 1_800]) {
    await s.keys.add(Array.from({ length: n }, (_, i) => s.keys.all()[i] ?? seed()))
    await log.put(held(n))
  }
  assert.equal((await s.again()).keys.all().length, 1_800)
})

test('a long list of keys has its room too, when nothing else has', async () => {
  const s = await setup()
  const many = Array.from({ length: 9_000 }, seed)
  await s.keys.add(many)
  await s.store.blob('log').put('l'.repeat(1_000))
  for (let i = 0; ; i++) if (await s.store.table('drafts').put('d' + i, 'x'.repeat(100_000)).then(() => false, () => true)) break
  // The log takes what is its own, and the list is still written whole beside the one before
  await s.store.blob('log').put('l'.repeat(900_000))
  await s.keys.add([...Array(9_000).fill(null), seed()])
  assert.equal((await s.again()).keys.all().length, 9_001)
})

test('what a whole part has stays on the disk until it was written in the list in force, and then it goes', async () => {
  const s = await setup()
  const all = [seed(), seed()]
  s.log.checks = await checksOf(all)
  await s.keys.add(all)
  s.data.delete('keys/0')
  // A start whose disk takes nothing
  const disk = fakeStorage(new Map(s.data))
  disk.w.instead = (m) => (m === 'set' ? new HostSays('action_failed') : null)
  const store = new Store(disk.api, s.vault, () => {})
  await store.open()
  const keys = new Keys({ vault: s.vault, store, checks: () => s.log.checks })
  await assert.rejects(keys.add([]), StoreFailed)
  await store.table('drafts').put('a', 1).catch(() => {})
  assert.equal(keys.get(1), null)
  assert.ok([...disk.w.data.keys()].some((k) => /^keys\/\d+\/1$/.test(k)), 'a stop now loses nothing')
  disk.w.instead = () => null
  await keys.add([])
  assert.deepEqual(keys.all(), all)
  await store.table('drafts').put('a', 1)
  assert.equal([...disk.w.data.keys()].filter((k) => k.startsWith('keys/')).length, 2, 'one head and one part')
})

test('two lists that differ in an epoch the log does not have yet: neither goes before it says which is right', async () => {
  const s = await setup()
  const [a, b, wrong] = [seed(), seed(), seed()]
  s.log.checks = await checksOf([a])
  await s.keys.add([a, b])
  const good = [...s.data].filter(([k]) => /^keys\/\d+\/1$/.test(k))
  await s.keys.replace([a, wrong])
  for (const [k, v] of good) s.data.set(k, v)
  const t = await s.again()
  assert.equal(t.keys.get(2), null)
  t.log.checks = await checksOf([a, b])
  await t.keys.add([])
  assert.deepEqual(t.keys.all(), [a, b])
})
