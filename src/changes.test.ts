import '../test-support/no-network'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { write } from '../test-support/acme-mail'
import { acme, plugin, soon, type Plugin, type Service } from '../test-support/acme-plugin'
import { AT, newId, newMachine, type AcmeTeam } from '../test-support/acme-team'
import { HostSays } from '../test-support/fake-host'
import * as P from '../protocol/index'
import type { Act, Press } from './changes'
import { ServiceError, type Ask } from './connection'
import { setWaitForTests, StoreFailed } from './host'

type Code = ServiceError['code']
type Append = Extract<Ask, { type: 'append' }>
const press = (p: Plugin, act: Act, target: string | null = null, more: Partial<Press> = {}) =>
  p.changes.press({ act, target, seen: p.changes.view(act, target), ...more })
const appends = (s: Service) => s.asked.filter((f): f is Append => f.type === 'append')
/** Each answer to that question, in order: `stored` has effect first. Then as usual. */
function answers(s: Service, type: 'append' | 'delete', ...list: (Code | { stored: Code } | (() => Promise<void>))[]) {
  const sent: string[] = []
  s.before = async (f) => {
    if (f.type !== type) return
    sent.push(JSON.stringify(f))
    const a = list.shift()
    if (!a) return
    if (typeof a === 'function') return a()
    if (typeof a === 'string') throw new ServiceError(a)
    const before = s.before
    s.before = async () => {}
    await s.ask(f)
    s.before = before
    throw new ServiceError(a.stored)
  }
  return sent
}
/** The keys of the epochs that the plugin started */
const learn = (t: AcmeTeam, p: Plugin) => t.state.epochs.forEach((e, i) => (t.keys[i] ??= p.team.key(e.number)!))
const nothing = (p: Plugin) => assert.deepEqual([p.changes.waiting(), p.changes.stopped()], [null, null])

test('an invitation: its code opens a connection and every key, and is shown only once the record is there', async () => {
  const { t, ana, s, p } = await acme()
  s.record(await t.rekey(ana))
  await p.resume()
  const { done, invite } = await press(p, 'invite')
  assert.ok(done && invite)
  const shown = p.changes.code(invite)!
  assert.equal(shown.expiresAt, '2026-01-03T00:00:00.000Z')
  const c = await P.readCode(shown.code)
  assert.ok(c.kind === 'invite')
  const keys = await P.inviteKeys(c.secret, t.state.team)
  assert.deepEqual([c.invite, c.team, t.state.invites.at(-1)!.key], [invite, t.state.team, keys.sign.pub])
  const { wrap } = appends(s)[0]
  const plain = await P.open(keys.wrap, P.fromB64(wrap!.nonce), P.fromB64(wrap!.ct), P.aad.invite(t.state.team, invite, 2))
  assert.deepEqual(await P.unpackKeys(plain, t.state.epochs.map((e) => e.check)), t.keys)
  nothing(p)
  assert.ok(![...p.data.values()].join().includes(shown.code.slice(12, 40)))
  // Kept until it was shown, then only while the plugin runs
  assert.equal((await p.again()).changes.code(invite)?.code, shown.code)
  await p.changes.shown(invite)
  assert.equal(p.changes.code(invite)?.code, shown.code)
  assert.equal((await p.again()).changes.code(invite), null)
  await press(p, 'cancel', invite)
  assert.deepEqual([P.openInvites(t.state), p.changes.code(invite)], [[], null])
})

test('a code for a computer lasts 15 minutes for oneself, and 48 hours for a person who has none', async () => {
  const { t, ana, ben, s, p } = await acme()
  const a = await press(p, 'computer', ana.person)
  assert.equal(p.changes.code(a.invite!)?.expiresAt, '2026-01-01T00:15:00.000Z')
  assert.equal((await P.readCode(p.changes.code(a.invite!)!.code)).kind, 'machine')
  await assert.rejects(press(p, 'computer', ben.person), P.Refused)
  await press(p, 'turn-off', ben.id)
  const b = await press(p, 'computer', ben.person)
  assert.equal(p.changes.code(b.invite!)?.expiresAt, '2026-01-03T00:00:00.000Z')
  assert.deepEqual(t.state.invites.at(-1)!.person, ben.person)
  void s
})

test('removing a person, turning off a computer, a role, the period: a new epoch where it must be, held by those who stay', async () => {
  const { t, ana, ben, cat, s, p } = await acme()
  const b = await plugin(ben, s)
  await b.resume()
  const epochs = () => t.state.epochs.length
  await press(p, 'owner', ben.person)
  assert.deepEqual([epochs(), t.state.persons[1].role, p.recovery.pending()], [1, 'owner', null])
  await press(p, 'member', ben.person)
  const first = p.recovery.pending()!
  assert.deepEqual([epochs(), t.state.persons[1].role], [2, 'member'])
  assert.equal((await P.recoveryKeys(P.readRecovery(first).first20)).sign.pub, t.state.recoveryKeys.sign)
  await press(p, 'remove', cat.person)
  assert.deepEqual([epochs(), t.state.persons[2].to, p.recovery.pending()], [3, t.state.seq, first])
  await press(p, 'owner', ben.person)
  await b.resume()
  assert.deepEqual([b.team.key(3), b.team.warnings()], [p.team.key(3), []])
  assert.ok(p.team.key(3))
  await press(p, 'remove', ben.person)
  assert.notEqual(p.recovery.pending(), first)
  const last = await P.readRecord(t.records.at(-1))
  assert.ok(last.record.type === 'remove' && last.record.epoch.wraps.length === 1)
  await p.changes.preview(60)
  await press(p, 'retention', null, { days: 60 })
  assert.equal(t.state.retentionDays, 60)
  await press(p, 'retention', null, { days: null })
  assert.equal(t.state.retentionDays, null)
  nothing(p)
  void ana
})

test('a member turns off their own other computer, and nothing else', async () => {
  const { t, ben, cat, s } = await acme()
  const other = await t.join(ben, 'Ben', await newMachine(ben.person))
  const b = await plugin(ben, s)
  await b.resume()
  for (const [act, target] of [['remove', cat.person], ['owner', cat.person], ['invite', null], ['recovery', null], ['repair', null], ['delete-team', null], ['turn-off', cat.id]] as const)
    await assert.rejects(press(b, act, target), { why: 'owner' }, act)
  await assert.rejects(press(b, 'turn-off', ben.id), P.Refused, 'the one in use')
  assert.equal(appends(s).length, 0)
  await press(b, 'turn-off', other.id)
  assert.equal(t.state.machines.at(-1)!.to, t.state.seq)
  const { invite } = await press(b, 'computer', ben.person)
  await press(b, 'cancel', invite)
  assert.deepEqual(P.openInvites(t.state), [])
})

test('the last owner neither leaves nor steps down: no record is made', async () => {
  const { ana, s, p } = await acme()
  for (const [act, target] of [['remove', ana.person], ['member', ana.person], ['turn-off', ana.id], ['owner', newId()], ['cancel', newId()]] as const)
    await assert.rejects(press(p, act, target), act)
  assert.deepEqual([appends(s).length, p.store.blob('change').get()], [0, null])
})

test('the recovery code is changed, and the team key repaired', async () => {
  const { t, ana, s, p } = await acme()
  await press(p, 'recovery')
  const one = p.recovery.pending()!
  assert.equal((await P.recoveryKeys(P.readRecovery(one).first20)).sign.pub, t.state.recoveryKeys.sign)
  learn(t, p)
  await p.mail.event(s.record(await t.rekey(ana, ana.id)))
  assert.equal(p.team.warnings()[0].kind, 'bad_key')
  await press(p, 'repair')
  assert.deepEqual([p.team.warnings().map((w) => w.repaired), p.recovery.pending()], [[true], one])
  assert.ok(p.team.key(t.state.epochs.length))
})

test('a shorter period only after its count was shown', async () => {
  const { t, s, p } = await acme()
  const days: number[] = []
  const ask = (p.changes as any).ask
  ;(p.changes as any).ask = async (f: any, a: string) => (f.type === 'retention-preview' ? (days.push(f.days), { type: 'count', n: 1, count: 7 }) : ask(f, a))
  await assert.rejects(press(p, 'retention', null, { days: 60 }), { why: 'changed' })
  assert.equal(await p.changes.preview(60), 7)
  await assert.rejects(press(p, 'retention', null, { days: 40 }), { why: 'changed' })
  await assert.rejects(press(p, 'retention', null, { days: 29 }), P.Refused)
  await press(p, 'retention', null, { days: 60 })
  await press(p, 'retention', null, { days: 90 })
  assert.deepEqual([t.state.retentionDays, days, appends(s).length], [90, [60], 2])
})

const ACTS = ['invite', 'remove', 'turn-off', 'member', 'recovery', 'retention', 'delete-team'] as const
async function ready(act: Act) {
  const w = await acme()
  if (act === 'member') {
    await press(w.p, 'owner', w.ben.person)
    w.s.asked.length = 0
  }
  if (act === 'retention') await w.p.changes.preview(60)
  const target = act === 'remove' || act === 'member' ? w.ben.person : act === 'turn-off' ? w.ben.id : null
  return { ...w, go: () => press(w.p, act, target, act === 'retention' ? { days: 60 } : {}), target }
}

test('internal twice, then done: the same bytes, not done before, one at a time, a restart in between', async () => {
  for (const act of ACTS) for (const restart of [false, true]) {
    const { t, s, p, go, target } = await ready(act)
    const seq = t.state.seq
    const sent = answers(s, 'append', 'internal', 'lost')
    const was = p.recovery.pending()
    const { done, invite } = await go()
    assert.equal(done, false, act)
    assert.deepEqual([p.changes.waiting(), p.recovery.pending()], [{ act, target }, was])
    if (invite) assert.equal(p.changes.code(invite), null)
    await assert.rejects(press(p, 'invite'), { why: 'busy' })
    await p.changes.run()
    assert.deepEqual([t.state.seq, p.changes.waiting()?.act], [seq, act])
    let x = p
    if (restart) {
      x = await p.again()
      await x.resume()
      assert.equal(x.changes.waiting()?.act, act)
    }
    await x.changes.run()
    assert.deepEqual([sent.length, new Set(sent).size, t.state.seq], [3, 1, seq + 1], act)
    nothing(x)
    if (invite) assert.ok(x.changes.code(invite))
    if (act === 'member' || act === 'recovery') assert.ok(x.recovery.pending() && x.recovery.pending() !== was)
  }
})

test('stored with an answer that is lost: found in the log, and nothing is sent again', async () => {
  for (const act of ACTS) {
    const { t, s, p, go } = await ready(act)
    const sent = answers(s, 'append', { stored: 'internal' })
    const seq = t.state.seq
    await go()
    await p.changes.run()
    assert.deepEqual([sent.length, t.state.seq], [1, seq + 1], act)
    nothing(p)
  }
})

test('stopped when another record took its place: which sentence depends on the role of whoever pressed', async () => {
  for (const [how, why] of [['other', 'changed'], ['role', 'owner']] as const) {
    const { t, ana, ben, cat, s, p } = await acme()
    await press(p, 'owner', ben.person)
    const sent = answers(s, 'append', 'internal')
    await press(p, 'recovery')
    const kept = p.store.blob<{ code: string }[]>('recovery').get()!
    await t.keep(how === 'role' ? await (async () => { const { epoch } = await t.epoch(); await t.newRecovery(); return t.signed('role', ben, { person: ana.person, role: 'member', epoch, recoveryKeys: t.recovery.pubs }) })() : await t.signed('role', ben, { person: cat.person, role: 'owner' }))
    await p.changes.run()
    assert.deepEqual([sent.length, p.changes.waiting(), p.changes.stopped()], [1, null, { act: 'recovery', target: null, why }])
    assert.equal(p.recovery.pending(), null)
    assert.equal(kept.length, 1)
    await p.changes.dismiss()
    nothing(p)
    if (how === 'other') await press(p, 'recovery')
  }
})

test('a refusal ends a change that was kept, and its code stays until another record holds its place', async () => {
  const { t, s, p } = await acme()
  const sent = answers(s, 'append', 'internal', 'clock')
  const { invite } = await press(p, 'invite')
  await p.changes.run()
  assert.deepEqual([sent.length, p.changes.waiting(), p.changes.stopped()?.why, p.changes.code(invite!)], [2, null, 'clock', null])
  // It took effect after all
  const { record } = appends(s).at(-1) ?? JSON.parse(sent[0])
  await t.keep(record)
  await p.team.catchUp()
  assert.ok(p.changes.code(invite!))
})

test('what was never taken is not kept: no connection, restoring, too many, or a disk that fails', async () => {
  const { t, s, p } = await acme()
  const seq = t.state.seq
  for (const code of ['restoring', 'rate_limited', 'limit_reached', 'clock', 'forbidden'] as const) {
    answers(s, 'append', code)
    await assert.rejects(press(p, 'invite'), { code })
    nothing(p)
  }
  s.before = async () => {}
  p.time.connected = false
  await assert.rejects(press(p, 'invite'), { code: 'lost' })
  p.time.connected = true
  p.disk.instead = (m: string, key: string) => (m === 'set' && key.startsWith('change/') ? new HostSays('action_failed') : null)
  s.asked.length = 0
  await assert.rejects(press(p, 'invite'), StoreFailed)
  p.disk.instead = () => null
  await p.changes.run()
  assert.deepEqual([appends(s).length, t.state.seq], [0, seq])
  nothing(p)
})

test('another record at the first try: checked again, and signed once more in the new place', async () => {
  const { t, ana, ben, cat, s, p } = await acme()
  answers(s, 'append', async () => void (await t.add('settings', ana, { retentionDays: 90 })))
  assert.equal((await press(p, 'remove', cat.person)).done, true)
  assert.equal(t.state.persons[2].to, t.state.seq)
  // The person it touches changed: nothing more is made
  answers(s, 'append', async () => void (await t.add('role', ana, { person: ben.person, role: 'owner' })))
  const seq = t.state.seq
  await assert.rejects(press(p, 'remove', ben.person), { why: 'changed' })
  assert.equal(t.state.seq, seq + 1)
  nothing(p)
  s.before = async () => {}
  await press(p, 'remove', ben.person)
  // Twice
  const twice = async () => void (await t.add('settings', ana, { retentionDays: t.state.retentionDays! + 1 }))
  answers(s, 'append', twice, twice)
  await assert.rejects(press(p, 'recovery'), { why: 'changed' })
  nothing(p)
  assert.equal(p.recovery.pending() === null, false)
})

test('what was on the screen is what is pressed: an entry that changed refuses it', async () => {
  const { t, ana, ben, s, p } = await acme()
  const seen = { person: p.changes.view('remove', ben.person), off: p.changes.view('turn-off', ben.id), days: p.changes.view('retention', null) }
  await t.add('settings', ana, { retentionDays: 90 })
  await t.join(ben, 'Ben', await newMachine(ben.person))
  await p.team.catchUp()
  await assert.rejects(p.changes.press({ act: 'remove', target: ben.person, seen: seen.person }), { why: 'changed' })
  await assert.rejects(p.changes.press({ act: 'turn-off', target: ben.id, seen: seen.off }), { why: 'changed' }, 'it was the last one')
  await assert.rejects(p.changes.press({ act: 'retention', target: null, days: 200, seen: seen.days }), { why: 'changed' })
  assert.equal(appends(s).length, 0)
})

test('the team is not deleted by a card that showed another number of people', async () => {
  const { t, ana, cat, s, p } = await acme()
  const joins = async () => { await t.join(ana, 'Dan', await newMachine()) }
  const before = p.changes.view('delete-team', null)
  await joins()
  await p.team.catchUp()
  await assert.rejects(p.changes.press({ act: 'delete-team', target: null, seen: before }), { why: 'changed' }, 'one more')
  const more = p.changes.view('delete-team', null)
  await t.remove(ana, { persons: [cat.person] })
  await p.team.catchUp()
  await assert.rejects(p.changes.press({ act: 'delete-team', target: null, seen: more }), { why: 'changed' }, 'one less')
  assert.equal(appends(s).length, 0)
  // Someone joins between the press and its record
  answers(s, 'append', joins)
  await assert.rejects(press(p, 'delete-team'), { why: 'changed' })
  assert.equal(t.state.deleted, false)
  nothing(p)
  // A new computer changes nothing that the card shows
  const same = p.changes.view('delete-team', null)
  await t.join(ana, 'Ana', await newMachine(ana.person))
  await p.team.catchUp()
  assert.equal(p.changes.view('delete-team', null), same)
  assert.equal((await press(p, 'delete-team')).done, true)
})

test('two presses at once are one', async () => {
  const { s, p } = await acme()
  const both = await Promise.all([press(p, 'invite').then(() => 'done'), press(p, 'invite').catch((e) => e.why)])
  assert.deepEqual([both, appends(s).length], [['done', 'busy'], 1])
})

const who = (p: { changes: { cancelled(): { kind: string; person: string | null }[] } }) => p.changes.cancelled().map(({ kind, person }) => ({ kind, person }))
test('the invitations that an epoch of mine cancelled are told until dismissed; so are those that I made', async () => {
  const { t, ana, ben, cat, p } = await acme()
  await press(p, 'invite')
  await press(p, 'computer', ana.person)
  assert.deepEqual(who(p), [])
  await press(p, 'remove', cat.person)
  const told = [{ kind: 'member', person: null }, { kind: 'machine', person: ana.person }]
  assert.deepEqual([who(p), who(await p.again())], [told, told])
  await p.changes.dismissCancelled()
  assert.deepEqual([who(p), who(await p.again())], [[], []])
  await press(p, 'owner', ben.person)
  await press(p, 'invite')
  learn(t, p)
  await t.rekey(ben)
  await p.team.catchUp()
  // Ana made it, Ben cancelled it, and Cat has no part in it
  assert.deepEqual(who(p), [{ kind: 'member', person: null }])
  await p.changes.dismissCancelled()
  assert.deepEqual(who(p), [])
  await press(p, 'invite')
  await press(p, 'recovery')
  assert.equal(p.changes.cancelled().length, 1)
})

test('deleting a message for both: not done before its answer, and tried again after a restart', async () => {
  const { t, ana, ben, s, p } = await acme()
  const mine = async () => {
    const m = await write(t, ana, ben.person)
    await p.mail.sent(m.wire, (s.message(m) as any).event, AT)
    return m.id
  }
  const a = await mine()
  const sent = answers(s, 'delete', 'internal', 'lost')
  assert.equal((await press(p, 'delete-message', a)).done, false)
  assert.deepEqual([p.changes.waiting(), p.mail.item(a)?.id], [{ act: 'delete-message', target: a }, a])
  await p.changes.run()
  const q = await p.again()
  await q.resume()
  await q.changes.run()
  assert.deepEqual([sent.length, q.mail.item(a)], [3, null])
  nothing(q)
  // Not mine, and what is not here
  const theirs = await write(t, ben, ana.person)
  await p.mail.event(s.message(theirs))
  await assert.rejects(press(q, 'delete-message', theirs.id))
  await assert.rejects(press(q, 'delete-message', newId()))
  nothing(q)
  assert.equal(sent.length, 3)
  // Stored, its answer lost, and by then the service has it no more
  await q.resume()
  const b = await mine()
  await q.resume()
  answers(s, 'delete', { stored: 'lost' }, 'not_found')
  await press(q, 'delete-message', b)
  await q.resume()
  await q.changes.run()
  assert.equal(q.mail.item(b), null)
  nothing(q)
})

test('deleted here, and the service had lost it: who may still have it is told until dismissed, a restart included', async () => {
  const { t, ana, ben, s, p } = await acme()
  const id = await mine(t, ana, ben.person, s, p)
  answers(s, 'delete', 'not_found')
  assert.equal((await press(p, 'delete-message', id)).done, true)
  assert.deepEqual([p.mail.item(id), p.mail.missed()], [null, [{ id, to: ben.person }]])
  const q = await p.again()
  await q.mail.sweep()
  assert.deepEqual(q.mail.missed(), [{ id, to: ben.person }])
  await q.mail.dismissMissed(id)
  assert.deepEqual([q.mail.missed(), (await q.again()).mail.missed()], [[], []])
  // One that it deleted, or whose time came, is said of nobody
  const other = await mine(t, ana, ben.person, s, p)
  await press(p, 'delete-message', other)
  assert.deepEqual(p.mail.missed().filter((x) => x.id === other), [])
  const old = await mine(t, ana, ben.person, s, p)
  ;(p.mail as any).expired = () => true
  answers(s, 'delete', 'not_found')
  await press(p, 'delete-message', old)
  assert.deepEqual(p.mail.missed().filter((x) => x.id === old), [])
})

test('while something waits it is tried by itself, less and less often, and never twice at once', async () => {
  const { s, p } = await acme()
  const sent = answers(s, 'append', ...Array<Code>(5).fill('internal'))
  await press(p, 'invite')
  for (let i = 2; i <= 6; i++) {
    assert.equal(p.timers.length, 1)
    p.timers.shift()!()
    for (let n = 0; n < 200 && (sent.length < i || (i < 6 ? p.timers.length < 1 : p.changes.waiting())); n++) await soon(5)
    assert.equal(sent.length, i)
  }
  nothing(p)
  assert.equal(p.timers.length, 0)
})

test('with no key of the epoch in force nobody is invited', async () => {
  const { t, ana, s, p } = await acme()
  await p.mail.event(s.record(await t.rekey(ana, ana.id)))
  await assert.rejects(press(p, 'invite'), { why: 'no_key' })
  assert.equal(appends(s).length, 0)
})

test("each computer's last connection, as the service says it, for those in the log", async () => {
  const { ana, ben, p } = await acme()
  ;(p.changes as any).ask = async () => ({ type: 'machines', n: 1, machines: [{ id: ana.id, label: 'x', lastSeen: null }, { id: ben.id, label: 'x', lastSeen: AT }, { id: newId(), label: 'x', lastSeen: AT }] })
  assert.deepEqual(await p.changes.lastSeen(), { [ana.id]: null, [ben.id]: AT })
})

test('a press that never left leaves nothing waiting: another service in between, no connection, or an entry not done', async () => {
  const { t, ana, ben, s, p } = await acme()
  const blob = p.store.blob('change')
  const put = blob.put
  blob.put = async (v) => { await put.call(blob, v); if (v) p.hello(newId()) }
  await assert.rejects(press(p, 'invite'), { code: 'lost' })
  blob.put = put
  nothing(p)
  p.hello()
  await p.resume()
  const m = await write(t, ana, ben.person)
  await p.mail.sent(m.wire, (s.message(m) as any).event, AT)
  p.time.connected = false
  s.asked.length = 0
  await assert.rejects(press(p, 'delete-message', m.id), { code: 'lost' })
  p.time.connected = true
  nothing(p)
  await p.store.blob('pending').put({ kind: 'join' })
  await assert.rejects(press(p, 'invite'), { why: 'busy' })
  assert.deepEqual(s.asked, [])
})

test('deleted by the service, and the disk fails after it: not done here until it is', async () => {
  const { t, ana, ben, s, p } = await acme()
  const m = await write(t, ana, ben.person)
  await p.mail.sent(m.wire, (s.message(m) as any).event, AT)
  p.disk.instead = (method: string, key: string) => (method === 'delete' && key.startsWith('messages/') ? new HostSays('action_failed') : null)
  assert.equal((await press(p, 'delete-message', m.id)).done, false)
  assert.equal(p.changes.waiting()?.target, m.id)
  p.disk.instead = () => null
  await p.changes.run()
  nothing(p)
  assert.equal(p.mail.item(m.id), null)
})

test('refused, and the disk cannot forget it: it is not sent in this run', async () => {
  const { s, p } = await acme()
  answers(s, 'append', async () => {
    p.disk.instead = (_: string, key: string) => (key.startsWith('change/') ? new HostSays('action_failed') : null)
    throw new ServiceError('rate_limited')
  })
  await assert.rejects(press(p, 'invite'), { code: 'rate_limited' })
  nothing(p)
  p.disk.instead = () => null
  const n = appends(s).length
  await p.changes.run()
  assert.equal(appends(s).length, n)
})

test('an invitation that had expired was not cancelled, and a code that opens nothing is forgotten', async () => {
  const { t, ana, cat, s, p } = await acme()
  await press(p, 'computer', ana.person)
  p.time.ms = 20 * 60_000
  await press(p, 'remove', cat.person)
  assert.deepEqual(who(p), [])
  const codes = () => p.store.blob<{ codes: unknown[] }>('change').get()?.codes.length ?? 0
  learn(t, p)
  answers(s, 'append', 'internal', 'clock')
  await press(p, 'invite')
  await p.changes.run()
  assert.equal(codes(), 1)
  await t.add('settings', ana, { retentionDays: 90 })
  await p.team.catchUp()
  await press(p, 'invite')
  assert.equal(codes(), 1, 'only the new one')
})

test('the waits grow from a second to a minute, are as long as the service asks, and start again', async () => {
  const { s, p } = await acme()
  const waits: number[] = []
  let due: (() => void)[] = []
  ;(p.changes as any).after = (ms: number, run: () => void) => { waits.push(ms); due.push(run) }
  const go = async () => { const d = due; due = []; for (const f of d) f(); for (let n = 0; n < 200 && !due.length && (p.changes.waiting() || (p.changes as any).busy); n++) await soon(5) }
  s.before = async (f) => { if (f.type === 'append') throw new ServiceError('internal') }
  await press(p, 'invite')
  await p.changes.run()
  assert.equal(waits.length, 1, 'one at a time')
  for (let i = 0; i < 8; i++) await go()
  assert.deepEqual([waits.slice(0, 3), waits.at(-1)], [[1_000, 2_000, 4_000], 60_000])
  s.before = async (f) => { if (f.type === 'append') throw new ServiceError('rate_limited', 300) }
  await go()
  assert.equal(waits.at(-1), 300_000)
  s.before = async () => {}
  await go()
  nothing(p)
  waits.length = 0
  s.before = async (f) => { if (f.type === 'append') throw new ServiceError('internal') }
  await press(p, 'invite')
  assert.deepEqual(waits, [1_000])
})

const failing = (p: Plugin, on: boolean) => { p.disk.instead = (m, k) => (on && m !== 'get' && k.startsWith('change/') ? new HostSays('action_failed') : null) }
const mine = async (t: AcmeTeam, ana: Awaited<ReturnType<typeof newMachine>>, to: string, s: Service, p: Plugin) => {
  const m = await write(t, ana, to)
  await p.mail.sent(m.wire, s.message(m).event, AT)
  return m.id
}

test('told that it failed: no restart sends it, whatever the disk did', async () => {
  for (const act of ['remove', 'delete-team', 'invite', 'recovery', 'delete-message'] as const) {
    const { t, ana, ben, s, p } = await acme()
    const target = act === 'remove' ? ben.person : act === 'delete-message' ? await mine(t, ana, ben.person, s, p) : null
    s.before = async (f) => {
      if (!['append', 'delete'].includes(f.type)) return
      failing(p, true)
      throw new ServiceError('rate_limited', 5)
    }
    await assert.rejects(press(p, act, target), { code: 'rate_limited' })
    failing(p, false)
    s.before = async () => {}
    s.asked.length = 0
    const q = await p.again()
    await q.resume()
    for (let i = 0; i < 2; i++) await q.changes.run()
    assert.deepEqual([s.asked.filter((f) => f.type === 'append' || f.type === 'delete').length, q.changes.waiting()], [0, null], act)
    if (act === 'delete-message') assert.ok(q.mail.item(target as string))
  }
})

test('a write that failed and yet took effect, at once or late: the person was told no, and nothing leaves', async () => {
  for (const how of ['at once', 'and nothing after', 'late'] as const) {
    const { ben, s, p } = await acme()
    let hit = 0
    if (how === 'late') setWaitForTests(20)
    if (how === 'late') p.disk.late = (_, k) => (k === 'change/0' && !hit++ ? soon(50).then(() => {}) : null)
    else p.disk.although = (_, k) => (k === 'change/0' && !hit++ ? new HostSays('action_failed') : null)
    if (how === 'and nothing after') p.disk.instead = (m) => (hit && m !== 'get' ? new HostSays('action_failed') : null)
    try {
      await assert.rejects(press(p, 'remove', ben.person), StoreFailed)
      await soon(how === 'late' ? 80 : 1)
    } finally {
      setWaitForTests(null)
    }
    p.disk.although = () => null
    p.disk.instead = () => null
    const q = await p.again()
    await q.resume()
    await q.changes.run()
    assert.equal(appends(s).length, 0, how)
  }
})

test('one that was kept ends only once the disk says so, and why is still told after a restart', async () => {
  const { t, ben, s, p } = await acme()
  answers(s, 'append', 'internal', async () => { failing(p, true); throw new ServiceError('limit_reached') })
  assert.equal((await press(p, 'remove', ben.person)).done, false)
  await p.changes.run()
  assert.deepEqual([p.changes.waiting()?.act, p.changes.stopped()], ['remove', null], 'not told before it is so')
  const sent = appends(s).length
  await p.changes.run()
  assert.equal(appends(s).length, sent, 'nor sent again')
  failing(p, false)
  p.timers.splice(0).forEach((f) => f())
  for (let n = 0; n < 200 && p.changes.waiting(); n++) await soon(5)
  const why = { act: 'remove', target: ben.person, why: 'limit_reached' }
  assert.deepEqual([p.changes.waiting(), p.changes.stopped()], [null, why])
  const q = await p.again()
  await q.resume()
  await q.changes.run()
  assert.deepEqual([q.changes.waiting(), q.changes.stopped(), t.state.persons[1].to], [null, why, null])
  await q.changes.dismiss()
  assert.deepEqual([q.changes.stopped(), (await q.again()).changes.stopped()], [null, null])
})

test('stopped before its first answer: a restart looks for it in the log, and does not send it', async () => {
  for (const stored of [false, true]) {
    const { t, ben, s, p } = await acme()
    let data = new Map<string, string>()
    answers(s, 'append', async () => {
      data = new Map(p.data)
      if (stored) { s.before = async () => {}; await s.ask({ type: 'append', record: p.store.blob<any>('change').get().waiting.record }) }
      throw new ServiceError('lost')
    })
    await press(p, 'remove', ben.person)
    s.asked.length = 0
    const q = await p.again({ data })
    await q.resume()
    await q.changes.run()
    assert.deepEqual([appends(s).length, q.changes.waiting()], [0, null])
    assert.deepEqual([q.changes.stopped()?.why, t.state.persons[1].to !== null], stored ? [undefined, true] : ['lost', false])
  }
})

test('done as soon as its record, or the event of its message, came: another change may start', async () => {
  const { t, ben, s, p } = await acme()
  answers(s, 'append', 'internal')
  await press(p, 'remove', ben.person)
  const { record } = p.store.blob<any>('change').get().waiting
  await t.keep(record)
  await p.mail.event(s.record(record))
  assert.equal(p.changes.waiting(), null)
  learn(t, p)
  assert.ok((await press(p, 'invite')).done)
  const b = await acme()
  const id = await mine(b.t, b.ana, b.ben.person, b.s, b.p)
  answers(b.s, 'delete', 'internal')
  await press(b.p, 'delete-message', id)
  await b.p.mail.event(b.s.drop(id) as never)
  assert.equal(b.p.changes.waiting(), null)
  assert.ok((await press(b.p, 'invite')).done)
})

test('a long wait of one change is not the wait of the next', async () => {
  const { s, p } = await acme()
  answers(s, 'append', 'internal', async () => { throw new ServiceError('rate_limited', 86_400) })
  await press(p, 'invite')
  await p.changes.run()
  await p.changes.run()
  assert.equal(p.changes.waiting(), null)
  p.timers.length = 0
  answers(s, 'append', 'internal')
  await press(p, 'invite')
  assert.equal(p.timers.length, 1)
  p.timers.splice(0).forEach((f) => f())
  for (let n = 0; n < 200 && p.changes.waiting(); n++) await soon(5)
  assert.equal(p.changes.waiting(), null)
})

test('a message pressed again after a refusal that the disk kept: it is shown, and tried', async () => {
  const { t, ana, ben, s, p } = await acme()
  const id = await mine(t, ana, ben.person, s, p)
  answers(s, 'delete', async () => { failing(p, true); throw new ServiceError('rate_limited', 1) }, 'internal')
  await assert.rejects(press(p, 'delete-message', id), { code: 'rate_limited' })
  failing(p, false)
  assert.equal((await press(p, 'delete-message', id)).done, false)
  assert.equal(p.changes.waiting()?.act, 'delete-message')
  await p.changes.run()
  assert.deepEqual([p.changes.waiting(), p.mail.item(id)], [null, null])
  await assert.rejects(p.changes.press({ act: 'delete-message', target: id, seen: 'other' }), { why: 'changed' })
})

test('a period needs its number, and each shorter one its own count', async () => {
  const { t, p } = await acme()
  await assert.rejects(press(p, 'retention'), P.Refused)
  assert.equal(t.state.retentionDays, 365)
  await p.changes.preview(60)
  await press(p, 'retention', null, { days: 60 })
  await press(p, 'retention', null, { days: null })
  await assert.rejects(press(p, 'retention', null, { days: 60 }), { why: 'changed' })
})

test('refused, and yet in the log: it is done', async () => {
  const { t, s, p } = await acme()
  answers(s, 'append', { stored: 'forbidden' })
  assert.ok((await press(p, 'recovery')).done)
  assert.equal((await P.recoveryKeys(P.readRecovery(p.recovery.pending()!).first20)).sign.pub, t.state.recoveryKeys.sign)
})

test('whoever made an invitation is told that the epoch of another cancelled it; a code that expired is not shown', async () => {
  const { t, ben, p } = await acme()
  await press(p, 'owner', ben.person)
  const { invite } = await press(p, 'invite')
  assert.ok(p.changes.code(invite!))
  const { clock } = p
  const now = clock.now.bind(clock)
  clock.now = () => '2026-01-03T00:00:00.000Z'
  assert.equal(p.changes.code(invite!), null)
  clock.now = now
  await t.rekey(ben)
  await p.team.catchUp()
  assert.deepEqual(who(p), [{ kind: 'member', person: null }])
})

const tick = async (p: Plugin) => { for (const f of p.timers.splice(0)) f(); await soon(60) }

test('a message whose deletion failed twice, the second time for want of the disk, is never deleted by itself', async () => {
  for (const code of ['rate_limited', 'restoring'] as const) for (const heal of [false, true]) {
    const { t, ana, ben, s, p } = await acme()
    const m = await write(t, ana, ben.person)
    await p.mail.sent(m.wire, s.message(m).event, AT)
    s.before = async (f) => { if (f.type === 'delete') { failing(p, true); throw new ServiceError(code, 1) } }
    await assert.rejects(press(p, 'delete-message', m.id), { code })
    s.before = async () => {}
    await assert.rejects(press(p, 'delete-message', m.id), StoreFailed)
    const n = s.count('delete')
    if (heal) failing(p, false)
    for (let i = 0; i < 3; i++) await tick(p)
    await p.changes.run()
    assert.deepEqual([s.count('delete'), p.mail.item(m.id)?.id, p.changes.waiting()], [n, m.id, null], code + heal)
    failing(p, false)
    const q = await p.again()
    await q.resume()
    await q.changes.run()
    assert.deepEqual([s.count('delete'), q.mail.item(m.id)?.id], [n, m.id])
  }
})

test('a deletion not done yet goes on after its message left this computer for want of room', async () => {
  for (const restart of [false, true]) {
    const { t, ana, ben, s, p } = await acme()
    const m = await write(t, ana, ben.person)
    await p.mail.sent(m.wire, s.message(m).event, AT)
    answers(s, 'delete', 'internal')
    assert.equal((await press(p, 'delete-message', m.id)).done, false)
    await p.store.messages.remove(m.id)
    const q = restart ? await p.again() : p
    if (restart) await q.resume()
    const w = { act: 'delete-message', target: m.id }
    assert.deepEqual(q.changes.waiting(), w)
    await assert.rejects(press(q, 'invite'), { why: 'busy' })
    await q.changes.run()
    assert.equal(s.count('delete'), 1, 'the first was refused before it was counted')
    nothing(q)
  }
})

test('one count is good for one press, whatever another owner set meanwhile', async () => {
  const { t, ben, s, p } = await acme()
  await press(p, 'owner', ben.person)
  answers(s, 'append')
  const ask = s.before
  s.before = async (f) => ask(f)
  await p.changes.preview(60)
  await press(p, 'retention', null, { days: 60 })
  s.record(await t.add('settings', ben, { retentionDays: 300 }))
  await p.team.catchUp()
  await assert.rejects(press(p, 'retention', null, { days: 60 }), { why: 'changed' })
  assert.equal(t.state.retentionDays, 300)
})

test('a code that expired is not shown before the service says the time either', async () => {
  const { p } = await acme()
  const { invite } = await press(p, 'invite')
  const q = await p.again()
  q.clock.now = () => null
  assert.ok(q.changes.code(invite!))
  p.time.ms = 72 * 3_600_000
  assert.ok(q.clock.atLeast())
  assert.equal(q.changes.code(invite!), null)
})

test('told that it stopped, and then in the log after all: it is told no more', async () => {
  const { t, ben, s, p } = await acme()
  const sent = answers(s, 'append', 'internal', 'clock')
  await press(p, 'remove', ben.person)
  await p.changes.run()
  assert.deepEqual(p.changes.stopped(), { act: 'remove', target: ben.person, why: 'clock' })
  await t.keep(JSON.parse(sent[0]).record)
  await p.team.catchUp()
  nothing(p)
})

test('when the disk cannot keep that it was told, this run still goes on with it', async () => {
  const { ben, s, p } = await acme()
  const sent = answers(s, 'append', async () => { failing(p, true); throw new ServiceError('internal') })
  assert.equal((await press(p, 'remove', ben.person)).done, false)
  failing(p, false)
  await p.changes.run()
  assert.deepEqual([sent.length, new Set(sent.map((x) => JSON.parse(x).record.payload)).size], [2, 1])
  nothing(p)
})

test('while the disk refuses the end of a change it is tried less and less often', async () => {
  const { ben, s, p } = await acme()
  const waits: number[] = []
  const due: (() => void)[] = []
  ;(p.changes as any).after = (ms: number, run: () => void) => { waits.push(ms); due.push(run) }
  answers(s, 'append', 'internal', async () => { failing(p, true); throw new ServiceError('clock') })
  await press(p, 'remove', ben.person)
  for (let i = 0; i < 6; i++) { for (const f of due.splice(0)) f(); await soon(40) }
  assert.deepEqual(waits.slice(-3).map((ms, i, all) => i === 0 || ms === 2 * all[i - 1]), [true, true, true], waits.join())
})

test('the timer of a change that is over does not try the next one', async () => {
  const { ben, cat, s, p } = await acme()
  const sent = answers(s, 'append', 'internal')
  await press(p, 'owner', ben.person)
  const old = p.timers.splice(0)
  await p.changes.run()
  nothing(p)
  const more = answers(s, 'append', 'internal')
  await press(p, 'owner', cat.person)
  assert.deepEqual([sent.length, more.length, p.timers.length], [2, 1, 1])
  old.forEach((f) => f())
  await soon(40)
  assert.equal(more.length, 1)
  p.timers.splice(0).forEach((f) => f())
  await soon(40)
  assert.equal(more.length, 2)
})

test('a deletion that its event ended is forgotten, and does not come back when its id is', async () => {
  for (const why of ['internal', 'forbidden'] as const) {
    const { t, ana, ben, s, p } = await acme()
    const id = await mine(t, ana, ben.person, s, p)
    const sent = answers(s, 'delete', 'internal', ...(why === 'forbidden' ? [why] : []))
    await press(p, 'delete-message', id)
    if (why === 'forbidden') await p.changes.run()
    const before = sent.length
    await p.mail.event(s.drop(id) as never)
    nothing(p)
    await p.changes.run()
    assert.deepEqual(p.store.blob<any>('change').get()?.waiting ?? null, null)
    assert.deepEqual(p.store.blob<any>('change').get()?.ended ?? null, null)
    // As once its id is forgotten
    p.mail.wasDeleted = () => false
    nothing(p)
    await p.changes.run()
    assert.equal(sent.length, before)
  }
})

test('a message that left this computer while its deletion was asked, and that the service has no more: it is done', async () => {
  const { t, ana, ben, s, p } = await acme()
  const id = await mine(t, ana, ben.person, s, p)
  p.mail.remove = async () => { throw new ServiceError('not_found') }
  assert.equal((await press(p, 'delete-message', id)).done, true)
  nothing(p)
})

test('a deletion tried again, whose message is neither here nor at the service, is done', async () => {
  const { t, ana, ben, s, p } = await acme()
  const id = await mine(t, ana, ben.person, s, p)
  answers(s, 'delete', 'internal')
  await press(p, 'delete-message', id)
  p.mail.remove = async () => { throw new ServiceError('not_found') }
  await p.changes.run()
  nothing(p)
})

test('a count that comes late stands for no other number of days', async () => {
  const { p } = await acme()
  const { ask } = p.changes as any
  const late: Record<number, () => void> = {}
  ;(p.changes as any).ask = (f: any, x: string) => (f.type === 'retention-preview' ? new Promise((r) => { late[f.days] = () => r({ type: 'count', n: 1, count: f.days }) }) : ask.call(p.changes, f, x))
  const [first, last] = [p.changes.preview(90), p.changes.preview(60)]
  late[60]()
  await last
  late[90]()
  await first
  assert.equal((p.changes as any).previewed, 60)
})
