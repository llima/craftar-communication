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
import { Team } from './team'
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
    await vault.create({ v: 1, team: acme.state.team, machine: { id: m.id, sign: m.sign, box: m.box }, keys: [], storage: P.toB64(P.randomBytes(32)) })
  await store.open()
  const time = { ms: 0 }
  const clock = new TeamClock(store.blob<string>('clock'), () => time.ms)
  const team = new Team({ vault, store, ask: s.ask, clock })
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
  assert.deepEqual(of('join'), [[ben.person, ben.person, ben.id], [ben.person, ben.person, ben2.id], [cat.person, cat.person, cat.id]])
  assert.deepEqual(of('role'), [[ana.person, cat.person, null]])
  assert.deepEqual(of('remove'), [[cat.person, ben.person, null]])
  assert.deepEqual(of('rekey'), [[ana.person, null, null]])
  assert.deepEqual(of('team-deleted'), [[ana.person, null, null]])
  assert.deepEqual(p.team.changes().map((c) => c.seq), p.team.changes().map((_, i) => i + 1))
  assert.equal(p.team.changes()[0].at, AT)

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
  assert.deepEqual(kinds(p.team), [], 'the log itself was right')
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
  await assert.rejects(p.team.append(async () => assert.fail('nothing is signed on a log that is not whole')), { code: 'log_conflict' })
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
  await p.vault.keep((s) => ({ ...s, keys: [null, P.toB64(P.randomBytes(32))] }))
  for (const x of [p, other]) await x.team.catchUp()
  assert.deepEqual(p.team.warnings(), [{ kind: 'bad_key', person: ana.person, seq: 6 }])
  assert.deepEqual([p.team.key(2), other.team.key(2), other.team.warnings()], [null, t.keys[1], []])
  assert.deepEqual((await p.again()).team.warnings(), p.team.warnings())
  await p.team.record(await t.rekey(ana))
  assert.deepEqual([p.team.warnings(), p.team.key(3)], [[], t.keys[2]])
})

test('a machine that joined has no wrap of the epochs before it, and that is no fault of anybody', async () => {
  const { t, ana, ben } = await acme()
  await t.rekey(ana)
  const cat = await t.join(ana, 'Cat', await newMachine())
  const p = await plugin(t, cat)
  await p.team.catchUp()
  assert.deepEqual([p.team.warnings(), p.team.key(1), p.team.key(2)], [[], null, null])
  // Its keys come by the invitation, and a log read again whole does not lose them
  await p.vault.keep((s) => ({ ...s, keys: t.keys.map(P.toB64) }))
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
  // An `ok` for what does not follow the log is not one
  const loose = await t.signed('settings', { ...ana, sign: P.toB64(P.randomBytes(32)) }, { retentionDays: 70 })
  p.service.instead = async (f) => (f.type === 'append' ? { type: 'ok', n: 1, seq: 5 } : null)
  await assert.rejects(p.team.again(loose), { code: 'log_conflict' })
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
  p.disk.instead = (m) => (m === 'set' ? new HostSays('action_failed') : null)
  await assert.rejects(p.team.catchUp(), StoreFailed)
  assert.equal(p.team.state()?.seq, 3)
  assert.deepEqual(p.vault.secret().keys, t.keys.map(P.toB64), 'the key is there first')
  const again = await p.again()
  await again.team.catchUp()
  assert.deepEqual([again.team.state()?.seq, again.team.key(2), kinds(again.team)], [4, t.keys[1], []])

  await t.rekey(ana)
  again.secrets.w.fails = true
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
  const [state, disk, keys] = [p.team.state(), new Map(p.data), p.vault.secret()]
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
  assert.deepEqual([only(q.data), q.vault.secret()], [only(disk), keys])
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
  p.team.load()
  await p.team.record(await t.add('settings', ana, { retentionDays: 34 }))
  assert.deepEqual(records(p), [6, 7, 8])
})

test('with no team in this computer there is no log, and an answer before any hello keeps nothing', async () => {
  const { t, ana } = await acme()
  const p = await plugin(t, ana)
  const none = new Team({ vault: p.vault, store: p.store, ask: p.service.ask, clock: p.clock })
  await assert.rejects(none.catchUp(), { code: 'lost' })
  assert.deepEqual([none.state(), none.gone(), none.warnings(), none.changes(), none.key(1)], [null, null, [], [], null])
  await assert.rejects(p.team.append(async () => assert.fail()), { code: 'log_conflict' })
  // Opened, or erased, after the team was made
  await p.team.catchUp()
  none.load()
  assert.equal(none.state()?.seq, 3)
  await p.store.erase(async () => {})
  none.load()
  assert.equal(none.state(), null)
})
