import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fakeSecrets, fakeStorage, HostSays } from '../test-support/fake-host'
import { randomBytes, toB64 } from '../protocol/index'
import { StoreFailed } from './host'
import { Keys } from './keys'
import { Store, type Kept } from './store'
import { Vault } from './vault'

const seed = () => toB64(randomBytes(32))
async function setup(data = new Map<string, string>(), secrets = fakeSecrets()) {
  const disk = fakeStorage(data)
  const vault = new Vault(secrets.api, secrets.protection)
  const store = new Store(disk.api, vault, () => {})
  if ((await vault.open((await store.look()) === 'sealed')) === 'none') await vault.create({ v: 1, team: 't1', machine: { id: 'm1', sign: seed(), box: seed() }, storage: seed() })
  await store.open()
  const keys = new Keys({ vault, store })
  return { data, secrets, disk: disk.w, vault, store, keys, again: () => setup(new Map(data), secrets) }
}

test('the key store does not grow with the epochs, and no key is on the disk in clear', async () => {
  const s = await setup()
  const before = [...s.secrets.w.data.values()]
  const all = Array.from({ length: 5 }, seed)
  for (let i = 0; i < all.length; i++) await s.keys.add([...Array(i).fill(null), all[i]])
  assert.deepEqual([...s.secrets.w.data.values()], before)
  assert.ok(!all.some((k) => [...s.data.values(), ...before].join().includes(k)))
  const t = await s.again()
  assert.deepEqual(all.map((_, i) => toB64(t.keys.get(i + 1)!)), all)
  assert.equal(t.keys.get(6), null)
  // Thousands of them, which the key store could not hold
  const many = Array.from({ length: 5_000 }, seed)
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
  assert.deepEqual(s.keys.all(), [a, wrong])
  await s.keys.add([], [null, wrong])
  assert.deepEqual(s.keys.all(), [a, null])
  await Promise.all([s.keys.add([null, b]), s.keys.add([], [null, wrong])])
  assert.deepEqual(s.keys.all(), [a, b], 'another came in its place')
  const writes = s.disk.writes.length
  await s.keys.add([a])
  assert.equal(s.disk.writes.length, writes, 'nothing new')
  await s.keys.replace([b])
  assert.deepEqual([s.keys.all(), (await s.again()).keys.all()], [[b], [b]])
  await s.keys.replace([])
  assert.equal([...s.data.keys()].filter((k) => k.startsWith('keys/')).length, 0)
})

test('a key store that does not answer gives no key', async () => {
  const s = await setup()
  await s.keys.add([seed()])
  s.secrets.w.fails = true
  await s.vault.keep((x) => x).catch(() => {})
  assert.throws(() => s.keys.get(1), StoreFailed)
})

test('an entry that does not open is not deleted when the person dismisses what was lost', async () => {
  const s = await setup()
  await s.keys.add([seed()])
  s.data.set('keys/0', '"v1.AAAA"')
  s.data.set('drafts/1', '"v1.AAAA"')
  const t = await s.again()
  assert.deepEqual([t.store.lost(), t.keys.all()], [true, []])
  await t.store.dismissLost()
  assert.deepEqual([t.data.has('keys/0'), t.data.has('drafts/1')], [true, false])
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
