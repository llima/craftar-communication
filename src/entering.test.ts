import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computer, invitation, service, type Computer } from '../test-support/acme-computer'
import { gate } from '../test-support/acme-gate'
import { AcmeTeam, newMachine } from '../test-support/acme-team'
import { HostSays } from '../test-support/fake-host'
import * as P from '../protocol/index'
import { ServiceError } from './connection'
import { WhichOwner } from './entering'
import { newRecovery } from './recovery'

const operator = (kind: 'team' | 'owner') => P.writeCode({ kind, secret: P.randomBytes(32) })
const NEW = { teamName: 'acme', name: 'Ana', label: 'Computer 1' }

/** A service with no team, and an operator's code */
async function empty() {
  const g = gate({ service: null, make: service })
  const code = await operator('team')
  g.codes.set(code, null)
  return { g, code, c: await computer(g) }
}
/** Ana owns the team; Ben is in it */
async function acme() {
  const ana = await newMachine()
  const t = await AcmeTeam.create(ana)
  const ben = await t.join(ana, 'Ben', await newMachine())
  const g = gate({ service: service(t), make: service })
  return { t, ana, ben, g, c: await computer(g) }
}
const fails = (g: { before: unknown; after: unknown }, when: 'before' | 'after', type: string, code: ServiceError['code'], times = 1) => {
  g[when] = async (f: { type: string }) => { if (f.type === type && times-- > 0) throw new ServiceError(code) }
}
/** In the team, with its keys, and nothing waiting */
function isIn(c: Computer, t: AcmeTeam | null, keys = t?.keys) {
  assert.ok(t)
  assert.deepEqual([c.entering.waiting(), c.entering.noKeys(), c.team.following()], [null, false, true])
  assert.equal(c.team.state()?.hash, t.state.hash)
  assert.ok(c.team.me().person)
  if (keys) keys.forEach((k, i) => assert.deepEqual(c.team.key(i + 1), k, 'epoch ' + (i + 1)))
}
/** In no team, with nothing left of it */
function isOut(c: Computer) {
  assert.deepEqual([c.entering.waiting(), c.entering.inTeam(), c.team.state(), c.recovery.pending(), c.door.who], [null, false, null, null, null])
  for (const name of ['log', 'records', 'recovery', 'pending'] as const) assert.equal(c.store.blob(name).get(), null, name)
}

test('a team is made with one code, and its recovery code is shown until it was saved', async () => {
  const { g, code, c } = await empty()
  assert.equal(await c.entering.whatIs(code), 'team')
  const made = c.entering.create({ code: ' ' + code + '\n', ...NEW })
  await c.run()
  assert.equal(await made, 'in')
  const t = g.team()
  isIn(c, t)
  assert.deepEqual([t!.state.teamName, t!.state.persons[0].name, t!.state.machines[0].label, t!.state.retentionDays], ['acme', 'Ana', 'Computer 1', 365])
  assert.deepEqual([g.posts.length, g.logins], [1, ['machine']])
  const shown = c.recovery.pending() as string
  assert.ok(P.matchesTeam(P.readRecovery(shown).teamStart, t!.state.team))
  assert.equal((await P.recoveryKeys(P.readRecovery(shown).first20)).sign.pub, t!.state.recoveryKeys.sign)
  // A crash before it was saved shows it again
  const d = await c.again()
  assert.equal(d.recovery.pending(), shown)
  await d.recovery.saved(shown)
  assert.deepEqual([d.recovery.pending(), (await c.again()).recovery.pending()], [null, null])
  assert.ok(![...c.data.values()].join().includes(shown.slice(0, 14)))
})

test('a code with a changed character, or of another kind, asks nobody', async () => {
  const { g, code, c } = await empty()
  const bad = code.slice(0, -1) + (code.endsWith('A') ? 'B' : 'A')
  const owner = await operator('owner')
  assert.equal(await c.entering.whatIs(bad), null)
  await assert.rejects(c.entering.create({ code: bad, ...NEW }), { reason: 'code_invalid' })
  await assert.rejects(c.entering.create({ code: owner, ...NEW }), { reason: 'code_invalid' })
  await assert.rejects(c.entering.join({ code, name: 'Ben', label: 'x' }), { reason: 'code_invalid' })
  await assert.rejects(c.entering.recover({ code: owner, recovery: 'AAAA', label: 'x' }), { reason: 'code_invalid' })
  await assert.rejects(c.entering.create({ code, ...NEW, name: '' }), P.Refused)
  assert.deepEqual([g.posts, g.logins, c.data.size, c.secrets.w.writes], [[], [], 0, 0])
})

test('with no key store no team is made, and nothing is written or asked', async () => {
  const { g, code, c } = await empty()
  c.secrets.w.protection = 'unavailable'
  await c.vault.open(false)
  await assert.rejects(c.entering.create({ code, ...NEW }), { code: 'forbidden' })
  assert.deepEqual([g.posts, c.secrets.w.writes, c.data.size], [[], 0, 0])
  // Once there is one, the same press works
  c.secrets.w.protection = 'os-keyring'
  const made = c.entering.create({ code, ...NEW })
  await c.run()
  assert.equal(await made, 'in')
})

test('a team whose answer was lost, or internal: the same bytes, one team, and no code shown before', async () => {
  for (const [when, why] of [['after', 'lost'], ['before', 'lost'], ['before', 'internal']] as const) {
    const { g, code, c } = await empty()
    fails(g, when, '/v1/teams', why, 2)
    assert.equal(await c.entering.create({ code, ...NEW }), 'waiting')
    assert.deepEqual([c.entering.waiting(), c.recovery.pending(), c.later.length], ['create', null, 1])
    await assert.rejects(c.entering.create({ code, ...NEW }), { code: 'forbidden' }, 'one at a time')
    // A restart in between
    const d = await c.again()
    await d.entering.resume()
    await d.run()
    isIn(d, g.team())
    assert.equal(new Set(g.posts.map((p) => JSON.stringify(p))).size, 1)
    assert.ok(d.recovery.pending())
  }
})

test('a refused code leaves nothing, and the next one of any kind works', async () => {
  const { t, ana, g, c } = await acme()
  const no = await operator('team')
  await assert.rejects(c.entering.create({ code: no, ...NEW }), { code: 'code_invalid' })
  isOut(c)
  const { id, code } = await invitation(g, ana)
  await t.add('settings', ana, { retentionDays: 60 })
  await t.keep(await t.signed('invite-revoked', ana, { invite: id }))
  const revoked = c.entering.join({ code, name: 'Cat', label: 'Computer 1' })
  revoked.catch(() => {})
  await c.run()
  await assert.rejects(revoked, { code: 'invite_closed' })
  isOut(c)
  const d = await c.again()
  await d.entering.resume()
  assert.equal(d.door.who, null)
  const good = await invitation(g, ana)
  const joined = d.entering.join({ code: good.code, name: 'Cat', label: 'Computer 1' })
  await d.run()
  assert.equal(await joined, 'in')
  isIn(d, t)
})

test('a new person joins, and reads from the first epoch on; the wrap goes only once the keys are kept', async () => {
  const { t, ana, g, c } = await acme()
  await t.rekey(ana)
  await t.rekey(ana)
  const { id, code } = await invitation(g, ana)
  const joined = c.entering.join({ code, name: 'Cat', label: 'Computer 1' })
  let kept: (string | null)[] | null = null
  g.before = async (f) => { if (f.type === 'keys-stored') kept = c.vault.secret().keys }
  await c.run()
  assert.equal(await joined, 'in')
  isIn(c, t)
  assert.deepEqual(kept, t.keys.map(P.toB64))
  assert.deepEqual([g.logins, g.wraps.has(id)], [['invite', 'machine'], false])
  assert.deepEqual(t.state.persons.at(-1)?.name, 'Cat')
  assert.equal(c.recovery.pending(), null)
})

test('a second computer of a person joins as that person, and gives no name', async () => {
  const { t, ana, ben, g, c } = await acme()
  const { code } = await invitation(g, ben, ben.person)
  await assert.rejects(c.entering.join({ code, name: 'Ben', label: 'Computer 2' }), P.Refused)
  const joined = c.entering.join({ code, name: null, label: 'Computer 2' })
  await c.run()
  assert.equal(await joined, 'in')
  assert.equal(c.team.me().person, ben.person)
  isIn(c, t)
  void ana
})

test('cut at any question of a join, with or without its effect, and at a restart: in the team once, with its keys', async () => {
  const kinds = ['auth', 'log', 'append', 'keys-stored']
  for (const when of ['before', 'after'] as const) for (const type of kinds) for (let nth = 1; nth <= 3; nth++) for (const restart of [false, true]) {
    if (when === 'after' && type === 'auth') continue
    const { t, ana, g, c } = await acme()
    const { code } = await invitation(g, ana)
    let n = 0
    g[when] = async (f: { type: string }) => { if (f.type === type && ++n === nth) throw new ServiceError('lost') }
    const joined = c.entering.join({ code, name: 'Cat', label: 'Computer 1' })
    joined.catch(() => {})
    let x = c
    if (restart) {
      await c.run(1)
      x = await c.again()
      await x.entering.resume()
    }
    await x.run(20)
    const name = [when, type, nth, restart].join(' ')
    const cats = t.state.persons.filter((p) => p.name === 'Cat').length
    if (x.entering.inTeam()) {
      assert.equal(cats, 1, name)
      isIn(x, t)
    } else {
      // Nothing had left: the press ended, and said so
      assert.equal(cats, 0, name)
      await assert.rejects(joined, { code: 'lost' }, name)
      isOut(x)
    }
  }
})

test('an answer to the join that is lost, then the code refused: the own key enters, and what waits stays until then', async () => {
  const { t, ana, g, c } = await acme()
  const { code } = await invitation(g, ana)
  g.after = async (f) => { if (f.type === 'append') { g.after = async () => {}; g.before = async (q) => { if (q.type === 'auth' && g.logins.at(-1) === 'machine' && g.logins.length === 2) throw new ServiceError('unauthenticated') }; throw new ServiceError('lost') } }
  const joined = c.entering.join({ code, name: 'Cat', label: 'Computer 1' })
  await c.run(2)
  assert.equal(await joined, 'waiting')
  assert.equal(c.entering.waiting(), 'join')
  await c.run()
  assert.deepEqual(g.logins, ['invite', 'machine', 'invite', 'machine'])
  isIn(c, t)
})

test('not stored, and the code is refused, and the own key too: it ends, with the reason of the code', async () => {
  const { t, ana, g, c } = await acme()
  const { id, code } = await invitation(g, ana)
  fails(g, 'before', 'append', 'internal')
  const joined = c.entering.join({ code, name: 'Cat', label: 'Computer 1' })
  await c.run(1)
  assert.equal(await joined, 'waiting')
  await t.keep(await t.signed('invite-revoked', ana, { invite: id }))
  await c.run()
  assert.deepEqual(g.logins, ['invite', 'machine', 'invite', 'machine'])
  isOut(c)
})

test('the same bytes go again while their place in the log is free, and a new record once it is not', async () => {
  for (const moved of [false, true]) {
    const { t, ana, g, c } = await acme()
    const { code } = await invitation(g, ana)
    const sent: string[] = []
    let n = 0
    g.before = async (f: any) => { if (f.type === 'append') { sent.push(f.record.payload); if (++n < 3) throw new ServiceError('internal') } }
    const joined = c.entering.join({ code, name: 'Cat', label: 'Computer 1' })
    await c.run(1)
    assert.equal(await joined, 'waiting')
    if (moved) await t.add('settings', ana, { retentionDays: 50 })
    await c.run(20)
    assert.equal(new Set(sent).size, moved ? 2 : 1)
    isIn(c, t)
  }
})

test('an epoch that comes between the join and the keys: both are held', async () => {
  const { t, ana, ben, g, c } = await acme()
  const { code } = await invitation(g, ana)
  g.after = async (f) => { if (f.type === 'append') await t.remove(ana, { persons: [ben.person] }) }
  const joined = c.entering.join({ code, name: 'Cat', label: 'Computer 1' })
  await c.run()
  assert.equal(await joined, 'in')
  assert.equal(t.keys.length, 2)
  isIn(c, t)
})

test('in the log with no wrap, or one that does not open: it says that it has no keys, and nothing is confirmed', async () => {
  for (const wrap of [null, { nonce: P.toB64(P.randomBytes(12)), ct: P.toB64(P.randomBytes(80)) }]) {
    const { ana, g, c } = await acme()
    const { id, code } = await invitation(g, ana)
    if (wrap) g.wraps.set(id, wrap)
    else g.wraps.delete(id)
    const asked: string[] = []
    g.before = async (f) => void asked.push(f.type)
    const joined = c.entering.join({ code, name: 'Cat', label: 'Computer 1' })
    await c.run()
    assert.equal(await joined, 'in')
    assert.deepEqual([c.entering.noKeys(), c.entering.waiting(), asked.includes('keys-stored')], [true, null, false])
  }
})

test('two invitations for one person with no computer: the first that enters closes the other', async () => {
  const { t, ana, ben, g, c } = await acme()
  await t.remove(ana, { machines: [ben.id] })
  const [one, two] = [await invitation(g, ana, ben.person), await invitation(g, ana, ben.person)]
  const joined = c.entering.join({ code: one.code, name: null, label: 'Computer 1' })
  await c.run()
  assert.equal(await joined, 'in')
  isIn(c, t)
  const d = await computer(g)
  const late = d.entering.join({ code: two.code, name: null, label: 'Computer 1' })
  late.catch(() => {})
  await d.run()
  await assert.rejects(late, { code: 'invite_closed' })
  isOut(d)
})

test('an owner with no computer comes back with both codes, and reads everything; the old code ends', async () => {
  const { t, ana, ben, g, c } = await acme()
  // The newest list lacks a key that the one before has, and that one lacks another
  const first = t.keys[0]
  Object.assign(t.keys, { 0: null })
  await t.rekey(ana)
  const second = t.keys[1]
  Object.assign(t.keys, { 0: first, 1: null })
  await t.rekey(ana)
  t.keys[1] = second
  const old = P.writeRecovery(t.recovery.first20, t.state.team)
  const code = await operator('owner')
  g.codes.set(code, null)
  const back = c.entering.recover({ code, recovery: old.toLowerCase().replaceAll('-', ' '), label: 'Computer 9' })
  await c.run()
  assert.equal(await back, 'in')
  assert.deepEqual(g.logins, ['recovery', 'machine'])
  isIn(c, t)
  assert.equal(c.team.me().person, ana.person)
  assert.deepEqual([t.state.machines.find((m) => m.id === ana.id)?.to, t.state.machines.find((m) => m.id === ben.id)?.to], [t.state.seq, null])
  assert.ok(c.team.key(4), 'the new epoch too')
  const shown = c.recovery.pending() as string
  assert.notEqual(shown, old)
  assert.equal((await P.recoveryKeys(P.readRecovery(shown).first20)).sign.pub, t.state.recoveryKeys.sign)
  // The old one with a new operator's code
  const another = await operator('owner')
  g.codes.set(another, null)
  const d = await computer(g)
  const no = d.entering.recover({ code: another, recovery: old, label: 'x' })
  no.catch(() => {})
  await d.run()
  await assert.rejects(no, { code: 'unauthenticated' })
  isOut(d)
})

test('a recovery code of another team, or either code alone, brings nobody back', async () => {
  const { t, g, c } = await acme()
  const mine = P.writeRecovery(t.recovery.first20, t.state.team)
  const code = await operator('owner')
  await assert.rejects(c.entering.recover({ code, recovery: mine, label: 'x' }), { code: 'code_invalid' })
  g.codes.set(code, null)
  const other = P.writeRecovery(t.recovery.first20, P.toB64(P.randomBytes(32)))
  await assert.rejects(c.entering.recover({ code, recovery: other, label: 'x' }), { reason: 'code_invalid' })
  assert.deepEqual([g.logins, c.secrets.w.writes], [[], 0])
  const wrong = c.entering.recover({ code, recovery: P.writeRecovery(P.randomBytes(20), t.state.team), label: 'x' })
  wrong.catch(() => {})
  await c.run()
  await assert.rejects(wrong, { code: 'unauthenticated' })
  isOut(c)
})

test('two owners: the person says which one comes back', async () => {
  const { t, ana, ben, g, c } = await acme()
  await t.add('role', ana, { person: ben.person, role: 'owner' })
  const [code, recovery] = [await operator('owner'), P.writeRecovery(t.recovery.first20, t.state.team)]
  g.codes.set(code, null)
  const first = c.entering.recover({ code, recovery, label: 'x' })
  first.catch(() => {})
  await c.run()
  await assert.rejects(first, (e) => e instanceof WhichOwner && assert.deepEqual(e.owners, [{ id: ana.person, name: 'Ana' }, { id: ben.person, name: 'Ben' }]) === undefined)
  isOut(c)
  const back = c.entering.recover({ code, recovery, label: 'x', person: ben.person })
  await c.run()
  assert.equal(await back, 'in')
  assert.equal(c.team.me().person, ben.person)
  isIn(c, t)
})

test('coming back, cut at each question or with no answer: once, with every key and the code that is in force', async () => {
  for (const when of ['before', 'after'] as const) for (const type of ['log', 'append']) for (let nth = 1; nth <= 3; nth++) for (const restart of [false, true]) {
    const { t, g, c } = await acme()
    const [code, recovery] = [await operator('owner'), P.writeRecovery(t.recovery.first20, t.state.team)]
    g.codes.set(code, null)
    let n = 0
    g[when] = async (f: { type: string }) => { if (f.type === type && ++n === nth) throw new ServiceError('internal') }
    const back = c.entering.recover({ code, recovery, label: 'x' })
    back.catch(() => {})
    let x = c
    if (restart) {
      await c.run(1)
      x = await c.again()
      await x.entering.resume()
    }
    await x.run(20)
    const name = [when, type, nth, restart].join(' ')
    if (!x.entering.inTeam()) {
      isOut(x)
      assert.equal(t.state.epochs.length, 1, name)
      continue
    }
    isIn(x, t)
    assert.equal(t.state.epochs.length, 2, name)
    const shown = x.recovery.pending() as string
    assert.equal((await P.recoveryKeys(P.readRecovery(shown).first20)).sign.pub, t.state.recoveryKeys.sign, name)
  }
})

test('a disk or a key store that fails before anything left: the press ends, and nothing was asked', async () => {
  const { t, ana, g, c } = await acme()
  const { code } = await invitation(g, ana)
  c.disk.instead = (method, key) => (method === 'set' && key.startsWith('pending/') ? new HostSays('action_failed') : null)
  await assert.rejects(c.entering.join({ code, name: 'Cat', label: 'x' }))
  assert.deepEqual([g.logins, c.door.who], [[], null])
  c.disk.instead = () => null
  const d = await c.again()
  await d.entering.resume()
  const joined = d.entering.join({ code, name: 'Cat', label: 'x' })
  await d.run()
  assert.equal(await joined, 'in')
  isIn(d, t)
})

test('two presses at once are one', async () => {
  const { t, ana, g, c } = await acme()
  const [a, b] = [await invitation(g, ana), await invitation(g, ana)]
  const both = [a, b].map(({ code }) => c.entering.join({ code, name: 'Cat', label: 'x' }).catch((e) => e.code))
  await c.run()
  assert.deepEqual((await Promise.all(both)).sort(), ['forbidden', 'in'])
  isIn(c, t)
})

test('an owner who comes back stays the one that was meant, when another becomes an owner meanwhile', async () => {
  const { t, ana, ben, g, c } = await acme()
  const [code, recovery] = [await operator('owner'), P.writeRecovery(t.recovery.first20, t.state.team)]
  g.codes.set(code, null)
  fails(g, 'before', 'append', 'internal')
  const back = c.entering.recover({ code, recovery, label: 'x' })
  await c.run(1)
  assert.equal(await back, 'waiting')
  await t.add('role', ana, { person: ben.person, role: 'owner' })
  await c.run(20)
  assert.equal(c.team.me().person, ana.person)
  isIn(c, t)
  assert.ok(c.recovery.pending())
})

test('stopped while a refused entry is cleared: the next start ends it', async () => {
  const { g, c } = await acme()
  const no = await operator('team')
  for (let left = 0; left < 8; left++) {
    const x = await computer(g)
    let puts = 0
    x.disk.instead = () => (++puts > 3 + left ? new HostSays('action_failed') : null)
    await x.entering.create({ code: no, ...NEW }).catch(() => {})
    x.disk.instead = () => null
    const y = await x.again()
    await y.entering.resume()
    await y.run()
    isOut(y)
  }
  void c
})

test('of two recovery codes only the one in force is shown, and one whose place was taken goes', async () => {
  const { t, ana, g, c } = await acme()
  const { code } = await invitation(g, ana)
  const joined = c.entering.join({ code, name: 'Cat', label: 'x' })
  await c.run()
  await joined
  const make = async () => newRecovery(P.randomBytes(20), t.state.team)
  const [a, b, d] = [await make(), await make(), await make()]
  const kept = () => (c.store.blob<{ code: string }[]>('recovery').get() ?? []).map((x) => x.code)
  await c.recovery.keep(a, t.state.seq + 1)
  await c.recovery.keep(b, t.state.seq + 1)
  assert.deepEqual([c.recovery.pending(), kept()], [null, [a.code, b.code]])
  const { epoch } = await t.epoch()
  await t.keep(await t.signed('rekey', ana, { epoch, recoveryKeys: b.pubs }))
  await c.team.catchUp()
  assert.equal(c.recovery.pending(), b.code)
  await c.recovery.keep(d, t.state.seq + 1)
  assert.deepEqual([c.recovery.pending(), kept()], [b.code, [b.code, d.code]])
  await c.recovery.saved(b.code)
  assert.deepEqual([c.recovery.pending(), kept()], [null, [d.code]])
})
