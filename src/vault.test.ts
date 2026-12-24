import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { fakeSecrets, HostSays } from '../test-support/fake-host'
import { randomBytes, toB64 } from '../protocol/index'
import { HostStore, setWaitForTests, StoreFailed } from './host'
import { Vault, type Secret } from './vault'

afterEach(() => setWaitForTests(null))
/** A write that the store takes when the test says so, after the plugin stopped waiting for it */
function lateWrite() {
  setWaitForTests(20)
  let land = () => {}
  const landing = new Promise<void>((r) => (land = r))
  return { landing, land: async () => { land(); await new Promise((r) => setTimeout(r, 5)) } }
}

const seed = () => toB64(randomBytes(32))
const secret = (team: string | null = null): Secret => ({ v: 1, epochs: 0, team, machine: { id: 'm1', sign: seed(), box: seed() }, storage: seed() })
const make = (f = fakeSecrets()) => ({ f, vault: new Vault(f.api, f.protection) })
const FAILED = (e: unknown) => e instanceof StoreFailed && !String(e).includes('MARKER')

test('what the state is, for each answer of the key store: a team is never taken for none', async () => {
  const good = JSON.stringify(secret('t1'))
  for (const [protection, reads, sealed, state] of [
    ['unavailable', good, false, 'missing'], ['unavailable', good, true, 'locked'],
    ['os-keyring', good, false, 'ready'], ['os-keyring', good, true, 'ready'],
    ['os-keyring', null, false, 'none'], ['os-keyring', '{"v":2}', false, 'locked'], ['os-keyring', 'x', false, 'locked'],
    ['os-keyring', null, true, 'locked'], ['os-keyring', '{"v":2}', true, 'locked'],
    ['os-keyring', 'error', true, 'locked'], ['os-keyring', 'error', false, 'missing'],
  ] as const) {
    const { f, vault } = make()
    f.w.protection = protection
    if (reads === 'error') f.w.fails = true
    else f.w.reads = reads
    assert.equal(await vault.open(sealed), state, `${protection} ${reads?.slice(0, 7)} ${sealed}`)
    assert.equal(vault.state(), state)
    assert.deepEqual([f.w.writes, f.w.deletes], [0, 0])
    if (state !== 'ready') assert.throws(() => vault.secret(), FAILED)
  }
  const f = fakeSecrets()
  assert.equal(await new Vault(f.api, async () => { throw new HostSays('unavailable') }).open(false), 'missing')
})

test('a secret with any part of it wrong is not one', async () => {
  const s = secret('t1')
  for (const wrong of [{ v: 2 }, { team: 3 }, { machine: { ...s.machine, sign: 'AA' } }, { machine: { ...s.machine, id: '' } }, { machine: null }, { storage: null }, { epochs: null }, { epochs: -1 }, { epochs: 1.5 }]) {
    const { f, vault } = make()
    f.w.reads = JSON.stringify({ ...s, ...wrong })
    assert.equal(await vault.open(true), 'locked', JSON.stringify(wrong))
  }
})

test('created only when there is none, and read back', async () => {
  const { f, vault } = make()
  await assert.rejects(new Vault(f.api, f.protection).create(secret()), FAILED, 'before a look')
  await vault.open(false)
  const s = secret()
  await vault.create(s)
  assert.equal(vault.state(), 'ready')
  assert.deepEqual(vault.secret(), s)
  await assert.rejects(vault.create(secret()), FAILED)
  assert.deepEqual(JSON.parse([...f.w.data.values()][0]), s)
  const again = new Vault(f.api, f.protection)
  assert.equal(await again.open(false), 'ready')
  assert.deepEqual(again.secret(), s)
})

test('with no key store nothing is made', async () => {
  const { f, vault } = make()
  f.w.protection = 'unavailable'
  await vault.open(false)
  await assert.rejects(vault.create(secret()), FAILED)
  assert.equal(f.w.writes, 0)
})

test('a store that gives back another value: not created, nothing deleted, and Try again starts over', async () => {
  const { f, vault } = make()
  await vault.open(false)
  f.w.reads = 'another'
  await assert.rejects(vault.create(secret()), FAILED)
  assert.equal(vault.state(), 'missing')
  assert.equal(f.w.deletes, 0)
  f.w.reads = undefined
  // What it holds is what this run wrote, so it may be written again
  f.w.data.set('machine', 'half of it')
  assert.equal(await vault.open(false), 'none')
  await vault.create(secret())
  f.w.data.set('machine', 'half of it')
  assert.equal(await new Vault(f.api, f.protection).open(false), 'locked')
})

test('a change is kept only once it was read back, and a store that stops loses nothing', async () => {
  const { f, vault } = make()
  await vault.open(false)
  await vault.create(secret('t1'))
  f.w.reads = 'another'
  await assert.rejects(vault.keep((s) => ({ ...s, team: 't2' })), FAILED)
  assert.equal(vault.state(), 'locked')
  f.w.reads = undefined
  assert.equal(await vault.open(true), 'ready')
  await vault.keep((s) => s)
  assert.equal(JSON.parse([...f.w.data.values()][0]).team, 't1')
  f.w.fails = true
  await assert.rejects(vault.keep((s) => ({ ...s, team: 't3' })), FAILED)
  assert.equal(vault.state(), 'locked')
  const writes = f.w.writes
  await assert.rejects(vault.keep((s) => s), FAILED)
  await assert.rejects(vault.create(secret()), FAILED)
  assert.deepEqual([f.w.writes, f.w.deletes], [writes, 0])
  f.w.fails = false
  assert.equal(await vault.open(true), 'ready')
  assert.equal(vault.secret().team, 't1')
})

test('two changes at once are both kept', async () => {
  const { vault } = make()
  await vault.open(false)
  await vault.create(secret('t1'))
  await Promise.all(['a', 'b'].map((k) => vault.keep((s) => ({ ...s, team: s.team + k }))))
  assert.equal(vault.secret().team, 't1ab')
})

test('a secret too large for the store is refused before it is written', async () => {
  const { f, vault } = make()
  await vault.open(false)
  await assert.rejects(vault.create(secret('t'.repeat(65_000))), FAILED)
  assert.equal(f.w.writes, 0)
})

test('sealed for its own entry only, never twice the same, and one changed byte opens nothing', async () => {
  const { f, vault } = make()
  await assert.rejects(vault.seal('a/1', 'MARKER'), FAILED)
  await vault.open(false)
  await vault.create(secret())
  const [one, two] = [await vault.seal('a/1', 'MARKER é'), await vault.seal('a/1', 'MARKER é')]
  assert.match(one, /^v1\.[A-Za-z0-9_-]+$/)
  assert.notEqual(one, two)
  assert.equal(await vault.unseal('a/1', one), 'MARKER é')
  assert.equal(await vault.unseal('a/2', one), null)
  for (const wrong of [one.slice(0, -4), 'v2' + one.slice(2), one.slice(3), '', 'v1.', 'v1.AA', one.slice(0, 30) + (one[30] === 'A' ? 'B' : 'A') + one.slice(31)]) assert.equal(await vault.unseal('a/1', wrong), null, wrong)
  assert.ok(!JSON.stringify([...f.w.data]).includes('MARKER'))
})

test('there is none after it was erased', async () => {
  const { f, vault } = make()
  await vault.open(false)
  await vault.create(secret())
  await vault.erase()
  // None is made before somebody looked at the storage too
  assert.equal(vault.state(), 'locked')
  await assert.rejects(vault.create(secret()), FAILED)
  assert.equal(f.w.data.size, 0)
  assert.equal(await vault.open(false), 'none')
  assert.throws(() => vault.secret(), FAILED)
})

test('a create that lands late never replaces another: until it is settled nothing more is written', async () => {
  const { f, vault } = make()
  await vault.open(false)
  const { landing, land } = lateWrite()
  f.w.late = landing
  const first = secret()
  await assert.rejects(vault.create(first), FAILED)
  assert.equal(await vault.open(false), 'missing')
  await assert.rejects(vault.create(secret()), FAILED)
  assert.equal(f.w.writes, 1)
  await land()
  assert.equal(await vault.open(false), 'ready')
  assert.deepEqual(vault.secret(), first)
})

test('a new key or an erase that lands late undoes nothing that was confirmed', async () => {
  const { f, vault } = make()
  await vault.open(false)
  await vault.create(secret('t1'))
  const late = lateWrite()
  f.w.late = late.landing
  await assert.rejects(vault.keep((s) => ({ ...s, team: 't2' })), FAILED)
  assert.equal(await vault.open(true), 'locked')
  await late.land()
  assert.equal(await vault.open(true), 'ready')
  assert.equal(vault.secret().team, 't2')

  const second = lateWrite()
  f.w.late = second.landing
  await assert.rejects(vault.erase(), FAILED)
  assert.equal(await vault.open(true), 'locked')
  await assert.rejects(vault.keep((s) => s), FAILED)
  await second.land()
  assert.equal(await vault.open(false), 'none')
})

test('after Orca itself says timeout nobody knows when it lands: no more writes in this run', async () => {
  const { f, vault } = make()
  await vault.open(false)
  f.w.late = Promise.reject(new HostSays('timeout'))
  await assert.rejects(vault.create(secret()), FAILED)
  await assert.rejects(vault.create(secret()), FAILED)
  assert.equal(await vault.open(false), 'missing')
  assert.equal(f.w.writes, 1)
  assert.equal(await new Vault(f.api, f.protection).open(false), 'none')
})

test('a new key that the store keeps wrong: the earlier secret is put back, or else held until it is', async () => {
  const { f, vault } = make()
  await vault.open(false)
  await vault.create(secret('t1'))
  let wrong = 1
  f.w.keeps = (v) => (wrong-- > 0 ? v.slice(0, 50) : v)
  await assert.rejects(vault.keep((s) => ({ ...s, team: 't2' })), FAILED)
  assert.equal(JSON.parse(f.w.data.get('machine')!).team, 't1')
  wrong = 2
  await assert.rejects(vault.keep((s) => ({ ...s, team: 't2' })), FAILED)
  // The only good copy is here, and nothing is sealed with it until a new look writes it
  assert.equal(vault.state(), 'locked')
  assert.equal(await vault.open(true), 'ready')
  assert.equal(JSON.parse(f.w.data.get('machine')!).team, 't1')
})

test('an erase that erased nothing is not one, the storage key never changes, and nobody changes the secret from outside', async () => {
  const { f, vault } = make()
  await vault.open(false)
  await vault.create(secret('t1'))
  await assert.rejects(vault.keep((s) => ({ ...s, storage: seed() })), FAILED)
  assert.throws(() => { (vault.secret() as Secret).team = 'x' }, TypeError)
  assert.throws(() => { vault.secret().machine.id = 'x' }, TypeError)
  f.w.reads = f.w.data.get('machine')
  await assert.rejects(vault.erase(), FAILED)
  assert.notEqual(vault.state(), 'none')
})

test('a new key that fails in any way never costs the secret that was good', async () => {
  // How the write fails: half of it kept and then no answer; twice; refused, with a whole new one kept
  for (const [name, spoil, team] of [
    ['half, and no read', (f: ReturnType<typeof make>['f']) => { f.w.keeps = (v) => v.slice(0, 50); f.w.unread = 9 }, 't1'],
    ['refused', (f: ReturnType<typeof make>['f']) => { f.w.fails = true }, 't1'],
    ['whole, and no read', (f: ReturnType<typeof make>['f']) => { f.w.unread = 9; f.w.writesLeft = 1 }, 't2'],
  ] as const) {
    const { f, vault } = make()
    await vault.open(false)
    await vault.create(secret('t1'))
    spoil(f)
    for (let i = 0; i < 2; i++) await assert.rejects(vault.keep((s) => ({ ...s, team: 't2' })), FAILED, name)
    assert.equal(vault.state(), 'locked')
    assert.equal(await vault.open(true), 'locked', 'not while the store fails')
    Object.assign(f.w, { keeps: (v: string) => v, unread: 0, fails: false, writesLeft: 9 })
    const { writes } = f.w
    assert.equal(await vault.open(true), 'ready', name)
    assert.equal(vault.secret().team, team)
    if (team === 't2') assert.equal(f.w.writes, writes, 'a whole secret that is there is not written over')
    const next = new Vault(f.api, f.protection)
    assert.deepEqual([await next.open(true), next.secret().team], ['ready', team])
  }
})

test('once a secret was read, one that can not be read is never taken for a create cut short', async () => {
  const { f, vault } = make()
  await vault.open(false)
  f.w.unread = 1
  await assert.rejects(vault.create(secret('t1')), FAILED)
  assert.equal(await vault.open(false), 'ready')
  f.w.data.set('machine', 'half')
  assert.equal(await vault.open(false), 'locked')

  const g = make()
  await g.vault.open(false)
  await g.vault.create(secret('t1'))
  g.f.w.data.set('machine', 'half')
  assert.equal(await g.vault.open(false), 'locked')
})

test('the person can erase what does not open, and then enter a team', async () => {
  const { f, vault } = make()
  f.w.data.set('machine', 'half of it')
  assert.equal(await vault.open(true), 'locked')
  await vault.erase()
  assert.deepEqual([await vault.open(false), f.w.data.size], ['none', 0])
  await vault.create(secret('t2'))
  // Also when the store kept a new key wrong before
  f.w.keeps = (v) => v.slice(0, 50)
  await assert.rejects(vault.keep((s) => s), FAILED)
  await vault.erase()
  assert.equal(await vault.open(false), 'none')
  f.w.keeps = (v) => v
  await vault.create(secret('t2'))
  f.w.protection = 'unavailable'
  await vault.erase()
  assert.equal(await vault.open(false), 'missing')
})

test('Orca that gave up, or a late write that ends so: nothing is written again, and that can be told', async () => {
  for (const code of ['timeout', 'cancelled']) for (const late of [false, true]) {
    const { f, vault } = make()
    await vault.open(false)
    assert.equal(vault.stuck(), false)
    if (late) setWaitForTests(10)
    f.w.late = new Promise((_, reject) => setTimeout(() => reject(new HostSays(code)), late ? 25 : 0))
    await assert.rejects(vault.create(secret()), FAILED)
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(vault.stuck(), true, code + late)
    assert.equal(await vault.open(false), 'missing')
    setWaitForTests(null)
  }
})

test('Orca has 30 seconds to answer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const store = new HostStore()
  const end = store.read(() => new Promise(() => {})).then(() => 'answer', () => 'failed')
  const now = () => Promise.race([end, Promise.resolve().then(() => {}).then(() => 'waiting')])
  t.mock.timers.tick(29_999)
  assert.equal(await now(), 'waiting')
  t.mock.timers.tick(1)
  assert.equal(await end, 'failed')
})

test('a secret of another one, found where a key could not be written, is not written over', async () => {
  const { f, vault } = make()
  await vault.open(false)
  await vault.create(secret())
  f.w.fails = true
  await assert.rejects(vault.keep((s) => ({ ...s, team: 't3' })), FAILED)
  f.w.fails = false
  const other = JSON.stringify(secret('t2'))
  f.w.data.set('machine', other)
  assert.equal(await vault.open(true), 'locked')
  assert.equal(f.w.data.get('machine'), other)
})

test('a write that Orca does not answer can be told, until it is', async () => {
  const { f, vault } = make()
  await vault.open(false)
  const { landing, land } = lateWrite()
  f.w.late = landing
  await assert.rejects(vault.create(secret()), FAILED)
  assert.equal(vault.stuck(), true)
  await land()
  assert.equal(vault.stuck(), false)
})

test('a key that was read once is still named when a later reading fails, and no longer once it is gone', async () => {
  const { f, vault } = make()
  await vault.open(false)
  await vault.create(secret('t1'))
  const name = vault.named()
  assert.ok(name)
  f.w.unread = 1
  assert.equal(await vault.open(true), 'locked')
  assert.equal(vault.named(), name)
  await vault.erase(name)
  await vault.open(false)
  assert.equal(vault.named(), null)
})
