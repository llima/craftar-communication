import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fakeSecrets, HostSays } from '../test-support/fake-host'
import { randomBytes, toB64 } from '../protocol/index'
import { StoreFailed } from './host'
import { Vault, type Secret } from './vault'

const seed = () => toB64(randomBytes(32))
const secret = (team: string | null = null): Secret => ({ v: 1, team, machine: { id: 'm1', sign: seed(), box: seed() }, keys: [seed(), null], storage: seed() })
const make = (f = fakeSecrets()) => ({ f, vault: new Vault(f.api, f.protection) })
const FAILED = (e: unknown) => e instanceof StoreFailed && !String(e).includes('MARKER')

test('what the state is, for each answer of the key store: a team is never taken for none', async () => {
  const good = JSON.stringify(secret('t1'))
  for (const [protection, reads, sealed, state] of [
    ['unavailable', good, false, 'missing'], ['unavailable', good, true, 'locked'],
    ['os-keyring', good, false, 'ready'], ['os-keyring', good, true, 'ready'],
    ['os-keyring', null, false, 'none'], ['os-keyring', '{"v":2}', false, 'none'], ['os-keyring', 'x', false, 'none'],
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
  for (const wrong of [{ v: 2 }, { team: 3 }, { machine: { ...s.machine, sign: 'AA' } }, { machine: { ...s.machine, id: '' } }, { machine: null }, { keys: ['AA'] }, { keys: {} }, { storage: null }]) {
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
  f.w.data.clear()
  assert.equal(await vault.open(false), 'none')
  await vault.create(secret())
})

test('a new team key is kept only once it was read back, and a store that stops loses nothing', async () => {
  const { f, vault } = make()
  await vault.open(false)
  await vault.create(secret('t1'))
  const before = vault.secret()
  const key = seed()
  await vault.keep((s) => ({ ...s, keys: [...s.keys, key] }))
  assert.deepEqual(vault.secret().keys, [...before.keys, key])
  f.w.reads = 'another'
  await assert.rejects(vault.keep((s) => ({ ...s, team: 't2' })), FAILED)
  assert.equal(vault.secret().team, 't1')
  f.w.reads = undefined
  // The next one writes a whole secret again
  await vault.keep((s) => s)
  assert.equal(JSON.parse([...f.w.data.values()][0]).team, 't1')
  f.w.fails = true
  await assert.rejects(vault.keep((s) => ({ ...s, team: 't3' })), FAILED)
  assert.equal(vault.state(), 'locked')
  const writes = f.w.writes
  await assert.rejects(vault.keep((s) => s), FAILED)
  await assert.rejects(vault.create(secret()), FAILED)
  await assert.rejects(vault.erase(), FAILED)
  assert.deepEqual([f.w.writes, f.w.deletes], [writes, 0])
  f.w.fails = false
  assert.equal(await vault.open(true), 'ready')
  assert.equal(vault.secret().team, 't1')
})

test('two changes at once are both kept', async () => {
  const { vault } = make()
  await vault.open(false)
  await vault.create({ ...secret('t1'), keys: [] })
  const [a, b] = [seed(), seed()]
  await Promise.all([a, b].map((k) => vault.keep((s) => ({ ...s, keys: [...s.keys, k] }))))
  assert.deepEqual(vault.secret().keys, [a, b])
})

test('a secret too large for the store is refused before it is written', async () => {
  const { f, vault } = make()
  await vault.open(false)
  await assert.rejects(vault.create({ ...secret(), keys: Array(1_400).fill(seed()) }), FAILED)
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

test('erased only when ready, and there is none after it', async () => {
  const { f, vault } = make()
  await vault.open(false)
  await vault.create(secret())
  await vault.erase()
  assert.equal(vault.state(), 'none')
  assert.equal(f.w.data.size, 0)
  assert.throws(() => vault.secret(), FAILED)
})
