import '../test-support/no-network'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { write } from '../test-support/acme-mail'
import { acme, soon, type Plugin, type Service } from '../test-support/acme-plugin'
import { AT, newId, type Machine } from '../test-support/acme-team'
import { HostSays } from '../test-support/fake-host'
import * as P from '../protocol/index'
import { ServiceError, type Ask } from './connection'
import type { Origin } from './deliveries'
import type { Draft } from './drafts'
import { StoreFailed } from './host'

const from = (tab: string): Origin => ({ terminal: 't1', agent: 'claude', session: 's', tab, workspace: { id: 'w', name: 'acme' } })
async function draft(p: Plugin, to: string, over: Partial<Draft> = {}): Promise<Draft> {
  const d = await p.drafts.add({ to, conversation: null, inReplyTo: null, title: 'Hello', text: 'Hi', origin: from('COORDINATOR'), ...over })
  assert.ok(d !== 'full')
  return d
}
async function press(p: Plugin, to: string, text = 'Hi', over: Partial<Draft> = {}): Promise<Draft> {
  const d = await draft(p, to, over)
  await p.outbox.press(d, text)
  return d
}
const sends = (s: Service) => s.asked.filter((f): f is Extract<Ask, { type: 'send' }> => f.type === 'send').map((f) => f.message)
const ids = (list: { id: string }[]) => list.map((l) => l.id)
/** As the recipient reads it */
async function read(s: Service, m: Machine, wire: P.Signed) {
  const hashes = await Promise.all(s.team.records.map(async (r) => (await P.readRecord(r)).hash))
  const got = await P.checkReceived(s.team.state, m.person, wire, (seq) => hashes[seq - 1])
  return { ...got, ...(await P.openMessage(got, s.team.keys[got.epoch - 1])) }
}
const refuse = (s: Service, code: ServiceError['code'] | null, retryAfter?: number, after = false) => {
  s.before = async (f) => { if (f.type === 'send' && code && !after) throw new ServiceError(code, retryAfter) }
}

test('a pressed message leaves once, signed under the epoch in force, and the draft is gone', async () => {
  const { ben, s, p } = await acme()
  const d = await press(p, ben.person, 'As it was edited')
  await p.outbox.run()
  const [wire, ...more] = sends(s)
  assert.deepEqual(more, [])
  const got = await read(s, ben, wire)
  assert.deepEqual([got.id, got.title, got.text, got.to, got.at, got.inReplyTo], [d.id, 'Hello', 'As it was edited', ben.person, AT, undefined])
  assert.deepEqual([p.drafts.all(), p.outbox.waiting(), p.outbox.back()], [[], [], []])
  assert.deepEqual([p.mail.item(d.id)?.sent, (await p.mail.content(d.id))?.text], ['sent', 'As it was edited'])
  assert.deepEqual(p.outbox.origin(got.conversation), from('COORDINATOR'))
  // Its own event comes too
  await p.mail.event(s.events.at(-1)!)
  assert.equal(p.mail.all().length, 1)
  // An answer in the same conversation, from another coordinator
  const r = await press(p, ben.person, 'More', { conversation: got.conversation, inReplyTo: d.id, title: null, origin: from('OTHER') })
  await p.outbox.run()
  const second = await read(s, ben, sends(s)[1])
  assert.deepEqual([second.id, second.conversation, second.inReplyTo, second.title], [r.id, got.conversation, d.id, undefined])
  assert.deepEqual([p.outbox.origin(got.conversation)?.tab, p.outbox.origin(newId())], ['OTHER', null])
  const asker = (id: string) => p.outbox.asker(got.conversation, id)?.tab ?? null
  // The same agent in the same terminal, whose tab has another name now
  assert.deepEqual([asker(d.id), asker(r.id)], ['OTHER', 'OTHER'])
  // Of no terminal: there is nobody to offer, nor to say that is closed
  const none = await press(p, ben.person, 'Once more', { conversation: got.conversation, inReplyTo: d.id, title: null, origin: { ...from('OTHER'), terminal: null } })
  await p.outbox.run()
  assert.deepEqual([sends(s).length, asker(none.id)], [3, null])
})

test('nothing but a press makes a send: not a draft, an event, a reconnection or a run', async () => {
  const { t, ana, ben, s, p } = await acme()
  const d = await draft(p, ben.person)
  const m = await write(t, ben, ana.person)
  await p.mail.event(s.message(m))
  await draft(p, ben.person, { conversation: m.conversation, inReplyTo: m.id, title: null })
  await p.mail.event(s.record(await t.add('settings', ana, { retentionDays: 40 })))
  for (let i = 0; i < 2; i++) {
    p.hello()
    await p.resume()
    await p.outbox.run()
    await p.mail.sweep()
  }
  const q = await p.again()
  await q.outbox.restart()
  await q.resume()
  await q.outbox.run()
  // Nor a draft that is not one any more
  await q.drafts.discard(d.id)
  await q.outbox.press(d, 'x')
  await q.outbox.run()
  assert.equal(sends(s).length, 0)
})

test('offline it waits, and leaves in the order pressed once the log is at its head, encrypted then', async () => {
  const { t, ana, ben, cat, s, p } = await acme()
  p.time.connected = false
  const [a, b, c] = [await press(p, ben.person, 'one'), await press(p, cat.person, 'two'), await press(p, ben.person, 'three')]
  await p.outbox.run()
  assert.deepEqual([ids(p.outbox.waiting()), sends(s)], [ids([a, b, c]), []])
  assert.deepEqual(p.outbox.waiting()[0], { id: a.id, to: ben.person, conversation: p.outbox.waiting()[0].conversation, inReplyTo: null, title: 'Hello', text: 'one', origin: from('COORDINATOR'), pressedAt: a.at + 1, tried: false, failing: false })
  assert.ok(![...p.data.values()].join().includes('COORDINATOR'), 'sealed')
  assert.equal(await p.outbox.cancel(b.id), true)
  assert.equal(p.drafts.get(b.id)?.text, 'two')
  // A removal and a new epoch come meanwhile
  await t.remove(ana, { persons: [cat.person] })
  const q = await p.again({ time: { ms: 0 } })
  await q.outbox.restart()
  await q.outbox.run()
  assert.deepEqual(sends(s), [], 'before the log is read nothing leaves')
  await q.resume()
  await q.outbox.run()
  const got = await Promise.all(sends(s).map((w) => read(s, ben, w)))
  assert.deepEqual(got.map((m) => [m.id, m.text, m.epoch]), [[a.id, 'one', 2], [c.id, 'three', 2]])
  assert.equal(q.drafts.get(b.id)?.text, 'two')
})

test('one to a person who was removed comes back, and nothing is sent', async () => {
  const { t, ana, ben, s, p } = await acme()
  p.time.connected = false
  const d = await press(p, ben.person, 'mine')
  s.record(await t.remove(ana, { persons: [ben.person] }))
  p.time.connected = true
  await p.resume()
  await p.outbox.run()
  assert.deepEqual([sends(s), p.outbox.waiting()], [[], []])
  assert.deepEqual(p.outbox.back().map((b) => [b.draft.id, b.draft.text, b.why, b.code, b.until]), [[d.id, 'mine', 'recipient_left', null, null]])
  assert.deepEqual((await p.again()).outbox.back().map((b) => b.why), ['recipient_left'])
  await p.drafts.discard(d.id)
  assert.deepEqual(p.outbox.back(), [])
  const q = await p.again()
  await q.outbox.restart()
  assert.deepEqual(q.store.table('returned').all(), [])
})

test('an answer that is lost: the same bytes go again, whatever changed, and it is stored once', async () => {
  const { t, ana, ben, s, p } = await acme()
  const ask = s.before
  let cut = true
  s.before = async (f) => {
    if (f.type !== 'send' || !cut) return
    cut = false
    s.before = ask
    await s.ask(f)
    throw new ServiceError('lost')
  }
  // The press tries once by itself, so it is made while offline: one try only
  p.time.connected = false
  const d = await press(p, ben.person)
  await p.outbox.run()
  p.time.connected = true
  await p.outbox.run()
  assert.equal(await p.outbox.cancel(d.id), false, 'it may have left')
  assert.equal(p.outbox.waiting()[0].tried, true)
  // The log changed, and its event did not come yet: the same bytes
  await p.team.record((s.record(await t.remove(ana, { persons: [ben.person] })), t.records.at(-1)!))
  refuse(s, 'lost')
  await p.outbox.run()
  refuse(s, null)
  const real = p.mail.item
  p.mail.item = () => null
  await p.outbox.run()
  p.mail.item = real
  assert.equal(sends(s).length, 2)
  const q = await p.again()
  await q.outbox.restart()
  await q.resume()
  await q.outbox.run()
  const all = sends(s)
  assert.ok(all.length >= 2)
  assert.equal(new Set(all.map((w) => w.payload + w.sig)).size, 1)
  assert.deepEqual([s.events.filter((e) => e.kind === 'message').length, q.outbox.waiting(), q.outbox.back(), q.mail.item(d.id)?.sent], [1, [], [], 'sent'])
})

test('stopped at any write of a press, a send or a cancel: the text is in one place, and it is stored once at most', async () => {
  const { ben, s, p } = await acme()
  const start = new Map(p.data)
  const before = [...s.events]
  for (const how of ['send', 'cancel'] as const) for (let left = 0; ; left++) {
    s.events = [...before]
    const x = await p.again({ data: new Map(start), time: { ms: 0, connected: how === 'send' } })
    await x.resume()
    const d = await draft(x, ben.person)
    x.disk.left = left
    const done = await Promise.race([(async () => {
      await x.outbox.press(d, 'pressed')
      if (how === 'cancel') await x.outbox.cancel(d.id)
      await x.outbox.run()
      return true
    })(), soon(30).then(() => false)])
    x.disk.left = 0
    const y = await p.again({ data: x.data, time: { ms: 0, connected: true } })
    await y.outbox.restart()
    const places = [ids(y.drafts.all()), ids(y.outbox.waiting())].flat()
    await y.resume()
    await y.outbox.run()
    const stored = s.events.length - before.length
    assert.ok(places.length === 1 || stored === 1, `${how} ${left}: nowhere`)
    assert.ok(places.length <= 1 && stored <= 1, `${how} ${left}: twice`)
    assert.ok(!(y.drafts.all().length && stored), `${how} ${left}: sent, and still a draft`)
    if (done) break
    assert.ok(left < 40)
  }
})

test('a new epoch while it leaves, or a clock that is off: made again with the same id, once', async () => {
  const { t, ana, ben, s, p } = await acme()
  let first = true
  s.before = async (f) => { if (f.type === 'send' && first) { first = false; await t.rekey(ana) } }
  const d = await press(p, ben.person)
  await p.outbox.run()
  const all = await Promise.all(sends(s).map((w) => read(s, ben, w).catch(() => null)))
  assert.deepEqual([all.length, all.at(-1)?.id, all.at(-1)?.epoch, p.outbox.waiting()], [2, d.id, 2, []])

  refuse(s, 'clock')
  s.asked.length = 0
  let n = 0
  const real = s.before
  s.before = async (f) => { if (f.type === 'send') n++; return real(f) }
  const e = await press(p, ben.person)
  await p.outbox.run()
  assert.ok(n === 2 || n === 4, String(n))
  assert.deepEqual([ids(p.outbox.waiting()), p.outbox.waiting()[0].tried, p.outbox.back()], [[e.id], true, []])
  refuse(s, null)
  await p.outbox.run()
  assert.deepEqual(p.outbox.waiting(), [])
})

test('what the service refuses comes back with its reason, and only a new press sends it', async () => {
  const { ben, s, p } = await acme()
  for (const [code, why] of [['forbidden', 'refused'], ['too_large', 'refused'], ['invalid', 'refused']] as const) {
    refuse(s, code)
    const d = await press(p, ben.person, code)
    await p.outbox.run()
    const [{ draft: back }, ...more] = p.outbox.back()
    assert.deepEqual([p.outbox.back()[0].why, p.outbox.back()[0].code, back.text, back.id === d.id, more], [why, code, code, false, []])
    refuse(s, null)
    const n = s.count('send')
    await p.outbox.run()
    assert.equal(s.count('send'), n)
    await p.outbox.press(back, 'again')
    assert.deepEqual(p.outbox.back(), [])
    await p.outbox.run()
    assert.equal((await p.mail.content(back.id))?.text, 'again')
  }
})

test('rate limited: it comes back with a time, no press is taken before it, and the next ones wait', async () => {
  const { ben, s, p } = await acme()
  p.time.connected = false
  const [a, b] = [await press(p, ben.person, 'one'), await press(p, ben.person, 'two')]
  await p.outbox.run()
  p.time.connected = true
  refuse(s, 'rate_limited', 90)
  await p.outbox.run()
  const [back] = p.outbox.back()
  assert.deepEqual([back.draft.text, back.why, back.code, back.until, ids(p.outbox.waiting())], ['one', 'refused', 'rate_limited', '2026-01-01T00:01:30.000Z', [b.id]])
  refuse(s, null)
  await assert.rejects(p.outbox.press(back.draft, 'one'), { code: 'rate_limited' })
  assert.deepEqual(ids(p.drafts.all()), [back.draft.id])
  void a
  p.time.ms = 90_000
  await p.outbox.press(back.draft, 'one')
  await p.outbox.run()
  assert.deepEqual([p.outbox.waiting(), p.outbox.back(), sends(s).length], [[], [], 2])
})

test('a conversation that is gone gives the draft of a new one, with the old title while it is held', async () => {
  const { t, ana, ben, s, p } = await acme()
  const m = await write(t, ben, ana.person, { title: 'The old title' })
  await p.mail.event(s.message(m))
  for (const [held, title] of [[true, 'The old title'], [false, 'The answer itself']] as const) {
    if (!held) await p.mail.event(s.event({ kind: 'deleted', id: m.id }) as P.TeamEvent)
    refuse(s, 'conversation_gone')
    const text = held ? 'reply' : '\n \tThe answer\titself \nand more'
    await press(p, ben.person, text, { conversation: m.conversation, inReplyTo: m.id, title: null })
    await p.outbox.run()
    const [{ draft: d, why }] = p.outbox.back()
    assert.deepEqual([why, d.conversation, d.inReplyTo, d.title, d.text], ['conversation_gone', null, null, title, text])
    refuse(s, null)
    const n = s.count('send')
    await p.outbox.run()
    assert.equal(s.count('send'), n, 'never by itself')
    await p.outbox.press(d, text)
    await p.outbox.run()
    const got = await read(s, ben, sends(s).at(-1)!)
    assert.deepEqual([got.title, got.inReplyTo, got.conversation === m.conversation], [title, undefined, false])
  }
})

test('after an id conflict nothing is sent again, also after a restart, and it is not a draft', async () => {
  const { t, ana, ben, s, p } = await acme()
  p.time.connected = false
  const d = await press(p, ben.person)
  await p.outbox.run()
  p.time.connected = true
  s.message(await write(t, ana, ben.person, { id: d.id }))
  await p.outbox.run()
  // The time of its press, not of each reading
  const { at } = p.outbox.back()[0].draft
  p.time.ms += 60_000
  for (let i = 0, x = p; i < 2; i++, x = await p.again()) {
    await x.outbox.restart()
    await x.resume()
    await x.outbox.run()
    assert.equal(s.count('send'), 1)
    assert.equal(x.outbox.back()[0].draft.at, at)
    assert.deepEqual(x.outbox.back().map((b) => [b.draft.id, b.draft.text, b.why]), [[d.id, 'Hi', 'unconfirmed']])
    assert.deepEqual([x.outbox.waiting(), x.drafts.all(), await x.outbox.cancel(d.id)], [[], [], false])
  }
})

test('while the service is restored, answers internal, or this computer is out: it waits, and nothing is lost', async () => {
  const { ben, s, p } = await acme()
  for (const code of ['internal', 'restoring', 'removed'] as const) {
    refuse(s, code)
    const d = await press(p, ben.person, code)
    await p.outbox.run()
    assert.deepEqual([ids(p.outbox.waiting()), p.outbox.back()], [[d.id], []])
    refuse(s, null)
    await p.outbox.run()
    assert.deepEqual(p.outbox.waiting(), [])
  }
  const n = s.count('send')
  p.hello(newId())
  await p.resume()
  await press(p, ben.person)
  await p.outbox.run()
  assert.deepEqual([s.count('send'), p.outbox.waiting().length, p.outbox.waiting()[0].tried], [n, 1, false])
})

test('with no key of the epoch in force, or no time to sign with, it waits and is not tried', async () => {
  const { t, ana, ben, s, p } = await acme()
  await p.mail.event(s.record(await t.rekey(ana, ana.id)))
  await press(p, ben.person)
  await p.outbox.run()
  assert.deepEqual([sends(s), p.outbox.waiting()[0].tried], [[], false])
  await p.mail.event(s.record(await t.rekey(ana)))
  await p.outbox.run()
  assert.equal(sends(s).length, 1)
})

test('a cancel and a send at the same time: one of them, never both', async () => {
  const { ben, s, p } = await acme()
  for (let wait = 0; wait < 12; wait++) {
    s.asked.length = 0
    p.time.connected = false
    const d = await press(p, ben.person)
    await p.outbox.run()
    p.time.connected = true
    const going = p.outbox.run()
    for (let i = 0; i < wait; i++) await Promise.resolve().then(() => soon(0))
    const [cancelled] = await Promise.all([p.outbox.cancel(d.id), going])
    await p.outbox.run()
    assert.deepEqual([sends(s).length, p.drafts.all().length], cancelled ? [0, 1] : [1, 0], String(wait))
    if (cancelled) await p.drafts.discard(d.id)
  }
})

test('a disk that refuses: a press is not taken, a try is not made, and a cancel or an answer is ended later', async () => {
  const { ben, s, p } = await acme()
  const d = await draft(p, ben.person)
  const fails = (table: string | null) => (p.disk.instead = (method: string, key: string) => (table && method === 'set' && key.startsWith(table) ? new HostSays('action_failed') : null))
  // The api reads it from the same object
  fails('outbox/')
  await assert.rejects(p.outbox.press(d, 'Hi'), StoreFailed)
  assert.deepEqual([ids(p.drafts.all()), p.outbox.waiting(), sends(s)], [[d.id], [], []])
  fails(null)
  p.time.connected = false
  await p.outbox.press(d, 'Hi')
  await p.outbox.run()
  fails('drafts/')
  await assert.rejects(p.outbox.cancel(d.id), StoreFailed)
  assert.deepEqual(ids(p.outbox.waiting()), [d.id])
  p.time.connected = true
  fails('outbox/')
  await assert.rejects(p.outbox.run(), StoreFailed)
  assert.deepEqual(sends(s), [])
  fails(null)
  // Stored by the service, and not kept here yet
  const real = p.store.messages.put
  p.store.messages.put = async () => { throw new StoreFailed() }
  await assert.rejects(p.outbox.run(), StoreFailed)
  p.store.messages.put = real
  await p.outbox.run()
  assert.deepEqual([p.outbox.waiting(), ids(p.mail.all()), s.events.filter((e) => e.kind === 'message').length], [[], [d.id], 1])
})

test('two presses of one draft are one message, a text that breaks the rules is no press, and one that came back needs no room', async () => {
  const { ben, s, p } = await acme()
  const d = await draft(p, ben.person)
  await assert.rejects(p.outbox.press(d, ''), P.Refused)
  await assert.rejects(p.outbox.press(d, 'x'.repeat(32_769)), P.Refused)
  assert.deepEqual(ids(p.drafts.all()), [d.id])
  await Promise.all([p.outbox.press(d, 'one'), p.outbox.press(d, 'two')])
  await p.outbox.run()
  assert.deepEqual((await Promise.all(sends(s).map((w) => read(s, ben, w)))).map((m) => m.text), ['one'])
  refuse(s, 'forbidden')
  await press(p, ben.person, 'back')
  for (let i = 0; i < 20; i++) await p.drafts.add({ to: ben.person, conversation: null, inReplyTo: null, title: 'x', text: 'x', origin: from('A') })
  await p.outbox.run()
  assert.equal(p.outbox.back()[0]?.draft.text, 'back')
})

test('an answer that does not say its event: the message is brought by its own', async () => {
  const { ben, s, p } = await acme()
  const ask = (p.outbox as any).ask
  ;(p.outbox as any).ask = async (f: Ask, a: string) => (await ask(f, a), { type: 'ok', n: 1 })
  const d = await press(p, ben.person)
  await p.outbox.run()
  // Until then it is nowhere else
  assert.deepEqual([ids(p.outbox.waiting()), p.mail.all()], [[d.id], []])
  await p.mail.event(s.events.at(-1)!)
  const n = sends(s).length
  await p.outbox.run()
  assert.deepEqual([p.mail.item(d.id)?.sent, p.outbox.waiting(), sends(s).length], ['sent', [], n])
})

test('the coordinators of the last 500 conversations are remembered', async () => {
  const { ben, p } = await acme()
  const table = p.store.table<{ conversation: string; origin: Origin; at: number }>('origins')
  for (let i = 0; i < 500; i++) await table.put('c' + i, { conversation: 'c' + i, origin: from('X'), at: i })
  await press(p, ben.person)
  await p.outbox.run()
  assert.deepEqual([p.outbox.origin('c0'), p.outbox.origin('c1')?.tab, table.all().length], [null, 'X', 500])
})

test('a row that an earlier version kept offers nobody, and takes the next question', async () => {
  const { ben, p } = await acme()
  const first = await press(p, ben.person)
  await p.outbox.run()
  const table = p.store.table<{ conversation: string; origin: Origin; at: number; messages?: string[] }>('origins')
  const { messages, ...old } = table.all()[0]
  assert.deepEqual([messages, p.outbox.asker(old.conversation, first.id)?.tab], [[first.id], 'COORDINATOR'])
  await table.put(old.conversation, old)
  const again = await p.again()
  await again.resume()
  assert.deepEqual([again.outbox.origin(old.conversation)?.tab, again.outbox.asker(old.conversation, first.id)], ['COORDINATOR', null])
  const next = await press(again, ben.person, 'next', { conversation: old.conversation, title: null, origin: old.origin })
  await again.outbox.run()
  assert.deepEqual([next, first].map((d) => again.outbox.asker(old.conversation, d.id)?.tab ?? null), ['COORDINATOR', null])
})

test('tried with no answer and not stored, then a new epoch: made again, not the old bytes for ever', async () => {
  const { t, ana, ben, s, p } = await acme()
  p.time.connected = false
  const d = await press(p, ben.person)
  await p.outbox.run()
  p.time.connected = true
  refuse(s, 'lost')
  await p.outbox.run()
  assert.equal(p.outbox.waiting()[0].tried, true)
  refuse(s, null)
  s.record(await t.rekey(ana))
  await p.resume()
  await p.outbox.run()
  assert.deepEqual([p.outbox.waiting(), s.events.filter((e) => e.kind === 'message').length], [[], 1])
  assert.deepEqual(await read(s, ben, sends(s).at(-1)!).then((m) => [m.id, m.epoch]), [d.id, 2])
})

test('the order pressed holds after a restart, for presses at the same time', async () => {
  const { ben, p } = await acme()
  p.time.connected = false
  const all: string[] = []
  const drafts: Draft[] = []
  for (let i = 0; i < 8; i++) drafts.push(await draft(p, ben.person))
  // Not in the order they were written
  for (const d of drafts.reverse()) {
    await p.outbox.press(d, 'Hi')
    all.push(d.id)
  }
  assert.deepEqual(ids((await p.again()).outbox.waiting()), all)
})

test('a cancel that stopped halfway is a cancel, and a reason goes with the press that answers it', async () => {
  const { ben, s, p } = await acme()
  p.time.connected = false
  const d = await press(p, ben.person)
  await p.outbox.run()
  const put = new Map(p.data)
  assert.equal(await p.outbox.cancel(d.id), true)
  // The draft is back, and the message was not taken out yet
  const half = new Map(p.data)
  for (const [k, v] of put) if (k.startsWith('outbox/')) half.set(k, v)
  const q = await p.again({ data: half, time: { ms: 0, connected: true } })
  assert.deepEqual([q.drafts.all().length, q.outbox.waiting().length], [1, 1], 'both are there')
  await q.outbox.restart()
  assert.deepEqual([ids(q.drafts.all()), q.outbox.waiting()], [[d.id], []])
  await q.resume()
  await q.outbox.run()
  assert.equal(sends(s).length, 0)

  refuse(s, 'forbidden')
  await q.outbox.press(q.drafts.get(d.id)!, 'Hi')
  await q.outbox.run()
  assert.equal(q.outbox.back().length, 1)
  q.time.connected = false
  const { draft: e } = q.outbox.back()[0]
  await q.outbox.press(e, 'Hi')
  await q.outbox.run()
  await q.outbox.cancel(e.id)
  assert.deepEqual([ids(q.drafts.all()), q.outbox.back()], [[e.id], []])
})

test('one refused is never a draft without its reason, whatever write fails', async () => {
  const { ben, s, p } = await acme()
  p.time.connected = false
  const d = await press(p, ben.person)
  await p.outbox.run()
  p.time.connected = true
  refuse(s, 'forbidden')
  p.disk.instead = (method: string, key: string) => (method === 'set' && key.startsWith('returned/') ? new HostSays('action_failed') : null)
  await assert.rejects(p.outbox.run(), StoreFailed)
  assert.deepEqual([p.drafts.all(), ids(p.outbox.waiting())], [[], [d.id]])
  p.disk.instead = () => null
  await p.outbox.run()
  assert.deepEqual(p.outbox.back().map((b) => [b.draft.text, b.why]), [['Hi', 'refused']])
})

test('a computer that the log says is out makes no send', async () => {
  const { t, ana, ben, cat, s, p } = await acme()
  await t.add('role', ana, { person: ben.person, role: 'owner' })
  s.record(t.records.at(-1)!)
  p.time.connected = false
  await press(p, cat.person)
  await p.outbox.run()
  p.time.connected = true
  s.record(await t.remove(ben, { persons: [ana.person] }))
  await p.resume()
  assert.equal(p.team.gone()?.how, 'removed')
  await p.outbox.run()
  assert.deepEqual([sends(s).length, p.outbox.waiting().length, p.outbox.waiting()[0].tried], [0, 1, false])
  // Nor one whose team was deleted, with every key at hand
  const x = await acme()
  x.p.time.connected = false
  await press(x.p, x.cat.person)
  await x.p.outbox.run()
  x.p.time.connected = true
  x.s.record(await x.t.add('team-deleted', x.ana))
  await x.p.resume()
  assert.equal(x.p.team.gone()?.how, 'deleted')
  await x.p.outbox.run()
  assert.deepEqual([sends(x.s).length, x.p.outbox.waiting()[0].tried], [0, false])
})

test('a title made of a long answer fits, and cuts no character in two', async () => {
  const { t, ana, ben, s, p } = await acme()
  const m = await write(t, ben, ana.person)
  refuse(s, 'conversation_gone')
  await press(p, ben.person, '\u{1F600}'.repeat(300), { conversation: m.conversation, inReplyTo: m.id, title: null })
  await p.outbox.run()
  const [{ draft: d }] = p.outbox.back()
  assert.doesNotThrow(() => P.checkTitle(d.title))
  assert.ok(d.title && d.title.length > 90)
})

test('one that was tried keeps its place before those pressed later, after a restart too', async () => {
  const { ben, s, p } = await acme()
  p.time.connected = false
  const all = [await draft(p, ben.person), await draft(p, ben.person), await draft(p, ben.person)]
  for (const d of all) await p.outbox.press(d, 'Hi')
  await p.outbox.run()
  p.time.connected = true
  refuse(s, 'lost')
  await p.outbox.run()
  assert.deepEqual(ids((await p.again()).outbox.waiting()), ids(all))
})

/** Every write of that table takes a while */
const slow = (p: Plugin, table: string, ms: number) => {
  p.disk.late = (_, key) => (ms && key.startsWith(table) ? soon(ms).then(() => {}) : null)
}

test('a cancel while the press is still being written: the text is a draft, or it waits, never nowhere', async () => {
  for (const table of ['outbox/', 'drafts/', '']) {
    const { ben, p } = await acme()
    p.time.connected = false
    const d = await draft(p, ben.person)
    slow(p, table, 8)
    const pressed = p.outbox.press(d, 'one')
    await soon(1)
    const cancelled = await p.outbox.cancel(d.id)
    await pressed
    slow(p, '', 0)
    for (const x of [p, await p.again()]) {
      await x.outbox.restart()
      assert.deepEqual([x.drafts.all().length, x.outbox.waiting().length], cancelled ? [1, 0] : [0, 1], table)
    }
  }
})

test('a press that the disk refuses is not sent by a run that was going', async () => {
  const { ben, s, p } = await acme()
  await press(p, ben.person, 'first')
  const d = await draft(p, ben.person)
  await p.outbox.run()
  const n = sends(s).length
  let first = true
  p.disk.late = (_, key) => {
    if (!first || !key.startsWith('outbox/')) return null
    first = false
    return soon(8).then((): void => { throw new HostSays('action_failed') })
  }
  const pressed = p.outbox.press(d, 'x').then(() => null, (e) => e)
  await soon(1)
  await p.outbox.run().catch(() => {})
  assert.ok((await pressed) instanceof StoreFailed)
  assert.deepEqual([sends(s).length, ids(p.drafts.all())], [n, [d.id]])
})

test('a cancel, a press or a return whose last write fails is ended before anything is sent', async () => {
  const { ben, s, p } = await acme()
  const no = (method: string, table: string | null) => (p.disk.instead = (m: string, key: string) => (table && m === method && key.startsWith(table) ? new HostSays('action_failed') : null))
  // Cancelled: a draft, and nothing leaves
  p.time.connected = false
  const d = await press(p, ben.person, 'one')
  no('delete', 'outbox/')
  assert.equal(await p.outbox.cancel(d.id), true)
  assert.deepEqual([ids(p.drafts.all()), p.outbox.waiting()], [[d.id], []])
  p.time.connected = true
  await p.outbox.run().catch(() => {})
  await assert.rejects(p.drafts.discard(d.id), StoreFailed)
  no('delete', null)
  await p.drafts.discard(d.id)
  await p.outbox.run()
  assert.deepEqual([sends(s), p.outbox.waiting()], [[], []])
  // Pressed: it leaves only once its draft is gone
  no('delete', 'drafts/')
  const e = await press(p, ben.person, 'two')
  await p.outbox.run().catch(() => {})
  assert.equal(sends(s).length, 0)
  no('delete', null)
  await p.outbox.run()
  assert.deepEqual([sends(s).length, p.drafts.all()], [1, []])
  void e
  // Returned, then discarded
  refuse(s, 'forbidden')
  no('delete', 'outbox/')
  await press(p, ben.person, 'three')
  await p.outbox.run().catch(() => {})
  refuse(s, null)
  no('delete', null)
  await p.drafts.discard(p.outbox.back()[0].draft.id)
  const n = sends(s).length
  await p.outbox.run()
  assert.deepEqual([sends(s).length, p.outbox.waiting()], [n, []])
})

test('once signed bytes left there is no cancel, and a text that comes back has a new id', async () => {
  const { t, ana, ben, s, p } = await acme()
  for (const code of ['stale_epoch', 'clock'] as const) {
    refuse(s, code)
    const d = await press(p, ben.person, 'AAA')
    await p.outbox.run()
    assert.deepEqual([p.outbox.waiting()[0].tried, await p.outbox.cancel(d.id)], [true, false])
    refuse(s, null)
    await p.outbox.run()
    assert.deepEqual(p.outbox.waiting(), [])
  }
  for (const code of ['forbidden', 'rate_limited', 'conversation_gone'] as const) {
    refuse(s, code)
    const d = await press(p, ben.person, 'AAA')
    await p.outbox.run()
    const [{ draft: b }] = p.outbox.back()
    assert.notEqual(b.id, d.id, code)
    assert.deepEqual([b.title, b.text], ['Hello', 'AAA'])
    const q = await p.again()
    await q.outbox.restart()
    assert.deepEqual(ids(q.drafts.all()), [b.id])
    refuse(s, null)
    await p.drafts.discard(b.id)
    p.time.ms += 2_000
  }
  // Removed before anything left: the same one
  p.time.connected = false
  const d = await press(p, ben.person)
  s.record(await t.remove(ana, { persons: [ben.person] }))
  p.time.connected = true
  await p.resume()
  await p.outbox.run()
  assert.equal(p.outbox.back()[0].draft.id, d.id)
})

test('what changes between the signature and the frame stops it: a removal, a new connection, a restored service', async () => {
  for (const what of ['removed', 'hello', 'restored', 'offline'] as const) {
    const { t, ana, ben, s, p } = await acme()
    p.time.connected = false
    await press(p, ben.person)
    p.time.connected = true
    const table = p.store.table('outbox')
    const put = table.put
    table.put = async (...a: Parameters<typeof put>) => {
      const kept = await put.apply(table, a)
      table.put = put
      if (what === 'removed') await p.team.record(await t.remove(ana, { persons: [ben.person] }))
      if (what === 'hello') p.hello()
      if (what === 'restored') p.hello(newId())
      if (what === 'offline') p.time.connected = false
      return kept
    }
    await p.outbox.run()
    assert.equal(sends(s).length, 0, what)
    if (what === 'removed') assert.deepEqual(p.outbox.back().map((b) => b.why), ['recipient_left'])
    else assert.equal(p.outbox.waiting().length, 1, what)
  }
})

test('a wait of any length that the service asks for is a day at most, and holds the others too', async () => {
  const { ben, s, p } = await acme()
  p.time.connected = false
  for (const x of ['one', 'two', 'three']) await press(p, ben.person, x)
  p.time.connected = true
  refuse(s, 'rate_limited', Number.MAX_SAFE_INTEGER)
  for (let i = 0; i < 3; i++) await p.outbox.run()
  assert.deepEqual(p.outbox.back().map((b) => b.until), ['2026-01-02T00:00:00.000Z'])
  assert.equal(p.outbox.waiting().length, 2)
  refuse(s, null)
  p.time.ms = 24 * 60 * 60_000
  await p.outbox.run()
  assert.equal(p.outbox.waiting().length, 0)
})

test('one that the service cannot take holds those to the same person only, and is tried again by itself', async () => {
  const { ben, cat, s, p } = await acme()
  p.time.connected = false
  const [a, , c] = [await press(p, ben.person, 'one'), await press(p, cat.person, 'two'), await press(p, ben.person, 'three')]
  p.time.connected = true
  s.before = async (f) => { if (f.type === 'send' && P.readMessage(f.message).id === a.id) throw new ServiceError('internal') }
  await p.outbox.run()
  assert.deepEqual(ids(p.outbox.waiting()), ids([a, c]))
  s.before = async () => {}
  assert.equal(p.timers.length, 1)
  p.timers.shift()!()
  // After the run that it started
  await soon(0)
  await p.outbox.run()
  assert.deepEqual([p.outbox.waiting(), p.timers.length], [[], 0])
})

test('that the recipient left is believed of the log only', async () => {
  const { t, ana, ben, s, p } = await acme()
  refuse(s, 'not_a_member')
  await press(p, ben.person)
  await p.outbox.run()
  const [b] = p.outbox.back()
  assert.deepEqual([b.why, b.code], ['refused', 'not_a_member'])
  await p.drafts.discard(b.draft.id)
  p.time.connected = false
  await press(p, ben.person)
  await t.remove(ana, { persons: [ben.person] })
  p.time.connected = true
  await p.outbox.run()
  assert.deepEqual(p.outbox.back().map((x) => x.why), ['recipient_left'])
})

test('a reply of spaces whose conversation is gone can be written again and sent', async () => {
  const { t, ana, ben, s, p } = await acme()
  const m = await write(t, ben, ana.person)
  refuse(s, 'conversation_gone')
  await press(p, ben.person, ' \n ', { conversation: m.conversation, inReplyTo: m.id, title: null })
  await p.outbox.run()
  refuse(s, null)
  assert.equal(await p.outbox.press(p.outbox.back()[0].draft, 'Now with words'), true)
  await p.outbox.run()
  assert.equal((await read(s, ben, sends(s).at(-1)!)).title, 'Now with words')
})

test('a cancelled answer does not change who asked, and a press says whether it was taken', async () => {
  const { ben, p } = await acme()
  const conversation = newId()
  assert.equal(await p.outbox.press(await draft(p, ben.person, { conversation, inReplyTo: newId(), title: null }), 'one'), true)
  await p.outbox.run()
  p.time.connected = false
  const d = await draft(p, ben.person, { conversation, inReplyTo: newId(), title: null, origin: from('OTHER') })
  assert.equal(await p.outbox.press(d, 'two'), true)
  assert.equal(await p.outbox.press(d, 'two'), false)
  await p.outbox.cancel(d.id)
  assert.equal(p.outbox.origin(conversation)?.tab, 'COORDINATOR')
  await assert.rejects(p.outbox.press(await draft(p, ben.person, { title: '' }), 'x'), P.Refused)
})

test('while a row cannot be taken out its draft works as any other, and a stop there ends well', async () => {
  const { ben, s, p } = await acme()
  const no = (on: boolean) => (p.disk.instead = (m: string, key: string) => (on && m === 'delete' && key.startsWith('outbox/') ? new HostSays('action_failed') : null))
  // Cancelled, and pressed again with other words
  p.time.connected = false
  const d = await press(p, ben.person, 'one')
  no(true)
  assert.deepEqual([await p.outbox.cancel(d.id), await p.outbox.cancel(d.id)], [true, false])
  assert.equal(await p.outbox.press(p.drafts.get(d.id)!, 'two'), true)
  assert.deepEqual(p.outbox.waiting().map((l) => l.text), ['two'])
  no(false)
  p.time.connected = true
  await p.outbox.run()
  assert.deepEqual(await Promise.all(sends(s).map(async (w) => (await read(s, ben, w)).text)), ['two'])
  // Returned with a new id
  refuse(s, 'forbidden')
  no(true)
  await press(p, ben.person, 'three')
  await p.outbox.run().catch(() => {})
  const [b] = p.outbox.back()
  assert.deepEqual([b.draft.text, b.why, p.outbox.waiting()], ['three', 'refused', []])
  no(false)
  refuse(s, null)
  const q = await p.again({ data: new Map(p.data) })
  assert.equal(q.outbox.waiting().length, 1, 'the row is still on the disk')
  await q.resume()
  await q.outbox.run()
  assert.deepEqual([sends(s).length, q.outbox.waiting(), ids(q.drafts.all())], [1, [], [b.draft.id]])
})

test('a press leaves by itself while connected', async () => {
  const { ben, s, p } = await acme()
  await press(p, ben.person)
  await soon(30)
  assert.equal(sends(s).length, 1)
})

const noRemoval = (p: Plugin, on: boolean, times = Infinity) => {
  p.disk.instead = (m: string, key: string) => (on && m === 'delete' && key.startsWith('outbox/') && times-- > 0 ? new HostSays('action_failed') : null)
}

test('cancelled or refused, then discarded: it is not sent, also when its row stayed and Orca restarted', async () => {
  for (const how of ['cancel', 'forbidden', 'erased'] as const) {
    const { t, ana, ben, s, p } = await acme()
    const m = await write(t, ben, ana.person)
    await p.mail.event(s.message(m))
    p.time.connected = false
    const d = await press(p, ben.person, 'x', how === 'erased' ? { conversation: m.conversation, inReplyTo: m.id, title: null } : {})
    await p.outbox.run()
    noRemoval(p, true)
    if (how === 'forbidden') {
      p.time.connected = true
      refuse(s, 'forbidden')
      await p.outbox.run().catch(() => {})
      refuse(s, null)
    } else assert.equal(await p.outbox.cancel(d.id), true)
    const [back] = p.drafts.all()
    // Its row goes first: a discard that cannot be whole is none
    await assert.rejects(p.drafts.discard(back.id), StoreFailed)
    assert.deepEqual(ids(p.drafts.all()), [back.id])
    noRemoval(p, false)
    if (how === 'erased') await p.mail.event(s.event({ kind: 'deleted', id: m.id }) as P.TeamEvent)
    else await p.drafts.discard(back.id)
    const q = await p.again({ data: new Map(p.data), time: { ms: 0, connected: true } })
    await q.outbox.restart()
    await q.resume()
    await q.outbox.run()
    assert.deepEqual([sends(s).length, q.outbox.waiting(), q.drafts.all()], [0, [], []], how)
  }
})

test('refused, pressed again and stopped there: one message, with the words of the second press', async () => {
  const { ben, s, p } = await acme()
  refuse(s, 'stale_epoch')
  await press(p, ben.person, 'one')
  await p.outbox.run()
  refuse(s, 'forbidden')
  noRemoval(p, true)
  await p.outbox.run().catch(() => {})
  p.time.connected = false
  const [{ draft: back }] = p.outbox.back()
  await assert.rejects(p.outbox.press(back, 'two'), StoreFailed)
  noRemoval(p, false)
  assert.equal(await p.outbox.press(back, 'two'), true)
  refuse(s, null)
  const q = await p.again({ data: new Map(p.data), time: { ms: 0, connected: true } })
  await q.outbox.restart()
  await q.resume()
  await q.outbox.run()
  assert.deepEqual(await Promise.all(sends(s).map(async (w) => (await read(s, ben, w)).text)), ['two'])
})

test('a row that stayed is taken out by itself', async () => {
  const { ben, p } = await acme()
  p.time.connected = false
  const d = await press(p, ben.person)
  await p.outbox.run()
  noRemoval(p, true)
  await p.outbox.cancel(d.id)
  p.time.connected = true
  await p.outbox.run().catch(() => {})
  noRemoval(p, false)
  for (let i = 0; i < 2; i++) {
    assert.equal(p.timers.length, 1, 'a second time too')
    p.timers.shift()!()
    if (!i) noRemoval(p, true)
    await soon(0)
    await p.outbox.run().catch(() => {})
    noRemoval(p, false)
  }
  assert.deepEqual([p.store.table('outbox').all(), p.timers.length], [[], 0])
})

test('stopped right before the frame, and the disk cannot say so: those bytes never leave', async () => {
  const { t, ana, ben, s, p } = await acme()
  p.time.connected = false
  const d = await press(p, ben.person)
  await p.outbox.run()
  p.time.connected = true
  const table = p.store.table('outbox')
  const put = table.put
  let n = 0
  table.put = async (...a: Parameters<typeof put>) => {
    if (++n === 2) throw new StoreFailed()
    const kept = await put.apply(table, a)
    if (n === 1) await p.team.record(await t.remove(ana, { persons: [ben.person] }))
    return kept
  }
  await p.outbox.run().catch(() => {})
  await p.outbox.run()
  assert.deepEqual([sends(s), p.outbox.back().map((b) => [b.draft.id, b.why])], [[], [[d.id, 'recipient_left']]])
})

test('one that came by its own event is not shown as waiting too, and a deleted team makes it wait', async () => {
  const { ben, s, p } = await acme()
  refuse(s, 'team_deleted')
  const d = await press(p, ben.person)
  await p.outbox.run()
  assert.deepEqual([ids(p.outbox.waiting()), p.outbox.back()], [[d.id], []])
  refuse(s, null)
  s.before = async (f) => {
    if (f.type !== 'send') return
    s.before = async () => {}
    await s.ask(f)
    throw new ServiceError('lost')
  }
  await p.outbox.run()
  await p.mail.event(s.events.at(-1)!)
  assert.deepEqual([p.mail.item(d.id)?.sent, p.outbox.waiting()], ['sent', []])
})

test('a try that did not leave, then one that did: from then on there is no cancel', async () => {
  for (const fails of [false, true]) {
    const { ben, s, p } = await acme()
    p.time.connected = false
    const d = await press(p, ben.person)
    await p.outbox.run()
    p.time.connected = true
    const table = p.store.table('outbox')
    const put = table.put
    let n = 0
    table.put = async (...a: Parameters<typeof put>) => {
      if (++n === 2 && fails) throw new StoreFailed()
      const kept = await put.apply(table, a)
      if (n === 1) p.hello()
      return kept
    }
    await p.outbox.run().catch(() => {})
    assert.equal(sends(s).length, 0)
    await p.resume()
    const left = new Set<string>()
    s.before = async (f) => { if (f.type === 'send') { left.add(f.message.payload); throw new ServiceError('lost') } }
    await p.outbox.run()
    await p.outbox.run()
    assert.equal(left.size, 1, 'the same bytes')
    assert.deepEqual([p.outbox.waiting()[0].tried, await p.outbox.cancel(d.id)], [true, false], String(fails))
  }
})

test('once a row that stayed went with its draft, nothing is due', async () => {
  const { ben, p } = await acme()
  p.time.connected = false
  const d = await press(p, ben.person)
  await p.outbox.run()
  noRemoval(p, true)
  await p.outbox.cancel(d.id)
  noRemoval(p, false)
  await p.drafts.discard(d.id)
  p.time.connected = true
  await p.outbox.run()
  assert.equal(p.timers.length, 0)
})

test('a disk that cannot keep the key of a removal: nothing is sent under the old one', async () => {
  for (const live of [true, false]) {
    const { t, ana, ben, cat, s, p } = await acme()
    const add = p.team.keys.add.bind(p.team.keys)
    p.team.keys.add = async () => { throw new StoreFailed() }
    const e = s.record(await t.remove(ana, { persons: [ben.person] }))
    if (live) await p.mail.event(e).catch(() => {})
    else await p.resume().catch(() => {})
    await press(p, cat.person)
    await press(p, ben.person)
    await p.outbox.run().catch(() => {})
    assert.deepEqual([sends(s).length, p.team.following()], [0, false], String(live))
    p.team.keys.add = add
    await p.resume()
    await p.outbox.run()
    const got = await Promise.all(sends(s).map((w) => read(s, cat, w)))
    assert.deepEqual([got.map((m) => m.epoch), p.outbox.back().map((b) => b.why)], [[2], ['recipient_left']])
  }
})

test('taken back while a try that did not leave is undone, and that fails: what is edited then is what is sent', async () => {
  const { t, ana, ben, s, p } = await acme()
  p.time.connected = false
  const d = (await p.drafts.add({ to: ben.person, conversation: null, inReplyTo: null, title: 'Hello', text: 'old', origin: { terminal: null, agent: null, session: null, tab: null, workspace: null } })) as { id: string }
  await p.outbox.press(d, 'old')
  await p.outbox.run()
  p.time.connected = true
  const table = p.store.table<{ id: string }>('outbox')
  const { put } = table
  let [n, taken] = [0, null as Promise<boolean> | null]
  table.put = async (...a) => {
    n++
    if (n === 1) {
      await put.apply(table, a)
      return p.team.record(await t.add('settings', ana, { retentionDays: 90 }))
    }
    if (n !== 2) return put.apply(table, a)
    let one = 1
    p.disk.instead = (m, k) => (m === 'set' && k.startsWith('outbox/') && one-- > 0 ? new HostSays('action_failed') : null)
    const r = put.apply(table, a)
    taken = p.outbox.cancel(d.id)
    return r
  }
  await p.outbox.run().catch(() => {})
  await taken
  table.put = put
  p.disk.instead = () => null
  const again = p.drafts.all()[0]
  if (again) await p.outbox.press(again, 'EDITED')
  for (let i = 0; i < 2; i++) await p.outbox.run()
  const texts = await Promise.all(sends(s).map(async (w) => (await P.openMessage(P.readMessage(w), p.team.key(1)!)).text))
  assert.deepEqual(texts, [again ? 'EDITED' : 'old'])
})

test('one that did not leave can be taken back also while the disk still says that it was tried', async () => {
  for (const restart of [false, true]) {
    const { ben, s, p } = await acme()
    const table = p.store.table('outbox')
    const put = table.put
    let n = 0
    table.put = async (...a: Parameters<typeof put>) => {
      if (++n >= 3) throw new StoreFailed()
      const kept = await put.apply(table, a)
      if (n === 2) p.time.connected = false
      return kept
    }
    const d = await press(p, ben.person)
    await p.outbox.run().catch(() => {})
    assert.deepEqual([n >= 3, sends(s).length], [true, 0])
    assert.equal(await p.outbox.cancel(d.id), true)
    assert.deepEqual([p.outbox.waiting(), p.drafts.get(d.id)?.text], [[], d.text])
    const q = restart ? await p.again() : p
    p.time.connected = true
    if (restart) await q.resume()
    await q.outbox.run()
    assert.equal(sends(s).length, 0)
  }
})

test('cancelled and pressed again while the first press is given back: the new text is the one that waits', async () => {
  const { t, ana, ben, s, p } = await acme()
  for (let wait = 0; wait < 8; wait++) {
    p.time.connected = false
    const d = await press(p, ben.person)
    await p.outbox.run()
    if (!wait) await p.team.record(await t.remove(ana, { persons: [ben.person] }))
    p.time.connected = true
    const going = p.outbox.run()
    for (let i = 0; i < wait; i++) await soon(0)
    const cancelled = p.outbox.cancel(d.id)
    const again = p.outbox.press({ id: d.id }, 'NEW')
    const [, , a] = await Promise.all([going, cancelled, again])
    await p.outbox.run()
    const texts = [...p.drafts.all(), ...p.outbox.waiting()].map((x) => x.text)
    assert.deepEqual(texts, [a ? 'NEW' : d.text], String(wait))
    assert.equal(sends(s).length, 0)
    for (const x of p.drafts.all()) await p.drafts.discard(x.id)
  }
})

test('cancelled, edited and pressed again while a try is undone and fails: only the new text leaves', async () => {
  const { ben, s, p } = await acme()
  const table = p.store.table('outbox')
  const put = table.put
  let n = 0
  table.put = async (...a: Parameters<typeof put>) => {
    n++
    if (n === 3) throw new StoreFailed()
    const kept = await put.apply(table, a)
    if (n === 2) p.time.connected = false
    return kept
  }
  const d = await press(p, ben.person)
  await p.outbox.run().catch(() => {})
  assert.equal(p.outbox.waiting()[0].tried, false, 'it may be taken back')
  // Its row stays, so that the next press takes its place
  const { remove } = table
  table.remove = async () => { throw new StoreFailed() }
  assert.equal(await p.outbox.cancel(d.id), true)
  table.remove = remove
  assert.equal(await p.outbox.press({ id: d.id }, 'EDITED'), true)
  p.time.connected = true
  await p.outbox.run()
  const texts = await Promise.all(sends(s).map(async (w) => (await P.openMessage(P.readMessage(w), p.team.key(1)!)).text))
  assert.deepEqual(texts, ['EDITED'])
})

test('cancelled and pressed again after the service refused the first press: the refusal gives nothing back', async () => {
  const { ben, s, p } = await acme()
  p.time.connected = false
  const d = await press(p, ben.person)
  await p.outbox.run()
  p.time.connected = true
  const give = (p.outbox as any).giveBack.bind(p.outbox)
  let forced = 0
  ;(p.outbox as any).giveBack = async (l: any, ...more: unknown[]) => {
    // The disk has the new press by the time that the first one's answer is looked at
    if (forced++ === 0) await p.store.table<any>('outbox').put(l.id, { ...l, text: 'NEW', pressedAt: l.pressedAt + 1, tried: false, wire: null })
    return give(l, ...more)
  }
  s.before = async (f) => { if (f.type === 'send' && !forced) throw new ServiceError('forbidden') }
  await p.outbox.run()
  await p.outbox.run()
  assert.equal(forced, 1)
  assert.deepEqual([p.drafts.all(), sends(s).length], [[], 1])
  assert.equal((await p.mail.content(d.id))?.text, 'NEW')
})

test('one that the service never takes, for more than a day: Stop trying gives its text back, and nothing sends it again', async () => {
  const { ben, s, p } = await acme()
  const d = await press(p, ben.person, 'Never taken')
  refuse(s, 'internal')
  await p.outbox.run()
  const failing = () => p.outbox.waiting()[0].failing
  assert.equal(failing(), false)
  assert.equal(await p.outbox.stop(d.id), false, 'not before the person is told')
  p.time.ms += 25 * 60 * 60_000
  assert.equal(failing(), false, 'a day with nothing tried proves nothing')
  // A cut says nothing of the message
  refuse(s, 'lost')
  await p.outbox.run()
  assert.equal(failing(), false)
  refuse(s, 'internal')
  await p.outbox.run()
  assert.equal(failing(), true)
  const q = await p.again()
  assert.equal(q.outbox.waiting()[0].failing, true, 'a restart keeps it')
  const n = sends(s).length
  assert.equal(await q.outbox.stop(d.id), true)
  assert.equal(await q.outbox.stop(d.id), false)
  assert.deepEqual([q.outbox.waiting(), q.outbox.back().map((b) => [b.draft.text, b.why])], [[], [['Never taken', 'unconfirmed']]])
  refuse(s, null)
  await q.outbox.run()
  assert.equal(sends(s).length, n)
  const r = await q.again()
  await r.outbox.restart()
  const [back] = r.outbox.back()
  assert.equal(back.draft.text, 'Never taken')
  assert.equal(await r.outbox.press(back.draft, 'Never taken'), true)
  assert.notEqual(r.outbox.waiting()[0].id, d.id, 'the service may have it under that id')
})

test('Stop trying while a try is on its way: whatever that says, it is not tried again, and one that left is no draft', async () => {
  const { ben, s, p } = await acme()
  const d = await press(p, ben.person, 'Slow')
  refuse(s, 'internal')
  await p.outbox.run()
  p.time.ms += 25 * 60 * 60_000
  await p.outbox.run()
  let go = () => {}
  s.before = async (f) => { if (f.type === 'send') { await new Promise<void>((r) => { go = r }); throw new ServiceError('internal') } }
  let run = p.outbox.run()
  await soon()
  assert.equal(await p.outbox.stop(d.id), true)
  go()
  await run
  assert.deepEqual([p.outbox.waiting().length, p.outbox.back().map((b) => b.why)], [0, ['unconfirmed']])
  // The same with one that arrives
  s.before = async () => {}
  const e = await press(p, ben.person, 'Slow')
  refuse(s, 'internal')
  await p.outbox.run()
  p.time.ms += 25 * 60 * 60_000
  await p.outbox.run()
  s.before = async (f) => { if (f.type === 'send') await new Promise<void>((r) => { go = r }) }
  run = p.outbox.run()
  await soon()
  assert.equal(await p.outbox.stop(e.id), true)
  go()
  await run
  assert.deepEqual([p.outbox.waiting().length, p.outbox.back().map((b) => b.draft.id)], [0, [d.id]])
  await p.outbox.run()
  assert.equal(s.events.filter((e) => e.kind === 'message').length, 1)
})

test('stopped, and the service had it: once it shows the message, no draft of it stays', async () => {
  const { ben, s, p } = await acme()
  const d = await press(p, ben.person, 'It was there')
  // It keeps the message, and says that it failed
  const fails = async (f: Ask) => {
    if (f.type !== 'send') return
    s.before = async () => {}
    await s.ask(f)
    s.before = fails
    throw new ServiceError('internal')
  }
  s.before = fails
  await p.outbox.run()
  p.time.ms += 25 * 60 * 60_000
  await p.outbox.run()
  assert.equal(await p.outbox.stop(d.id), true)
  s.before = async () => {}
  assert.equal(p.outbox.back().length, 1)
  await p.outbox.run()
  assert.deepEqual([p.outbox.waiting(), p.outbox.back()], [[], []])
  assert.equal(s.events.filter((e) => e.kind === 'message').length, 1)
})

test('an answer that says neither where nor when it is kept counts as a failure', async () => {
  const { ben, s, p } = await acme()
  await press(p, ben.person, 'one')
  s.closed = async (f) => (f.type === 'send' ? { type: 'ok' } : null)
  await p.outbox.run()
  p.time.ms += 25 * 60 * 60_000
  await p.outbox.run()
  assert.equal(p.outbox.waiting()[0].failing, true)
})

test('stopped while a try is on its way that ends another way: it stays stopped', async () => {
  for (const code of ['stale_epoch', 'rate_limited'] as const) {
    const { ben, s, p } = await acme()
    const d = await press(p, ben.person, 'Slow')
    refuse(s, 'internal')
    await p.outbox.run()
    p.time.ms += 25 * 60 * 60_000
    await p.outbox.run()
    let go = () => {}
    s.before = async (f) => { if (f.type === 'send') { await new Promise<void>((r) => { go = r }); s.before = async () => {}; throw new ServiceError(code, 60) } }
    const run = p.outbox.run()
    await soon()
    assert.equal(await p.outbox.stop(d.id), true)
    go()
    await run
    await p.outbox.run()
    assert.deepEqual([p.outbox.waiting(), p.outbox.back().map((b) => b.why), p.drafts.all().length], [[], ['unconfirmed'], 0], code)
    assert.equal(s.events.filter((e) => e.kind === 'message').length, 0, code)
  }
})

async function stuckOne(p: any, s: any, ben: any, text = 'Stop me') {
  const d = await p.drafts.add({ to: ben.person, conversation: null, inReplyTo: null, title: 'Hello', text, origin: from('COORDINATOR') })
  await p.outbox.press(d, text)
  s.before = async (f: any) => { if (f.type === 'send') throw new ServiceError('internal') }
  await p.outbox.run()
  p.time.ms += 25 * 60 * 60_000
  await p.outbox.run()
  assert.equal(p.outbox.waiting()[0].failing, true)
  return d
}
const storedIn = (s: any) => s.events.filter((e: any) => e.kind === 'message').length

test('stopped after new bytes that did not leave, whose write back the disk refused: they never leave', async () => {
  const { ben, s, p } = await acme()
  const d = await stuckOne(p, s, ben)
  // stale_epoch once: signed again; the connection is lost while the new bytes are written; the disk refuses the write back
  s.before = async (f: any) => { if (f.type === 'send') { s.before = async () => {}; arm(); throw new ServiceError('stale_epoch') } }
  let sets = 0
  const arm = () => { p.disk.instead = (m: string, k: string) => {
    if (m !== 'set' || !k.startsWith('outbox/')) return null
    sets++
    if (sets === 2) { p.time.connected = false }
    return sets >= 3 ? new HostSays('action_failed') : null
  } }
  await p.outbox.run().catch(() => {})
  p.disk.instead = () => null
  p.time.connected = true
  assert.equal(await p.outbox.stop(d.id), true)
  await p.outbox.run()
  assert.equal(storedIn(s), 0)
})

test('stopped while it is signed again: it does not leave', async () => {
  const { ben, s, p } = await acme()
  const d = await stuckOne(p, s, ben)
  s.before = async (f: any) => { if (f.type === 'send') { s.before = async () => {}; throw new ServiceError('stale_epoch') } }
  const made = (p.outbox as any).made.bind(p.outbox)
  let stop: any
  ;(p.outbox as any).made = async (...a: any[]) => { const w = await made(...a); stop ??= await p.outbox.stop(d.id); return w }
  await p.outbox.run()
  assert.deepEqual([stop, p.outbox.waiting(), p.outbox.back().map((b: any) => b.why)], [true, [], ['unconfirmed']])
  assert.equal(storedIn(s), 0)
})

test('stopped while its new bytes are written, and the connection goes: it does not leave', async () => {
  const { ben, s, p } = await acme()
  const d = await stuckOne(p, s, ben)
  let armed = false, sets = 0, stop: any
  s.before = async (f: any) => { if (f.type === 'send') { s.before = async () => {}; armed = true; throw new ServiceError('stale_epoch') } }
  p.disk.late = (m: string, k: string) => {
    if (!armed || m !== 'set' || !k.startsWith('outbox/') || ++sets !== 2) return null
    p.time.connected = false
    stop = p.outbox.stop(d.id)
    return soon(30) as Promise<void>
  }
  await p.outbox.run()
  const said = await stop
  p.time.connected = true
  await p.outbox.run()
  assert.deepEqual([said, p.outbox.waiting(), p.outbox.back().map((b: any) => b.why)], [true, [], ['unconfirmed']])
  assert.equal(storedIn(s), 0)
})

test('stopped, and its own event comes: it is not offered any more, with no run', async () => {
  const { ben, s, p } = await acme()
  const d = await stuckOne(p, s, ben)
  // It kept it, and says that it failed
  s.before = async (f: any) => { if (f.type === 'send') { s.before = async () => {}; await s.ask(f); throw new ServiceError('internal') } }
  await p.outbox.run()
  assert.equal(await p.outbox.stop(d.id), true)
  await p.mail.event(s.events.at(-1)!)
  assert.deepEqual(p.outbox.back(), [])
  await p.outbox.run()
  assert.equal(storedIn(s), 1)
})

test('stopped, not there when it was looked for, and its event comes later: it is not offered any more', async () => {
  const { ben, s, p } = await acme()
  const d = await stuckOne(p, s, ben)
  let wire: any
  s.before = async (f: any) => { if (f.type === 'send') { wire = f; throw new ServiceError('internal') } }
  await p.outbox.run()
  await p.outbox.stop(d.id)
  s.before = async () => {}
  await p.outbox.run()
  await s.ask(wire)
  await p.mail.event(s.events.at(-1)!)
  await p.outbox.run()
  const q = await p.again(); await q.outbox.restart(); await q.resume(); await q.outbox.run()
  assert.equal(q.outbox.back().length, 0)
})

for (const how of ['here', 'on another computer'] as const) test('stopped, and the message that the service had is deleted ' + how + ': its text is not offered', async () => {
  const { ben, s, p } = await acme()
  const d = await stuckOne(p, s, ben, 'Delete me')
  s.before = async (f: any) => { if (f.type === 'send') { s.before = async () => {}; await s.ask(f); throw new ServiceError('internal') } }
  await p.outbox.run()
  assert.equal(await p.outbox.stop(d.id), true)
  await p.mail.event(s.events.at(-1)!)
  if (how === 'here') await p.mail.remove(d.id)
  else {
    await s.ask({ type: 'delete', id: d.id } as any)
    await p.mail.event(s.events.at(-1)!)
  }
  assert.deepEqual(p.outbox.back(), [])
  await p.outbox.run()
  const q = await p.again()
  await q.outbox.restart()
  assert.deepEqual([q.outbox.back(), q.outbox.waiting()], [[], []])
})

test('stopped, and the service says deleted of what it never showed: the only copy of the text stays', async () => {
  const { ben, s, p } = await acme()
  const d = await stuckOne(p, s, ben, 'Only here')
  assert.equal(await p.outbox.stop(d.id), true)
  await p.mail.event({ kind: 'deleted', event: s.next(), id: d.id } as any)
  await p.outbox.run()
  assert.deepEqual(p.outbox.back().map((b) => [b.why, b.draft.text]), [['unconfirmed', 'Only here']])
})

const SHOP = { id: 'p:1', name: 'acme-shop' }
const inShop: Origin = { terminal: 't1', agent: 'claude', session: 's', tab: 'COORDINATOR', workspace: { id: 'w', name: 'acme-shop \u00b7 main', alone: 'main', project: SHOP } }
const talks = (p: Plugin) => p.store.table<{ conversation: string }>('talks').all()

test('a conversation has its agent\u2019s project once the service has its first message, and never before', async () => {
  const { ben, s, p } = await acme()
  const d = await press(p, ben.person, 'Hi', { origin: inShop })
  assert.deepEqual(talks(p), [])
  await p.outbox.run()
  const { conversation } = p.mail.item(d.id)!
  assert.deepEqual([p.talks.project(conversation), p.talks.writer(d.id, conversation)?.alone], [SHOP, 'main'])
  await press(p, ben.person, 'More', { origin: { ...inShop, tab: 'other' }, conversation, inReplyTo: d.id, title: null })
  await p.outbox.run()
  assert.deepEqual([p.talks.project(conversation), p.talks.known(conversation).length], [SHOP, 2])
  // A press that never became a message
  const gone = await press(p, ben.person, 'Cancelled', { origin: inShop })
  await p.outbox.cancel(gone.id)
  for (const code of ['forbidden', 'conversation_gone', 'limit_reached', 'rate_limited'] as const) {
    refuse(s, code, 1)
    await press(p, ben.person, code, { origin: inShop })
    await p.outbox.run()
    refuse(s, null)
  }
  assert.deepEqual(talks(p).map((t) => t.conversation), [conversation])
})

test('after an id conflict there is no project, and a record that the disk refuses holds no message back', async () => {
  const { ben, s, p } = await acme()
  refuse(s, 'id_conflict')
  await press(p, ben.person, 'Hi', { origin: inShop })
  await p.outbox.run()
  assert.deepEqual([p.outbox.back().map((b) => b.why), talks(p)], [['unconfirmed'], []])
  refuse(s, null)
  p.talks.began = async () => { throw new StoreFailed() }
  const d = await press(p, ben.person, 'Again', { origin: inShop })
  await p.outbox.run()
  assert.deepEqual([p.mail.item(d.id)?.mine, p.outbox.waiting()], [true, []])
})

test('an answer that was lost, or came by its own event, or was stopped: the project is there once the message is', async () => {
  const { ben, s, p } = await acme()
  /** The service keeps it, and the answer is that error */
  const keepsAnd = (code: ServiceError['code']) => {
    const fails = async (f: Ask) => {
      if (f.type !== 'send') return
      s.before = async () => {}
      await s.ask(f)
      s.before = fails
      throw new ServiceError(code)
    }
    s.before = fails
  }
  const project = (id: string) => p.talks.project(p.mail.item(id)?.conversation ?? '')
  keepsAnd('id_conflict')
  const a = await press(p, ben.person, 'Looked for', { origin: inShop })
  await p.outbox.run()
  assert.deepEqual([p.outbox.back(), project(a.id)], [[], SHOP])
  keepsAnd('lost')
  const b = await press(p, ben.person, 'By its event', { origin: inShop })
  await p.outbox.run()
  await p.mail.event(s.events.at(-1)!)
  s.before = async () => {}
  assert.deepEqual([p.mail.item(b.id)?.mine, project(b.id)], [true, null])
  await p.outbox.run()
  assert.deepEqual(project(b.id), SHOP)
  keepsAnd('internal')
  const c = await press(p, ben.person, 'Stopped', { origin: inShop })
  await p.outbox.run()
  p.time.ms += 25 * 60 * 60_000
  await p.outbox.run()
  assert.equal(await p.outbox.stop(c.id), true)
  await p.mail.event(s.events.at(-1)!)
  await p.outbox.restart()
  assert.deepEqual([p.outbox.waiting(), project(c.id)], [[], SHOP])
})

test('an answer chooses no project for its conversation, and a stop before its row goes brings the project again', async () => {
  const { t, ana, ben, s, p } = await acme()
  const asked = await write(t, ben, ana.person)
  await p.mail.event(s.message(asked))
  const a = await press(p, ben.person, 'An answer', { origin: inShop, conversation: asked.conversation, inReplyTo: asked.id, title: null })
  await p.outbox.run()
  assert.deepEqual([p.talks.project(asked.conversation), p.talks.writer(a.id, asked.conversation)?.project], [null, 'p:1'])
  // The row stays: the next run does it again
  const rows = p.store.table<object>('outbox')
  const real = rows.remove.bind(rows)
  rows.remove = async () => { throw new StoreFailed() }
  const d = await press(p, ben.person, 'Hi', { origin: inShop })
  await p.outbox.run().catch(() => {})
  rows.remove = real
  assert.deepEqual([rows.all().length, p.talks.project(p.mail.item(d.id)!.conversation)], [1, SHOP])
  // And always before the row goes, whichever way it ends
  const began = p.talks.began.bind(p.talks)
  const there: boolean[] = []
  p.talks.began = async (...x) => { there.push(rows.get(x[0].id) !== null); return began(...x) }
  await p.outbox.run()
  await press(p, ben.person, 'Last', { origin: inShop })
  await p.outbox.run()
  assert.deepEqual([there, rows.all()], [[true, true], []])
})

test('deleted before its answer is taken in: no record, and the time of one that stays is that of this computer', async () => {
  const { ben, s, p } = await acme()
  const sent = p.mail.sent.bind(p.mail)
  p.mail.sent = async (...x) => {
    await sent(...x)
    await p.mail.event(s.event({ kind: 'deleted', id: P.readMessage(x[0]).id }) as P.TeamEvent)
  }
  await press(p, ben.person, 'Hi', { origin: inShop })
  await p.outbox.run()
  assert.deepEqual([s.count('send'), talks(p)], [1, []])
  p.mail.sent = (wire, event) => sent(wire, event, '2099-01-01T00:00:00Z')
  const d = await press(p, ben.person, 'More', { origin: inShop })
  await p.outbox.run()
  assert.equal((talks(p)[0] as any).messages[d.id].at, AT)
})

test('one deleted while it was on its way leaves no record', async () => {
  const { ben, s, p } = await acme()
  const d = await press(p, ben.person, 'Hi', { origin: inShop })
  const real = p.mail.isDeleted
  p.mail.isDeleted = (id) => id === d.id
  await p.outbox.run()
  p.mail.isDeleted = real
  assert.deepEqual([s.count('send'), talks(p)], [1, []])
})
