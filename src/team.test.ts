import '../test-support/no-network'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AcmeTeam, AT, newMachine, service, type Machine } from '../test-support/acme-team'
import { fakeSecrets, fakeStorage, HostSays } from '../test-support/fake-host'
import { hello as helloFrame } from '../test-support/fake-server'
import * as P from '../protocol/index'
import { TeamClock } from './clock'
import { ServiceError, type Hello } from './connection'
import { StoreFailed } from './host'
import { Store } from './store'
import { NotSent, Team } from './team'
import { Vault } from './vault'

const DAY = 24 * 60 * 60_000
const INCARNATION = P.toB64(P.randomBytes(16))
const hello = (over = {}) => helloFrame({ incarnation: INCARNATION, time: AT, ...over }) as Hello

/** The plugin of one machine of a team */
async function plugin(acme: AcmeTeam, m: Machine, data = new Map<string, string>(), secrets = fakeSecrets(), s = service(acme)) {
  const disk = fakeStorage(data)
  const vault = new Vault(secrets.api, secrets.protection)
  const store = new Store(disk.api, vault, () => {})
  if ((await vault.open((await store.look()) === 'sealed')) === 'none')
    await vault.create({ v: 1, epochs: 0, team: acme.state.team, machine: { id: m.id, sign: m.sign, box: m.box }, storage: P.toB64(P.randomBytes(32)) })
  await store.open()
  const time = { ms: 0, connected: true }
  const clock = new TeamClock(store.blob<string>('clock'), () => time.ms)
  const team = new Team({ vault, store, ask: s.ask, clock, connected: () => time.connected })
  await team.load()
  const h = hello()
  clock.hello(h.time)
  team.hello(h)
  return { team, vault, store, data, disk: disk.w, secrets, service: s, time, clock, again: () => plugin(acme, m, data, secrets, s) }
}
const records = (p: { store: Store }) => (p.store.blob<{ seq: number }[]>('records').get() ?? []).map((r) => r.seq)
const kinds = (t: Team) => t.warnings().map((w) => w.kind)

async function acme() {
  const ana = await newMachine()
  const t = await AcmeTeam.create(ana)
  const ben = await t.join(ana, 'Ben', await newMachine())
  return { t, ana, ben }
}

test('the whole log is verified and kept, in pages, and a restart asks only for what is new', async () => {
  const { t, ana, ben } = await acme()
  await t.add('settings', ana, { retentionDays: 30 })
  await t.remove(ana, { persons: [ben.person] })
  const p = await plugin(t, ana, undefined, undefined, service(t, 2))
  assert.equal(p.team.state(), null)
  await p.team.catchUp()
  assert.deepEqual(p.team.state(), t.state)
  assert.deepEqual(p.team.me(), { person: ana.person, machine: ana.id })
  assert.equal(p.team.hashAt(5), t.state.hash)
  assert.deepEqual([p.team.hashAt(0), p.team.hashAt(6)], [undefined, undefined])
  for (const n of [1, 2]) assert.deepEqual(p.team.key(n), t.keys[n - 1])
  assert.equal(p.team.key(3), null)
  assert.deepEqual([p.team.removedAt(ben.id), p.team.removedAt(ana.id), p.team.gone(), p.team.warnings()], [5, null, null, []])

  const again = await p.again()
  assert.deepEqual(again.team.state(), t.state)
  again.service.asked.length = 0
  await t.add('settings', ana, { retentionDays: 40 })
  await again.team.catchUp()
  assert.equal(again.team.state()?.retentionDays, 40)
  assert.deepEqual(again.service.asked, [{ type: 'log', after: 4 }])
  assert.deepEqual(records(again), [1, 2, 3, 4, 5, 6])
})

test('each change says who made it and whom it touched, a removal of two one by one', async () => {
  const { t, ana, ben } = await acme()
  const ben2 = await t.join(ben, 'Ben', await newMachine(ben.person))
  const cat = await t.join(ana, 'Cat', await newMachine())
  await t.add('role', ana, { person: cat.person, role: 'owner' })
  await t.remove(cat, { persons: [ben.person], machines: [] })
  await t.rekey(ana)
  await t.add('team-deleted', ana)
  const p = await plugin(t, ana)
  await p.team.catchUp()
  const of = (type: string) => p.team.changes().filter((c) => c.type === type).map(({ by, person, machine }) => [by, person, machine])
  assert.deepEqual(of('genesis'), [[ana.person, ana.person, ana.id]])
  assert.deepEqual(of('join'), [[ana.person, ben.person, ben.id], [ben.person, ben.person, ben2.id], [ana.person, cat.person, cat.id]], 'by whoever made the code')
  assert.deepEqual(of('role'), [[ana.person, cat.person, null]])
  assert.deepEqual(of('remove'), [[cat.person, ben.person, null]])
  assert.deepEqual(of('rekey'), [[ana.person, null, null]])
  assert.deepEqual(of('team-deleted'), [[ana.person, null, null]])
  assert.deepEqual(p.team.changes().map((c) => c.seq), p.team.changes().map((_, i) => i + 1))
  assert.equal(p.team.changes()[0].at, AT)
  assert.deepEqual(p.team.changes().filter((c) => c.is !== null).map((c) => [c.type, c.is]), [['genesis', 'recovery'], ['join', 'person'], ['join', 'person'], ['role', 'owner']])

  const u = await acme()
  const [b2, b3] = [await u.t.join(u.ben, '', await newMachine(u.ben.person)), await u.t.join(u.ben, '', await newMachine(u.ben.person))]
  await u.t.remove(u.ben, { machines: [b2.id, b3.id] })
  const q = await plugin(u.t, u.ana)
  await q.team.catchUp()
  assert.deepEqual(q.team.changes().slice(-2).map((c) => [c.seq, c.person, c.machine]), [[8, u.ben.person, b2.id], [8, u.ben.person, b3.id]])
})

test('a record the service invents is refused, and so is a removal with no record: nobody leaves and nothing is erased', async () => {
  const { t, ana, ben } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  const before = [...p.data.keys()]
  const eve = await newMachine()
  const made = t.fork()
  const { epoch } = await made.epoch([ana.id])
  const forged = [
    await t.signed('remove', { ...eve, id: ben.id }, { persons: [ana.person], machines: [], epoch, recoveryKeys: t.recovery.pubs }),
    await t.signed('role', { ...eve, id: ana.id }, { person: ben.person, role: 'owner' }),
    await t.signed('settings', ben, { retentionDays: 30 }),
    { ...(await t.signed('settings', ana, { retentionDays: 30 })), sig: t.records[0].sig },
    { payload: 'x', sig: 'y' }, null, 7,
  ]
  for (const r of forged) {
    await p.team.record(r as P.SignedRecord)
    assert.equal(p.team.state()?.seq, 3)
    assert.deepEqual(p.team.warnings(), [{ kind: 'bad_log' }])
  }
  for (const code of ['removed', 'team_deleted'] as const) {
    p.service.asked.length = 0
    await p.team.refused(code)
    assert.equal(p.service.asked.length, 1)
    assert.equal(p.team.gone(), null)
  }
  assert.deepEqual([...p.data.keys()], before)
  assert.deepEqual(kinds(p.team), ['unproved'], 'the log itself was right')
})

test('one bad record in a page: what came before it is kept, nothing after it, and a good log later goes on', async () => {
  const { t, ana } = await acme()
  await t.add('settings', ana, { retentionDays: 30 })
  await t.add('settings', ana, { retentionDays: 31 })
  const good = t.records[3]
  const forged = (r: P.SignedRecord) => ({ ...r, sig: 'x' })
  t.records[3] = { ...good, sig: t.records[0].sig }
  const p = await plugin(t, ana)
  await p.team.catchUp()
  assert.equal(p.team.state()?.seq, 3)
  assert.deepEqual(kinds(p.team), ['bad_log'])
  await assert.rejects(p.team.append(async () => assert.fail('nothing is signed on a log that is not whole')), { code: 'lost' })
  t.records[3] = good
  await p.team.catchUp()
  assert.deepEqual([p.team.state()?.seq, kinds(p.team)], [5, []])
  await p.team.record(forged(good))
  await p.team.record(good)
  assert.deepEqual(kinds(p.team), ['bad_log'], 'one that is known already mends nothing')
})

test('a record of a later version stops the log, and asks for an update', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  const [payload, key] = [t.payload('settings', ana.id, { retentionDays: 30 }), await P.signKey(P.fromB64(ana.sign))]
  for (const change of [{ type: 'poll' }, { v: 2 }, { colour: 'red' }]) {
    await p.team.record(await P.signPayload('log', key, { ...payload, ...change }))
    assert.deepEqual([kinds(p.team), p.team.state()?.seq], [['update'], 3])
    await assert.rejects(p.team.append(async () => assert.fail()), { code: 'unsupported_version' })
  }
})

test('a shorter log, another one, and one of another team are never adopted', async () => {
  const { t, ana } = await acme()
  const other = t.fork()
  await t.add('settings', ana, { retentionDays: 30 })
  await other.add('settings', ana, { retentionDays: 31 })
  const p = await plugin(t, ana)
  await p.team.catchUp()
  const mine = p.team.state()

  const shorter = t.fork()
  shorter.records = shorter.records.slice(0, 2)
  for (const team of [shorter, other]) {
    p.service.team = team
    await p.team.catchUp()
    assert.deepEqual([p.team.state(), kinds(p.team)], [mine, ['bad_log']])
  }
  await other.add('settings', ana, { retentionDays: 32 })
  await p.team.catchUp()
  assert.deepEqual([p.team.state(), kinds(p.team)], [mine, ['bad_log']])
  await p.team.record(other.records[3])
  assert.deepEqual(kinds(p.team), ['bad_log'])

  p.service.team = t
  await p.team.catchUp()
  assert.deepEqual(kinds(p.team), [])

  const q = await plugin(t, ana, undefined, undefined, service(await AcmeTeam.create(ana)))
  await q.team.catchUp()
  assert.deepEqual([q.team.state(), kinds(q.team), q.data.has('log/0')], [null, ['bad_log'], false])
})

test('a service that says there is more and gives none is left', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  for (const give of [[], [t.records[0]], [t.records[0], t.records[0]]]) {
    p.service.asked.length = 0
    p.service.instead = async () => ({ type: 'records', n: 1, records: give, more: true })
    await p.team.catchUp()
    assert.ok(p.service.asked.length < 4)
    assert.deepEqual(kinds(p.team), ['bad_log'])
  }
})

test('records that come as events: the next one, one already here, and one with others missing before it', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  p.service.asked.length = 0
  await p.team.record(await t.add('settings', ana, { retentionDays: 30 }))
  await p.team.record(t.records[1])
  assert.deepEqual([p.team.state()?.seq, p.service.asked.length, kinds(p.team)], [4, 0, []])
  await t.add('settings', ana, { retentionDays: 31 })
  await p.team.record(await t.add('settings', ana, { retentionDays: 32 }))
  assert.deepEqual([p.team.state()?.retentionDays, p.service.asked.length, kinds(p.team)], [32, 1, []])
})

test('a wrong wrap is told by the machine that got it, naming who signed, and a rekey repairs it', async () => {
  const { t, ana, ben } = await acme()
  const cat = await t.join(ana, 'Cat', await newMachine())
  await t.remove(ana, { persons: [cat.person] }, ben.id)
  const [p, other] = [await plugin(t, ben), await plugin(t, ana)]
  // What is in its place and is not the team's is no key
  await p.team.keys.add([null, P.toB64(P.randomBytes(32))])
  for (const x of [p, other]) await x.team.catchUp()
  assert.deepEqual(p.team.warnings(), [{ kind: 'bad_key', person: ana.person, seq: 6 }])
  assert.deepEqual([p.team.key(2), other.team.key(2), other.team.warnings()], [null, t.keys[1], []])
  assert.deepEqual((await p.again()).team.warnings(), p.team.warnings())
  await p.team.record(await t.rekey(ana))
  assert.deepEqual([p.team.warnings(), p.team.key(3)], [[{ kind: 'bad_key', person: ana.person, seq: 6, repaired: true }], t.keys[2]])
})

test('a machine that joined has no wrap of the epochs before it, and that is no fault of anybody', async () => {
  const { t, ana, ben } = await acme()
  await t.rekey(ana)
  const cat = await t.join(ana, 'Cat', await newMachine())
  const p = await plugin(t, cat)
  await p.team.catchUp()
  assert.deepEqual([p.team.warnings(), p.team.key(1), p.team.key(2)], [[], null, null])
  // Its keys come by the invitation, and a log read again whole does not lose them
  await p.team.keys.add(t.keys.map(P.toB64))
  await p.store.blob('log').put(null)
  const again = await p.again()
  assert.equal(again.team.state(), null)
  await t.remove(ana, { persons: [ben.person] })
  await again.team.catchUp()
  assert.deepEqual([1, 2, 3].map((n) => again.team.key(n)), t.keys)
})

test('two owners remove two people at once: both leave, and neither has a key of the last epoch', async () => {
  const { t, ana, ben } = await acme()
  const cat = await t.join(ana, 'Cat', await newMachine())
  const dan = await t.join(ana, 'Dan', await newMachine())
  await t.add('role', ana, { person: ben.person, role: 'owner' })
  const s = service(t)
  const [a, b] = [await plugin(t, ana, undefined, undefined, s), await plugin(t, ben, undefined, undefined, s)]
  for (const x of [a, b]) await x.team.catchUp()
  const remove = (by: Machine, who: Machine) => async (state: P.LogState) => {
    const at = Object.assign(t.fork(), { state })
    const { epoch, key } = await at.epoch([who.id])
    return { record: await at.signed('remove', by, { persons: [who.person], machines: [], epoch }), secret: async () => void (t.keys[state.epochs.length] = key) }
  }
  await Promise.all([a.team.append(remove(ana, cat)), b.team.append(remove(ben, dan))])
  for (const x of [a, b]) await x.team.catchUp()
  assert.deepEqual(a.team.state(), b.team.state())
  assert.deepEqual([a.team.removedAt(cat.id), a.team.removedAt(dan.id)].sort((x, y) => Number(x) - Number(y)), [9, 10])
  for (const m of [cat, dan]) {
    const out = await plugin(t, m, undefined, undefined, s)
    await out.team.catchUp()
    assert.deepEqual([out.team.key(3), out.team.gone()?.how, out.team.warnings()], [null, 'removed', []])
  }
  assert.deepEqual([a.team.key(3), b.team.key(3)], [t.keys[2], t.keys[2]])
})

test('an append: signed once more after others came first, and never a third time', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  const order: string[] = []
  let first = 1
  const make = (others: number) => async (state: P.LogState) => {
    order.push('make ' + state.seq)
    if (first++ <= others) await t.add('settings', ana, { retentionDays: 30 + first })
    return { record: await Object.assign(t.fork(), { state }).signed('settings', ana, { retentionDays: 99 }), secret: async () => void order.push('secret') }
  }
  assert.equal((await p.team.append(make(1))).retentionDays, 99)
  assert.equal(p.service.asked.at(-1)?.type, 'append', 'its own record is taken as it is')
  assert.deepEqual([order, p.team.state()?.seq, p.service.appended], [['make 3', 'secret', 'make 4', 'secret'], 5, 1])
  first = 1
  await assert.rejects(p.team.append(make(9)), { code: 'log_conflict' })
  assert.equal(p.service.appended, 1)
  assert.equal(p.team.state()?.seq, 7, 'and the log was read')
})

test('an append whose answer was lost: the same bytes again, and one record, whoever finds it', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  let record!: P.SignedRecord
  const make = async (state: P.LogState) => ({ record: (record = await Object.assign(t.fork(), { state }).signed('settings', ana, { retentionDays: 99 })) })
  p.service.instead = async (f) => {
    if (f.type !== 'append') return null
    await t.keep(f.record)
    throw new ServiceError('lost')
  }
  await assert.rejects(p.team.append(make), { code: 'lost' })
  assert.equal(p.team.state()?.seq, 3)
  // As one that does not know its own bytes would answer
  p.service.instead = async (f) => { if (f.type === 'append') throw new ServiceError('log_conflict'); return null }
  assert.equal((await p.team.again(record)).retentionDays, 99)
  p.service.instead = async () => null
  await p.team.again(record)
  assert.deepEqual([p.team.state()?.seq, t.records.length, kinds(p.team)], [4, 4, []])
  // Asked again by one that is further behind
  const q = await plugin(t, ana)
  q.service.instead = async (f) => (f.type === 'log' ? { type: 'records', n: 1, records: t.records.slice(0, 2), more: false } : null)
  await q.team.catchUp()
  q.service.instead = async () => null
  assert.equal((await q.team.again(record)).seq, 4)
  // A conflict with nothing in its place: it is not there, and may still be
  const free = await t.signed('settings', ana, { retentionDays: 98 })
  p.service.instead = async (f) => { if (f.type === 'append') throw new ServiceError('log_conflict'); return null }
  await assert.rejects(p.team.again(free), { code: 'lost' })
  assert.equal(p.team.state()?.seq, 4)
  // An `ok` for what does not follow the log is not one
  const loose = await t.signed('settings', { ...ana, sign: P.toB64(P.randomBytes(32)) }, { retentionDays: 70 })
  p.service.instead = async (f) => (f.type === 'append' ? { type: 'ok', n: 1, seq: 5 } : null)
  await assert.rejects(p.team.again(loose), { code: 'lost' })
  p.service.instead = async () => null
  await p.team.catchUp()
  // Another record holds its place: these bytes are never accepted
  const late = await t.signed('settings', ana, { retentionDays: 50 })
  await t.add('settings', ana, { retentionDays: 60 })
  await assert.rejects(p.team.again(late), { code: 'log_conflict' })
  assert.equal(p.team.state()?.retentionDays, 60)
})

test('what the secret of an append cannot keep is not sent, and any other refusal is given as it is', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  const make = async () => ({ record: await t.signed('settings', ana, { retentionDays: 99 }), secret: async () => { throw new StoreFailed() } })
  await assert.rejects(p.team.append(make), StoreFailed)
  assert.ok(p.service.asked.every((f) => f.type === 'log'))
  p.service.instead = async (f) => { if (f.type === 'append') throw new ServiceError('clock'); return null }
  await assert.rejects(p.team.append(async () => ({ record: (await make()).record })), { code: 'clock' })
  assert.equal(p.service.asked.filter((f) => f.type === 'append').length, 1)
})

test('stopped between the key and the state that names it, or by a disk that refuses: the next start ends it', async () => {
  const { t, ana, ben } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  await t.remove(ana, { persons: [ben.person] })
  p.disk.instead = (m, key) => (m === 'set' && key.startsWith('log/') ? new HostSays('action_failed') : null)
  await assert.rejects(p.team.catchUp(), StoreFailed)
  assert.equal(p.team.state()?.seq, 3)
  assert.deepEqual(p.team.keys.all(), t.keys.map(P.toB64), 'the key is there first')
  const again = await p.again()
  await again.team.catchUp()
  assert.deepEqual([again.team.state()?.seq, again.team.key(2), kinds(again.team)], [4, t.keys[1], []])

  await t.rekey(ana)
  again.disk.instead = (m, k) => (m === 'set' && k.startsWith('keys/') ? new HostSays('action_failed') : null)
  await assert.rejects(again.team.catchUp(), StoreFailed)
  assert.equal(again.team.state()?.seq, 4, 'no state without its key')
})

test('a removal or a deletion counts only by its signed record, and says who and when', async () => {
  const { t, ana, ben } = await acme()
  const deleted = t.fork()
  const p = await plugin(t, ben)
  await p.team.catchUp()
  await t.remove(ana, { persons: [ben.person] })
  await p.team.refused('removed')
  assert.deepEqual(p.team.gone(), { how: 'removed', by: ana.person, at: AT })
  await assert.rejects(p.team.append(async () => assert.fail()), { code: 'removed' })
  assert.ok(p.data.size > 0)
  await t.add('team-deleted', ana)
  await p.team.catchUp()
  assert.equal(p.team.gone()?.how, 'deleted')

  const q = await plugin(deleted, ben)
  await q.team.catchUp()
  await deleted.add('team-deleted', ana)
  await q.team.refused('team_deleted')
  assert.deepEqual(q.team.gone(), { how: 'deleted', by: ana.person, at: AT })
  await assert.rejects(q.team.append(async () => assert.fail()), { code: 'team_deleted' })
})

test('a service that does not know the team is told apart, and it ends when the log is read again', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  await p.team.refused('not_found')
  assert.deepEqual(p.team.gone(), { how: 'unknown', by: null, at: null })
  await p.team.refused('internal')
  await p.team.catchUp()
  assert.equal(p.team.gone(), null)
})

test('a new incarnation: nothing read is kept and nothing is signed, whatever the service shows', async () => {
  const { t, ana, ben } = await acme()
  const p = await plugin(t, ben)
  await p.team.catchUp()
  const [state, disk, keys] = [p.team.state(), new Map(p.data), p.team.keys.all()]
  const r = await t.remove(ana, { persons: [ben.person] })
  const q = await p.again()
  q.team.hello(hello({ incarnation: P.toB64(P.randomBytes(16)) }))
  await q.team.catchUp()
  await q.team.record(r)
  await q.team.refused('removed')
  await assert.rejects(q.team.append(async () => assert.fail()), { code: 'restoring' })
  await assert.rejects(q.team.again(r), { code: 'restoring' })
  assert.deepEqual([q.team.state(), q.team.gone(), q.team.warnings()], [state, null, [{ kind: 'restoring', seq: 3, hash: state?.hash }]])
  disk.delete('clock/0'); q.data.delete('clock/0')
  const only = (m: Map<string, string>) => [...m].filter(([k]) => !k.startsWith('clock/'))
  assert.deepEqual([only(q.data), q.team.keys.all()], [only(disk), keys])
})

test('what a message proves of the log: another history, or a change not shown, until it is', async () => {
  const { t, ana, ben } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  await p.team.warn('two_logs', ben.id, 2, 'x')
  assert.deepEqual(p.team.warnings(), [{ kind: 'two_logs', person: ben.person, seq: 2, hash: 'x' }])
  await p.team.warn('two_logs', ben.id, 3, 'y')
  assert.deepEqual((await p.again()).team.warnings(), [{ kind: 'two_logs', person: ben.person, seq: 3, hash: 'y' }], 'one for each computer, and a restart keeps it')

  const next = await t.fork().add('settings', ana, { retentionDays: 30 })
  const { hash } = await P.readRecord(next)
  await p.team.warn('hidden_change', ben.id, 4, hash)
  assert.deepEqual(kinds(p.team), ['two_logs', 'hidden_change'])
  await p.team.record(await t.keep(next))
  assert.deepEqual(kinds(p.team), ['two_logs'], 'it came')
  await p.team.warn('hidden_change', ben.id, 5, 'z')
  await p.team.record(await t.add('settings', ana, { retentionDays: 31 }))
  assert.deepEqual(p.team.warnings().at(-1), { kind: 'two_logs', person: ben.person, seq: 5, hash: 'z' }, 'another one came')
  await p.team.record(await t.remove(ana, { persons: [ben.person] }))
  assert.deepEqual(p.team.warnings(), [], 'that computer is out')
})

test('records are kept for 30 days and while there is room, the last ones, with nothing missing between', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  p.time.ms = 20 * DAY
  await p.team.record(await t.add('settings', ana, { retentionDays: 30 }))
  p.time.ms = 31 * DAY
  await p.team.record(await t.add('settings', ana, { retentionDays: 31 }))
  assert.deepEqual(records(p), [4, 5])
  assert.equal(p.team.hashAt(1), t.state.team)

  // The disk refuses them once: the log goes on, and they are kept with the next
  p.disk.instead = (m, key) => (m === 'set' && key.startsWith('records/') ? new HostSays('action_failed') : null)
  await p.team.record(await t.add('settings', ana, { retentionDays: 32 }))
  assert.deepEqual([p.team.state()?.seq, records(p)], [6, [4, 5]])
  p.disk.instead = () => null
  await p.team.record(await t.add('settings', ana, { retentionDays: 33 }))
  assert.deepEqual(records(p), [4, 5, 6, 7])

  // Three large ones: the last records that fit
  const kept = p.store.blob<object[]>('records')
  await kept.put([5, 6, 7].map((seq) => ({ seq, record: { payload: 'x'.repeat(400_000), sig: '' }, at: p.clock.atLeast() })))
  await p.team.load()
  await p.team.record(await t.add('settings', ana, { retentionDays: 34 }))
  assert.deepEqual(records(p), [6, 7, 8])
})

test('with no team in this computer there is no log, and an answer before any hello keeps nothing', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  const none = new Team({ vault: p.vault, store: p.store, ask: p.service.ask, clock: p.clock, connected: () => true })
  await assert.rejects(none.catchUp(), { code: 'lost' })
  assert.deepEqual([none.state(), none.gone(), none.warnings(), none.changes(), none.key(1)], [null, null, [], [], null])
  await assert.rejects(p.team.append(async () => assert.fail()), { code: 'lost' })
  // Opened, or erased, after the team was made
  await p.team.catchUp()
  await none.load()
  assert.equal(none.state()?.seq, 3)
  await p.store.erase(async () => {})
  await none.load()
  assert.equal(none.state(), null)
})

const pause = () => new Promise((r) => setTimeout(r, 10))

test('a service that is restored while a record or a page is on its way is seen as restored', async () => {
  const { t, ana, ben } = await acme()
  const restored = () => hello({ incarnation: P.toB64(P.randomBytes(16)) })
  // The key of a removal is on its way to the disk when the next connection says hello
  const p = await plugin(t, ana)
  await p.team.catchUp()
  const { epoch, key } = await t.epoch([ben.person])
  t.keys.push(key)
  let go = () => {}
  const late = new Promise<void>((r) => (go = r))
  p.disk.late = (_, k) => (k.startsWith('keys/') ? late : null)
  const going = p.team.append(async () => ({ record: await t.signed('remove', ana, { persons: [ben.person], machines: [], epoch }) }))
  const ended = assert.rejects(going, { code: 'lost' })
  await until(() => p.service.appended === 1)
  await pause()
  p.team.hello(restored())
  go()
  await ended
  assert.deepEqual([p.team.state()?.seq, kinds(p.team)], [3, ['restoring']])
  assert.equal((await p.again()).team.state()?.seq, 3)

  // Between two pages, and before what was asked on the earlier connection begins
  const q = await plugin(t, ana, undefined, undefined, service(t, 1))
  q.service.instead = async (f) => { if (f.type === 'log' && f.after === 2) q.team.hello(restored()); return null }
  await assert.rejects(q.team.catchUp(), { code: 'lost' })
  assert.deepEqual([q.team.state()?.seq, kinds(q.team)], [2, ['restoring']])
  const u = await plugin(t, ana)
  await u.team.catchUp()
  const next = await t.add('settings', ana, { retentionDays: 30 })
  const queued = [u.team.catchUp(), u.team.record(next)]
  const all = Promise.allSettled(queued)
  u.team.hello(restored())
  assert.deepEqual((await all).map((x) => x.status), ['rejected', 'rejected'])
  // An event before any hello
  const none = new Team({ vault: u.vault, store: u.store, ask: u.service.ask, clock: u.clock, connected: () => true })
  await assert.rejects(none.record(t.records[3]), { code: 'lost' })
})
async function until(right: () => boolean) {
  for (let i = 0; i < 200 && !right(); i++) await pause()
  assert.ok(right())
}

test('keys that come while a record is taken are not lost', async () => {
  const { t, ana } = await acme()
  const cat = await t.join(ana, 'Cat', await newMachine())
  const p = await plugin(t, cat)
  await p.team.catchUp()
  const r = await t.rekey(ana)
  let go = () => {}
  const late = new Promise<void>((x) => (go = x))
  p.disk.late = (_, key) => (key.startsWith('keys/') ? late : null)
  const invited = p.team.keys.add([P.toB64(t.keys[0])])
  const taking = p.team.record(r)
  await pause()
  go()
  await Promise.all([invited, taking])
  assert.deepEqual([p.team.key(1), p.team.key(2)], t.keys)
  // One of an epoch that the log here does not have yet
  const q = await plugin(t, ana)
  await q.team.keys.add([null, P.toB64(t.keys[1])])
  q.service.instead = async (f) => (f.type === 'log' ? { type: 'records', n: 1, records: t.records.slice(0, 1), more: false } : null)
  await q.team.catchUp()
  assert.deepEqual([q.team.key(1), q.team.key(2)], [t.keys[0], null], 'it opens nothing before its epoch is there')
  assert.deepEqual(q.team.keys.all(), t.keys.map(P.toB64))
  // With no new key they are left alone
  const wrote = () => q.disk.writes.filter((k) => k.startsWith('keys/')).length
  const writes = wrote()
  q.service.instead = async () => null
  await q.team.catchUp()
  assert.deepEqual([q.team.state()?.seq, wrote()], [6, writes])
})

test('a proof stands when the one it speaks of removes who gave it, and ends when this person does', async () => {
  const { t, ana, ben } = await acme()
  const eve = await t.join(ana, 'Eve', await newMachine())
  await t.add('role', ana, { person: eve.person, role: 'owner' })
  const p = await plugin(t, ana)
  await p.team.catchUp()
  await p.team.warn('hidden_change', ben.id, 99, 'x')
  await p.team.record(await t.remove(eve, { persons: [ben.person] }))
  assert.deepEqual(p.team.warnings(), [{ kind: 'hidden_change', person: ben.person, seq: 99, hash: 'x' }])
  await p.team.warn('two_logs', eve.id, 2, 'y')
  await p.team.record(await t.remove(ana, { persons: [eve.person] }))
  assert.deepEqual(kinds(p.team), ['hidden_change'])
})

test('of the changes that one computer proves, the last stands for all', async () => {
  const { t, ana, ben } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  const ahead = t.fork()
  const two = [await ahead.add('settings', ana, { retentionDays: 30 }), await ahead.add('settings', ana, { retentionDays: 31 })]
  const [a, b] = [(await P.readRecord(two[0])).hash, (await P.readRecord(two[1])).hash]
  await p.team.warn('hidden_change', ben.id, 5, b)
  await p.team.warn('hidden_change', ben.id, 4, a)
  await p.team.record(await t.keep(two[0]))
  assert.deepEqual(p.team.warnings(), [{ kind: 'hidden_change', person: ben.person, seq: 5, hash: b }])
  await p.team.record(await t.keep(two[1]))
  assert.deepEqual(p.team.warnings(), [])
})

test('whether the log is whole: read to the head on this connection, and to the head that ready says', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  assert.equal(p.team.following(), false)
  await p.team.catchUp(3)
  assert.equal(p.team.following(), true)
  p.team.hello(hello())
  assert.equal(p.team.following(), false, 'a removal may have come meanwhile')
  await assert.rejects(p.team.append(async () => assert.fail()), NotSent)
  await p.team.catchUp(4)
  assert.deepEqual([p.team.following(), kinds(p.team)], [false, ['bad_log']])
  await p.team.catchUp(3)
  assert.deepEqual([p.team.following(), kinds(p.team)], [true, []])
  // An event whose record the log does not give
  const ahead = t.fork()
  await ahead.add('settings', ana, { retentionDays: 30 })
  await p.team.record(await ahead.add('settings', ana, { retentionDays: 31 }))
  assert.deepEqual([p.team.following(), kinds(p.team)], [false, ['bad_log']])
  p.service.instead = async () => { throw new ServiceError('lost') }
  await assert.rejects(p.team.catchUp())
  assert.equal(p.team.following(), false)
})

test('what did not leave is told apart from what may have been stored', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  const make = async (s: P.LogState) => ({ record: await Object.assign(t.fork(), { state: s }).signed('settings', ana, { retentionDays: 99 }) })
  const record = (await make(t.state)).record
  p.time.connected = false
  await assert.rejects(p.team.append(async () => assert.fail()), NotSent)
  await assert.rejects(p.team.again(record), NotSent)
  p.time.connected = true
  // One bad event: those bytes can still be accepted
  await p.team.record({ ...record, sig: t.records[0].sig })
  await assert.rejects(p.team.again(record), (e) => e instanceof NotSent && e.code === 'lost')
  await p.team.catchUp()
  // The service has it and the disk does not: it is asked for again
  p.disk.instead = (m, key) => (m === 'set' && key.startsWith('log/') ? new HostSays('action_failed') : null)
  await assert.rejects(p.team.append(make), (e) => e instanceof ServiceError && !(e instanceof NotSent) && e.code === 'lost')
  p.disk.instead = () => null
  assert.equal((await p.team.again(t.records[3])).retentionDays, 99)
})

test('a stop between the log and its records: the next reading fills them in', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  await t.add('settings', ana, { retentionDays: 30 })
  p.disk.instead = (m, key) => (m === 'set' && key.startsWith('records/') ? new HostSays('action_failed') : null)
  await p.team.catchUp()
  const q = await p.again()
  assert.deepEqual([q.team.state()?.seq, records(q)], [4, [1, 2, 3]])
  await t.add('settings', ana, { retentionDays: 31 })
  await q.team.catchUp()
  assert.deepEqual(records(q), [1, 2, 3, 4, 5])
  // The first ones never reached the disk
  await q.store.blob('records').put(null)
  const u = await p.again()
  u.service.asked.length = 0
  await u.team.catchUp()
  assert.deepEqual([records(u), u.service.asked], [[1, 2, 3, 4, 5], [{ type: 'log', after: 0 }]])
})

test('a key store that stops answering hides no warning, and is no fault of anybody', async () => {
  const { t, ana, ben } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  await p.team.warn('two_logs', ben.id, 2, 'x')
  const before = [p.team.warnings(), p.team.me(), p.team.gone()]
  p.secrets.w.fails = true
  await assert.rejects(p.vault.keep((s) => s), StoreFailed)
  assert.throws(() => p.team.key(1), StoreFailed)
  assert.deepEqual([p.team.warnings(), p.team.me(), p.team.gone()], before)
})

test('told that it is out with no record that says so: a warning, until the log is read on a connection that is served', async () => {
  const { t, ana, ben } = await acme()
  const p = await plugin(t, ben)
  await p.team.catchUp()
  await p.team.refused('removed')
  await p.team.catchUp()
  assert.deepEqual([p.team.gone(), kinds(p.team)], [null, ['unproved']])
  await p.team.catchUp(3)
  assert.deepEqual(kinds(p.team), [])
  await t.remove(ana, { persons: [ben.person] })
  await p.team.refused('removed')
  assert.deepEqual([p.team.gone()?.how, kinds(p.team)], ['removed', []])
})

test('the wrap of an invitation goes with it, also the second time, and the changes say whom it is for', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  const wrap = { nonce: 'n', ct: 'c' }
  const invite = newMachine()
  const key = (await invite).pub.sign
  const made = await t.signed('invite', ana, { invite: P.toB64(P.randomBytes(16)), key, kind: 'machine', person: ana.person, expiresAt: '2026-01-02T00:00:00.000Z' })
  await p.team.append(async () => ({ record: made, wrap }))
  await p.team.again(made, wrap)
  assert.deepEqual(p.service.asked.slice(-2), [1, 2].map(() => ({ type: 'append', record: made, wrap })))
  await p.team.append(async (s) => ({ record: await Object.assign(t.fork(), { state: s }).signed('invite-revoked', ana, { invite: s.invites.at(-1)!.id }) }))
  assert.deepEqual(p.team.changes().slice(-2).map((c) => [c.type, c.person]), [['invite', ana.person], ['invite-revoked', ana.person]])
})

test('after a record that nobody here can read, the next ones are not taken', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  const strange = await P.signPayload('log', await P.signKey(P.fromB64(ana.sign)), t.payload('acme', ana.id, {}))
  t.records = [...t.records, strange, { ...strange, sig: 'x' }]
  await p.team.catchUp()
  assert.deepEqual(kinds(p.team), ['update'])
  const q = await plugin(t, ana, undefined, undefined, service(t, 1))
  await q.team.catchUp()
  assert.deepEqual(kinds(q.team), ['update'])
  t.records = t.records.slice(0, 3)
  await p.team.catchUp()
  await p.team.load()
  assert.deepEqual([kinds(p.team), p.team.state()?.seq, p.team.following()], [[], 3, false])
})

test('a service replaced while a record is made: nothing is signed for it, and the restore is seen', async () => {
  for (const at of ['make', 'secret'] as const) {
    const { t, ana } = await acme()
    const p = await plugin(t, ana)
    await p.team.catchUp()
    const replaced = () => p.team.hello(hello({ incarnation: P.toB64(P.randomBytes(16)) }))
    const making = p.team.append(async (state) => {
      if (at === 'make') replaced()
      return { record: await Object.assign(t.fork(), { state }).signed('settings', ana, { retentionDays: 99 }), secret: async () => { if (at === 'secret') replaced() } }
    })
    await assert.rejects(making, NotSent)
    assert.deepEqual([t.records.length, kinds(p.team), p.team.following()], [3, ['restoring'], false], at)
    assert.deepEqual(kinds((await p.again()).team).length, 0)
  }
})

test('a shorter log is not whole, also while the records kept here lag behind', async () => {
  for (const shown of [1, 2, 3, 4]) {
    const { t, ana } = await acme()
    const p = await plugin(t, ana)
    await p.team.catchUp()
    p.disk.instead = (m, key) => (m === 'set' && key.startsWith('records/') ? new HostSays('action_failed') : null)
    for (const retentionDays of [30, 31]) await p.team.record(await t.add('settings', ana, { retentionDays }))
    p.disk.instead = () => null
    const q = await p.again()
    assert.equal(records(q).at(-1), 3)
    q.service.instead = async (f) => (f.type === 'log' ? { type: 'records', n: 1, records: t.records.slice(f.after, Math.max(shown, f.after)), more: false } : null)
    await q.team.catchUp(shown)
    assert.deepEqual([q.team.following(), kinds(q.team)], [false, ['bad_log']], String(shown))
    q.service.instead = async () => null
    await q.team.catchUp(5)
    assert.deepEqual([q.team.following(), kinds(q.team)], [true, []])
  }
})

test('the warnings are there when the key store fails, whoever asked before', async () => {
  const { t, ana, ben } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  await p.team.warn('hidden_change', ben.id, 9, 'x')
  p.secrets.w.fails = true
  await assert.rejects(p.vault.keep((s) => s), StoreFailed)
  assert.notEqual(p.vault.state(), 'ready')
  assert.deepEqual([kinds(p.team), p.team.gone(), p.team.me().person], [['hidden_change'], null, ana.person])
})

test('told that it is out and cut at once: the warning is there, and goes when the signed record comes', async () => {
  const { t, ana, ben } = await acme()
  const p = await plugin(t, ben)
  await p.team.catchUp()
  p.service.instead = async () => { throw new ServiceError('lost') }
  await assert.rejects(p.team.refused('removed'), { code: 'lost' })
  assert.deepEqual(kinds(p.team), ['unproved'])
  p.service.instead = async () => null
  await t.remove(ana, { persons: [ben.person] })
  await p.team.catchUp()
  assert.deepEqual([p.team.gone()?.how, kinds(p.team)], ['removed', []])
  // Another start knows nothing of it
  const q = await plugin(t.fork(), ana)
  await q.team.catchUp()
  await q.team.refused('team_deleted')
  assert.deepEqual(kinds(q.team), ['unproved'])
  await q.team.load()
  assert.deepEqual(kinds(q.team), [])
})

test('a record that the service holds and this disk does not is lost, never not sent, also asked for again', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  const record = await t.signed('settings', ana, { retentionDays: 99 })
  await t.keep(record)
  p.service.instead = async (f) => { if (f.type === 'append') throw new ServiceError('log_conflict'); return null }
  p.disk.instead = (m, key) => (m === 'set' && key.startsWith('log/') ? new HostSays('action_failed') : null)
  await assert.rejects(p.team.again(record), (e) => e instanceof ServiceError && !(e instanceof NotSent) && e.code === 'lost')
  p.disk.instead = () => null
  assert.equal((await p.team.again(record)).seq, 4)
})

test('a reading that failed is made again by the next press, and one of an earlier connection proves nothing', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp(3)
  p.service.instead = async () => { throw new ServiceError('internal') }
  await assert.rejects(p.team.catchUp())
  assert.equal(p.team.following(), false)
  await assert.rejects(p.team.append(async () => assert.fail()), NotSent)
  p.service.instead = async () => null
  const make = async (state: P.LogState) => ({ record: await Object.assign(t.fork(), { state }).signed('settings', ana, { retentionDays: 99 }) })
  assert.equal((await p.team.append(make)).seq, 4)
  // Up to what `ready` said, still
  const q = await plugin(t.fork(), ana)
  await q.team.catchUp(4)
  q.service.instead = async () => { throw new ServiceError('lost') }
  await assert.rejects(q.team.catchUp(5))
  q.service.instead = async () => null
  await assert.rejects(q.team.append(async () => assert.fail()), NotSent)
  assert.deepEqual(kinds(q.team), ['bad_log'])
  // The same incarnation, on a new connection, while a page is on its way
  let once = true
  p.service.instead = async (f) => { if (f.type === 'log' && once) { once = false; p.team.hello(hello()) } return null }
  await p.team.catchUp(4)
  assert.equal(p.team.following(), false)
})

test('the records kept have no gap, whatever comes after a stop between the log and them', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  p.disk.instead = (m, key) => (m === 'set' && key.startsWith('records/') ? new HostSays('action_failed') : null)
  await p.team.record(await t.add('settings', ana, { retentionDays: 30 }))
  p.disk.instead = () => null
  const q = await p.again()
  await q.team.record(await t.add('settings', ana, { retentionDays: 31 }))
  assert.deepEqual([q.team.state()?.seq, records(q)], [5, [1, 2, 3]])
  await q.team.catchUp(5)
  assert.deepEqual(records(q), [1, 2, 3, 4, 5])
})

test('the records are filled again in pages, each asked for from the end of the last', async () => {
  const { t, ana } = await acme()
  for (const retentionDays of [30, 31, 32]) await t.add('settings', ana, { retentionDays })
  const p = await plugin(t, ana, undefined, undefined, service(t, 2))
  await p.team.catchUp()
  await p.store.blob('records').put(null)
  const q = await p.again()
  q.service.asked.length = 0
  await q.team.catchUp(6)
  assert.deepEqual([records(q), q.service.asked.map((f) => f.type === 'log' && f.after)], [[1, 2, 3, 4, 5, 6], [0, 2, 4]])
})

test('a right key that comes where a wrong one was, while a record is taken, is kept', async () => {
  const { t, ana, ben } = await acme()
  const cat = await t.join(ana, 'Cat', await newMachine())
  await t.remove(ana, { persons: [cat.person] }, ben.id)
  const p = await plugin(t, ben)
  await p.team.keys.add([null, P.toB64(P.randomBytes(32))])
  const add = p.team.keys.add.bind(p.team.keys)
  let once = true
  p.team.keys.add = async (...a) => {
    if (once) { once = false; await add([null, P.toB64(t.keys[1])]) }
    return add(...a)
  }
  await p.team.catchUp()
  assert.deepEqual([p.team.key(2), p.team.warnings()], [t.keys[1], []])
})

test('a period that a record says ended in the far future ended when it came', async () => {
  const { t, ana } = await acme()
  await t.add('settings', ana, { retentionDays: 30 })
  await t.add('settings', ana, { retentionDays: 300, at: '9999-01-01T00:00:00.000Z' })
  const p = await plugin(t, ana)
  await p.team.catchUp()
  assert.deepEqual(p.team.periods(), [{ days: 30, to: AT }])
})

test('a later reading with no head of its own does not forget the one that ready gave', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp(t.state.seq)
  await p.team.catchUp(t.state.seq + 1).catch(() => {})
  assert.equal(p.team.following(), false)
  await p.team.load()
  await p.team.catchUp().catch(() => {})
  assert.equal((p.team as any).head, t.state.seq + 1)
})

test('a key that did not open is told until dismissed, also once an owner repaired it and after a restart', async () => {
  const { t, ana, ben } = await acme()
  await t.add('role', ana, { person: ben.person, role: 'owner' })
  const p = await plugin(t, ana)
  await p.team.catchUp()
  await t.rekey(ben, ana.id)
  const seq = t.state.seq
  await p.team.catchUp()
  assert.deepEqual(p.team.warnings(), [{ kind: 'bad_key', person: ben.person, seq }])
  await p.team.dismiss(p.team.warnings()[0])
  assert.equal(p.team.warnings().length, 1, 'not while it is so')
  await t.rekey(ben)
  await p.team.catchUp()
  const told = [{ kind: 'bad_key', person: ben.person, seq, repaired: true }]
  assert.deepEqual(p.team.warnings(), told)
  await p.team.load()
  assert.deepEqual(p.team.warnings(), told)
  await p.team.dismiss(told[0] as any)
  assert.deepEqual(p.team.warnings(), [])
  await p.team.load()
  assert.deepEqual(p.team.warnings(), [])
  // One made before this computer came, or that leaves it out, is nobody's fault
  const cat = await t.join(ana, 'Cat', await newMachine())
  const q = await plugin(t, cat)
  await q.team.catchUp()
  assert.deepEqual(q.team.warnings(), [])
})

test('a proof of another history is told until dismissed, and a new one tells it again', async () => {
  const { t, ana, ben } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  const other = P.toB64(P.randomBytes(32))
  await p.team.warn('two_logs', ben.id, 2, other)
  const [w] = p.team.warnings()
  assert.equal(w.kind, 'two_logs')
  await p.team.dismiss(w)
  assert.deepEqual(p.team.warnings(), [])
  await p.team.warn('two_logs', ben.id, 3, other)
  assert.equal(p.team.warnings().length, 1)
})

test('keys that the disk lost, or has as they were before: they come back from the log, and nobody is blamed', async () => {
  for (const how of ['gone', 'does not open', 'older'] as const) {
    const { t, ana, ben } = await acme()
    const cat = await t.join(ana, 'Cat', await newMachine())
    const p = await plugin(t, cat)
    await p.team.catchUp()
    await p.team.keys.add([P.toB64(t.keys[0])])
    const is = (k: string) => k.startsWith('keys/')
    const older = [...p.data].filter(([k]) => is(k))
    await t.rekey(ana)
    await t.rekey(ben).catch(() => {})
    await p.team.catchUp()
    for (const k of [...p.data.keys()].filter(is)) {
      if (how === 'does not open') p.data.set(k, '"v1.AAAA"')
      else p.data.delete(k)
    }
    if (how === 'older') for (const [k, v] of older) p.data.set(k, v)
    const q = await p.again()
    assert.deepEqual([q.team.key(2), q.team.warnings(), q.team.state()?.seq], [null, [], t.state.seq], how)
    await q.team.catchUp()
    // The one from before this computer came was only in its invitation
    assert.deepEqual([q.team.key(1), q.team.key(2)], [how === 'older' ? t.keys[0] : null, t.keys[1]], how)
    assert.deepEqual(q.team.warnings(), [], how)
    const { asked } = q.service
    asked.length = 0
    await q.team.catchUp()
    assert.equal(asked.length, 1, 'once')
  }
})

test('a service that shows another past gives no key back, and one that did not open stays the fault of its maker', async () => {
  const { t, ana, ben } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  await t.rekey(ben, ana.id).catch(async () => { await t.add('role', ana, { person: ben.person, role: 'owner' }); await t.rekey(ben, ana.id) })
  const seq = t.state.seq
  await p.team.catchUp()
  for (const k of [...p.data.keys()]) if (k.startsWith('keys/')) p.data.delete(k)
  const q = await p.again()
  const other = await acme()
  q.service.instead = async (f) => (f.type === 'log' && f.after === 0 ? { type: 'records', n: 1, records: other.t.records.slice(0, 1), more: false } : null)
  await q.team.catchUp().catch(() => {})
  assert.equal(q.team.key(1), null)
  q.service.instead = async () => null
  await q.team.catchUp()
  assert.deepEqual([q.team.key(1), q.team.key(2)], [t.keys[0], null])
  assert.deepEqual(q.team.warnings(), [{ kind: 'bad_key', person: ben.person, seq }])
})

const isKey = (k: string) => k.startsWith('keys/')

test('an old disk and a service that hides a removal: the log is behind what this computer had, and nothing leaves', async () => {
  for (const names of [/^(log|records|keys)\//, /^(log|records)\//]) {
    const { t, ana, ben } = await acme()
    const p = await plugin(t, ana)
    await p.team.catchUp()
    const old = [...p.data].filter(([k]) => names.test(k))
    const before = t.records.slice()
    const r = await t.remove(ana, { persons: [ben.person] })
    await p.team.record(r)
    assert.equal(p.team.state()?.epochs.length, 2)
    for (const k of [...p.data.keys()]) if (names.test(k)) p.data.delete(k)
    for (const [k, v] of old) p.data.set(k, v)
    const q = await p.again()
    q.service.instead = async (f) => (f.type === 'log' ? { type: 'records', n: 1, records: before.slice(f.after), more: false } : null)
    await q.team.catchUp()
    assert.deepEqual([q.team.following(), kinds(q.team)], [false, ['bad_log']])
    await assert.rejects(q.team.append(async () => assert.fail()), { code: 'lost' })
    // The whole log ends it
    q.service.instead = async () => null
    await q.team.catchUp()
    assert.deepEqual([q.team.following(), q.team.warnings(), q.team.key(2)], [true, [], t.keys[1]])
  }
})

test('a key asked for again is taken from the very record that was verified, and nothing leaves until it is here', async () => {
  const { t, ana, ben } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  await p.team.record(await t.remove(ana, { persons: [ben.person] }))
  for (const k of [...p.data.keys()].filter(isKey)) p.data.delete(k)
  const q = await p.again()
  // Same place, another epoch: its key is one that the service knows
  const planted = P.randomBytes(32)
  const own = t.state.machines.find((m) => m.id === ana.id)!
  let times = 0
  q.service.instead = async (f) => {
    if (f.type !== 'log' || f.after !== 0) return null
    times++
    const records = await Promise.all(t.records.map(async (r) => {
      const { record } = await P.readRecord(r)
      if (!('epoch' in record) || record.type === 'genesis') return r
      const epoch = await P.makeEpoch({ team: t.state.team, number: 2, key: planted, keys: [t.keys[0]], recoveryBox: t.state.recoveryKeys.box, random: P.randomBytes, machines: [{ id: own.id, box: own.box }] })
      return { ...r, payload: P.toB64(P.utf8(JSON.stringify({ ...record, epoch }))) }
    }))
    return { type: 'records', n: 1, records, more: false }
  }
  await q.team.catchUp().catch(() => {})
  assert.ok(times > 0)
  // The record before it was the verified one
  assert.deepEqual([q.team.key(1), q.team.key(2), q.team.following()], [t.keys[0], null, false])
  await assert.rejects(q.team.append(async () => assert.fail()))
  // The next thing that needs it asks again
  q.service.instead = async () => null
  await q.team.append(async () => { throw new P.Refused('invalid', 'enough') }).catch(() => {})
  assert.deepEqual([q.team.key(1), q.team.key(2), q.team.following()], [t.keys[0], t.keys[1], true])
})

test('a key that is not of its epoch opens nothing: it is as one that is missing, and the right one comes back', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  // Left by an entry that was given up, on the same computer
  await p.team.keys.add([P.toB64(P.randomBytes(32))])
  const old = [...p.data].filter(([k]) => isKey(k))
  await p.team.catchUp()
  assert.deepEqual(p.team.key(1), t.keys[0])
  for (const k of [...p.data.keys()].filter(isKey)) p.data.delete(k)
  for (const [k, v] of old) p.data.set(k, v)
  const q = await p.again()
  assert.deepEqual([q.team.key(1), q.team.warnings()], [null, []])
  await q.team.catchUp()
  assert.deepEqual([q.team.key(1), q.team.warnings(), q.team.following()], [t.keys[0], [], true])
  assert.deepEqual((await p.again()).team.key(1), t.keys[0])
})

test('the head of the keys lost, older, broken or late: every key that a whole part has is still there', async () => {
  for (const how of ['lost', 'older', 'broken', 'late'] as const) {
    const { t, ana } = await acme()
    await t.rekey(ana)
    const cat = await t.join(ana, 'Cat', await newMachine())
    const p = await plugin(t, cat)
    // The first two came with its invitation, and are nowhere else
    await p.team.keys.add(t.keys.map(P.toB64))
    await p.team.catchUp()
    const head = p.data.get('keys/0')!
    const r = await t.rekey(ana)
    let land = () => {}
    if (how === 'late') {
      p.disk.late = (m, k) => (m === 'set' && k === 'keys/0' ? new Promise<void>((x) => { land = x }) : null)
      void p.team.record(r).catch(() => {})
      for (let i = 0; i < 30; i++) await pause()
    } else await p.team.record(r)
    if (how === 'lost') p.data.delete('keys/0')
    if (how === 'older') p.data.set('keys/0', head)
    if (how === 'broken') p.data.set('keys/0', '"v1.AAAA"')
    let q = await p.again()
    if (how === 'late') {
      land()
      for (let i = 0; i < 20; i++) await pause()
      q = await p.again()
    }
    await q.team.catchUp()
    assert.deepEqual([1, 2, 3].map((n) => q.team.key(n)), t.keys, how)
    const x = await q.again()
    assert.deepEqual([1, 2, 3].map((n) => x.team.key(n)), t.keys, how + ', at the next start')
    assert.deepEqual(q.team.warnings(), [], how)
  }
})

test('a key from before this computer came, closed because the disk refused it at the start, opens with the next reading', async () => {
  const { t, ana } = await acme()
  await t.rekey(ana)
  const cat = await t.join(ana, 'Cat', await newMachine())
  const p = await plugin(t, cat)
  await p.team.keys.add(t.keys.map(P.toB64))
  await p.team.catchUp()
  p.data.delete('keys/0')
  p.disk.instead = (m) => (m === 'set' ? new HostSays('action_failed') : null)
  await p.store.open()
  await p.team.load()
  assert.equal(p.team.key(1), null)
  p.disk.instead = () => null
  await p.team.catchUp()
  assert.deepEqual([p.team.key(1), p.team.key(2), p.team.following()], [...t.keys, true])
})

test('a key added before the log that names its epoch is kept still opens once it is', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  await p.team.catchUp()
  const r = await t.rekey(ana)
  p.disk.late = (m, k) => (m === 'set' && k.startsWith('log/') ? p.team.keys.add([]) : null)
  await p.team.record(r)
  assert.deepEqual([p.team.key(1), p.team.key(2), p.team.following()], [...t.keys, true])
})

test('the count of epochs never goes down while a lost log is read again', async () => {
  const { t, ana } = await acme()
  await t.rekey(ana)
  const p = await plugin(t, ana)
  await p.team.catchUp()
  assert.equal(p.vault.secret().epochs, 2)
  for (const k of [...p.data.keys()]) if (/^(log|records)\//.test(k)) p.data.delete(k)
  const q = await p.again()
  q.service.instead = async (f) => (f.type === 'log' ? { type: 'records', n: 1, records: t.records.slice(f.after, 1), more: false } : null)
  await q.team.catchUp()
  assert.deepEqual([q.vault.secret().epochs, q.team.following(), kinds(q.team)], [2, false, ['bad_log']])
})

test('keys read from the log again by a service that cuts after so much: each connection goes on where the last one stopped', async () => {
  const { t, ana } = await acme()
  for (let i = 0; i < 7; i++) await t.rekey(ana)
  const p = await plugin(t, ana)
  await p.team.catchUp()
  for (const k of [...p.data.keys()]) if (k.startsWith('keys/')) p.data.delete(k)
  const q = await p.again()
  let left = 0
  q.service.instead = async (f) => {
    if (f.type !== 'log') return null
    if (left-- <= 0) throw new ServiceError('lost')
    return { type: 'records', n: 1, records: t.records.slice(f.after, f.after + 2), more: t.records.length > f.after + 2 }
  }
  let n = 0
  for (; n < 12 && !q.team.following(); n++) {
    left = 3
    await q.team.catchUp().catch(() => {})
  }
  assert.deepEqual([t.keys.map((_, i) => q.team.key(i + 1)), q.team.following(), n < 8], [t.keys, true, true])
})

test('a proof that was ahead of the log and then differed is dismissed as what it is now, and of that person only', async () => {
  const { t, ana, ben } = await acme()
  const cat = await t.join(ana, 'Cat', await newMachine())
  const p = await plugin(t, ana)
  await p.team.catchUp()
  const [other, seq] = [P.toB64(P.randomBytes(32)), t.state.seq + 1]
  await p.team.warn('hidden_change', ben.id, seq, other)
  await p.team.warn('hidden_change', cat.id, seq, other)
  await t.add('settings', ana, { retentionDays: 40 })
  await p.team.catchUp()
  assert.deepEqual(p.team.warnings().map((w) => [w.kind, w.person]), [['two_logs', ben.person], ['two_logs', cat.person]])
  await p.team.dismiss(p.team.warnings()[0])
  assert.deepEqual(p.team.warnings().map((w) => w.person), [cat.person])
})

test('nobody repaired a key while the current one does not open here', async () => {
  const { t, ana, ben } = await acme()
  await t.add('role', ana, { person: ben.person, role: 'owner' })
  const p = await plugin(t, ana)
  await p.team.catchUp()
  await t.rekey(ben, ana.id)
  await t.rekey(ben, ana.id)
  await p.team.catchUp()
  assert.deepEqual(p.team.warnings(), [{ kind: 'bad_key', person: ben.person, seq: t.state.seq }])
})
