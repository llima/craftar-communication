import '../test-support/no-network'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { acme, plugin, type Plugin } from '../test-support/acme-plugin'
import { restore } from '../test-support/acme-restore'
import { write } from '../test-support/acme-mail'
import { newMachine } from '../test-support/acme-team'
import { NotSent } from './team'

const disk = (p: Plugin) => new Map([...p.data].filter(([k]) => !k.startsWith('clock/')))
const kinds = (p: Plugin) => p.team.warnings().map((w) => w.kind)
/** Ana's computer holds two records that the service lost: Cat was removed, and Dan came */
async function lost() {
  const a = await acme()
  const seq = a.t.state.seq
  a.s.record(await a.t.remove(a.ana, { persons: [a.cat.person] }))
  const dan = await a.t.join(a.ana, 'Dan', await newMachine())
  for (const r of a.t.records.slice(-2)) a.s.record(r)
  await a.p.connect()
  assert.equal(a.p.team.state()?.seq, seq + 3)
  return { ...a, seq, dan, r: await restore(a.s, seq) }
}

test('a closed team: what the service lost is offered whole and in order, and nothing else of this computer changes', async () => {
  const { p, r, seq, s } = await lost()
  const [was, state] = [disk(p), p.team.state()]
  s.asked.length = 0
  assert.equal(await p.connect(r.incarnation), false)
  assert.deepEqual(r.offered, [seq + 1, seq + 2, seq + 3])
  assert.deepEqual(r.offer, r.before.records.slice(seq))
  assert.deepEqual([disk(p), p.team.state(), p.team.gone(), p.restorer.stopped()], [was, state, null, false])
  assert.deepEqual(p.team.warnings(), [{ kind: 'restoring', seq: seq + 3, hash: state?.hash }])
  await assert.rejects(p.team.append(async () => assert.fail()), (e) => e instanceof NotSent && e.code === 'restoring')
  // At each connection, and what is there already changes nothing
  assert.equal(await p.connect(r.incarnation), false)
  assert.equal(r.offer.length, 3)
  assert.deepEqual(s.asked.filter((f) => !['log', 'append', 'sync'].includes(f.type)), [])
})

test('an offer starts again after a first conflict, and stops after the second', async () => {
  const { p, r, seq } = await lost()
  let n = 0
  r.refuse = (at) => (at === seq + 2 && n++ === 0 ? 'log_conflict' : null)
  await p.connect(r.incarnation)
  assert.deepEqual([r.offered, p.restorer.stopped()], [[1, 2, 1, 2, 3].map((x) => seq + x), false])
  r.refuse = (at) => (at === seq + 2 ? 'log_conflict' : null)
  r.offered.length = 0
  await p.connect(r.incarnation)
  assert.deepEqual([r.offered, p.restorer.stopped()], [[1, 2, 1, 2].map((x) => seq + x), true])
})

test('an offer that has no more room, or that the operator refuses, stops until the next connection', async () => {
  for (const code of ['limit_reached', 'forbidden']) {
    const { p, r, seq } = await lost()
    r.refuse = (at) => (at === seq + 2 ? code : null)
    assert.equal(await p.connect(r.incarnation), false)
    assert.deepEqual([code, r.offered, p.restorer.stopped()], [code, [seq + 1, seq + 2], true])
    r.refuse = () => null
    await p.connect(r.incarnation)
    assert.deepEqual([r.offer.length, p.restorer.stopped()], [3, false])
  }
})

test('a refusal because the team was opened meanwhile is not a stopped offer', async () => {
  const { p, r, seq } = await lost()
  r.refuse = (at) => {
    if (at !== seq + 3) return null
    void r.confirm(2)
    return 'forbidden'
  }
  // The two that were offered are in the log now, and the third is not
  assert.equal(await p.connect(r.incarnation), false)
  assert.deepEqual([p.restorer.stopped(), p.team.gone()?.how], [false, 'left_out'])
})

test('a closed team whose log goes another way, or that takes no offer now: nothing is said to have failed', async () => {
  const { p, r, t, ana, s, seq } = await lost()
  r.refuse = () => 'restoring'
  assert.equal(await p.connect(r.incarnation), false)
  assert.deepEqual([r.offered, p.restorer.stopped()], [[seq + 1], false])
  r.refuse = () => null
  r.offered.length = 0
  s.record(await t.add('settings', ana, { retentionDays: 40 }))
  assert.equal(await p.connect(r.incarnation), false)
  assert.deepEqual([r.offered, p.restorer.stopped(), p.team.gone(), kinds(p)], [[], false, null, ['restoring']])
})

test('records that are not kept here any more cannot be offered, and that is said', async () => {
  const { p, r, seq } = await lost()
  const blob = p.store.blob<{ seq: number }[]>('records')
  await blob.put((blob.get() ?? []).filter((x) => x.seq > seq + 1))
  const q = await p.again()
  assert.equal(await q.connect(r.incarnation), false)
  assert.deepEqual([r.offered, q.restorer.stopped()], [[], true])
})

test('an offer that a cut stopped is made whole on the next connection', async () => {
  const { p, r, seq } = await lost()
  r.refuse = (at) => (at === seq + 2 ? 'lost' : null)
  await assert.rejects(p.connect(r.incarnation), { code: 'lost' })
  assert.equal(p.restorer.stopped(), false)
  r.refuse = () => null
  await p.connect(r.incarnation)
  assert.equal(r.offer.length, 3)
})

test('confirmed with what this computer has, or more: it goes on, and reads the rest', async () => {
  const { p, r, t, ana, s, seq } = await lost()
  await p.connect(r.incarnation)
  await r.confirm(3)
  s.record(await t.add('settings', ana, { retentionDays: 90 }))
  assert.equal(await p.connect(r.incarnation), true)
  assert.deepEqual([p.team.state()?.seq, p.team.state()?.retentionDays, p.team.following(), kinds(p)], [seq + 4, 90, true, []])
  // Also after a restart: that service is the one it knows
  const q = await p.again()
  await q.connect(r.incarnation)
  assert.deepEqual([q.team.following(), kinds(q)], [true, []])
})

test('confirmed without what this computer has: it is out, keeps it all, and adopts nothing', async () => {
  const { p, r, t, ana, s, seq } = await lost()
  await p.connect(r.incarnation)
  await r.confirm(0)
  s.record(await t.add('settings', ana, { retentionDays: 40 }))
  const state = p.team.state()
  assert.equal(await p.connect(r.incarnation), false)
  assert.deepEqual([p.team.state(), p.team.gone(), p.team.out(), p.team.following(), kinds(p)], [state, { how: 'left_out', by: null, at: null }, seq, false, []])
  await assert.rejects(p.team.append(async () => assert.fail()), NotSent)
  // Before the next connection too, and it is compared again on each
  const q = await p.again()
  assert.deepEqual([q.team.out(), q.team.gone()?.how], [seq, 'left_out'])
  await q.connect(r.incarnation)
  assert.equal(q.team.gone()?.how, 'left_out')
})

test('a log that goes another way is out as well, and one restored again may take it back', async () => {
  const { p, r, t, ana, s, seq } = await lost()
  await r.confirm(0)
  s.record(await t.add('settings', ana, { retentionDays: 40 }))
  for (let n = 0; n < 4; n++) s.record(await t.add('settings', ana, { retentionDays: 50 + n }))
  await p.connect(r.incarnation)
  assert.equal(p.team.out(), seq)
  // The operator goes back to the log that has everything
  s.events = r.events
  s.more = 0
  t.records = [...r.before.records]
  await t.back(seq + 3)
  assert.equal(await p.connect('another'), true)
  assert.deepEqual([p.team.out(), p.team.gone(), p.team.following()], [null, null, true])
})

test('nothing of a closed team is erased or kept by what it still sends', async () => {
  const { p, r, s, t, ana, ben } = await lost()
  await p.connect(r.incarnation)
  await r.confirm(3)
  await p.connect(r.incarnation)
  const m = await write(t, ben, ana.person)
  await p.mail.event(s.message(m))
  assert.ok(p.mail.item(m.id))
  // Live until here. Another restore, whose confirmed log leaves this computer out.
  const again = await restore(s, 2)
  await again.confirm(0)
  assert.equal(await p.connect(again.incarnation), false)
  await p.mail.event({ event: 900, kind: 'deleted', id: m.id } as never)
  assert.ok(p.mail.item(m.id))
  assert.equal(p.team.gone()?.how, 'left_out')
})

test('a computer that the earlier log does not know keeps everything, and asks again', async () => {
  const { p, r } = await lost()
  const was = disk(p)
  p.hello(r.incarnation)
  await p.team.refused('unauthenticated')
  assert.deepEqual([kinds(p), p.team.gone(), disk(p)], [['not_known'], null, was])
  // With no restore, that word says nothing
  const q = await p.again()
  await q.team.refused('unauthenticated')
  assert.deepEqual(kinds(q), [])
  await p.connect(r.incarnation)
  assert.deepEqual(kinds(p), ['restoring'])
})

test('closed before anything is asked: said at the second time in a row, and over once it answers', async () => {
  const { p, s, t } = await acme()
  await p.team.refused('restoring')
  // A service that is starting says it once
  assert.deepEqual(kinds(p), [])
  await p.team.refused('restoring')
  assert.deepEqual(p.team.warnings(), [{ kind: 'restoring', seq: t.state.seq, hash: t.state.hash }])
  await assert.rejects(p.team.append(async () => assert.fail()), { code: 'restoring' })
  assert.equal(await p.connect(), true)
  assert.deepEqual([kinds(p), s.closed], [[], null])
})

test('a service that lost the whole team is not one that restores it', async () => {
  const { p } = await acme()
  p.hello('another')
  await p.team.refused('not_found')
  assert.equal(p.team.gone()?.how, 'unknown')
})

test('removed, or deleted, in the log that came back: the signed record is read and believed', async () => {
  const { t, ana, ben, s } = await acme()
  const b = await plugin(ben, s)
  await b.connect()
  s.record(await t.remove(ana, { persons: [ben.person] }))
  // Every version that can be confirmed begins with this log
  const r = await restore(s, t.state.seq)
  b.hello(r.incarnation)
  await b.restorer.refused()
  await b.team.refused('removed')
  assert.deepEqual([b.team.gone()?.how, b.team.gone()?.by], ['removed', ana.person])
})

test('left out, and then the service of before is there again: it goes on', async () => {
  const { p, r, t, s, seq } = await lost()
  const first = p.team.known() as string
  await r.confirm(0)
  await p.connect(r.incarnation)
  assert.equal(p.team.out(), seq)
  s.events = r.events
  s.more = 0
  t.records = [...r.before.records]
  await t.back(seq + 3)
  assert.equal(await p.connect(first), true)
  assert.deepEqual([p.team.out(), p.team.gone(), p.team.following()], [null, null, true])
})

test('closed under the name it had: said to be restored, offered to, and it goes on with its cursor', async () => {
  const { p, r, seq } = await lost()
  const began = p.store.blob<{ start: number }>('cursor').get()!.start
  const name = p.team.known() as string
  assert.equal(await p.connect(name), false)
  assert.deepEqual([kinds(p), r.offered], [['restoring'], [1, 2, 3].map((x) => seq + x)])
  await r.confirm(3)
  assert.equal(await p.connect(name), true)
  const { start } = p.store.blob<{ start: number }>('cursor').get()!
  assert.deepEqual([kinds(p), p.team.following(), start], [[], true, began])
})
