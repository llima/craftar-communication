// What a computer does by itself once a restored team is open again (Spec 68 section 8.4, step 6).

import '../test-support/no-network'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { write } from '../test-support/acme-mail'
import { acme, plugin, soon, type Plugin } from '../test-support/acme-plugin'
import { restore } from '../test-support/acme-restore'
import { newMachine } from '../test-support/acme-team'
import * as P from '../protocol/index'
import { ServiceError } from './connection'
import { StoreFailed } from './host'

type Acme = Awaited<ReturnType<typeof acme>>
const redo = (p: Plugin) => p.store.blob<{ redo?: unknown; at: number }>('cursor').get()?.redo ?? null
/** What it does by itself has ended */
async function over(p: Plugin): Promise<void> {
  for (let i = 0; i < 400 && redo(p) !== null; i++) await soon(2)
  assert.equal(redo(p), null)
  // On the disk too
  await p.mail.sweep()
}
const back = (p: Plugin) => p.outbox.back().map((b) => [b.draft.id, b.draft.text, b.why])
/** The team is open again as it was at that event */
async function restored(a: Acme, event: number) {
  const r = await restore(a.s, a.t.state.seq, event)
  await r.confirm()
  return r
}
const NOWHERE = { terminal: null, agent: null, session: null, tab: null, workspace: null }
/** Ana sends it from here, by a press */
async function sends(a: Acme, p: Plugin, to: string, text: string) {
  const d = (await p.drafts.add({ to, conversation: null, inReplyTo: null, title: 'T', text, origin: NOWHERE })) as { id: string }
  assert.equal(await p.outbox.press(d, text), true)
  await p.outbox.run()
  return d.id
}

test('what the service lost and nobody received comes back to be sent, and nothing else does', async () => {
  const a = await acme()
  const { p, s, t, ana, ben, cat } = a
  const before = await sends(a, p, ben.person, 'before')
  const event = s.next() - 1
  const [lost, delivered, answered] = [await sends(a, p, ben.person, 'lost'), await sends(a, p, cat.person, 'delivered'), await sends(a, p, ben.person, 'answered')]
  await p.mail.event(s.event({ kind: 'delivered', id: delivered, at: '2026-01-01T00:00:00.000Z' }) as never)
  const i = p.mail.item(answered)!
  await p.mail.event(s.message(await write(t, ben, ana.person, { conversation: i.conversation, inReplyTo: answered })) as never)
  const theirs = await write(t, ben, ana.person, { text: 'theirs' })
  await p.mail.event(s.message(theirs) as never)
  const r = await restored(a, event)
  await p.connect(r.incarnation)
  await over(p)
  assert.deepEqual(back(p), [[lost, 'lost', 'not_delivered']])
  for (const id of [before, lost, delivered, answered, theirs.id]) assert.ok(p.mail.item(id), id)
  assert.deepEqual([before, lost, delivered, answered].map((id) => p.mail.item(id)?.sent), ['sent', 'lost', 'delivered', 'answered'])
  assert.equal(p.outbox.waiting().length, 0)
  assert.equal(s.events.filter((e) => e.kind === 'message').length, 1, 'nothing left by itself')
  // Also after a restart
  const q = await p.again()
  assert.deepEqual(back(q), back(p))
  await q.outbox.restart()
  assert.deepEqual(back(q), back(p))
})

test('Send, of the same text: the same bytes with the same id, once', async () => {
  const a = await acme()
  const { p, s, ben } = a
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  const wire = p.store.messages.get(id)!.wire
  const r = await restored(a, event)
  await p.connect(r.incarnation)
  await over(p)
  assert.equal(await p.outbox.press({ id }, 'lost'), true)
  assert.deepEqual([back(p), p.outbox.waiting().length], [[], 1])
  await p.outbox.run()
  const there = s.events.filter((e) => e.kind === 'message')
  assert.deepEqual(there.map((e) => (e as any).message), [wire])
  assert.deepEqual([back(p), p.outbox.waiting(), p.mail.eventOf(id), p.mail.all().length], [[], [], there[0].event, 1])
  await p.outbox.run()
  assert.equal(s.events.filter((e) => e.kind === 'message').length, 1)
})

test('Send, of the same text under a newer key of the team: signed again, with the same id', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  const r = await restored(a, event)
  s.record(await t.rekey(ana))
  await p.connect(r.incarnation)
  await over(p)
  await p.outbox.press({ id }, 'lost')
  await p.outbox.run()
  const there = s.events.filter((e) => e.kind === 'message').map((e) => P.readMessage((e as any).message))
  assert.deepEqual(there.map((m) => [m.id, m.epoch]), [[id, 2]])
  assert.deepEqual(back(p), [])
})

test('Send, of another text, is another message; Discard leaves the first where it is', async () => {
  const a = await acme()
  const { p, s, ben } = a
  const event = s.next() - 1
  const [one, two] = [await sends(a, p, ben.person, 'one'), await sends(a, p, ben.person, 'two')]
  const r = await restored(a, event)
  await p.connect(r.incarnation)
  await over(p)
  await p.outbox.press({ id: one }, 'one, changed')
  await p.outbox.run()
  const there = s.events.filter((e) => e.kind === 'message').map((e) => P.readMessage((e as any).message).id)
  assert.equal(there.length, 1)
  assert.ok(there[0] !== one)
  await p.outbox.discard(two)
  assert.deepEqual([back(p), p.mail.item(two)?.mine], [[], true])
  const q = await p.again()
  await q.outbox.restart()
  await q.connect(r.incarnation)
  assert.deepEqual(back(q), [])
})

test('one that waited when the service was restored goes by itself, and one that was answered does not', async () => {
  const a = await acme()
  const { p, s, ben } = a
  const event = s.next() - 1
  const lost = await sends(a, p, ben.person, 'answered')
  s.before = async (f) => { if (f.type === 'send') throw new ServiceError('lost') }
  const waits = await sends(a, p, ben.person, 'never answered')
  s.before = async () => {}
  const r = await restored(a, event)
  await p.connect(r.incarnation)
  await p.outbox.run()
  await over(p)
  assert.deepEqual(back(p).map(([id]) => id), [lost])
  assert.deepEqual(s.events.filter((e) => e.kind === 'message').map((e) => P.readMessage((e as any).message).id), [waits])
})

test('a deletion made while this computer was off is found, also when that reading was cut halfway', async () => {
  const a = await acme({}, 2)
  const { p, s, t, ana, ben } = a
  const all = []
  for (let n = 0; n < 6; n++) all.push(await write(t, ben, ana.person, { text: `m${n}` }))
  for (const m of all) s.message(m)
  await p.connect()
  for (const m of all) await p.mail.aside(m.id)
  // The copy puts it back, before the event that this computer begins from
  s.drop(all[4].id)
  const r = await restored(a, s.next() - 1)
  let syncs = 0
  s.before = async (f) => {
    // The ordinary one and the first page
    if (f.type === 'sync' && f.after < s.next() - 1 && ++syncs === 3) throw new ServiceError('lost')
  }
  await p.connect(r.incarnation)
  await soon(20)
  assert.ok(redo(p) !== null)
  assert.ok(p.mail.item(all[4].id))
  s.before = async () => {}
  const q = await p.again()
  await q.connect(r.incarnation)
  await over(q)
  assert.equal(q.mail.item(all[4].id), null)
  assert.equal(q.mail.all().length, 5)
  assert.deepEqual([q.news.length, q.store.blob<{ at: number }>('cursor').get()?.at], [0, s.next() - 1])
})

test('a deletion made while this computer was off takes the project of a message that had left the disk', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const m = await write(t, ben, ana.person)
  await p.mail.event(s.message(m) as never)
  await p.talks.choose(m.conversation, { id: 'p:1', name: 'acme-shop' }, p.mail.conversation(m.conversation))
  await p.store.messages.remove(m.id)
  s.event({ kind: 'deleted', id: m.id })
  const r = await restored(a, s.next() - 1)
  await p.connect(r.incarnation)
  await over(p)
  assert.deepEqual([p.talks.project(m.conversation), p.store.table('projects').all()], [null, []])
})

test('a deletion made while this computer was off takes what an agent had of a message that is known by nothing else', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const m = await write(t, ben, ana.person)
  await p.mail.event(s.message(m) as never)
  await p.deliveries.make({ message: m.id, terminal: 'term_1', agent: 'claude', session: 's1', workspace: 'w1', tab: 'COORDINATOR', where: 'acme-shop \u00b7 main', title: null })
  await p.store.messages.remove(m.id)
  s.event({ kind: 'deleted', id: m.id })
  const r = await restored(a, s.next() - 1)
  await p.connect(r.incarnation)
  await over(p)
  assert.deepEqual(p.deliveries.all(), [])
})

test('that reading obeys the deletions alone: nothing is told, kept or acknowledged by it', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const old = await write(t, ben, ana.person)
  s.message(old)
  const r = await restored(a, s.next() - 1)
  s.acks.length = 0
  s.before = async (f) => { if (f.type === 'history') throw new ServiceError('lost') }
  await p.connect(r.incarnation)
  await soon(20)
  // The history tells of it, and that one was not read yet
  assert.deepEqual([p.news, s.acks, p.mail.item(old.id)], [[], [], null])
  s.before = async () => {}
  await p.connect(r.incarnation)
  await over(p)
  assert.deepEqual([p.news.map((i) => i.id), p.mail.item(old.id)?.id], [[old.id], old.id])
})

test('the deletions that the person pressed are made again, as fast as the service lets them', async () => {
  const a = await acme()
  const { p, s, ben } = a
  const [one, two] = [await sends(a, p, ben.person, 'one'), await sends(a, p, ben.person, 'two')]
  const [events, event] = [s.events, s.next() - 1]
  await p.mail.remove(one)
  await p.mail.remove(two)
  s.events = events
  s.more = 0
  const r = await restored(a, event)
  let n = 0
  s.before = async (f) => { if (f.type === 'delete' && n++ === 1) throw new ServiceError('rate_limited', 7) }
  await p.connect(r.incarnation)
  await soon(20)
  assert.equal(s.events.filter((e) => e.kind === 'deleted').length, 1)
  p.timers.splice(0).forEach((run) => run())
  await over(p)
  assert.deepEqual(s.events.filter((e) => e.kind === 'deleted').map((e) => (e as any).id).sort(), [one, two].sort())
  assert.deepEqual([p.mail.all(), back(p)], [[], []])
  // Gone at the service already: that is what was asked
  const again = await restored(a, s.next() - 1)
  await p.connect(again.incarnation)
  await over(p)
  assert.deepEqual(p.mail.all(), [])
})

test('a stop between the new log and the new cursor loses none of it', async () => {
  const a = await acme()
  const { p, s, ben } = a
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  const r = await restored(a, event)
  p.hello(r.incarnation)
  p.team.served()
  assert.equal(await p.restorer.ready(s.ready()), true)
  const q = await p.again()
  await q.connect(r.incarnation)
  await over(q)
  assert.deepEqual(back(q).map(([x]) => x), [id])
})

test('a disk that fails while a message comes back: it comes back at the next time', async () => {
  const a = await acme()
  const { p, s, ben } = a
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  const r = await restored(a, event)
  const table = p.store.table('outbox')
  const { put } = table
  table.put = async () => { throw new StoreFailed() }
  await p.connect(r.incarnation)
  await soon(20)
  assert.ok(redo(p) !== null)
  table.put = put
  p.timers.splice(0).forEach((run) => run())
  await over(p)
  assert.deepEqual(back(p).map(([x]) => x), [id])
})

test('restored once more before that ended: it begins again, for the service of now', async () => {
  const a = await acme()
  const { p, s, ben } = a
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  const r = await restored(a, event)
  s.before = async (f) => { if (f.type === 'history') throw new ServiceError('lost') }
  await p.connect(r.incarnation)
  await soon(20)
  assert.ok(redo(p) !== null)
  s.before = async () => {}
  const again = await restored(a, event)
  await p.connect(again.incarnation)
  await over(p)
  assert.deepEqual(back(p).map(([x]) => x), [id])
})

test('events take their numbers again: a new refusal is told beside an old one, and the newest stays the newest', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const event = s.next() - 1
  const bad = () => write(t, ben, ana.person, { sign: P.toB64(P.randomBytes(32)) })
  const kept = await write(t, ben, ana.person, { text: 'of the lost time' })
  await p.mail.event(s.message(await bad()) as never)
  await p.mail.event(s.message(kept) as never)
  await p.mail.event(s.message(await write(t, ben, ana.person, { conversation: kept.conversation, inReplyTo: kept.id, text: 'second' })) as never)
  assert.equal(p.mail.refusals().length, 1)
  const r = await restored(a, event)
  await p.connect(r.incarnation)
  await over(p)
  await p.mail.event(s.message(await bad()) as never)
  assert.equal(p.mail.refusals().length, 2)
  assert.equal(new Set(p.mail.refusals().map((x) => x.id)).size, 2)
  const last = await write(t, ben, ana.person, { conversation: kept.conversation, inReplyTo: kept.id, text: 'new' })
  await p.mail.event(s.message(last) as never)
  assert.deepEqual([p.mail.all()[0].id, p.mail.conversation(kept.conversation).at(-1)?.id], [last.id, last.id])
})

test('a removal that the log held counts as passed from the new beginning on', async () => {
  const a = await acme()
  const { p, s, t, ana, cat, ben } = a
  const before = { epoch: 1, head: { seq: t.state.seq, hash: t.state.hash }, key: t.keys[0] }
  s.record(await t.remove(ana, { persons: [cat.person] }))
  await p.connect()
  const r = await restored(a, s.next() - 1)
  // It comes while the first reading goes on
  p.hello(r.incarnation)
  p.team.served()
  const ready = s.ready()
  assert.equal(await p.restorer.ready(ready), true)
  s.message(await write(t, cat, ana.person, before))
  await p.mail.resume(ready)
  await over(p)
  assert.deepEqual(p.mail.refusals().map((x) => x.why), ['proof'])
  const m = await write(t, ben, ana.person)
  await p.mail.event(s.message(m) as never)
  assert.ok(p.mail.item(m.id))
})

test('an event that is pushed after the probe is neither lost nor told twice', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const r = await restored(a, s.next() - 1)
  p.hello(r.incarnation)
  p.team.served()
  const ready = s.ready()
  assert.equal(await p.restorer.ready(ready), true)
  const m = await write(t, ben, ana.person)
  const e = s.message(m)
  await p.mail.resume(ready)
  await p.mail.event(e as never)
  await over(p)
  assert.deepEqual([p.news.map((i) => i.id), p.mail.item(m.id)?.id], [[m.id], m.id])
})

test('another message has its id: the one that says the same is the one that was sent', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const other = await t.join(ana, 'Ana', await newMachine(ana.person))
  for (const r of t.records.slice(-2)) s.record(r)
  await p.connect()
  for (const [text, state] of [['same', []], ['another', ['unconfirmed']]] as const) {
    const d = (await p.drafts.add({ to: ben.person, conversation: null, inReplyTo: null, title: 'T', text: 'same', origin: NOWHERE })) as { id: string }
    s.before = async (f) => {
      if (f.type !== 'send') return
      s.before = async () => {}
      const { id, conversation } = P.readMessage(f.message)
      s.message(await write(t, other, ben.person, { id, conversation, title: 'T', text }))
    }
    await p.outbox.press(d, 'same')
    await p.outbox.run()
    assert.deepEqual([text, p.outbox.back().map((b) => b.why), p.outbox.waiting()], [text, state, []])
  }
  assert.equal(p.mail.all().filter((i) => i.mine && i.sent === 'sent').length, 1)
})

test('a lost message, sent again from another computer of the person, is not asked for twice', async () => {
  const a = await acme()
  const { p, s, ben } = a
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  const wire = p.store.messages.get(id)!.wire
  const r = await restored(a, event)
  await p.connect(r.incarnation)
  await over(p)
  assert.equal(back(p).length, 1)
  await p.mail.event(s.message({ wire }) as never)
  assert.deepEqual(back(p), [])
})

test('whose removal had passed stays out, whatever the restored service says of its log or its events', async () => {
  for (const lie of ['seq', 'event'] as const) {
    const a = await acme()
    const { p, s, t, ana, cat } = a
    const before = { epoch: 1, head: { seq: t.state.seq, hash: t.state.hash }, key: t.keys[0] }
    const seq = t.state.seq
    s.record(await t.remove(ana, { persons: [cat.person] }))
    await p.connect()
    const r = await restored(a, s.next() - 1)
    const ready = s.ready()
    p.hello(r.incarnation)
    p.team.served()
    if (lie === 'seq') {
      // Cut before the new cursor is there, and the next one says less than its log holds
      assert.equal(await p.restorer.ready(ready), true)
    } else {
      assert.equal(await p.restorer.ready({ ...ready, event: ready.event + 1_000 }), true)
      await p.mail.resume({ ...ready, event: ready.event + 1_000 })
    }
    p.hello(r.incarnation)
    p.team.served()
    const next = lie === 'seq' ? { ...ready, seq } : ready
    assert.equal(await p.restorer.ready(next), true)
    const m = await write(t, cat, ana.person, before)
    s.message(m)
    await p.mail.resume(next)
    await soon(20)
    assert.deepEqual([lie, p.news, p.mail.toHand(), p.mail.item(m.id)], [lie, [], [], null])
  }
})

test('a stop between the new log and the new cursor: what comes meanwhile is news', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const r = await restored(a, s.next() - 1)
  p.hello(r.incarnation)
  p.team.served()
  assert.equal(await p.restorer.ready(s.ready()), true)
  const q = await p.again()
  const m = await write(t, ben, ana.person)
  s.message(m)
  // Closed for a while before that cursor is there
  q.hello(r.incarnation)
  q.team.served()
  q.team.shuts()
  assert.equal(await q.restorer.ready(s.ready()), true)
  await q.connect(r.incarnation)
  await over(q)
  assert.deepEqual(q.news.map((i) => i.id), [m.id])
})

test('what is still to be read is not asked of a team that this computer was left out of', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const m = await write(t, ben, ana.person)
  s.message(m)
  await p.connect()
  const seq = t.state.seq
  s.record(await t.add('settings', ana, { retentionDays: 40 }))
  await p.connect()
  const r = await restored(a, s.next() - 1)
  s.before = async (f) => { if (f.type === 'sync' && f.after === 0) throw new ServiceError('internal') }
  await p.connect(r.incarnation)
  await soon(20)
  assert.ok(redo(p) !== null)
  s.before = async () => {}
  const again = await restore(s, seq)
  await again.confirm()
  s.drop(m.id)
  await p.connect(again.incarnation)
  assert.equal(p.team.out(), seq)
  const asked: string[] = []
  s.before = async (f) => void asked.push(f.type)
  p.timers.splice(0).forEach((run) => run())
  await soon(20)
  assert.deepEqual(asked, [])
  assert.ok(p.mail.item(m.id))
})

test('the id of a lost message proves nothing: only what this person signed, and says the same', async () => {
  const a = await acme()
  const { p, s, t, ana, ben, cat } = a
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  const { conversation } = p.mail.item(id)!
  const r = await restored(a, event)
  // Before the history is read, and after
  s.message(await write(t, ben, ana.person, { id, conversation, sign: P.toB64(P.randomBytes(32)) }))
  await p.connect(r.incarnation)
  await over(p)
  assert.deepEqual(back(p).map(([x]) => x), [id])
  for (const forged of [
    await write(t, ben, ana.person, { id, conversation }),
    await write(t, ana, ben.person, { id, conversation, title: 'T', text: 'another' }),
    await write(t, ana, cat.person, { id, conversation, title: 'T', text: 'lost' }),
    await write(t, ana, ben.person, { id, conversation, title: 'T', text: 'lost', sign: P.toB64(P.randomBytes(32)) }),
  ]) await p.mail.event(s.message(forged) as never)
  assert.deepEqual(back(p).map(([x]) => x), [id])
  await p.mail.event(s.message(await write(t, ana, ben.person, { id, conversation, title: 'T', text: 'lost' })) as never)
  assert.deepEqual(back(p), [])
})

/** The person's other computer, with what this one had */
async function second(a: Acme) {
  const m = await a.t.join(a.ana, 'Ana', await newMachine(a.ana.person))
  for (const r of a.t.records.slice(-2)) a.s.record(r)
  // Under a key that it has
  a.s.record(await a.t.rekey(a.ana))
  const q = await plugin(m, a.s)
  await q.connect()
  while ((await q.mail.older(null)).more);
  return q
}

test('a lost message is signed again by the computer that sends it again, with the same id', async () => {
  const a = await acme()
  const { p, s, ben } = a
  const q = await second(a)
  await p.connect()
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  await q.mail.event(s.events.at(-1) as never)
  const r = await restored(a, event)
  await q.connect(r.incarnation)
  await over(q)
  assert.deepEqual(back(q), [[id, 'lost', 'not_delivered']])
  await q.outbox.press({ id }, 'lost')
  await q.outbox.run()
  const there = s.events.filter((e) => e.kind === 'message').map((e) => P.readMessage((e as any).message))
  assert.deepEqual(there.map((m) => [m.id, m.from.machine]), [[id, q.team.me().machine]])
  assert.deepEqual([back(q), q.outbox.waiting()], [[], []])
  // The first computer finds it, and asks for nothing
  await p.connect(r.incarnation)
  await over(p)
  assert.deepEqual(back(p), [])
})

test('a lost message whose Send is refused keeps its id for the next one, a restart included', async () => {
  for (const code of ['rate_limited', 'limit_reached'] as const) {
    const a = await acme()
    const { p, s, ben } = a
    const event = s.next() - 1
    const id = await sends(a, p, ben.person, 'lost')
    const r = await restored(a, event)
    await p.connect(r.incarnation)
    await over(p)
    s.before = async (f) => { if (f.type === 'send') throw new ServiceError(code, 1) }
    await p.outbox.press({ id }, 'lost')
    await p.outbox.run()
    assert.deepEqual([code, back(p), p.outbox.waiting()], [code, [[id, 'lost', 'refused']], []])
    const q = await p.again()
    await q.outbox.restart()
    assert.deepEqual(q.outbox.back(), p.outbox.back())
    s.before = async () => {}
    if (code === 'rate_limited') await assert.rejects(q.outbox.press({ id }, 'lost'), (e) => e instanceof ServiceError && e.code === code)
    q.time.ms += 60_000
    await q.connect(r.incarnation)
    await q.outbox.press({ id }, 'lost')
    await q.outbox.run()
    const there = s.events.filter((e) => e.kind === 'message').map((e) => P.readMessage((e as any).message).id)
    assert.deepEqual([there, back(q), q.mail.all().length], [[id], [], 1])
  }
})

test('a deletion that this person made is made again, whichever way it was known', async () => {
  const a = await acme()
  const { p, s, ben } = a
  const [one, two] = [await sends(a, p, ben.person, 'one'), await sends(a, p, ben.person, 'two')]
  const [events, event] = [[...s.events], s.next() - 1]
  // The answer is lost, and the event comes first; and one from the person's other computer
  s.drop(one)
  await p.connect()
  s.drop(two)
  await p.connect()
  assert.deepEqual(p.mail.all(), [])
  s.events = events
  s.more = 0
  const r = await restored(a, event)
  await p.connect(r.incarnation)
  await over(p)
  assert.deepEqual(s.events.filter((e) => e.kind === 'deleted').map((e) => (e as any).id).sort(), [one, two].sort())
})

test('another message has its id, and the history does not answer: nothing goes again, and the others leave', async () => {
  const a = await acme()
  const { p, s, ben, cat } = a
  const sent: string[] = []
  let broken = true
  s.before = async (f) => {
    if (f.type === 'history' && broken) throw new ServiceError('invalid')
    if (f.type !== 'send') return
    const m = P.readMessage(f.message)
    sent.push(m.id)
    if (m.to === ben.person) throw new ServiceError('id_conflict')
  }
  const id = await sends(a, p, ben.person, 'one')
  const next = await sends(a, p, cat.person, 'two')
  for (let n = 0; n < 4; n++) await p.outbox.run()
  assert.deepEqual([sent, back(p), p.outbox.waiting()], [[id, next], [[id, 'one', 'unconfirmed']], []])
  // It is asked again, a restart included, and then settled
  const conversation = p.outbox.back()[0].draft.conversation ?? (p.store.table<{ conversation: string }>('outbox').get(id)!.conversation)
  s.before = async (f) => { if (f.type === 'send') sent.push('x') }
  s.message(await write(a.t, { ...a.ana }, ben.person, { id, conversation, title: 'T', text: 'one' }))
  broken = false
  const q = await p.again()
  await q.outbox.restart()
  await q.connect()
  await q.outbox.run()
  assert.deepEqual([sent.length, back(q), q.mail.item(id)?.sent], [2, [], 'sent'])
})

test('a message with that id is another one unless its writer, its reader and its signature are right', async () => {
  const a = await acme()
  const { p, s, t, ana, ben, cat } = a
  const wrong = [
    [ben, ana.person, {}], [ana, cat.person, {}], [ana, ben.person, { sign: P.toB64(P.randomBytes(32)) }], [ana, ben.person, { title: 'U' }],
  ] as const
  for (const [from, to, more] of wrong) {
    const d = (await p.drafts.add({ to: ben.person, conversation: null, inReplyTo: null, title: 'T', text: 'same', origin: NOWHERE })) as { id: string }
    s.before = async (f) => {
      if (f.type !== 'send') return
      s.before = async () => {}
      const { id, conversation } = P.readMessage(f.message)
      s.message(await write(t, from, to, { id, conversation, title: 'T', text: 'same', ...more }))
    }
    await p.outbox.press(d, 'same')
    await p.outbox.run()
    assert.deepEqual(back(p).map(([x]) => x), [d.id])
    await p.outbox.discard(back(p)[0][0] as string)
  }
})

test('the whole history is read before a message is said to be lost, however long it is', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const id = await sends(a, p, ben.person, 'the first')
  for (let n = 0; n < 60; n++) s.message(await write(t, ben, ana.person, { text: `m${n}` }))
  await p.connect()
  const r = await restored(a, s.next() - 1)
  await p.connect(r.incarnation)
  await over(p)
  assert.deepEqual([back(p), p.mail.item(id)?.sent], [[], 'sent'])
})

test('a reading of the deletions that ends before its event is not a whole one', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const m = await write(t, ben, ana.person)
  s.message(m)
  await p.connect()
  s.drop(m.id)
  const r = await restored(a, s.next() - 1)
  s.closed = async (f) => (f.type === 'sync' && f.after === 0 ? { type: 'events', n: 1, events: [], upTo: 1, more: false } : null)
  await p.connect(r.incarnation)
  await soon(20)
  assert.ok(redo(p) !== null && p.mail.item(m.id))
  s.closed = null
  p.timers.splice(0).forEach((run) => run())
  await over(p)
  assert.equal(p.mail.item(m.id), null)
})

test('a lost message that is deleted leaves its text nowhere, pressed or not', async () => {
  for (const pressed of [false, true]) {
    const a = await acme()
    const { p, s, ben } = a
    const event = s.next() - 1
    const id = await sends(a, p, ben.person, 'lost')
    const r = await restored(a, event)
    await p.connect(r.incarnation)
    await over(p)
    if (pressed) {
      s.before = async (f) => { if (f.type === 'send') throw new ServiceError('lost') }
      await p.outbox.press({ id }, 'lost')
      await p.outbox.run()
      s.before = async () => {}
    }
    s.drop(id)
    await p.connect(r.incarnation)
    assert.deepEqual([p.store.table('outbox').all(), p.outbox.waiting(), back(p)], [[], [], []])
  }
})

test('what was discarded, and a refusal that was dismissed, do not come back at the next restore', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  s.message(await write(t, ben, ana.person, { sign: P.toB64(P.randomBytes(32)) }))
  await p.connect()
  await p.mail.dismiss(p.mail.refusals()[0].id)
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  for (let n = 0; n < 2; n++) {
    const r = await restored(a, event)
    await p.connect(r.incarnation)
    await over(p)
    if (n === 0) await p.outbox.discard(id)
    assert.deepEqual([n, back(p), p.mail.refusals().filter((x) => !(x as any).dismissed).length], [n, [], 0])
  }
})

test('nothing that waited is changed for a team that this computer is out of', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const id = await sends(a, p, ben.person, 'one')
  const seq = t.state.seq
  s.record(await t.add('settings', ana, { retentionDays: 40 }))
  await p.connect()
  s.before = async (f) => { if (f.type === 'delete') throw new ServiceError('lost') }
  await p.changes.press({ act: 'delete-message', target: id, seen: p.changes.view('delete-message', id) } as never).catch(() => {})
  assert.ok(p.changes.waiting())
  const r = await restore(s, seq)
  await r.confirm()
  await p.connect(r.incarnation)
  assert.equal(p.team.out(), seq)
  const asked: string[] = []
  s.before = async (f) => void asked.push(f.type)
  await p.changes.run()
  p.timers.splice(0).forEach((run) => run())
  await soon(20)
  assert.deepEqual([asked, p.mail.item(id)?.id], [[], id])
})

test('a stop before the new cursor, and then a new record: what came meanwhile is still news, and honest', async () => {
  const a = await acme()
  const { p, s, t, ana, ben, cat } = a
  const r = await restored(a, s.next() - 1)
  p.hello(r.incarnation)
  p.team.served()
  assert.equal(await p.restorer.ready(s.ready()), true)
  const q = await p.again()
  const [m, c] = [await write(t, ben, ana.person), await write(t, cat, ana.person)]
  s.message(m)
  s.message(c)
  s.record(await t.remove(ana, { persons: [cat.person] }))
  await q.connect(r.incarnation)
  await over(q)
  assert.deepEqual([q.news.map((i) => i.id), q.mail.refusals()], [[m.id, c.id], []])
})

test('closed for a while under the name it had: nothing was replaced, and what came meanwhile is news', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const name = p.team.known() as string
  for (let n = 0; n < 2; n++) {
    let shut = true
    s.closed = async (f) => { if (f.type === 'sync' && shut) throw new ServiceError('restoring'); return null }
    const m = await write(t, ben, ana.person)
    s.message(m)
    assert.equal(await p.connect(name), false)
    assert.deepEqual(p.team.warnings().map((w) => w.kind), ['restoring'])
    shut = false
    assert.equal(await p.connect(name), true)
    assert.deepEqual([p.news.at(-1)?.id, p.news.length, redo(p), p.team.warnings()], [m.id, n + 1, null, []])
  }
})

test('while the log is read, what follows a restore waits, and then goes on', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  const r = await restored(a, event)
  let [read, given] = [null as Promise<void> | null, () => {}]
  const held = new Promise<void>((done) => (given = done))
  s.before = async (f) => {
    if (f.type === 'log') await held
    if (f.type === 'sync' && f.after === 0 && !read) {
      await t.add('settings', ana, { retentionDays: 40 })
      read = p.team.catchUp(t.state.seq)
      await soon(5)
    }
  }
  const real = s.before
  s.before = async (f) => (f.type === 'log' && !read ? undefined : real(f))
  await p.connect(r.incarnation)
  await soon(20)
  assert.ok(read !== null && redo(p) !== null)
  given()
  for (let n = 0; n < 400 && redo(p) !== null; n++) {
    p.timers.splice(0).forEach((run) => run())
    await soon(2)
  }
  await over(p)
  assert.deepEqual(back(p).map(([x]) => x), [id])
})

test('a changed text that cannot go now leaves the lost message as it is', async () => {
  const a = await acme()
  const { p, s, ben } = a
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  const r = await restored(a, event)
  await p.connect(r.incarnation)
  await over(p)
  await assert.rejects(p.outbox.press({ id }, 'x'.repeat(2_000_000)))
  assert.deepEqual(back(p), [[id, 'lost', 'not_delivered']])
  s.before = async (f) => { if (f.type === 'send') throw new ServiceError('rate_limited', 60) }
  await p.outbox.press({ id }, 'lost')
  await p.outbox.run()
  await assert.rejects(p.outbox.press({ id }, 'changed'), (e) => e instanceof ServiceError && e.code === 'rate_limited')
  assert.deepEqual(back(p), [[id, 'lost', 'refused']])
})

test('a lost message that is deleted while its Send is on the way is sent no more, and the service keeps none of it', async () => {
  for (const code of ['clock', 'id_conflict', null] as const) {
    const a = await acme()
    const { p, s, ben } = a
    const event = s.next() - 1
    const id = await sends(a, p, ben.person, 'lost')
    const r = await restored(a, event)
    await p.connect(r.incarnation)
    await over(p)
    let sends_ = 0
    s.before = async (f) => {
      if (f.type !== 'send') return
      if (++sends_ > 1) return
      // The service has it not, and says so
      await p.mail.remove(id)
      if (code) throw new ServiceError(code)
    }
    await p.outbox.press({ id }, 'lost')
    await p.outbox.run()
    assert.deepEqual([code, sends_, back(p), p.outbox.waiting(), p.mail.item(id)], [code, 1, [], [], null])
    assert.deepEqual([code, s.events.filter((e) => e.kind === 'message').length], [code, 0])
  }
})

test('a refusal is told once, also when a restore gives it another number, and a new one is told then', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const bad = () => write(t, ben, ana.person, { sign: P.toB64(P.randomBytes(32)) })
  s.message(await bad())
  await p.connect()
  await p.mail.dismiss(p.mail.refusals()[0].id)
  s.message(await bad())
  const r = await restored(a, s.next() - 1)
  await p.connect(r.incarnation)
  await over(p)
  assert.equal(p.mail.refusals().length, 1)
})

test('an edited text is kept, whatever time passes while it is taken over', async () => {
  const a = await acme()
  const { p, s, ben } = a
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  const r = await restored(a, event)
  await p.connect(r.incarnation)
  await over(p)
  const real = p.clock.atLeast.bind(p.clock)
  let n = 0
  p.clock.atLeast = () => new Date(Date.parse(real() as string) + 1_000 + (n++ > 0 ? 1 : 0)).toISOString()
  s.before = async (f) => { if (f.type === 'send') throw new ServiceError('lost') }
  assert.equal(await p.outbox.press({ id }, 'changed'), true)
  assert.deepEqual(p.outbox.waiting().map((l) => l.text), ['changed'])
})

test('a deletion that caught a Send on its way is made until the service answers it', async () => {
  const a = await acme()
  const { p, s, ben } = a
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  const r = await restored(a, event)
  await p.connect(r.incarnation)
  await over(p)
  let deletes = 0
  s.before = async (f) => {
    if (f.type === 'send') await p.mail.remove(id)
    if (f.type === 'delete' && ++deletes === 2) throw new ServiceError('rate_limited', 1)
  }
  await p.outbox.press({ id }, 'lost')
  await p.outbox.run()
  await soon(20)
  assert.equal(s.events.filter((e) => e.kind === 'message').length, 1)
  p.timers.splice(0).forEach((run) => run())
  await over(p)
  assert.deepEqual([s.events.filter((e) => e.kind === 'message').length, p.mail.item(id)], [0, null])
})

test('what follows a restore goes on when its timer comes while an event is taken', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  const r = await restored(a, event)
  let broken = true
  s.before = async (f) => { if (f.type === 'history' && broken) throw new ServiceError('internal') }
  await p.connect(r.incarnation)
  await soon(20)
  broken = false
  // An event that is held halfway: its acknowledgement waits
  let given = () => {}
  const held = new Promise<void>((done) => (given = done))
  s.before = async (f) => { if (f.type === 'ack') await held }
  const taken = p.mail.event(s.message(await write(t, ben, ana.person)) as never)
  await soon(5)
  p.timers.splice(0).forEach((run) => run())
  given()
  await taken
  await over(p)
  assert.deepEqual(back(p).map(([x]) => x), [id])
})

test('what came for this person while the computer was off is told and handed over, though the restore had it already', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  await p.connect()
  const [m, seen, own] = [await write(t, ben, ana.person), await write(t, ben, ana.person), await write(t, ana, ben.person)]
  s.message(m)
  // Another computer of this person has it
  s.message(seen)
  s.delivered.set(seen.id, '2026-01-01T00:00:00.000Z')
  s.message(own)
  const r = await restored(a, s.next() - 1)
  await p.connect(r.incarnation)
  await over(p)
  assert.deepEqual([p.news.map((i) => i.id), p.mail.toHand().map((i) => i.id)], [[m.id], [m.id]])
  assert.ok(s.acks.includes(m.id) && !s.acks.includes(own.id))
  assert.ok(p.mail.item(seen.id) && p.mail.item(own.id))
  // Told once, whatever is restored next
  const again = await restored(a, s.next() - 1)
  await p.connect(again.incarnation)
  await over(p)
  assert.equal(p.news.length, 1)
})

test('what was handed over, set aside or deleted here does not come back with a restore', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  await p.connect()
  const [aside, gone] = [await write(t, ben, ana.person), await write(t, ben, ana.person)]
  for (const m of [aside, gone]) await p.mail.event(s.message(m) as never)
  await p.mail.aside(aside.id)
  const event = s.next() - 1
  await p.mail.event(s.event({ kind: 'deleted', id: gone.id }) as never)
  const r = await restored(a, event)
  // The service forgot who has them
  s.delivered.clear()
  await p.connect(r.incarnation)
  await over(p)
  assert.deepEqual([p.news.length, p.mail.toHand(), p.mail.item(gone.id)], [2, [], null])
  // Nor when it left the disk to make room
  await p.store.messages.remove(aside.id)
  const next = await restored(a, event)
  await p.connect(next.incarnation)
  await over(p)
  assert.deepEqual([p.news.length, p.mail.toHand(), p.mail.item(aside.id)?.id], [2, [], aside.id])
})

test('one that has no room is not told as delivered, and comes once there is', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  await p.connect()
  const m = await write(t, ben, ana.person)
  s.message(m)
  const r = await restored(a, s.next() - 1)
  const put = p.store.messages.put.bind(p.store.messages)
  p.store.messages.put = async (k, pinned) => (pinned ? false : put(k, pinned))
  await p.connect(r.incarnation)
  await soon(20)
  assert.deepEqual([p.news.length, s.acks.includes(m.id), redo(p) !== null], [0, false, true])
  p.store.messages.put = put
  await p.connect(r.incarnation)
  await over(p)
  assert.deepEqual([p.news.map((i) => i.id), s.acks.includes(m.id)], [[m.id], true])
})

test('the history that is read with no restore tells nobody of what is in it', async () => {
  const a = await acme()
  const { s, t, ana, ben } = a
  const old = await write(t, ben, ana.person)
  s.message(old)
  // A computer that joins after it
  const q = await second(a)
  await q.connect()
  await q.mail.older(null)
  assert.deepEqual([q.mail.item(old.id)?.id, q.news, q.mail.toHand()], [old.id, [], []])
})

test('however long the service says to wait, what follows a restore never turns without a pause', async () => {
  const a = await acme()
  const { p, s, ben } = a
  const event = s.next() - 1
  await sends(a, p, ben.person, 'lost')
  const r = await restored(a, event)
  s.before = async (f) => { if (f.type === 'history') throw new ServiceError('rate_limited', 9_000_000) }
  await p.connect(r.incarnation)
  await soon(20)
  assert.ok(p.waits.length > 0 && p.waits.every((ms) => ms <= 24 * 60 * 60_000), String(p.waits))
})

test('after a restore, what a computer that left the team has signed is in the history alone', async () => {
  for (const what of ['person', 'computer'] as const) {
    const a = await acme()
    const { p, s, t, ana, ben, cat } = a
    await p.connect()
    const [m, c] = [await write(t, ben, ana.person), await write(t, cat, ana.person)]
    s.message(m)
    s.message(c)
    s.record(await t.remove(ana, what === 'person' ? { persons: [cat.person] } : { machines: [cat.id] }))
    const r = await restored(a, s.next() - 1)
    await p.connect(r.incarnation)
    await over(p)
    assert.deepEqual([what, p.news.map((i) => i.id), p.mail.toHand().map((i) => i.id)], [what, [m.id], [m.id]])
    assert.equal(p.mail.item(c.id)?.id, c.id)
  }
})

/** Said to be not delivered, after a restore that lost it */
async function lostOne(a: Acme) {
  const { p, s, ben } = a
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  const r = await restored(a, event)
  await p.connect(r.incarnation)
  await over(p)
  assert.deepEqual(back(p), [[id, 'lost', 'not_delivered']])
  return { id, r }
}

test('an answer that a restore lost keeps when its question came, on the disk or not, or when it came itself, also once it is a draft again', async () => {
  for (const known of ['on the disk', 'by its record', 'no more']) {
    const a = await acme()
    const { p, s, t, ana, ben } = a
    const q = await write(t, ben, ana.person)
    await p.mail.event(s.message(q) as never)
    const [{ receivedAt }, own] = [p.mail.item(q.id)!, '2026-01-20T00:00:00.000Z']
    await p.talks.choose(q.conversation, { id: 'p:1', name: 'acme-shop' }, p.mail.conversation(q.conversation))
    const event = s.next() - 1
    const d = (await p.drafts.add({ to: ben.person, conversation: q.conversation, inReplyTo: q.id, title: null, text: 'lost', origin: NOWHERE })) as { id: string }
    await p.outbox.press(d, 'lost')
    await p.outbox.run()
    // Its history would bring the question back: here there is no room for it
    const item = p.mail.item.bind(p.mail)
    if (known !== 'on the disk') p.mail.item = (id) => (id === q.id ? null : item(id) && { ...item(id)!, receivedAt: own })
    if (known === 'no more') p.talks.at = () => null
    const kept = known === 'no more' ? own : receivedAt
    assert.notEqual(own, receivedAt)
    const r = await restored(a, event)
    await p.connect(r.incarnation)
    await over(p)
    assert.deepEqual(p.outbox.back().map((b) => [b.draft.id, b.why, b.draft.received]), [[d.id, 'not_delivered', kept]], known)
    p.time.connected = false
    assert.equal(await p.outbox.press({ id: d.id }, 'changed'), true)
    await p.outbox.cancel(p.outbox.waiting()[0].id)
    assert.deepEqual(p.drafts.all().map((x) => [x.text, x.received]), [['changed', kept]])
  }
})

test('a message deleted while its Send is on the way is deleted at the service, though the answer never came', async () => {
  for (const code of ['lost', 'internal'] as const) {
    const a = await acme()
    const { p, s } = a
    const { id, r } = await lostOne(a)
    s.before = async (f) => {
      if (f.type !== 'send') return
      s.before = async () => {}
      await p.mail.remove(id)
      await s.ask(f, 'ok')
      throw new ServiceError(code)
    }
    await p.outbox.press({ id }, 'lost')
    await p.outbox.run()
    const there = () => s.events.filter((e) => e.kind === 'message').length
    assert.equal(there(), 1)
    await p.connect(r.incarnation)
    await over(p)
    assert.deepEqual([code, there(), p.mail.item(id)], [code, 0, null])
    // Once, and nothing else is read again for it
    const asked = s.asked.length
    await p.connect(r.incarnation)
    await over(p)
    assert.deepEqual(s.asked.slice(asked).filter((f) => f.type === 'delete' || f.type === 'history'), [])
  }
})

test('the history that shows a message of this person that they deleted has it deleted again', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  await p.connect()
  const id = await sends(a, p, ben.person, 'gone')
  const at = s.events.length
  await p.mail.remove(id)
  const [m] = s.asked.filter((f) => f.type === 'send').map((f) => (f as any).message)
  // A service that has it all the same, and tells of no event
  s.events.splice(at)
  s.events.push({ kind: 'message', message: m, event: 1, receivedAt: '2026-01-01T00:00:00.000Z' } as never)
  const old = await write(t, ben, ana.person)
  s.events.push({ kind: 'message', message: old.wire, event: 2, receivedAt: '2026-01-01T00:00:00.000Z' } as never)
  const n = s.asked.filter((f) => f.type === 'delete').length
  await p.mail.older(null)
  await over(p)
  assert.equal(s.asked.filter((f) => f.type === 'delete').length, n + 1)
  // Nothing was restored: the past is no news, and is not read for it
  assert.deepEqual([p.mail.item(old.id)?.id, p.news, s.asked.filter((f) => f.type === 'history').length], [old.id, [], 1])
})

test('the text of a message that was not delivered outlives a full disk, a restart and damaged marks', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const { id, r } = await lostOne(a)
  for (let n = 0; n < 200 && p.mail.item(id); n++) {
    const m = await write(t, ben, ana.person, { text: 'x'.repeat(32_000) })
    await p.mail.event(s.message(m) as never)
    await p.mail.aside(m.id)
  }
  assert.equal(p.mail.item(id), null)
  assert.deepEqual(back(p), [[id, 'lost', 'not_delivered']])
  await p.store.blob('ids').put(null)
  const q = await p.again()
  await q.outbox.restart()
  await q.connect(r.incarnation)
  await over(q)
  assert.deepEqual(back(q), [[id, 'lost', 'not_delivered']])
  // It goes as it was, and is a message of the conversation again
  await q.outbox.press({ id }, 'lost')
  await q.outbox.run()
  assert.deepEqual([back(q), q.outbox.waiting(), q.mail.item(id)?.sent], [[], [], 'sent'])
  assert.equal(s.events.filter((e) => e.kind === 'message' && P.readMessage(e.message).id === id).length, 1)
})

test('a lost message that was pressed again, and still waits, leaves also after damaged marks and a restart', async () => {
  const a = await acme()
  const { p, s } = a
  const { id, r } = await lostOne(a)
  // The service takes nothing meanwhile
  s.before = async (f) => { if (f.type === 'send') throw new ServiceError('lost') }
  await p.outbox.press({ id }, 'lost')
  await p.outbox.run()
  await p.store.blob('ids').put(null)
  s.before = async () => {}
  const q = await p.again()
  await q.outbox.restart()
  assert.deepEqual(q.outbox.waiting().map((l) => l.id), [id])
  await q.connect(r.incarnation)
  await over(q)
  await q.outbox.run()
  assert.deepEqual([back(q), q.outbox.waiting(), q.mail.item(id)?.sent], [[], [], 'sent'])
  assert.equal(s.events.filter((e) => e.kind === 'message' && P.readMessage(e.message).id === id).length, 1)
})

test('one that the disk would drop before the history was read is still said to be not delivered', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  const r = await restored(a, event)
  let broken = true
  s.before = async (f) => { if (f.type === 'history' && broken) throw new ServiceError('internal') }
  await p.connect(r.incarnation)
  await soon(10)
  for (let n = 0; n < 70; n++) {
    const m = await write(t, ben, ana.person, { text: 'x'.repeat(32_000) })
    await p.mail.event(s.message(m) as never)
    await p.mail.aside(m.id)
  }
  broken = false
  p.timers.splice(0).forEach((run) => run())
  await over(p)
  assert.deepEqual(back(p), [[id, 'lost', 'not_delivered']])
  // From here on its row has the text, and nothing of this person holds the room of what arrives
  assert.deepEqual(p.store.messages.newest().filter((k) => k.from === ana.person && p.store.messages.pinned(k.id)), [])
})

test('not delivered stays so for as long as the message is held, and ends with the retention', async () => {
  for (const days of [null, 30]) {
    const a = await acme()
    const { p, s, t, ana } = a
    await p.team.record((s.record(await t.add('settings', ana, { retentionDays: days })) as any).record)
    const { id } = await lostOne(a)
    p.time.ms += 368 * 24 * 60 * 60_000
    await p.mail.sweep()
    assert.deepEqual([days, p.mail.item(id)?.sent, back(p).length], days === null ? [null, 'lost', 1] : [30, undefined, 0])
  }
})

test('a message that was not delivered and left the disk ends with the retention too', async () => {
  const a = await acme()
  const { p, s, t, ana } = a
  await p.team.record((s.record(await t.add('settings', ana, { retentionDays: 30 })) as any).record)
  const { id } = await lostOne(a)
  await p.store.messages.remove(id)
  await p.mail.sweep()
  assert.equal(back(p).length, 1)
  p.time.ms += 31 * 24 * 60 * 60_000
  await p.mail.sweep()
  assert.deepEqual([back(p), p.store.table('outbox').all(), p.mail.isLost(id)], [[], [], false])
})

/** `history` fails until it is told to answer */
function noHistory(a: Acme): () => void {
  let broken = true
  a.s.before = async (f) => { if (f.type === 'history' && broken) throw new ServiceError('internal') }
  return () => {
    broken = false
    a.p.timers.splice(0).forEach((run) => run())
  }
}
/** Its timers too */
async function ends(p: Plugin): Promise<void> {
  for (let n = 0; n < 1_500 && redo(p) !== null; n++) {
    if (n % 25 === 24) p.timers.splice(0).forEach((run) => run())
    await soon(2)
  }
  await over(p)
}

test('what this person sent leaves its room to what arrives once the history says that it is there, and is never something to hand over', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  await p.connect()
  for (let n = 0; n < 60; n++) await sends(a, p, ben.person, String(n).padEnd(32_000, 'x'))
  const m = await write(t, ben, ana.person)
  s.message(m)
  const r = await restored(a, s.next() - 1)
  const answers = noHistory(a)
  await p.connect(r.incarnation)
  await soon(20)
  assert.deepEqual(p.mail.toHand(), [])
  const live = await write(t, ben, ana.person, { text: 'y'.repeat(32_000) })
  await p.mail.event(s.message(live) as never)
  answers()
  await ends(p)
  assert.deepEqual(new Set(p.mail.toHand().map((i) => i.id)), new Set([m.id, live.id]))
  assert.deepEqual(p.store.messages.newest().filter((k) => k.from === ana.person && p.store.messages.pinned(k.id)), [])
})

test('a text that the service lost is never dropped here for what arrives, before anybody knew that it was lost', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  await p.connect()
  const event = s.next() - 1
  const ids: string[] = []
  for (let n = 0; n < 3; n++) ids.push(await sends(a, p, ben.person, 'lost ' + n))
  const r = await restored(a, event)
  const answers = noHistory(a)
  await p.connect(r.incarnation)
  await soon(20)
  for (const many of [46, 25]) {
    for (let n = 0; n < many; n++) await p.mail.event(s.message(await write(t, ben, ana.person, { text: 'y'.repeat(32_000) })) as never)
    for (const i of p.mail.toHand()) await p.mail.aside(i.id)
    await soon(20)
  }
  answers()
  await ends(p)
  assert.deepEqual(new Set(back(p).map(([x]) => x)), new Set(ids))
})

for (const arrive of [0, 10]) test(`many long texts that the service lost go back to the person as there is room, and none is dropped, with ${arrive} that arrive`, async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  await p.connect()
  const event = s.next() - 1
  const ids: string[] = []
  for (let n = 0; n < 40; n++) ids.push(await sends(a, p, ben.person, String(n).padEnd(32_000, 'x')))
  const r = await restored(a, event)
  const answers = noHistory(a)
  await p.connect(r.incarnation)
  await soon(20)
  const come: string[] = []
  for (let n = 0; n < arrive; n++) {
    const m = await write(t, ben, ana.person, { text: 'y'.repeat(32_000) })
    come.push(m.id)
    await p.mail.event(s.message(m) as never)
  }
  answers()
  const said = new Set<string>()
  // The person writes each one again, or lets it go
  for (let n = 0; n < 60 && (redo(p) !== null || back(p).length); n++) {
    p.timers.splice(0).forEach((run) => run())
    await soon(30)
    for (const [id] of back(p)) {
      said.add(id as string)
      await p.outbox.discard(id as string)
    }
    for (const x of ids) assert.ok(said.has(x) || p.mail.item(x), 'neither here nor said')
  }
  await ends(p)
  assert.deepEqual([said, new Set(p.mail.toHand().map((i) => i.id))], [new Set(ids), new Set(come)])
})

test('a disk that fails as the reading ends leaves no message of this person kept for ever', async () => {
  const a = await acme()
  const { p, s, ana, ben } = a
  const event = s.next() - 1
  const id = await sends(a, p, ben.person, 'lost')
  const r = await restored(a, event)
  const real = p.store.messages.unpin.bind(p.store.messages)
  let failed = 0
  p.store.messages.unpin = async (x) => { if (failed++ === 0) throw new StoreFailed(); return real(x) }
  await p.connect(r.incarnation)
  for (let n = 0; n < 400 && redo(p) !== null; n++) {
    p.timers.splice(0).forEach((run) => run())
    await soon(2)
  }
  await over(p)
  assert.ok(failed > 1)
  assert.deepEqual([back(p).map(([x]) => x), p.store.messages.newest().filter((k) => k.from === ana.person && p.store.messages.pinned(k.id))], [[id], []])
})

test('what the history showed here once is not new after a restore, though the disk had no room for it', async () => {
  const a = await acme()
  const { s, t, ana, ben } = a
  for (let n = 0; n < 120; n++) {
    const m = await write(t, ben, ana.person, { text: 'x'.repeat(32_000) })
    s.message(m)
    s.delivered.set(m.id, '2026-01-01T00:00:00.000Z')
  }
  // They are this computer's past
  await a.p.store.blob('cursor').put(null)
  const p = await a.p.again()
  await p.connect()
  while ((await p.mail.older(null)).more);
  assert.ok(p.mail.all().length > p.store.messages.newest().length)
  const r = await restored(a, s.next() - 1)
  s.delivered.clear()
  const q = await p.again()
  await q.connect(r.incarnation)
  await over(q)
  assert.deepEqual([p.news.length, q.news.length, q.mail.toHand().length], [0, 0, 0])
})

for (const how of ['event', 'history'] as const) for (const left of [false, true]) test(`one that the service has again is no longer said to be not delivered: by ${how}, ${left ? 'not on this disk' : 'held here'}`, async () => {
  const a = await acme()
  const { p, s } = a
  const { id } = await lostOne(a)
  const wire = p.store.messages.get(id)!.wire
  if (left) await p.store.messages.remove(id)
  const e = s.message({ id, wire } as never)
  if (how === 'event') await p.mail.event(e as never)
  else { const n = await restored(a, s.next() - 1); await p.connect(n.incarnation); await over(p) }
  assert.deepEqual([back(p), p.mail.isLost(id)], [[], false])
})

test('one under the same id with another text is not the message that was lost, though the disk let go of it', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  const { id } = await lostOne(a)
  const { conversation } = p.mail.item(id)!
  await p.store.messages.remove(id)
  await p.mail.event(s.message(await write(t, ana, ben.person, { id, conversation, title: 'T', text: 'other' })) as never)
  assert.deepEqual([back(p).length, p.mail.isLost(id)], [1, true])
})

test('one too old for this computer to know whether it saw it is history only after a restore', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  await p.connect()
  const old = await write(t, ben, ana.person, { at: '2024-01-01T00:00:00.000Z' })
  s.message(old)
  const r = await restored(a, s.next() - 1)
  await p.connect(r.incarnation)
  await over(p)
  assert.deepEqual([p.mail.item(old.id)?.id, p.news, p.mail.toHand()], [old.id, [], []])
})

test('one shown here before its key came is not new after a restore, though the disk let go of it', async () => {
  const a = await acme()
  const { s, t, ana, ben } = a
  for (let n = 0; n < 70; n++) {
    const m = await write(t, ben, ana.person, { text: 'x'.repeat(32_000) })
    s.message(m)
    s.delivered.set(m.id, '2026-01-01T00:00:00.000Z')
  }
  const q = await second(a)
  assert.ok(q.mail.all().some((i) => i.key === 'no_key'))
  const r = await restored(a, s.next() - 1)
  s.delivered.clear()
  await q.connect(r.incarnation)
  await over(q)
  assert.deepEqual([q.news.length, q.mail.toHand().length], [0, 0])
})

test('a stop between two texts that go back to the person: the first one, which left its room, is still said', async () => {
  const a = await acme()
  const { p, s, ben } = a
  const event = s.next() - 1
  const ids = [await sends(a, p, ben.person, 'one'), await sends(a, p, ben.person, 'two')]
  const r = await restored(a, event)
  const mail = p.mail as unknown as { notDelivered(id: string): Promise<void> }
  const real = mail.notDelivered
  const given: string[] = []
  mail.notDelivered = async (id) => {
    if (given.push(id) > 1) throw new StoreFailed()
    return real(id)
  }
  await p.connect(r.incarnation)
  await soon(30)
  assert.equal(given.length, 2)
  await p.store.messages.remove(given[0])
  const q = await p.again()
  await q.connect(r.incarnation)
  await over(q)
  assert.deepEqual(new Set(back(q).map(([x]) => x)), new Set(ids))
})

test('what arrives and found no room comes after the reading, though what this person sent left its room in the same page', async () => {
  const a = await acme()
  const { p, s, t, ana, ben } = a
  await p.connect()
  const m = await write(t, ben, ana.person, { text: 'y'.repeat(32_000) })
  s.message(m)
  for (let n = 0; n < 45; n++) await sends(a, p, ben.person, String(n).padEnd(32_000, 'x'))
  const r = await restored(a, s.next() - 1)
  await p.connect(r.incarnation)
  await ends(p)
  assert.deepEqual(p.mail.toHand().map((i) => i.id), [m.id])
})

test('a text that the person let go does not come back while the others wait for room', async () => {
  const a = await acme()
  const { p, s, ben } = a
  await p.connect()
  const event = s.next() - 1
  for (let n = 0; n < 40; n++) await sends(a, p, ben.person, String(n).padEnd(32_000, 'x'))
  const r = await restored(a, event)
  await p.connect(r.incarnation)
  await soon(200)
  const gone = back(p).map(([x]) => x as string)
  assert.ok(gone.length > 0 && gone.length < 40)
  for (const x of gone) await p.outbox.discard(x)
  p.timers.splice(0).forEach((run) => run())
  await soon(200)
  assert.deepEqual([back(p).length > 0, back(p).filter(([x]) => gone.includes(x as string))], [true, []])
})

test('a text leaves its room only once it is said on the disk that it was lost, and is said once', async () => {
  const a = await acme()
  const { p, s, ben } = a
  const event = s.next() - 1
  const ids = [await sends(a, p, ben.person, 'one'), await sends(a, p, ben.person, 'two')]
  const r = await restored(a, event)
  const marks = p.store.blob('ids')
  const put = marks.put.bind(marks)
  let fails = true
  marks.put = async (x) => { if (fails && p.store.table('outbox').all().length) throw new StoreFailed(); return put(x) }
  // Until it failed and waits to go on
  const waits = async () => { for (let n = 0; n < 1_000 && !p.timers.length; n++) await soon(2) }
  await p.connect(r.incarnation)
  await waits()
  const [{ id: first }, more] = p.store.table<{ id: string }>('outbox').all()
  const other = ids.find((id) => id !== first) as string
  assert.equal(more, undefined)
  assert.ok(ids.every((id) => p.store.messages.pinned(id)))
  // One is let go right before a stop, while the other one still fails
  fails = false
  const mail = p.mail as unknown as { notDelivered(id: string): Promise<void> }
  const real = mail.notDelivered
  mail.notDelivered = async (id) => { if (id === other) throw new StoreFailed(); return real(id) }
  p.timers.splice(0).forEach((run) => run())
  await waits()
  assert.deepEqual(back(p).map(([x]) => x), [first])
  await p.outbox.discard(first)
  const q = await p.again({ data: new Map(p.data) })
  await q.connect(r.incarnation)
  await over(q)
  assert.deepEqual(back(q).map(([x]) => x), [other])
})
