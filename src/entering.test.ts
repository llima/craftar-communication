import '../test-support/no-network'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computer, invitation, service, type Computer } from '../test-support/acme-computer'
import { gate, type Gate } from '../test-support/acme-gate'
import { AcmeTeam, newMachine } from '../test-support/acme-team'
import { fakeSecrets, HostSays } from '../test-support/fake-host'
import * as P from '../protocol/index'
import { ServiceError } from './connection'
import { WhichOwner } from './entering'
import { newRecovery } from './recovery'

const operator = (kind: 'team' | 'owner') => P.writeCode({ kind, secret: P.randomBytes(32) })
const NEW = { teamName: 'acme', name: 'Ana', label: 'Computer 1' }

/** A service with no team, and an operator's code */
async function empty() {
  const g = gate({ service: null, make: (t) => service(t) })
  const code = await operator('team')
  g.codes.set(code, null)
  return { g, code, c: await computer(g) }
}
/** Ana owns the team; Ben is in it */
async function acme(page?: number) {
  const ana = await newMachine()
  const t = await AcmeTeam.create(ana)
  const ben = await t.join(ana, 'Ben', await newMachine())
  const g = gate({ service: service(t, page), make: (t) => service(t) })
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
  for (const name of ['log', 'keys', 'records', 'recovery', 'pending'] as const) assert.equal(c.store.blob(name).get(), null, name)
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
  assert.ok(d.recovery.first())
  await d.recovery.saved(shown)
  assert.ok(!d.recovery.first())
  assert.deepEqual([d.recovery.pending(), (await c.again()).recovery.pending()], [null, null])
  assert.ok(![...c.data.values()].join().includes(shown.slice(0, 14)))
})

test('a team is made with no code: one request, which has none, and its recovery code is there', async () => {
  const { g, c } = await empty()
  const made = c.entering.create({ code: null, ...NEW })
  await c.run()
  assert.equal(await made, 'in')
  isIn(c, g.team())
  assert.equal(g.posts.length, 1)
  assert.deepEqual(Object.keys(g.posts[0] as object).sort(), ['path', 'record'])
  assert.ok(c.recovery.pending())
  assert.ok(c.recovery.first())
})

test('with no code, a lost answer and a restart: the same bytes, and one team', async () => {
  for (const [when, why] of [['after', 'lost'], ['before', 'lost'], ['before', 'internal']] as const) {
    const { g, c } = await empty()
    fails(g, when, '/v1/teams', why, 2)
    assert.equal(await c.entering.create({ code: null, ...NEW }), 'waiting')
    assert.deepEqual([c.entering.waiting(), c.recovery.pending()], ['create', null])
    const d = await c.again()
    await d.entering.resume()
    await d.run()
    isIn(d, g.team())
    assert.ok(g.posts.length > 1)
    assert.equal(new Set(g.posts.map((p) => JSON.stringify(p))).size, 1)
    assert.ok(!('code' in (g.posts[0] as object)))
    assert.ok(d.recovery.pending())
  }
})

test('a service that takes no new team: nothing is left here, and an invitation still works', async () => {
  const { t, ana, g, c } = await acme()
  g.open = false
  await assert.rejects(c.entering.create({ code: null, ...NEW }), { code: 'limit_reached' })
  isOut(c)
  const { code } = await invitation(g, ana)
  const joined = c.entering.join({ code, name: 'Cat', label: 'Computer 1' })
  await c.run()
  assert.equal(await joined, 'in')
  isIn(c, t)
})

test('a service that closed after making a team whose answer was lost: the computer is in it', async () => {
  const { g, c } = await empty()
  fails(g, 'after', '/v1/teams', 'lost')
  assert.equal(await c.entering.create({ code: null, ...NEW }), 'waiting')
  g.open = false
  await c.run()
  assert.equal(g.posts.length, 2)
  assert.equal(JSON.stringify(g.posts[0]), JSON.stringify(g.posts[1]))
  isIn(c, g.team())
  assert.ok(c.recovery.pending())
})

test('a service that closed before a waiting creation reached it: it ends, and why is kept for the page', async () => {
  const { g, c } = await empty()
  fails(g, 'before', '/v1/teams', 'lost')
  assert.equal(await c.entering.create({ code: null, ...NEW }), 'waiting')
  g.open = false
  await c.run()
  isOut(c)
  assert.deepEqual(c.entering.stopped(), { kind: 'create', code: 'limit_reached' })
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
  for (const one of [code, null]) await assert.rejects(c.entering.create({ code: one, ...NEW, name: '' }), P.Refused)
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
  g.before = async (f) => { if (f.type === 'keys-stored') kept = (await c.again()).team.keys.all() }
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

type Kind = 'create' | 'join' | 'recover'
/** Each way in, on its own service */
async function way(kind: Kind): Promise<{ g: Gate; ana?: Awaited<ReturnType<typeof newMachine>>; press(c: Computer): Promise<string> }> {
  if (kind === 'create') {
    const { g, code } = await empty()
    return { g, press: (c) => c.entering.create({ code, ...NEW }) }
  }
  const { t, ana, g } = await acme()
  if (kind === 'join') {
    const { code } = await invitation(g, ana)
    return { g, ana, press: (c) => c.entering.join({ code, name: 'Cat', label: 'x' }) }
  }
  const [code, recovery] = [await operator('owner'), P.writeRecovery(t.recovery.first20, t.state.team)]
  g.codes.set(code, null)
  return { g, ana, press: (c) => c.entering.recover({ code, recovery, label: 'x' }) }
}
async function shownIsInForce(c: Computer, g: Gate, name: string) {
  const code = c.recovery.pending()
  assert.ok(code, name)
  assert.equal((await P.recoveryKeys(P.readRecovery(code).first20)).sign.pub, g.team()!.state.recoveryKeys.sign, name)
}
const ended = (p: Promise<unknown>) => {
  const s = { how: 'open' as unknown, wait: null as number | null }
  p.then((x) => { s.how = x }, (e) => { s.how = e.code ?? e.reason ?? 'failed'; s.wait = e.retryAfter ?? null })
  return s
}

test('stopped after any one write of any way in: in the team with its recovery code, or free to press again', async () => {
  for (const kind of ['create', 'join', 'recover'] as const) {
    let stopped = true
    for (let n = 1; stopped; n++) {
      const { g, press } = await way(kind)
      const [data, secrets] = [new Map<string, string>(), fakeSecrets()]
      const c = await computer(g, { data, secrets })
      let [k, at] = [0, null as { data: Map<string, string>; secrets: Map<string, string> } | null]
      for (const m of [data, secrets.w.data]) for (const method of ['set', 'delete'] as const) {
        const real = (m[method] as (...a: string[]) => unknown).bind(m)
        m[method] = ((...a: string[]) => {
          if (at) return
          const r = real(...a)
          if (++k === n) {
            at = { data: new Map(data), secrets: new Map(secrets.w.data) }
            // Nothing leaves a computer that stopped, now or later
            c.door.turn = async () => false
            c.disk.late = () => new Promise(() => {})
          }
          return r
        }) as never
      }
      g.before = async () => { if (at) await new Promise(() => {}) }
      press(c).catch(() => {})
      await Promise.race([c.run(6), new Promise((r) => { const t = setInterval(() => { if (at) { clearInterval(t); r(0) } }, 1); setTimeout(() => { clearInterval(t); r(0) }, 2_000) })])
      stopped = at !== null
      if (!at) break
      g.before = async () => {}
      const x = await computer(g, { data: (at as any).data, secrets: fakeSecrets((at as any).secrets) })
      await x.entering.resume()
      await x.run()
      const name = `${kind} ${n}`
      if (!x.entering.inTeam()) {
        assert.equal(x.entering.waiting(), null, name)
        const again = ended(press(x))
        await x.run()
        assert.equal(again.how, 'in', name)
      }
      isIn(x, g.team())
      if (kind !== 'join') await shownIsInForce(x, g, name)
    }
  }
})

test('a refusal that nobody signed never takes a computer out of a team whose log names it', async () => {
  for (const kind of ['create', 'join', 'recover'] as const) {
    const { g, press } = await way(kind)
    const c = await computer(g)
    let done = false
    g.after = async (f) => { if (['append', '/v1/teams'].includes(f.type)) done = true }
    let no = 6
    g.before = async (f) => {
      if (!done || no <= 0) return
      if (f.type === 'auth' && c.team.me().person) { no--; throw new ServiceError('unauthenticated') }
    }
    const p = ended(press(c))
    if (kind === 'create') {
      // Its log is read on its own connection: the first one is cut there
      const before = g.before
      g.before = async (f) => { if (f.type === 'log' || done) await before(f) }
    }
    await c.run(30)
    assert.notEqual(p.how, 'open', kind)
    assert.ok(c.team.me().person, kind)
    isIn(c, g.team())
    if (kind !== 'join') await shownIsInForce(c, g, kind)
  }
})

test('the reason of an earlier refusal is not the next code\'s', async () => {
  const { t, ana, g, c } = await acme()
  c.door.repeat = true
  const { id, code } = await invitation(g, ana)
  await t.keep(await t.signed('invite-revoked', ana, { invite: id }))
  const no = ended(c.entering.join({ code, name: 'Cat', label: 'x' }))
  await c.run()
  assert.equal(no.how, 'invite_closed')
  const good = ended(c.entering.join({ code: (await invitation(g, ana)).code, name: 'Cat', label: 'x' }))
  await c.run()
  assert.equal(good.how, 'in')
  isIn(c, t)
})

test('taken by the service and not kept here: this computer\'s own key is next, though the code\'s connection is over', async () => {
  for (const kind of ['join', 'recover'] as const) {
    const { g, press } = await way(kind)
    const c = await computer(g)
    g.after = async (f) => {
      if (f.type !== 'append') return
      c.disk.instead = (_, key) => (key.startsWith('log/') ? new HostSays('action_failed') : null)
      // The service closes: nothing that is thrown there dials again
      c.door.over = true
    }
    const p = ended(press(c))
    await c.run(3)
    c.disk.instead = () => null
    g.after = async () => {}
    await c.run()
    assert.notEqual(p.how, 'open', kind)
    isIn(c, g.team())
  }
})

test('an epoch that comes while an owner is coming back: its key is held too, and is in the new list', async () => {
  const { t, ana, g, c } = await acme()
  const [code, recovery] = [await operator('owner'), P.writeRecovery(t.recovery.first20, t.state.team)]
  g.codes.set(code, null)
  let once = true
  g.before = async (f) => { if (f.type === 'append' && once) { once = false; await t.rekey(ana) } }
  const p = ended(c.entering.recover({ code, recovery, label: 'x' }))
  await c.run()
  assert.equal(p.how, 'in')
  assert.equal(t.state.epochs.length, 3)
  isIn(c, t)
})

test('an invitation whose list lacks the key in force is no key: nothing is confirmed, and it is said', async () => {
  const { t, ana, g, c } = await acme()
  await t.rekey(ana)
  const key = t.keys[1]
  Object.assign(t.keys, { 1: null })
  const { id, code } = await invitation(g, ana)
  t.keys[1] = key
  const p = ended(c.entering.join({ code, name: 'Cat', label: 'x' }))
  await c.run()
  assert.deepEqual([p.how, c.entering.noKeys(), g.wraps.has(id)], ['in', true, true])
  // A new epoch is for this computer too
  await t.rekey(ana)
  const d = await c.again()
  await d.entering.resume()
  await d.run()
  assert.deepEqual([d.entering.noKeys(), d.entering.waiting()], [false, null])
  assert.deepEqual(d.team.key(3), t.keys[2])
  // The list that lacks one was not confirmed
  assert.ok(g.wraps.has(id))
})

test('refused while the disk or the key store fails: the press ends, and the next one works once they answer', async () => {
  for (const what of ['disk', 'keys'] as const) {
    const { t, ana, g, c } = await acme()
    const { id, code } = await invitation(g, ana)
    await t.keep(await t.signed('invite-revoked', ana, { invite: id }))
    const set = c.secrets.api.set
    g.before = async (f) => {
      if (f.type !== 'auth') return
      if (what === 'disk') c.disk.instead = (m) => (m === 'set' || m === 'delete' ? new HostSays('action_failed') : null)
      else c.secrets.api.set = async () => { throw new HostSays('action_failed') }
    }
    const no = ended(c.entering.join({ code, name: 'Cat', label: 'x' }))
    await c.run(3)
    assert.equal(no.how, 'invite_closed', what)
    g.before = async () => {}
    c.disk.instead = () => null
    c.secrets.api.set = set
    if (c.vault.state() !== 'ready') await c.vault.open(true)
    const good = ended(c.entering.join({ code: (await invitation(g, ana)).code, name: 'Cat', label: 'x' }))
    await c.run()
    assert.equal(good.how, 'in', what)
    isIn(c, t)
  }
})

test('every press ends: removed at once, no address, or a log without this computer', async () => {
  const one = await acme()
  one.g.after = async (f) => { if (f.type === 'append') await one.t.remove(one.ana, { persons: [one.t.state.persons.at(-1)!.id] }) }
  const removed = ended(one.c.entering.join({ code: (await invitation(one.g, one.ana)).code, name: 'Cat', label: 'x' }))
  await one.c.run()
  assert.deepEqual([removed.how, one.c.entering.waiting(), one.c.team.gone()?.how], ['in', null, 'removed'])

  const two = await acme()
  two.c.door.address = false
  const nowhere = ended(two.c.entering.join({ code: (await invitation(two.g, two.ana)).code, name: 'Cat', label: 'x' }))
  await two.c.run()
  assert.equal(nowhere.how, 'lost')
  isOut(two.c)

  const three = await acme()
  // The service signs the new computer in, and shows a log without it
  three.g.after = async (f) => { if (f.type === 'append') { three.c.team.catchUp = async () => {}; throw new ServiceError('lost') } }
  const hidden = ended(three.c.entering.join({ code: (await invitation(three.g, three.ana)).code, name: 'Cat', label: 'x' }))
  await three.c.run()
  assert.deepEqual([hidden.how, three.c.entering.waiting()], ['waiting', 'join'])
})

test('coming back is signed again in a new place only while all that it touches is as at the first try', async () => {
  const changes = {
    'the period': async (t: AcmeTeam, ana: any) => t.add('settings', ana, { retentionDays: 50 }),
    'her computers': async (t: AcmeTeam, ana: any) => t.join(ana, 'Ana', await newMachine(ana.person)),
    'her role': async (t: AcmeTeam, ana: any, ben: any) => {
      await t.add('role', ana, { person: ben.person, role: 'owner' })
      const { epoch } = await t.epoch()
      // A new recovery code comes with it, always
      const { pubs } = await newRecovery(P.randomBytes(20), t.state.team)
      await t.keep(await t.signed('role', ben, { person: ana.person, role: 'member', epoch, recoveryKeys: pubs }))
    },
  }
  for (const [what, change] of Object.entries(changes)) for (const restart of [false, true]) {
    const { t, ana, ben, g, c } = await acme()
    const [code, recovery] = [await operator('owner'), P.writeRecovery(t.recovery.first20, t.state.team)]
    g.codes.set(code, null)
    const sent: string[] = []
    g.before = async (f: any) => { if (f.type === 'append') { sent.push(f.record.payload); if (sent.length === 1) throw new ServiceError('internal') } }
    const back = ended(c.entering.recover({ code, recovery, label: 'x' }))
    await c.run(1)
    assert.equal(back.how, 'waiting')
    await change(t, ana, ben)
    const x = restart ? await c.again() : c
    if (restart) await x.entering.resume()
    await x.run(20)
    const name = what + ' ' + restart
    if (what === 'the period') {
      assert.equal(sent.length, 2, name)
      isIn(x, t)
    } else {
      assert.equal(sent.length, 1, name)
      assert.equal(x.entering.stopped()?.code, what === 'her role' ? 'unauthenticated' : 'log_conflict', name)
      isOut(x)
    }
  }
})

test('nothing leaves, and no wrap is given up, before the keys were read back from the disk', async () => {
  for (const kind of ['create', 'join', 'recover'] as const) {
    const { g, press } = await way(kind)
    const c = await computer(g)
    const real = c.data.set.bind(c.data)
    c.data.set = ((k: string, v: string) => (k.startsWith('keys/') ? c.data : real(k, v))) as never
    const asked: string[] = []
    g.before = async (f) => void asked.push(f.type)
    const p = ended(press(c))
    await c.run(6)
    assert.ok(!asked.includes(kind === 'join' ? 'keys-stored' : kind === 'create' ? '/v1/teams' : 'append'), kind)
    c.data.set = real as never
    if (c.entering.waiting() === null) {
      assert.notEqual(p.how, 'in')
      continue
    }
    await c.run()
    const x = c.team.following() && !c.entering.waiting() ? c : await c.again()
    if (x !== c) { await x.entering.resume(); await x.run() }
    isIn(x, g.team())
  }
})

test('the keys from before this computer came, once its disk lost them, come back with a new invitation', async () => {
  const { t, ana, ben, g } = await acme()
  await t.rekey(ana)
  const c = await computer(g)
  const joined = c.entering.join({ code: (await invitation(g, ana)).code, name: 'Cat', label: 'Computer 1' })
  await c.run()
  assert.equal(await joined, 'in')
  await t.rekey(ana)
  for (const k of [...c.data.keys()]) if (k.startsWith('keys/')) c.data.delete(k)
  const d = await c.again()
  await d.entering.resume()
  await d.run()
  // Those since it came are in the log, and no other way brings the first two
  assert.deepEqual([1, 2, 3].map((n) => d.team.key(n)), [null, null, t.keys[2]])
  assert.equal(d.team.state()?.hash, t.state.hash)
  const { person } = d.team.me()
  await t.remove(ana, { machines: [(d.vault.secret().machine).id] })
  // The copy is erased, and the same person enters once more
  const e = await computer(g)
  const again = e.entering.join({ code: (await invitation(g, ana, person!)).code, name: null, label: 'Computer 1' })
  await e.run()
  assert.equal(await again, 'in')
  isIn(e, t)
  assert.deepEqual([e.team.me().person, t.keys.length, ben.person === person], [person, 4, false])
})

test('cut while a long log is verified: nothing of that team stays, and the next team is made at once', async () => {
  let cuts = 0
  for (const ms of [0, 1, 3, 5, 20]) {
    const { t, ana, g } = await acme()
    for (let i = 0; i < 40; i++) await t.add('settings', ana, { retentionDays: 40 + i })
    const { code } = await invitation(g, ana)
    const c = await computer(g)
    let cut = false
    g.after = async (f) => {
      if (f.type !== 'log' || cut) return
      cut = true
      setTimeout(() => { c.door.open = false; void c.entering.line({ state: 'offline', why: 'lost' }) }, ms)
    }
    const joined = ended(c.entering.join({ code, name: 'Cat', label: 'x' }))
    await c.run(8)
    // Later than that the record may have left
    if (joined.how !== 'lost') continue
    cuts++
    isOut(c)
    const x = await empty()
    const d = await computer(x.g, { data: c.data, secrets: c.secrets })
    await d.entering.resume()
    const made = ended(d.entering.create({ code: x.code, ...NEW }))
    await d.run()
    assert.equal(made.how, 'in', String(ms))
    isIn(d, x.g.team())
    assert.ok(d.recovery.pending())
  }
  assert.ok(cuts > 1)
})

test('cut while the record is made: the press ends, and the next one works with no restart', async () => {
  for (const kind of ['join', 'recover'] as const) for (const at of ['clock', 'keys/', 'recovery/']) {
    const { g, press } = await way(kind)
    const c = await computer(g)
    let cut = false
    const now = c.clock.now.bind(c.clock)
    const end = () => {
      if (cut) return
      cut = true
      // As `Connection` does: it dials again by itself, unless it is told to stop
      ;[c.door.open, c.door.redial] = [false, true]
      void c.entering.line({ state: 'offline', why: 'lost' })
    }
    if (at === 'clock') c.clock.now = () => { if (new Error().stack!.includes('next')) end(); return now() }
    else c.disk.late = (m, k) => {
      if (m !== 'set' || !k.startsWith(at) || cut) return null
      end()
      return new Promise((r) => setTimeout(r, 20))
    }
    const first = ended(press(c))
    await c.run(10)
    if (!cut) continue
    const name = kind + ' ' + at
    if (first.how === 'lost') {
      isOut(c)
      const next = ended(press(c))
      await c.run(20)
      assert.equal(next.how, 'in', name)
    }
    isIn(c, g.team())
  }
})

test('its own key refused for no reason of the log: the press ends, and it goes on trying', async () => {
  for (const why of ['forbidden', 'unsupported_version', 'limit_reached'] as const) for (const kind of ['create', 'join', 'recover'] as const) for (const lost of [false, true]) {
    const { g, press } = await way(kind)
    const c = await computer(g)
    let times = 3
    g.before = async (f) => { if (f.type === 'auth' && g.logins.at(-1) === 'machine' && times-- > 0) throw new ServiceError(why) }
    // Its record is there, and this computer was not told
    if (lost) fails(g, 'after', kind === 'create' ? '/v1/teams' : 'append', 'lost')
    const p = ended(press(c))
    await c.run(30)
    assert.equal(p.how, 'waiting', kind + why + lost)
    isIn(c, g.team())
  }
})

test('a clean up that fails at a start is made again, and then another code works', async () => {
  const { t, ana, g, c } = await acme()
  const { code } = await invitation(g, ana)
  await assert.rejects(c.entering.create({ code: await operator('team'), ...NEW }))
  // Stopped once what waits was written, and before the team was
  await c.store.blob('pending').put({ kind: 'join', code, person: null, record: null, machine: { id: 'AAAAAAAAAAAAAAAAAAAAAA', label: 'x' }, tried: false })
  const d = await c.again()
  d.disk.instead = (m, k) => (m === 'delete' && k.startsWith('pending') ? new HostSays('action_failed') : null)
  await d.entering.resume()
  d.disk.instead = () => null
  await d.run()
  isOut(d)
  const joined = d.entering.join({ code, name: 'Cat', label: 'x' })
  await d.run()
  assert.equal(await joined, 'in')
  isIn(d, t)
})

test('what waited for another entry, brought back by an old disk, takes this computer out of nothing', async () => {
  const { t, ana, g, c } = await acme()
  const joined = c.entering.join({ code: (await invitation(g, ana)).code, name: 'Cat', label: 'x' })
  await c.run()
  assert.equal(await joined, 'in')
  const x = await empty()
  const other = await computer(x.g)
  let pending: any = null
  x.g.before = async () => { pending = other.store.blob('pending').get() }
  void other.entering.create({ code: x.code, ...NEW })
  await other.run()
  await c.store.blob('pending').put({ ...pending, tried: false })
  const d = await c.again()
  await d.entering.resume()
  await d.run()
  isIn(d, t)
  assert.equal(g.posts.length, 0)
})

test('the disk of another team, back on a computer that is in one: nothing of it counts, and no key is lost', async () => {
  for (const names of [/./, /^(log|records)\//]) {
    const x = await acme()
    const c = await computer(x.g)
    // An entry in one team that was refused after its log was read
    let old: [string, string][] = []
    x.g.before = async (f) => {
      if (f.type !== 'append') return
      old = [...c.data].filter(([k]) => names.test(k))
      throw new ServiceError('forbidden')
    }
    const refused = ended(c.entering.join({ code: (await invitation(x.g, x.ana)).code, name: 'Cat', label: 'x' }))
    await c.run()
    assert.equal(refused.how, 'forbidden')
    assert.ok(old.some(([k]) => k.startsWith('log/')))
    const { t, ana, g } = await acme()
    await t.rekey(ana)
    const d = await computer(g, { data: c.data, secrets: c.secrets })
    const joined = ended(d.entering.join({ code: (await invitation(g, ana)).code, name: 'Cat', label: 'x' }))
    await d.run()
    assert.equal(joined.how, 'in')
    for (const k of [...d.data.keys()]) if (names.test(k)) d.data.delete(k)
    for (const [k, v] of old) d.data.set(k, v)
    for (let i = 0; i < 2; i++) {
      const e = await computer(g, { data: d.data, secrets: d.secrets })
      await e.entering.resume()
      await e.run()
      assert.deepEqual([e.team.following(), e.team.warnings(), e.team.state()?.team], [true, [], t.state.team], String(names) + i)
      if (names.source !== '.') isIn(e, t)
    }
  }
})

test('one who presses again while an entry that waited is cleared is told of the new press only', async () => {
  const { t, ana, g, c } = await acme()
  const { id, code } = await invitation(g, ana)
  let times = 1
  g.before = async (f) => { if (f.type === 'append' && times-- > 0) throw new ServiceError('internal') }
  const first = ended(c.entering.join({ code, name: 'Cat', label: 'x' }))
  await c.run(1)
  assert.equal(first.how, 'waiting')
  await t.keep(await t.signed('invite-revoked', ana, { invite: id }))
  const next = await invitation(g, ana)
  c.disk.late = () => new Promise((r) => setTimeout(r, 5))
  let second: { how: unknown } | null = null
  const going = c.run(40)
  for (let i = 0; i < 400 && !second; i++) {
    await new Promise((r) => setTimeout(r, 1))
    if ((c.entering as any).over) second = ended(c.entering.join({ code: next.code, name: 'Cat', label: 'x' }))
  }
  await going
  c.disk.late = () => null
  await c.run(20)
  assert.equal(second!.how, 'in')
  isIn(c, t)
})

test('a store that does not open at the first entry is opened by the next press', async () => {
  const { t, ana, g, c } = await acme()
  c.disk.instead = (m) => (m === 'keys' ? new HostSays('action_failed') : null)
  const look = c.store.look.bind(c.store)
  c.store.look = async () => 'nothing'
  const { code } = await invitation(g, ana)
  await assert.rejects(c.entering.join({ code, name: 'Cat', label: 'x' }))
  c.disk.instead = () => null
  c.store.look = look
  const joined = ended(c.entering.join({ code, name: 'Cat', label: 'x' }))
  await c.run()
  assert.equal(joined.how, 'in')
  isIn(c, t)
})

test('what waited for another entry, on a disk that does not let it go, keeps this computer out of nothing', async () => {
  const { t, ana, g, c } = await acme()
  const joined = c.entering.join({ code: (await invitation(g, ana)).code, name: 'Cat', label: 'x' })
  await c.run()
  assert.equal(await joined, 'in')
  await c.store.blob('pending').put({ kind: 'join', code: 'x', person: null, record: null, machine: { id: 'AAAAAAAAAAAAAAAAAAAAAA', label: 'x' }, tried: false })
  const d = await c.again()
  d.disk.instead = (m, k) => (m === 'delete' && k.startsWith('pending') ? new HostSays('action_failed') : null)
  await d.entering.resume()
  assert.deepEqual([d.door.who?.role, d.entering.waiting()], ['machine', null])
  d.disk.instead = () => null
  await d.run()
  isIn(d, t)
  assert.equal(d.store.blob('pending').get(), null)
})

test('a new computer joins a team whose log is longer than one connection may bring, and one that brings nothing ends the press', async () => {
  for (const [goesOn, why] of [[true, 'lost'], [true, 'rate_limited'], [false, 'lost']] as const) {
    const { t, ana, g, c } = await acme(2)
    for (let i = 0; i < 14; i++) await t.rekey(ana)
    const { code } = await invitation(g, ana)
    let left = 0
    g.before = async (f) => {
      if (f.type === 'auth') left = goesOn || g.logins.length === 1 ? 3 : 0
      if (f.type === 'log' && left-- <= 0) throw new ServiceError(why)
    }
    const joined = ended(c.entering.join({ code, name: 'Cat', label: 'x' }))
    await c.run(40)
    assert.equal(joined.how, goesOn ? 'in' : 'lost')
    if (goesOn) isIn(c, t)
    else assert.deepEqual([g.logins.length, c.vault.secret().team], [2, null])
  }
})

test('an owner comes back to a team whose log is longer than one connection may bring', async () => {
  for (const why of ['lost', 'rate_limited'] as const) {
    const { t, ana, g, c } = await acme(2)
    for (let i = 0; i < 14; i++) {
      // Each list lacks an earlier key, so that every epoch has to be read
      const had = t.keys[i]
      Object.assign(t.keys, { [i]: null })
      await t.rekey(ana)
      t.keys[i] = had
    }
    let left = 0
    g.before = async (f) => { if (f.type === 'log' && left-- <= 0) throw new ServiceError(why) }
    const code = await operator('owner')
    g.codes.set(code, null)
    const back = ended(c.entering.recover({ code, recovery: P.writeRecovery(t.recovery.first20, t.state.team), label: 'x' }))
    for (let i = 0; i < 30 && back.how !== 'in'; i++) {
      left = 3
      await c.run(1)
    }
    assert.equal(back.how, 'in', why)
    assert.deepEqual(t.keys.map((_, i) => c.team.key(i + 1) !== null), t.keys.map(() => true))
  }
})

test('a long log cut once, and then no connection at all: the press ends', async () => {
  const { t, ana, g, c } = await acme(2)
  for (let i = 0; i < 14; i++) await t.rekey(ana)
  const { code } = await invitation(g, ana)
  let left = 3
  g.before = async (f) => {
    if (f.type === 'auth' && g.logins.length > 1) throw new ServiceError('lost')
    if (f.type === 'log' && left-- <= 0) throw new ServiceError('lost')
  }
  const joined = ended(c.entering.join({ code, name: 'Cat', label: 'x' }))
  await c.run(8)
  assert.deepEqual([joined.how, g.logins.length, c.vault.secret().team], ['lost', 2, null])
})

test('cut after the last page of a long log came, before anything is made: the press goes on', async () => {
  for (const how of ['join', 'recover'] as const) {
    const { t, ana, g, c } = await acme()
    for (let i = 0; i < 6; i++) await t.add('settings', ana, { retentionDays: 30 + i })
    const { code } = await invitation(g, ana)
    const operators = await operator('owner')
    g.codes.set(operators, null)
    // The connection falls while that page is verified
    const append = c.team.append.bind(c.team)
    let cuts = 0
    c.team.append = async (make) => {
      if (cuts++ === 0) {
        // It is told once, and dials again by itself: what the handler throws after that reaches nobody
        Object.assign(c.door, { open: false, why: 'lost', over: true, redial: true })
        await c.entering.line({ state: 'offline', why: 'lost' })
      }
      return append(make)
    }
    const press = ended(how === 'join' ? c.entering.join({ code, name: 'Cat', label: 'x' }) : c.entering.recover({ code: operators, recovery: P.writeRecovery(t.recovery.first20, t.state.team), label: 'x' }))
    await c.run(40)
    assert.deepEqual([press.how, cuts], ['in', 2], how)
  }
})

test('an owner comes back though a long part of the log has no epoch', async () => {
  const { t, ana, g, c } = await acme(2)
  for (let i = 0; i < 12; i++) await t.add('settings', ana, { retentionDays: 30 + i })
  const had = t.keys[0]
  Object.assign(t.keys, { 0: null })
  await t.rekey(ana)
  t.keys[0] = had
  for (let i = 0; i < 12; i++) await t.add('settings', ana, { retentionDays: 60 + i })
  let left = 0
  g.before = async (f) => {
    if (f.type === 'auth') left = 4
    if (f.type === 'log' && left-- <= 0) throw new ServiceError('lost')
  }
  const code = await operator('owner')
  g.codes.set(code, null)
  const back = ended(c.entering.recover({ code, recovery: P.writeRecovery(t.recovery.first20, t.state.team), label: 'x' }))
  await c.run(60)
  assert.equal(back.how, 'in')
  assert.deepEqual(t.keys.map((_, i) => c.team.key(i + 1) !== null), t.keys.map(() => true))
})

test('a press that finds the log of an earlier entry, and no address to dial, ends', async () => {
  const { t, g, ana, c } = await acme()
  const load = c.team.load.bind(c.team)
  // As when the store did not open at the start: the log comes with the press
  c.team.load = async () => {
    await load()
    if (c.entering.inTeam()) (c.team as any).held = { state: t.state, incarnation: 'x', hashes: [], changes: [], said: [], periods: [], bad: [], read: [] }
  }
  c.door.address = false
  const { code } = await invitation(g, ana)
  const press = ended(c.entering.join({ code, name: 'Cat', label: 'x' }))
  await c.run()
  assert.equal(press.how, 'lost')
  assert.equal(c.entering.inTeam(), false)
})

test('records that lost their log are nobody\u2019s, and are not kept beside those of the next team', async () => {
  const { t, g, ana, c } = await acme()
  const other = await AcmeTeam.create(await newMachine())
  const { code } = await invitation(g, ana)
  const load = c.team.load.bind(c.team)
  let first = true
  c.team.load = async () => {
    if (first && c.entering.inTeam()) await c.store.blob<any>('records').put([{ seq: 1, record: other.records[0], at: null }])
    first &&= !c.entering.inTeam()
    await load()
  }
  const press = ended(c.entering.join({ code, name: 'Cat', label: 'x' }))
  await c.run()
  assert.equal(press.how, 'in')
  assert.deepEqual(c.store.blob<any>('records').get().map((r: any) => r.record.payload), t.records.map((r) => r.payload))
})

test('a join made again that the service asks to wait: the connection is told why', async () => {
  const { t, ana, g, c } = await acme(2)
  const { code } = await invitation(g, ana)
  let appends = 0
  g.before = async (f) => { if (f.type === 'append') throw new ServiceError(++appends === 1 ? 'internal' : 'rate_limited', 600) }
  const joined = ended(c.entering.join({ code, name: 'Cat', label: 'x' }))
  for (let n = 0; n < 12 && appends < 2; n++) await c.run(1)
  assert.deepEqual([joined.how, appends, c.door.why], ['waiting', 2, 'rate_limited'])
  g.before = async () => {}
  await c.run(8)
  isIn(c, t)
})

test('a creation that the service asks to wait: it is not posted again before that', async () => {
  const { g, code } = await empty()
  const c = await computer(g)
  let posts = 0
  g.before = async (f) => { if (f.type === '/v1/teams' && ++posts <= 2) throw new ServiceError(posts === 1 ? 'internal' : 'rate_limited', posts === 1 ? null : 600) }
  const made = ended(c.entering.create({ code, ...NEW }))
  await c.run(8)
  assert.deepEqual([made.how, posts, c.waits.slice(0, 2)], ['waiting', 3, [1_000, 600_000]])
  isIn(c, g.team())
})

test('a creation told to wait: a sign in that finds no team does not post it earlier, nor twice', async () => {
  const { g, code } = await empty()
  const c = await computer(g)
  let posts = 0
  g.before = async (f) => { if (f.type === '/v1/teams') throw new ServiceError(++posts === 1 ? 'internal' : 'rate_limited', 600) }
  const made = ended(c.entering.create({ code, ...NEW }))
  for (let n = 0; n < 200 && !c.later.length; n++) await new Promise((r) => setTimeout(r, 2))
  for (let n = 0; n < 3; n++) await c.entering.line({ state: 'offline', why: 'not_found' })
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual([made.how, posts, c.later.length], ['waiting', 1, 1])
})

test('one post of a creation at a time: a sign in that finds no team while it is on its way sends no other', async () => {
  const { g, code } = await empty()
  const c = await computer(g)
  let posts = 0
  let answer = () => {}
  g.before = async (f) => {
    if (f.type !== '/v1/teams') return
    if (++posts === 1) throw new ServiceError('internal')
    if (posts === 2) await new Promise<void>((r) => { answer = r })
  }
  const made = ended(c.entering.create({ code, ...NEW }))
  for (let n = 0; n < 200 && !c.later.length; n++) await new Promise((r) => setTimeout(r, 2))
  c.later.shift()!()
  for (let n = 0; n < 200 && posts < 2; n++) await new Promise((r) => setTimeout(r, 2))
  for (let n = 0; n < 3; n++) await c.entering.line({ state: 'offline', why: 'not_found' })
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual([made.how, posts, c.later.length], ['waiting', 2, 0])
  answer()
  await c.run()
  assert.equal(posts, 2)
  isIn(c, g.team())
})

test('a creation told to wait keeps its time through a restart', async () => {
  const { g, code } = await empty()
  const c = await computer(g)
  let posts = 0
  g.before = async (f) => { if (f.type === '/v1/teams') throw new ServiceError(++posts === 1 ? 'internal' : 'rate_limited', posts === 1 ? null : 600) }
  void c.entering.create({ code, ...NEW }).catch(() => {})
  await c.run(1)
  for (let n = 0; n < 400 && !c.store.blob<any>('pending').get()?.wait; n++) await new Promise((r) => setTimeout(r, 2))
  assert.equal(posts, 2)
  // It is seen before the disk has it: this one ends after every earlier write
  await c.store.table('drafts').remove('none')
  const d = await c.again()
  await d.entering.resume()
  for (let n = 0; n < 400 && d.waits.length === 0; n++) await new Promise((r) => setTimeout(r, 2))
  assert.deepEqual([posts, d.waits.length, d.waits[0] > 590_000 && d.waits[0] <= 600_000, d.entering.waiting()], [2, 1, true, 'create'])
  // A computer whose clock went back waits no longer than it was told
  const kept = d.store.blob<any>('pending')
  await kept.put({ ...kept.get(), wait: { until: Date.now() + 1e12, ms: 600_000 } })
  const e = await d.again()
  await e.entering.resume()
  for (let n = 0; n < 400 && e.waits.length === 0; n++) await new Promise((r) => setTimeout(r, 2))
  assert.deepEqual([posts, e.waits], [2, [600_000]])
  g.before = async () => {}
  await e.run()
  assert.equal(e.entering.waiting(), null)
  assert.equal(e.entering.inTeam(), true)
})

test('an entry refused at its first sign in says the time that the service asked for', async () => {
  const { g, ana, c } = await acme(2)
  const { code } = await invitation(g, ana)
  g.before = async (f) => { if (f.type === 'auth') throw new ServiceError('rate_limited', 300) }
  const joined = ended(c.entering.join({ code, name: 'Cat', label: 'x' }))
  await c.run(2)
  assert.equal(joined.how, 'rate_limited')
  assert.ok(joined.wait !== null && joined.wait > 290 && joined.wait <= 300, String(joined.wait))
})

test('each time that a long entry is told to wait has its own two minutes', async () => {
  const { t, ana, g, c } = await acme(2)
  for (let i = 0; i < 14; i++) await t.rekey(ana)
  const { code } = await invitation(g, ana)
  let left = 0
  g.before = async (f) => {
    if (f.type === 'auth') {
      left = 3
      if ([2, 5].includes(g.logins.length)) throw new ServiceError('rate_limited', 5)
    }
    if (f.type === 'log' && left-- <= 0) throw new ServiceError('rate_limited', 5)
  }
  const joined = ended(c.entering.join({ code, name: 'Cat', label: 'x' }))
  for (let n = 0; n < 200 && c.waits.length < 2; n++) if (!(await c.door.turn())) await new Promise((r) => setTimeout(r, 2))
  assert.deepEqual([joined.how, c.waits], ['open', [120_000, 120_000]])
  // Those of the first one end nothing
  c.later.shift()!()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(joined.how, 'open')
  for (let n = 0; n < 400 && joined.how === 'open'; n++) if (!(await c.door.turn())) await new Promise((r) => setTimeout(r, 2))
  assert.equal(joined.how, 'in')
  c.later.splice(0)
  await c.run(8)
  isIn(c, t)
})

test('a long entry that is told to wait before it goes on keeps what it read, for two minutes', async () => {
  for (const ends of [false, true]) {
    const { t, ana, g, c } = await acme(2)
    for (let i = 0; i < 14; i++) await t.rekey(ana)
    const { code } = await invitation(g, ana)
    let left = 0
    g.before = async (f) => {
      if (f.type === 'auth') {
        left = 3
        if (g.logins.length === 2 || (ends && g.logins.length > 2)) throw new ServiceError('rate_limited', 300)
      }
      if (f.type === 'log' && left-- <= 0) throw new ServiceError('rate_limited', 5)
    }
    const joined = ended(c.entering.join({ code, name: 'Cat', label: 'x' }))
    const turn = async () => { for (let i = 0; i < 100 && !(await c.door.turn()); i++) await new Promise((r) => setTimeout(r, 2)) }
    await turn()
    const read = c.team.state()!.seq
    await turn()
    assert.deepEqual([joined.how, c.team.state()?.seq, c.waits], ['open', read, [120_000]])
    if (ends) {
      await turn()
      assert.equal(c.waits.length, 1)
    }
    if (!ends) await turn()
    // The two minutes: they end only the entry that still waits
    c.later.shift()!()
    await c.run(40)
    assert.equal(joined.how, ends ? 'rate_limited' : 'in')
    // The person is told the time that the service asked for
    if (ends) assert.ok(joined.wait !== null && joined.wait > 290 && joined.wait <= 300, String(joined.wait))
    if (!ends) isIn(c, t)
  }
})

test('the service is restored while an entry waits: its code goes on with the log of now', async () => {
  for (const [kind, shorter] of [['join', false], ['join', true], ['recover', false], ['recover', true]] as const) {
    const ana = await newMachine()
    const t = await AcmeTeam.create(ana)
    const s = service(t)
    const g = gate({ service: s, make: (m) => service(m) })
    const { code } = await invitation(g, ana)
    const owner = await operator('owner')
    g.codes.set(owner, null)
    if (shorter) await t.add('settings', ana, { retentionDays: 40 })
    const c = await computer(g)
    g.before = async (f) => { if (f.type === 'append') throw new ServiceError('internal') }
    const press = kind === 'join' ? c.entering.join({ code, name: 'Ben', label: 'Computer 1' }) : c.entering.recover({ code: owner, recovery: await P.writeRecovery(t.recovery.first20, t.state.team), label: 'Computer 1' })
    void c.run(6)
    assert.equal(await press, 'waiting')
    // No connection is under way when the log goes back
    await c.run(0)
    // What it read may be more than what the service has now
    if (shorter) await t.back(t.state.seq - 1)
    g.incarnation = P.toB64(P.randomBytes(16))
    g.before = async () => {}
    await c.run(30)
    assert.deepEqual([kind, shorter, g.forbade, c.entering.waiting(), c.team.known(), c.team.restoring()], [kind, shorter, [], null, g.incarnation, false])
    assert.equal(c.team.following(), true)
    assert.ok(c.team.me().person)
  }
})

test('a restore loses an entry that was read here and had not ended: its code enters once more', async () => {
  const ana = await newMachine()
  const t = await AcmeTeam.create(ana)
  const g = gate({ service: service(t), make: (m) => service(m) })
  const { code } = await invitation(g, ana)
  const wraps = new Map(g.wraps)
  const seq = t.state.seq
  const c = await computer(g)
  // Its keys are not taken yet
  g.before = async (f) => { if (f.type === 'keys-stored') throw new ServiceError('internal') }
  void c.entering.join({ code, name: 'Ben', label: 'Computer 1' })
  await c.run(6)
  assert.deepEqual([c.entering.waiting(), !!c.team.me().person], ['join', true])
  await t.back(seq)
  for (const [id, w] of wraps) g.wraps.set(id, w)
  g.incarnation = P.toB64(P.randomBytes(16))
  g.before = async () => {}
  await c.run(30)
  assert.deepEqual([c.entering.waiting(), c.team.restoring(), c.team.following(), t.state.persons.length], [null, false, true, 2])
})

test('the service is restored while a recovery waits: the keys that followed are found too', async () => {
  const ana = await newMachine()
  const t = await AcmeTeam.create(ana)
  const g = gate({ service: service(t), make: (m) => service(m) })
  const owner = await operator('owner')
  g.codes.set(owner, null)
  await t.add('settings', ana, { retentionDays: 40 })
  const c = await computer(g)
  g.before = async (f) => { if (f.type === 'append') throw new ServiceError('internal') }
  const press = c.entering.recover({ code: owner, recovery: await P.writeRecovery(t.recovery.first20, t.state.team), label: 'Computer 1' })
  void c.run(6)
  assert.equal(await press, 'waiting')
  // No connection is under way when the log goes back
  await c.run(0)
  await t.back(1)
  await t.rekey(ana)
  g.incarnation = P.toB64(P.randomBytes(16))
  g.before = async () => {}
  await c.run(30)
  assert.equal(c.entering.waiting(), null)
  assert.deepEqual(t.state.epochs.filter((e) => !c.team.key(e.number)), [])
})

for (const offered of ['before it connects', 'a moment later', 'a moment later, but for its own'] as const) test('a restore loses an entry and its invitation: nothing of it is dropped, and it goes on once another computer offered them, ' + offered, async () => {
  const ana = await newMachine()
  const t = await AcmeTeam.create(ana)
  const g = gate({ service: service(t), make: (m) => service(m) })
  const seq = t.state.seq
  const { code } = await invitation(g, ana)
  const wraps = new Map(g.wraps)
  const c = await computer(g)
  g.before = async (f) => { if (f.type === 'keys-stored') throw new ServiceError('internal') }
  void c.entering.join({ code, name: 'Ben', label: 'Computer 1' })
  await c.run(6)
  assert.deepEqual([c.entering.waiting(), !!c.team.me().person], ['join', true])
  const rest = t.records.slice(seq)
  await t.back(seq)
  for (const [id, w] of wraps) g.wraps.set(id, w)
  g.incarnation = P.toB64(P.randomBytes(16))
  g.before = async () => {}
  const offer = async () => { for (const r of offered.endsWith('own') ? rest.slice(0, 1) : rest) await t.keep(r) }
  if (offered === 'before it connects') await offer()
  await c.run(30)
  if (offered !== 'before it connects') { await offer(); await c.run(30) }
  assert.deepEqual([c.entering.waiting(), c.entering.stopped(), c.entering.inTeam(), t.state.persons.length], [null, null, true, 2])
})
