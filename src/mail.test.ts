import '../test-support/no-network'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { write } from '../test-support/acme-mail'
import { acme, DAY, later, plugin, soon, type Plugin, type Service } from '../test-support/acme-plugin'
import { AT, newId, newMachine, type Machine } from '../test-support/acme-team'
import { HostSays } from '../test-support/fake-host'
import * as P from '../protocol/index'
import { ServiceError } from './connection'
import { StoreFailed } from './host'
import { plain, type Mail } from './mail'

const texts = async (p: Plugin) => Promise.all(p.mail.all().map(async (i) => (await p.mail.content(i.id))?.text)).then((x) => x.reverse())
const whys = (p: Plugin) => p.mail.refusals().map((r) => r.why)
const kept = (p: Plugin) => p.store.messages.newest().map((k) => k.id)
/** Everything that this side holds or gave out */
const everything = (p: Plugin) => JSON.stringify([[...p.data], p.said, p.news, p.mail.all(), p.mail.refusals(), p.mail.toHand(), p.team.warnings()])

test('a message is verified, kept, told once and acknowledged once, by sync and live', async () => {
  const { t, ana, ben, s, p } = await acme()
  const a = await write(t, ben, ana.person, { title: 'MARKER title', text: 'MARKER one' })
  s.message(a)
  await p.resume()
  assert.deepEqual(p.news.map((i) => i.id), [a.id])
  assert.deepEqual(p.news[0], {
    id: a.id, conversation: a.conversation, inReplyTo: null, from: ben.person, to: ana.person, at: AT, receivedAt: AT,
    key: 'open', orphan: false, mine: false, sent: null, aside: false,
  })
  const b = await write(t, ben, ana.person, { conversation: a.conversation, inReplyTo: a.id, text: 'MARKER two' })
  await p.mail.event(s.message(b))
  assert.deepEqual([p.news.length, s.acks], [2, [a.id, b.id]])
  assert.deepEqual(await texts(p), ['MARKER one', 'MARKER two'])
  assert.equal(await p.mail.title(a.conversation), 'MARKER title')
  assert.deepEqual(p.mail.conversation(a.conversation).map((i) => [i.id, i.orphan]), [[a.id, false], [b.id, false]])
  assert.deepEqual(p.mail.toHand().map((i) => i.id), [b.id, a.id])
  assert.ok(!everything(p).includes('MARKER'), 'no title or text is given out but by content and title')
  const q = await p.again()
  await q.resume()
  assert.deepEqual([q.news.length, await texts(q)], [0, ['MARKER one', 'MARKER two']])
  assert.deepEqual(s.acks, [a.id, b.id, b.id], 'the last ones may be acknowledged again')
})

test('a new computer starts at the event of its first ready, and reads the past by history', async () => {
  const { t, ana, ben, s } = await acme({}, 3)
  const past = []
  for (let i = 1; i <= 7; i++) past.push(await write(t, ben, ana.person, { text: 'past ' + i }))
  for (const m of past) s.message(m)
  s.delivered.set(past[6].id, AT)
  const two = await t.join(ana, 'Ana', await newMachine(ana.person))
  s.record(t.records.at(-2)!)
  s.record(t.records.at(-1)!)
  s.record(await t.rekey(ana))
  s.acks.length = 0
  const p = await plugin(two, s)
  await p.resume()
  assert.deepEqual([p.mail.all(), p.news], [[], []])
  assert.deepEqual(s.asked.filter((f) => f.type === 'sync'), [{ type: 'sync', after: s.next() - 1 }])
  // The keys of an earlier epoch come with the wrap of its join: here there is none
  assert.deepEqual(await p.mail.older(null), { more: true })
  assert.deepEqual(p.mail.all().map((i) => i.key), ['no_key', 'no_key', 'no_key'])
  assert.deepEqual(s.acks, [])
  await p.team.keys.add(t.keys.map(P.toB64))
  await p.mail.check()
  assert.deepEqual(await texts(p), ['past 5', 'past 6', 'past 7'])
  assert.deepEqual(await p.mail.older(null), { more: true })
  assert.deepEqual(await p.mail.older(null), { more: false })
  assert.deepEqual(await texts(p), past.map((_, i) => 'past ' + (i + 1)))
  assert.deepEqual([p.news, p.mail.toHand()], [[], []], 'nothing of the past is news')
  assert.deepEqual([...new Set(s.acks)].sort(), past.slice(0, 6).map((m) => m.id).sort(), 'the last one was delivered already')
})

test('each reason a message is refused for: its sentence, nothing of its content, and the next one goes on', async () => {
  const { t, ana, ben, cat, s, p } = await acme()
  const evil = await newMachine()
  const deep = P.utf8('{"title":"MARKER","text":' + '['.repeat(30_000) + ']'.repeat(30_000) + '}')
  const enc = (o: object) => P.utf8(JSON.stringify(o))
  const mark = { title: 'MARKER', text: 'MARKER' }
  const other = t.fork()
  await other.add('settings', ana, { retentionDays: 40 })
  await t.add('settings', ana, { retentionDays: 50 })
  s.record(t.records.at(-1)!)
  const spaced = await write(t, ben, ana.person, mark)
  const loose = P.utf8(JSON.stringify(JSON.parse(P.fromUtf8(P.fromB64(spaced.wire.payload))), null, 1))
  const cases: [string, P.Signed, string][] = [
    ['a changed signature', { ...(await write(t, ben, ana.person, mark)).wire, sig: P.toB64(P.randomBytes(64)) }, 'proof'],
    ['signed by another key', (await write(t, ben, ana.person, { ...mark, sign: evil.sign })).wire, 'proof'],
    ['a computer nobody let in', (await write(t, evil, ana.person, mark)).wire, 'proof'],
    ['one of another person', (await write(t, ben, ana.person, { ...mark, from: { person: cat.person, machine: ben.id } })).wire, 'proof'],
    ['a message between two others', (await write(t, ben, cat.person, mark)).wire, 'proof'],
    ['another team', (await write(t, ben, ana.person, { ...mark, team: P.toB64(P.randomBytes(32)) })).wire, 'proof'],
    ['to oneself', (await write(t, ana, ana.person, mark)).wire, 'proof'],
    ['an epoch that was not in force', (await write(t, ben, ana.person, { ...mark, epoch: 2 })).wire, 'proof'],
    ['a record that does not come', (await write(t, ben, ana.person, { ...mark, head: { seq: 99, hash: t.state.hash } })).wire, 'hidden'],
    ['another history', (await write(other, ben, ana.person, mark)).wire, 'hidden'],
    ['a content nested as deep as it fits', (await write(t, ben, ana.person, { content: deep })).wire, 'unreadable'],
    ['encrypted with another key', (await write(t, ben, ana.person, { ...mark, key: P.randomBytes(32) })).wire, 'unreadable'],
    ['a text past its limit', (await write(t, ben, ana.person, { content: enc({ title: 'MARKER', text: 'M'.repeat(32_769) }) })).wire, 'unreadable'],
    ['a control character', (await write(t, ben, ana.person, { content: enc({ title: 'MARKER', text: 'MARKER\u0007' }) })).wire, 'unreadable'],
    ['no title in a first one', (await write(t, ben, ana.person, { content: enc({ text: 'MARKER' }) })).wire, 'unreadable'],
    ['another written form', await signedAs(loose, ben), 'unreadable'],
    ['not a message at all', { payload: P.toB64(P.utf8('MARKER')), sig: P.toB64(P.randomBytes(64)) }, 'unreadable'],
    ['a field nobody knows', (await write(t, ben, ana.person, { ...mark, more: { MARKER: 1 } })).wire, 'newer'],
    ['another version', (await write(t, ben, ana.person, { ...mark, more: { v: 2 } })).wire, 'newer'],
    ['a field nobody knows in its content', (await write(t, ben, ana.person, { content: enc({ ...mark, color: 'MARKER' }) })).wire, 'newer'],
  ]
  const good: string[] = []
  const send = async () => {
    const g = await write(t, ben, ana.person, { text: 'good ' + good.length })
    s.message(g)
    good.push(g.id)
  }
  await send()
  for (const [, wire] of cases) {
    s.message({ wire })
    await send()
  }
  await p.resume()
  assert.deepEqual(p.mail.refusals().map((r) => r.why).map((why, i) => [cases[i]?.[0], why]), cases.map(([what, , why]) => [what, why]))
  assert.deepEqual([p.news.map((i) => i.id), s.acks], [good, good])
  assert.ok(!everything(p).includes('MARKER'))
  assert.deepEqual(p.team.warnings().map((w) => [w.kind, w.person]), [['hidden_change', ben.person], ['two_logs', ben.person]])
  const before = p.mail.refusals()
  await p.mail.dismiss(before[0].id)
  const q = await p.again()
  await q.resume()
  assert.deepEqual([q.news, q.mail.refusals()], [[], before.slice(1)], 'a restart brings none back')
  // Nor does history, dismissed or not
  await q.mail.older(null)
  assert.deepEqual(q.mail.refusals(), before.slice(1))

  // The same ones, live
  const u = await plugin(ana, s)
  await u.resume()
  for (const [, wire] of cases) await u.mail.event(s.message({ wire }))
  const last = await write(t, ben, ana.person)
  await u.mail.event(s.message(last))
  assert.deepEqual(whys(u), cases.map(([, , why]) => why))
  assert.deepEqual(u.news.map((i) => i.id), [last.id])
})
const signedAs = async (payload: P.Bytes, m: Machine): Promise<P.Signed> => {
  const key = await P.signKey(P.fromB64(m.sign))
  // The bytes are signed as they are, under the text that names what they are
  const made = await P.signPayload('message', { pub: key.pub, sign: async (d: P.Bytes) => key.sign(d) } as P.SignKey, JSON.parse(P.fromUtf8(payload)))
  return { payload: P.toB64(payload), sig: made.sig }
}

test('an error nobody foresaw while one opens refuses that one alone, by sync, live and by history', async () => {
  let bad = ''
  const open: typeof P.openMessage = async (m, key) => {
    if (m.id === bad) throw new TypeError('MARKER')
    return P.openMessage(m, key)
  }
  const { t, ana, ben, s, p } = await acme({ open })
  const three = [await write(t, ben, ana.person), await write(t, ben, ana.person), await write(t, ben, ana.person)]
  bad = three[1].id
  for (const m of three) s.message(m)
  await p.resume()
  assert.deepEqual([p.news.map((i) => i.id), whys(p), s.acks], [[three[0].id, three[2].id], ['unreadable'], [three[0].id, three[2].id]])
  const q = await p.again({ open })
  await q.resume()
  assert.deepEqual([q.news, whys(q)], [[], ['unreadable']])
  const live = [await write(t, ben, ana.person), await write(t, ben, ana.person)]
  bad = live[0].id
  for (const m of live) await q.mail.event(s.message(m))
  assert.deepEqual([q.news.map((i) => i.id), whys(q)], [[live[1].id], ['unreadable', 'unreadable']])
  const r = await plugin(ana, s, { open })
  await r.resume()
  await r.mail.older(null)
  assert.equal(r.mail.all().length, 4)
  assert.deepEqual(whys(r), ['unreadable'])
  for (const x of [p, q, r]) assert.ok(!everything(x).includes('MARKER'))
  // One that was kept, and does not open any more
  bad = three[0].id
  assert.equal(await q.mail.content(bad), null)
  assert.deepEqual(q.mail.all().map((i) => i.id), [live[1].id, three[2].id, bad])
  assert.equal((await q.mail.search('hi', null)).items.some((i) => i.id === bad), false)
})

test('a disk that fails, or a full one, refuses nothing: the cursor waits, and what came before is kept', async () => {
  const { t, ana, ben, s, p } = await acme()
  const three = [await write(t, ben, ana.person), await write(t, ben, ana.person), await write(t, ben, ana.person)]
  for (const m of three) s.message(m)
  let puts = 0
  p.disk.instead = (method, key) => (method === 'set' && key.startsWith('messages/') && ++puts === 2 ? new HostSays('action_failed') : null)
  await assert.rejects(p.resume(), StoreFailed)
  assert.deepEqual([p.news.map((i) => i.id), s.acks, whys(p)], [[three[0].id], [three[0].id], []])
  const lastSync = () => s.asked.filter((f) => f.type === 'sync').at(-1)
  await p.resume()
  assert.deepEqual(lastSync(), { type: 'sync', after: 6 })
  assert.deepEqual([p.news.map((i) => i.id), s.acks], [three.map((m) => m.id), three.map((m) => m.id)])
})

test('no more room: neither kept nor acknowledged, nor what comes after it, until one is handed over or set aside', async () => {
  const { t, ana, ben, s, p } = await acme({}, 4)
  // Until they came, however busy the computer is; what is asserted next says when they did not
  const acked = async (many: number) => { for (let i = 0; i < 600 && s.acks.length < many; i++) await soon(5) }
  const real = p.store.messages.put.bind(p.store.messages)
  let room = 2
  p.store.messages.put = async (k, pinned) => (room-- > 0 ? real(k, pinned) : false)
  const all = []
  for (let i = 0; i < 6; i++) all.push(await write(t, ben, ana.person))
  for (const m of all.slice(0, 5)) s.message(m)
  await p.resume()
  assert.deepEqual([kept(p).length, s.acks.length], [2, 2])
  await p.mail.event(s.message(all[5]))
  assert.equal(kept(p).length, 2, 'a later one does not jump over it')
  room = 1
  await p.mail.aside(all[0].id)
  await acked(3)
  await soon(50)
  assert.deepEqual([kept(p).length, s.acks], [3, all.slice(0, 3).map((m) => m.id)])
  room = 9
  await p.mail.handed(all[1].id)
  await acked(6)
  await soon(50)
  assert.deepEqual(s.acks, all.map((m) => m.id))
  assert.deepEqual(p.news.map((i) => i.id), all.map((m) => m.id))
  assert.deepEqual(p.mail.toHand().map((i) => i.id), all.slice(2).map((m) => m.id).reverse())
  await p.mail.event(s.message(await write(t, ben, ana.person)))
  assert.equal(p.news.length, 7, 'live again')
})

test('a stop at any write: nothing is lost, nothing twice', async () => {
  const { t, ana, ben, s, p } = await acme()
  const ms = [await write(t, ben, ana.person, { text: 'one' }), await write(t, ben, ana.person, { text: 'two' })]
  for (const m of ms) s.message(m)
  s.drop(ms[0].id)
  s.message(await write(t, ben, ana.person, { text: 'three' }))
  // The deletion comes after both were read
  s.events.splice(s.events.length - 3, 0, { event: 6, kind: 'message', message: ms[0].wire, receivedAt: AT })
  s.events.sort((a, b) => a.event - b.event)
  const start = new Map(p.data)
  for (let left = 0; ; left++) {
    const data = new Map(start)
    const x = await p.again({ data })
    x.disk.left = left
    const done = await Promise.race([x.resume().then(() => true), soon(60).then(() => false)])
    const y = await p.again({ data })
    await y.resume()
    assert.deepEqual([await texts(y), whys(y)], [['two', 'three'], []], `after ${left} writes`)
    assert.equal(new Set(kept(y)).size, kept(y).length)
    if (done) break
    assert.ok(left < 60)
  }
})

test('a removed computer: what it sent before the event of its removal arrives, what comes after does not, also after a restart between', async () => {
  const { t, ana, ben, s, p } = await acme()
  const head = { epoch: 1, head: { seq: t.state.seq, hash: t.state.hash }, key: t.keys[0] }
  const [early, late, last] = [await write(t, ben, ana.person, { ...head, text: 'early' }), await write(t, ben, ana.person, head), await write(t, ben, ana.person, head)]
  s.message(early)
  s.record(await t.remove(ana, { persons: [ben.person] }))
  s.message(late)
  // The log already holds the removal when `early` is read
  await p.resume()
  assert.deepEqual([p.news.map((i) => i.id), whys(p)], [[early.id], ['proof']])
  const q = await p.again()
  await q.resume()
  await q.mail.event(s.message(last))
  assert.deepEqual([q.news, whys(q)], [[], ['proof', 'proof']])

  // By history each is judged by its head
  const u = await plugin(ana, s)
  await u.resume()
  await u.mail.older(null)
  assert.deepEqual(u.mail.all().map((i) => i.id), [last.id, late.id, early.id])
  // And a removal that the log held when the cursor began has no event to wait for
  await u.mail.event(s.message(await write(t, ben, ana.person, head)))
  assert.deepEqual(whys(u), ['proof'])
})

test('a removal between ready and the reading of the log still waits for its event', async () => {
  const { t, ana, ben, s } = await acme()
  const p = await plugin(ana, s)
  const ready = s.ready()
  const early = await write(t, ben, ana.person)
  s.message(early)
  const removed = await t.remove(ana, { persons: [ben.person] })
  s.record(removed)
  await p.mail.resume(ready)
  assert.deepEqual([p.news.map((i) => i.id), whys(p)], [[early.id], []])
})

test('the log stops: nothing is taken, nothing is refused, and it comes once the log goes on', async () => {
  const { t, ana, ben, s, p } = await acme()
  const sound = t.records
  const m = await write(t, ben, ana.person)
  // A record of a kind that a later version brings
  const strange = await P.signPayload('log', await P.signKey(P.fromB64(ana.sign)), t.payload('acme', ana.id, {}))
  await p.mail.event(s.event({ kind: 'record', record: strange }) as P.TeamEvent)
  await p.mail.event(s.message(m))
  assert.deepEqual([p.news, whys(p), p.team.warnings().map((w) => w.kind)], [[], [], ['update']])
  t.records = [...sound, strange]
  await p.resume()
  assert.deepEqual([p.news, whys(p), s.count('sync')], [[], [], 0])
  // Restored: the same
  t.records = sound
  s.events = s.events.filter((e) => e.kind !== 'record' || e.record !== strange)
  p.hello(newId())
  await p.resume()
  assert.deepEqual([p.news, s.count('sync')], [[], 0])
  p.hello()
  await p.resume()
  assert.deepEqual(p.news.map((i) => i.id), [m.id])
})

test('a head that is ahead asks for the log once, and arrives when the record does', async () => {
  const { t, ana, ben, s, p } = await acme()
  await t.add('settings', ana, { retentionDays: 40 })
  await p.mail.event(s.message(await write(t, ben, ana.person)))
  assert.deepEqual([p.news.length, whys(p), s.count('log')], [1, [], 1])
  // The connection ends while it asks: nothing is refused
  await t.add('settings', ana, { retentionDays: 50 })
  s.before = async (f) => { if (f.type === 'log') throw new ServiceError('lost') }
  const m = s.message(await write(t, ben, ana.person))
  await assert.rejects(p.mail.event(m), ServiceError)
  assert.deepEqual([p.news.length, whys(p)], [1, []])
  s.before = async () => {}
  await p.resume()
  assert.equal(p.news.length, 2)
})

test('no key yet: shown as such and not acknowledged, then opened, told and acknowledged when the key comes', async () => {
  const { t, ana, ben, s, p } = await acme()
  s.record(await t.rekey(ana, ana.id))
  const m = await write(t, ben, ana.person, { text: 'closed' })
  const wrong = await write(t, ben, ana.person, { key: P.randomBytes(32) })
  s.message(m)
  s.message(wrong)
  await p.resume()
  assert.deepEqual([p.mail.toHand().map((i) => i.key), p.news, s.acks], [['no_key', 'no_key'], [], []])
  assert.equal(await p.mail.content(m.id), null)
  const q = await p.again()
  await q.resume()
  assert.deepEqual([q.news, s.acks], [[], []])
  await q.team.keys.add(t.keys.map(P.toB64))
  await q.mail.event(s.record(await t.add('settings', ana, { retentionDays: 40 })))
  assert.deepEqual([q.news.map((i) => [i.id, i.key]), s.acks, whys(q)], [[[m.id, 'open']], [m.id], ['unreadable']])
  assert.deepEqual(kept(q), [m.id], 'what did not open is not kept')
})

test('a conversation is of two persons and has one first message', async () => {
  const { t, ana, ben, cat, s, p } = await acme()
  const a = await write(t, ben, ana.person)
  await p.mail.event(s.message(a))
  for (const [from, over] of [
    [cat, { conversation: a.conversation, inReplyTo: a.id }],
    [ben, { conversation: a.conversation }],
    [ben, { inReplyTo: a.id }],
  ] as const) await p.mail.event(s.message(await write(t, from, ana.person, over)))
  assert.deepEqual([whys(p), p.news.length], [['proof', 'proof', 'proof'], 1])
})

test('a reply whose first message is not held asks for it once; when nobody has it any more, it says so', async () => {
  const { t, ana, ben, cat, s, p } = await acme()
  const first = await write(t, ana, ben.person, { title: 'Before', at: AT })
  s.events.push({ event: 1.5, kind: 'message', message: first.wire, receivedAt: AT } as never)
  s.events.sort((a, b) => a.event - b.event)
  const r = await write(t, ben, ana.person, { conversation: first.conversation, inReplyTo: first.id })
  await p.mail.event(s.message(r))
  assert.deepEqual([p.news.map((i) => i.orphan), await p.mail.title(first.conversation), s.count('history')], [[false], 'Before', 1])
  assert.equal(p.mail.item(first.id)?.sent, 'answered')
  // A third person in it
  await p.mail.event(s.message(await write(t, cat, ana.person, { conversation: first.conversation, inReplyTo: first.id })))
  assert.deepEqual(whys(p), ['proof'])
  const lone = newId()
  for (let i = 0; i < 2; i++) await p.mail.event(s.message(await write(t, ben, ana.person, { conversation: lone, inReplyTo: newId() })))
  assert.deepEqual([p.news.slice(1).map((i) => i.orphan), s.count('history'), await p.mail.title(lone)], [[true, true], 2, null])
  // The service refuses the question: the reply still arrives. No answer at all: it waits.
  s.before = async (f) => { if (f.type === 'history') throw new ServiceError('rate_limited', 9) }
  await p.mail.event(s.message(await write(t, ben, ana.person, { inReplyTo: newId() })))
  assert.equal(p.news.length, 4)
  s.before = async (f) => { if (f.type === 'history') throw new ServiceError('lost') }
  await assert.rejects(p.mail.event(s.message(await write(t, ben, ana.person, { inReplyTo: newId() }))), ServiceError)
  s.before = async () => {}
  await p.resume()
  assert.deepEqual([p.news.length, whys(p)], [5, ['proof']])
})

test("the person's own other computer: shown as sent, delivered and answered, never as news", async () => {
  const { t, ana, ben, s } = await acme()
  const two = await t.join(ana, 'Ana', await newMachine(ana.person))
  const p = await plugin(ana, s)
  await p.resume()
  const m = await write(t, two, ben.person)
  await p.mail.event(s.message(m))
  const sent = () => p.mail.item(m.id)?.sent
  assert.deepEqual([p.news, p.mail.toHand(), s.acks, p.mail.item(m.id)?.mine, sent()], [[], [], [], true, 'sent'])
  await p.mail.event(s.event({ kind: 'delivered', id: m.id, at: AT }) as P.TeamEvent)
  assert.equal(sent(), 'delivered')
  await p.mail.event(s.event({ kind: 'delivered', id: newId(), at: AT }) as P.TeamEvent)
  const r = await write(t, ben, ana.person, { conversation: m.conversation, inReplyTo: m.id })
  await p.mail.event(s.message(r))
  await p.mail.event(s.event({ kind: 'delivered', id: r.id, at: AT }) as P.TeamEvent)
  assert.deepEqual([sent(), p.mail.item(r.id)?.sent, p.store.messages.get(r.id)?.deliveredAt], ['answered', null, null])
  const q = await p.again()
  assert.equal(q.store.messages.get(m.id)?.deliveredAt, AT)
})

test('one that this computer sent is kept once, whichever comes first', async () => {
  const { t, ana, ben, s, p } = await acme()
  const [a, b] = [await write(t, ana, ben.person), await write(t, ana, ben.person)]
  const e = s.message(a)
  await p.mail.sent(a.wire, e.event, AT)
  await p.mail.event(e)
  const f = s.message(b)
  await p.mail.event(f)
  await p.mail.sent(b.wire, f.event, AT)
  assert.deepEqual([kept(p), p.news, s.acks], [[b.id, a.id], [], []])
})

test('the same id again, with the same or other bytes, by sync, live or after its deletion, is not told again', async () => {
  const { t, ana, ben, s, p } = await acme()
  const a = await write(t, ben, ana.person, { text: 'first' })
  await p.mail.event(s.message(a))
  await p.mail.event(s.message(a))
  await p.mail.event(s.message(await write(t, ben, ana.person, { id: a.id, text: 'second' })))
  assert.deepEqual([p.news.length, await texts(p), s.acks], [1, ['first'], [a.id, a.id, a.id]])
  await p.mail.event(s.event({ kind: 'deleted', id: a.id }) as P.TeamEvent)
  assert.deepEqual([await texts(p), await p.mail.content(a.id), p.mail.item(a.id)], [[], null, null])
  const q = await p.again()
  await q.resume()
  await q.mail.event(s.message(a))
  await q.mail.older(null)
  assert.deepEqual([q.news, q.mail.all(), kept(q)], [[], [], []])
  // A deletion that comes before its message
  const b = await write(t, ben, ana.person)
  await q.mail.event(s.event({ kind: 'deleted', id: b.id }) as P.TeamEvent)
  await q.mail.event(s.message(b))
  assert.deepEqual([q.news, q.mail.all()], [[], []])
})

test('a deletion takes its deliveries, then the replies to it, one that is being made included', async () => {
  const { t, ana, ben, s, p } = await acme()
  const [a, b] = [await write(t, ben, ana.person), await write(t, ben, ana.person)]
  for (const m of [a, b]) await p.mail.event(s.message(m))
  const d = await p.hand(a.id)
  assert.equal(await p.deliveries.opened(d.id), true)
  await p.reply(a.id)
  await p.reply(b.id)
  const real = p.deliveries.forget.bind(p.deliveries)
  p.deliveries.forget = async (id) => {
    // An agent answers right now: its delivery still holds
    if (p.deliveries.holds(d.id)) void p.reply(a.id)
    await real(id)
  }
  await p.mail.event(s.event({ kind: 'deleted', id: a.id }) as P.TeamEvent)
  assert.equal(p.deliveries.holds(d.id), false)
  assert.deepEqual(p.drafts.all().map((x) => x.inReplyTo), [b.id])

  // A disk that fails in the middle: both were tried, and the event comes again
  p.deliveries.forget = async () => { throw new StoreFailed() }
  s.drop(b.id)
  await assert.rejects(p.mail.event(s.events.at(-1)!), StoreFailed)
  assert.deepEqual([p.drafts.all(), p.mail.item(b.id), p.mail.all(), kept(p)], [[], null, [], [b.id]])
  const q = await p.again()
  await q.resume()
  assert.deepEqual(kept(q), [])
})

test("only one's own is deleted for both, and it is gone here once the service did it", async () => {
  const { t, ana, ben, s, p } = await acme()
  const [mine, theirs] = [await write(t, ana, ben.person), await write(t, ben, ana.person)]
  for (const m of [mine, theirs]) await p.mail.event(s.message(m))
  await assert.rejects(p.mail.remove(theirs.id), (e) => e instanceof ServiceError && e.code === 'forbidden')
  assert.equal(s.count('delete'), 0)
  s.before = async (f) => { if (f.type === 'delete') throw new ServiceError('lost') }
  await assert.rejects(p.mail.remove(mine.id), ServiceError)
  assert.ok(p.mail.item(mine.id))
  s.before = async () => {}
  await p.mail.remove(mine.id)
  assert.deepEqual([kept(p), p.mail.item(mine.id)], [[theirs.id], null])
})

test('the retention erases here too, from the time the service received each, with no connection', async () => {
  const { t, ana, ben, s, p } = await acme()
  await p.mail.event(s.record(await t.add('settings', ana, { retentionDays: 30 })))
  const [a, b] = [await write(t, ben, ana.person), await write(t, ben, ana.person)]
  await p.mail.event(s.message(a))
  await p.mail.event(s.message(b, later(3)))
  assert.equal(p.mail.item(b.id)?.receivedAt, AT, 'not later than now, whatever the service says')
  const d = await p.hand(a.id)
  await p.reply(a.id)
  p.time.ms = 30 * DAY
  await p.mail.sweep()
  assert.equal(kept(p).length, 2)
  p.time.ms = 30 * DAY + 1
  const forget = p.deliveries.forget
  p.deliveries.forget = async (id) => { if (id === b.id) throw new StoreFailed(); return forget.call(p.deliveries, id) }
  await assert.rejects(p.mail.sweep(), StoreFailed)
  assert.deepEqual([kept(p), p.drafts.all()], [[b.id], []], 'the other goes, and this one is tried again')
  p.deliveries.forget = forget
  await p.mail.sweep()
  assert.deepEqual([kept(p), p.deliveries.holds(d.id)], [[], false])
  // One that arrives too late is not kept, and its writer is not told that it arrived
  s.acks.length = 0
  p.news.length = 0
  const c = await write(t, ben, ana.person)
  await p.mail.event(s.message(c))
  assert.deepEqual([kept(p), p.news, s.acks], [[], [], []])
})

test('an id is known for the retention, or a year, and two days more; older than that is history, never news', async () => {
  for (const [days, window] of [[30, 32], [400, 367], [null, 367]] as const) {
    const { t, ana, ben, s, p } = await acme()
    await p.mail.event(s.record(await t.add('settings', ana, { retentionDays: days })))
    const a = await write(t, ben, ana.person)
    await p.mail.event(s.message(a))
    await p.mail.event(s.event({ kind: 'deleted', id: a.id }) as P.TeamEvent)
    p.news.length = 0
    p.time.ms = (window - 1) * DAY
    await p.mail.sweep()
    await p.mail.event(s.message(a, later(window - 1)))
    assert.deepEqual([p.news, kept(p)], [[], []])
    p.time.ms = window * DAY
    await p.mail.sweep()
    // The owner makes it longer: what was forgotten does not come back as news
    await p.mail.event(s.record(await t.add('settings', ana, { retentionDays: 1_000 })))
    const q = await p.again()
    await q.resume()
    await q.mail.event(s.message(a, later(window)))
    assert.deepEqual([q.news, q.mail.toHand(), kept(q)], [[], [], [a.id]], String(days))
    const now = await write(t, ben, ana.person, { at: later(window) })
    await q.mail.event(s.message(now, later(window)))
    assert.deepEqual(q.news.map((i) => i.id), [now.id])
  }
})

test('to hand over: until an agent read it, it is set aside, or one waits to read it', async () => {
  const { t, ana, ben, s, p } = await acme()
  const [a, b, c] = [await write(t, ben, ana.person), await write(t, ben, ana.person), await write(t, ben, ana.person)]
  for (const m of [a, b, c]) await p.mail.event(s.message(m))
  const ids = (x: Plugin = p) => x.mail.toHand().map((i) => i.id)
  const d = await p.hand(a.id)
  assert.deepEqual(ids(), [c.id, b.id])
  await p.deliveries.outcome(d.id, d.at, false, 'Orca did not answer.')
  assert.deepEqual(ids(), [c.id, b.id, a.id])
  await p.hand(a.id)
  await p.deliveries.opened(d.id)
  await p.mail.aside(b.id)
  assert.deepEqual([ids(), p.mail.item(b.id)?.aside, p.mail.item(a.id)?.aside], [[c.id], true, false])
  const q = await p.again()
  assert.deepEqual(ids(q), [c.id])
  // Handed over again, it stays until it is read
  assert.equal(await q.mail.hold(b.id), true)
  assert.deepEqual([ids(q), q.mail.item(b.id)?.aside], [[c.id, b.id], false])
  assert.equal(await q.mail.hold(newId()), false)
  await q.mail.aside(newId())
  assert.deepEqual(q.store.table('aside').all(), [])
})

test('older messages with no room on the disk are still shown, and leave with the plugin', async () => {
  const { t, ana, ben, s } = await acme()
  const ms = []
  for (let i = 0; i < 3; i++) ms.push(await write(t, ben, ana.person, { text: 'old ' + i }))
  for (const m of ms) s.message(m)
  const p = await plugin(ana, s)
  await p.resume()
  s.acks.length = 0
  p.store.messages.put = async () => false
  await p.mail.older(null)
  assert.deepEqual([await texts(p), kept(p), s.acks], [['old 0', 'old 1', 'old 2'], [], []])
  assert.equal(await p.mail.hold(ms[0].id), false)
  await p.mail.event(s.event({ kind: 'deleted', id: ms[1].id }) as P.TeamEvent)
  assert.deepEqual(await texts(p), ['old 0', 'old 2'])
  p.mail.load()
  assert.deepEqual(p.mail.all(), [])
})

test('older goes back until something new comes, one conversation or all, and never past its end', async () => {
  const { t, ana, ben, s } = await acme({}, 2)
  const one = await write(t, ben, ana.person, { text: 'a0' })
  s.message(one)
  for (let i = 1; i < 6; i++) s.message(await write(t, ben, ana.person, i % 2 ? { text: 'b' + i } : { conversation: one.conversation, inReplyTo: one.id, text: 'a' + i }))
  const p = await plugin(ana, s)
  await p.resume()
  assert.deepEqual([await p.mail.older(one.conversation), await texts(p)], [{ more: true }, ['a2', 'a4']])
  assert.deepEqual([await p.mail.older(one.conversation), await texts(p)], [{ more: false }, ['a0', 'a2', 'a4']])
  assert.deepEqual([await p.mail.older(null), await texts(p)], [{ more: true }, ['a0', 'a2', 'a4', 'b5']])
  // A service that always says there is more, and gives the same
  const ask = s.ask
  const q = await plugin(ana, { ...s, ask: (async (f: any) => (f.type === 'history' ? { ...(await ask({ ...f, before: undefined })), more: true } : ask(f))) as any })
  await q.resume()
  await q.mail.older(null)
  assert.deepEqual([await q.mail.older(null), (await texts(q)).length], [{ more: false }, 2])
})

test('a service that never ends an answer, or moves nothing, ends the connection', async () => {
  const { s, p } = await acme()
  const ask = s.ask
  ;(p.mail as any).ask = async (f: any) => (f.type === 'sync' ? { type: 'events', events: [], upTo: f.after, more: true } : ask(f))
  await assert.rejects(p.resume(), ServiceError)
})

test('search looks in the title, the text and the other name, with no accents and in any case, page by page', async () => {
  const { t, ana, ben, cat, s, p } = await acme({}, 2)
  const a = await write(t, ben, ana.person, { title: 'Fatura não paga', text: 'Olá' })
  const b = await write(t, ben, ana.person, { conversation: a.conversation, inReplyTo: a.id, text: 'Situação OK' })
  const c = await write(t, ana, cat.person, { title: 'Lunch', text: 'at noon' })
  for (const m of [a, b, c]) await p.mail.event(s.message(m))
  const all = async (words: string, x = p) => {
    const found: string[] = []
    for (let before: number | null = null, n = 0; ; n++) {
      const r: Awaited<ReturnType<Mail['search']>> = await x.mail.search(words, before)
      found.push(...r.items.map((i) => i.id))
      if ((before = r.before) === null) return found
      assert.ok(n < 9)
    }
  }
  assert.deepEqual(await all('FATURA nao'), [b.id, a.id])
  assert.deepEqual(await all('situacao'), [b.id])
  assert.deepEqual(await all('ben ola'), [a.id])
  assert.deepEqual(await all('cat noon'), [c.id])
  assert.deepEqual(await all('ana'), [], 'the other one, not oneself')
  assert.deepEqual(await all('fatura noon'), [])
  // On a new computer it brings them, and with no connection it looks at what is here
  const q = await plugin(ana, s)
  await q.resume()
  assert.deepEqual(await all('situacao', q), [b.id])
  s.before = async () => { throw new ServiceError('lost') }
  assert.deepEqual(await all('ola', q), [a.id])
  s.before = async () => { throw new ServiceError('rate_limited', 5) }
  await assert.rejects(all('ola', q), ServiceError)
})

test('an acknowledgement with no answer goes again, also after a restart, and stops nothing', async () => {
  const { t, ana, ben, s, p } = await acme()
  s.before = async (f) => { if (f.type === 'ack') throw new ServiceError('lost') }
  const [a, b] = [await write(t, ben, ana.person), await write(t, ben, ana.person)]
  await p.mail.event(s.message(a))
  assert.deepEqual([p.news.length, s.acks], [1, []])
  s.before = async () => {}
  const q = await p.again()
  await q.resume()
  assert.deepEqual(s.acks, [a.id])
  await q.mail.event(s.message(b))
  assert.deepEqual(s.acks, [a.id, b.id])
})

test('a cursor that was lost: everything is read again, and what is known is not news', async () => {
  const { t, ana, ben, cat, s, p } = await acme()
  const a = await write(t, ben, ana.person)
  await p.mail.event(s.message(a))
  await p.mail.event(s.record(await t.remove(ana, { persons: [cat.person] })))
  p.news.length = 0
  await p.store.blob('cursor').put(null)
  const q = await p.again()
  await q.resume()
  assert.deepEqual([q.news, kept(q)], [[], [a.id]])
  const late = await write(t, cat, ana.person, { epoch: 1, key: t.keys[0], head: { seq: 5, hash: q.team.hashAt(5)! } })
  await q.mail.event(s.message(late))
  assert.deepEqual(whys(q), ['proof'])
})

test('an owner that throws when it is told of a message stops none', async () => {
  const { t, ana, ben, s, p } = await acme()
  ;(p.mail as any).arrived = () => { throw new Error('MARKER') }
  await p.mail.event(s.message(await write(t, ben, ana.person)))
  await p.mail.event(s.message(await write(t, ben, ana.person)))
  assert.equal(s.acks.length, 2)
})

/** What the service sends again, or out of its order */
const push = (p: Plugin, s: Service, e: object) => p.mail.event({ event: s.next(), ...e } as P.TeamEvent)

test('an event before the cursor is not taken, live or by sync', async () => {
  const { t, ana, ben, s, p } = await acme()
  const a = await write(t, ben, ana.person)
  await p.mail.event(s.message(a))
  await push(p, s, { event: 2, kind: 'deleted', id: a.id })
  assert.deepEqual(kept(p), [a.id])
})

test('two removals: each one counts from its own event', async () => {
  const { t, ana, ben, cat, s, p } = await acme()
  const head = { epoch: 1, head: { seq: t.state.seq, hash: t.state.hash }, key: t.keys[0] }
  s.record(await t.remove(ana, { persons: [cat.person] }))
  const m = await write(t, ben, ana.person, head)
  s.message(m)
  s.record(await t.remove(ana, { persons: [ben.person] }))
  await p.resume()
  assert.deepEqual([p.news.map((i) => i.id), whys(p)], [[m.id], []])
})

test('one that asks for a log that stops is not refused: the cursor waits before it', async () => {
  const { t, ana, ben, s, p } = await acme()
  const sound = [...t.records]
  const strange = await P.signPayload('log', await P.signKey(P.fromB64(ana.sign)), t.payload('acme', ana.id, {}))
  const later = t.fork()
  await later.add('settings', ana, { retentionDays: 40 })
  t.records = [...sound, strange]
  const m = await write(later, ben, ana.person)
  await p.mail.event(s.message(m))
  await p.mail.event(s.message(await write(t, ben, ana.person)))
  assert.deepEqual([p.news, whys(p)], [[], []])
  // The plugin was updated: it reads that record, here a known one in its place
  t.records = later.records
  t.state = later.state
  await p.resume()
  assert.deepEqual([p.news.length, p.news[0].id, whys(p)], [2, m.id, []])
})

test('one that is too old when it comes is history, also before any sweep', async () => {
  const { t, ana, ben, s, p } = await acme()
  await p.mail.event(s.record(await t.add('settings', ana, { retentionDays: 400 })))
  p.time.ms = 368 * DAY
  const a = await write(t, ben, ana.person)
  await p.mail.event(s.message(a, later(368)))
  assert.deepEqual([p.news, p.mail.toHand(), kept(p), s.acks], [[], [], [a.id], [a.id]])
})

test('history: what is delivered, expired, of a third person or of another conversation', async () => {
  const { t, ana, ben, cat, s } = await acme()
  const mine = await write(t, ana, ben.person)
  const e = s.message(mine)
  const q = await plugin(ana, s)
  await q.resume()
  await q.mail.sent(mine.wire, e.event, AT)
  const other = await write(t, cat, ana.person, { conversation: mine.conversation, inReplyTo: mine.id })
  s.message(other)
  const old = await write(t, ben, ana.person)
  s.message(old, later(-400))
  s.delivered.set(mine.id, AT)
  const p = await plugin(ana, s)
  await p.resume()
  await p.mail.sent(mine.wire, e.event, AT)
  assert.equal(p.mail.item(mine.id)?.sent, 'sent')
  await p.mail.older(null)
  assert.deepEqual([p.mail.item(mine.id)?.sent, whys(p), kept(p)], ['delivered', ['proof'], [mine.id]])
  await push(p, s, { kind: 'delivered', id: mine.id, at: later(1) })
  assert.equal(p.store.messages.get(mine.id)?.deliveredAt, AT, 'the first time holds')
  // Told by the other computer first, then by this one
  await p.mail.sent(mine.wire, e.event, AT)
  assert.equal(p.mail.item(mine.id)?.sent, 'delivered')
  const x = await plugin(ana, { ...s, ask: (async (f: any) => s.ask({ ...f, conversation: undefined })) as any })
  await x.resume()
  await x.mail.older(newId())
  assert.deepEqual([x.mail.all(), whys(x)], [[], []])
})

test('an older one that was delivered already is not acknowledged', async () => {
  const { t, ana, ben, s } = await acme()
  const ms = [await write(t, ben, ana.person), await write(t, ben, ana.person)]
  for (const m of ms) s.message(m)
  s.delivered.set(ms[0].id, AT)
  const p = await plugin(ana, s)
  await p.resume()
  await p.mail.older(null)
  assert.deepEqual(s.acks, [ms[1].id])
})

test('older does not count as received what did not arrive yet', async () => {
  const { t, ana, ben, s, p } = await acme()
  const real = p.store.messages.put
  p.store.messages.put = async () => false
  const m = await write(t, ben, ana.person)
  await p.mail.event(s.message(m))
  p.store.messages.put = real
  await p.mail.older(null)
  assert.deepEqual([p.mail.all(), s.acks], [[], []])
  await p.mail.check()
  assert.deepEqual([p.news.map((i) => i.id), s.acks], [[m.id], [m.id]])
})

test('a deletion makes room too, and takes the mark of what was set aside', async () => {
  const { t, ana, ben, s, p } = await acme()
  const [a, b] = [await write(t, ben, ana.person), await write(t, ben, ana.person)]
  await p.mail.event(s.message(a))
  await p.mail.aside(a.id)
  const real = p.store.messages.put
  p.store.messages.put = async () => false
  await p.mail.event(s.message(b))
  const mine = await write(t, ana, ben.person)
  p.store.messages.put = real
  await p.mail.sent(mine.wire, 99, AT)
  assert.deepEqual(p.news.map((i) => i.id), [a.id])
  await p.mail.remove(mine.id)
  await soon(50)
  assert.deepEqual(p.news.map((i) => i.id), [a.id, b.id])
  await p.mail.event(s.event({ kind: 'deleted', id: a.id }) as P.TeamEvent)
  assert.deepEqual(p.store.table('aside').all(), [])
  // One whose message left for want of room
  await p.mail.aside(b.id)
  await p.store.messages.remove(b.id)
  await p.mail.sweep()
  assert.deepEqual(p.store.table('aside').all(), [])
})

test('a deletion that the disk cut is ended by the next sweep', async () => {
  const { t, ana, ben, s, p } = await acme()
  const a = await write(t, ben, ana.person)
  await p.mail.event(s.message(a))
  const real = p.store.messages.remove
  p.store.messages.remove = async () => { throw new StoreFailed() }
  await assert.rejects(p.mail.event(s.event({ kind: 'deleted', id: a.id }) as P.TeamEvent), StoreFailed)
  p.store.messages.remove = real
  assert.deepEqual([p.mail.all(), kept(p)], [[], [a.id]])
  await p.mail.sweep()
  assert.deepEqual(kept(p), [])
})

test('a stop between two marks: one that was read, or set aside, does not come back to be handed over', async () => {
  const { t, ana, ben, s, p } = await acme()
  const [a, b] = [await write(t, ben, ana.person), await write(t, ben, ana.person)]
  for (const m of [a, b]) await p.mail.event(s.message(m))
  p.store.messages.unpin = async () => { throw new StoreFailed() }
  const d = await p.hand(a.id)
  await assert.rejects(p.deliveries.opened(d.id), StoreFailed)
  await assert.rejects(p.mail.aside(b.id), StoreFailed)
  assert.deepEqual(p.mail.toHand(), [])
})

test('one that waits for its key is not judged again when its event comes again', async () => {
  const { t, ana, ben, s, p } = await acme()
  s.record(await t.rekey(ana, ana.id))
  const m = await write(t, ben, ana.person)
  s.message(m)
  s.record(await t.remove(ana, { persons: [ben.person] }))
  await p.resume()
  await push(p, s, { kind: 'message', message: m.wire, receivedAt: AT })
  assert.deepEqual([kept(p), whys(p)], [[m.id], []])
})

test('until a signature passes, nobody is named, then or when that computer enters', async () => {
  const { t, ana, s, p } = await acme()
  const eve = await newMachine()
  await p.mail.event(s.message(await write(t, eve, ana.person, { head: { seq: 99, hash: t.state.hash } })))
  assert.deepEqual(whys(p), ['hidden'])
  await t.join(ana, 'Eve', eve)
  await p.team.catchUp()
  assert.deepEqual(p.team.warnings(), [])
})

test('older goes past what is here, ten pages at a time at most', async () => {
  const { t, ana, ben, s, p } = await acme({}, 1)
  const first = await write(t, ben, ana.person)
  s.events.push({ event: 0.5, kind: 'message', message: first.wire, receivedAt: AT } as never)
  for (let i = 0; i < 12; i++) await p.mail.event(s.message(await write(t, ben, ana.person)))
  assert.deepEqual([await p.mail.older(null), s.count('history'), p.mail.all().length], [{ more: true }, 10, 12])
  assert.deepEqual([await p.mail.older(null), s.count('history'), p.mail.all().length], [{ more: false }, 13, 13])
})

test('one fetched and then kept is shown once', async () => {
  const { t, ana, ben, s } = await acme()
  const m = await write(t, ben, ana.person)
  s.message(m)
  const p = await plugin(ana, s)
  await p.resume()
  const real = p.store.messages.put
  p.store.messages.put = async () => false
  await p.mail.older(null)
  p.store.messages.put = real
  assert.equal(await p.mail.hold(m.id), true)
  assert.deepEqual([p.mail.all().map((i) => i.id), p.mail.toHand().map((i) => i.id)], [[m.id], [m.id]])
})

test('what is fetched and not kept has a limit, and so have the refusals', async () => {
  const { t, ana, ben, s } = await acme()
  for (let i = 0; i < 170; i++) s.message(await write(t, ben, ana.person, { text: 'x'.repeat(32_000) }))
  const p = await plugin(ana, s)
  await p.resume()
  p.store.messages.put = async () => false
  while ((await p.mail.older(null)).more);
  const n = p.mail.all().length
  assert.ok(n > 100 && n < 170, String(n))
  assert.equal(p.mail.all().at(-1)?.id, p.mail.conversation(p.mail.all().at(-1)!.conversation)[0].id)
  for (let i = 0; i < 210; i++) s.message({ wire: { payload: 'AAAA', sig: `A${i}` } })
  await p.resume()
  assert.deepEqual([p.mail.refusals().length, p.mail.refusals().at(-1)?.id], [200, s.next() - 1])
})

test('a cursor that was lost, with no message here: nothing between is lost', async () => {
  const { t, ana, ben, s, p } = await acme()
  const a = await write(t, ben, ana.person)
  await p.mail.event(s.message(a))
  await p.mail.event(s.event({ kind: 'deleted', id: a.id }) as P.TeamEvent)
  await p.store.blob('cursor').put(null)
  const b = await write(t, ben, ana.person)
  s.message(b)
  const q = await p.again()
  await q.resume()
  assert.deepEqual(q.news.map((i) => i.id), [b.id])
})

test('the first cursor is on the disk before anything else: the past is never news, whatever stops it', async () => {
  const { t, ana, ben, s } = await acme()
  const past = [await write(t, ben, ana.person), await write(t, ben, ana.person)]
  for (const m of past) s.message(m)
  // The connection drops after the log, and the hourly sweep comes before the next one
  const p = await plugin(ana, s)
  await p.team.catchUp()
  await p.mail.sweep()
  await p.resume()
  // The disk refuses the first cursor
  const q = await plugin(ana, s)
  q.disk.instead = (method, key) => (method === 'set' && key.startsWith('cursor/') ? new HostSays('action_failed') : null)
  await assert.rejects(q.resume(), StoreFailed)
  await q.mail.sweep()
  q.disk.instead = () => null
  await q.resume()
  assert.deepEqual([p.news, q.news, p.mail.toHand(), q.mail.toHand(), s.acks], [[], [], [], [], []])
  // A stop at any write
  for (let left = 0; ; left++) {
    const x = await plugin(ana, s)
    x.disk.left = left
    const done = await Promise.race([x.resume().then(() => true, () => false), soon(20).then(() => false)])
    x.disk.left = 0
    const y = await plugin(ana, s, { data: x.data, secrets: x.secrets })
    await y.resume()
    assert.deepEqual([y.news, y.mail.toHand()], [[], []], String(left))
    if (done) break
    assert.ok(left < 40)
  }
})

test('what a removed computer sent after the event of its removal is refused by history too', async () => {
  const { t, ana, ben, s, p } = await acme()
  const head = { epoch: 1, head: { seq: t.state.seq, hash: t.state.hash }, key: t.keys[0] }
  s.record(await t.remove(ana, { persons: [ben.person] }))
  const late = await write(t, ben, ana.person, { ...head, text: 'MARKER' })
  await p.resume()
  await p.mail.event(s.message(late))
  assert.deepEqual(whys(p), ['proof'])
  await p.mail.older(null)
  assert.deepEqual([p.mail.all(), await p.mail.hold(late.id), (await p.mail.search('marker', null)).items], [[], false, []])
})

test('of two first messages with one conversation, history keeps the one that came first', async () => {
  const { t, ana, ben, cat, s } = await acme()
  const real = await write(t, ben, ana.person, { text: 'real' })
  const forged = await write(t, cat, ana.person, { conversation: real.conversation, text: 'forged' })
  s.message(real)
  s.message(forged)
  const p = await plugin(ana, s)
  await p.resume()
  await p.mail.older(null)
  assert.deepEqual([await texts(p), whys(p)], [['real'], ['proof']])
})

test('one wrong time from the service erases nothing, and hides nothing later', async () => {
  const { t, ana, ben, s, p } = await acme()
  const m = await write(t, ben, ana.person)
  await p.mail.event(s.message(m))
  await p.reply(m.id)
  p.clock.hello('9999-12-31T23:59:59.999Z')
  await p.mail.sweep()
  assert.deepEqual([p.mail.all().length, p.drafts.all().length], [1, 1])
  const q = await p.again()
  await q.resume()
  await q.mail.event(s.message(await write(t, ben, ana.person)))
  assert.deepEqual([q.news.length, q.mail.all().length], [1, 2])
})

test('what is not kept is not acknowledged', async () => {
  const { t, ana, ben, s, p } = await acme()
  await p.mail.event(s.message(await write(t, ben, ana.person), '2020-01-01T00:00:00.000Z'))
  const real = p.store.messages.put
  // One that is not news leaves at once for want of room
  p.store.messages.put = async () => true
  await p.mail.event(s.message(await write(t, ben, ana.person, { at: '2020-01-01T00:00:00.000Z' })))
  p.store.messages.put = real
  assert.deepEqual([s.acks, p.mail.all(), p.news], [[], [], []])
})

test('with no room, deletions and removals still count, once each', async () => {
  const { t, ana, ben, cat, s, p } = await acme({}, 2)
  const real = p.store.messages.put.bind(p.store.messages)
  let room = 1
  p.store.messages.put = async (k, pinned) => (room-- > 0 ? real(k, pinned) : false)
  const [a, b, c] = [await write(t, ben, ana.person), await write(t, ben, ana.person), await write(t, ben, ana.person)]
  for (const m of [a, b, c]) s.message(m)
  await p.resume()
  assert.deepEqual(kept(p), [a.id])
  // Live, and `a` was taken by an agent of nobody: it is not what makes room here
  await p.mail.event(s.record(await t.remove(ana, { persons: [cat.person] })))
  assert.ok(p.team.removedAt(cat.id))
  await p.mail.event(s.event({ kind: 'deleted', id: a.id }) as P.TeamEvent)
  await soon()
  assert.deepEqual(p.mail.all(), [])
  // By sync, pages after the one that waits
  s.record(await t.add('settings', ana, { retentionDays: 77 }))
  s.event({ kind: 'deleted', id: c.id })
  const n = s.count('sync')
  await p.mail.check()
  await soon()
  assert.ok(s.count('sync') - n < 12, 'and it does not go round')
  room = 9
  await p.mail.check()
  assert.deepEqual([kept(p), p.news.map((i) => i.id)], [[b.id], [a.id, b.id]], 'sent before the removal, and the deleted one never shown')
})

test('a removal that waits behind a full disk stops nothing sent before it', async () => {
  const { t, ana, ben, s, p } = await acme()
  const head = { epoch: 1, head: { seq: t.state.seq, hash: t.state.hash }, key: t.keys[0] }
  const real = p.store.messages.put.bind(p.store.messages)
  p.store.messages.put = async () => false
  const early = await write(t, ben, ana.person, head)
  await p.mail.event(s.message(early))
  await p.mail.event(s.record(await t.remove(ana, { persons: [ben.person] })))
  p.store.messages.put = real
  await p.mail.check()
  await p.mail.event(s.message(await write(t, ben, ana.person, head)))
  assert.deepEqual([p.news.map((i) => i.id), whys(p)], [[early.id], ['proof']])
})

test('a removal in the log whose event never comes counts from the end of the next sync', async () => {
  const { t, ana, ben, s, p } = await acme()
  const head = { epoch: 1, head: { seq: t.state.seq, hash: t.state.hash }, key: t.keys[0] }
  await t.remove(ana, { persons: [ben.person] })
  const early = await write(t, ben, ana.person, head)
  s.message(early)
  await p.resume()
  await p.mail.event(s.message(await write(t, ben, ana.person, head)))
  assert.deepEqual([p.news.map((i) => i.id), whys(p)], [[early.id], ['proof']])
})

test('a message that the service has no more is erased here too', async () => {
  const { t, ana, ben, s, p } = await acme()
  const mine = await write(t, ana, ben.person)
  await p.mail.event(s.message(mine))
  s.before = async (f) => { if (f.type === 'delete') throw new ServiceError('not_found') }
  await p.mail.remove(mine.id)
  assert.deepEqual(p.mail.all(), [])
})

test('many known ids are room too: the messages wait, and go on when there is some', async () => {
  const { t, ana, ben, p } = await acme()
  const ids = Object.fromEntries(Array.from({ length: 20_000 }, () => [newId(), 20_454]))
  await p.store.blob('ids').put({ seen: ids, gone: {}, floor: 0 })
  p.mail.load()
  // Large ones, copied: only their ids differ
  const { wire } = await write(t, ben, ana.person)
  const fill = { event: 1, receivedAt: AT, deliveredAt: null, from: ben.person, to: ana.person, wire: { payload: wire.payload + 'A'.repeat(70_000), sig: wire.sig } }
  let n = 0
  while (await p.store.messages.put({ ...fill, id: 'x' + n++, conversation: newId() }, true)) assert.ok(n < 80)
  await p.store.blob('ids').put({ seen: { ...ids, [newId()]: 1 }, gone: {}, floor: 0 })
})

test('a service that said an event too far is not believed for ever', async () => {
  const { t, ana, ben, s, p } = await acme()
  await p.mail.resume({ ...s.ready(), event: 9_000_000 })
  let far = true
  const real = (p.mail as any).ask
  ;(p.mail as any).ask = async (f: any, a: string) => { const x = await real(f, a); return f.type === 'sync' && far ? { ...x, upTo: 9_000_000 } : x }
  await p.mail.check()
  far = false
  const m = await write(t, ben, ana.person)
  s.message(m)
  await p.resume()
  assert.deepEqual(p.news.map((i) => i.id), [m.id])
})

test('an owner whose promise rejects, a held one that expires, and our own with no room', async () => {
  const { t, ana, ben, s, p } = await acme()
  ;(p.mail as any).arrived = async () => { throw new Error('x') }
  const m = await write(t, ben, ana.person)
  await p.mail.event(s.message(m))
  await soon()
  assert.equal(await p.mail.hold(m.id), true)
  const real = p.store.messages.put
  p.store.messages.put = async () => false
  const mine = await write(t, ana, ben.person, { text: 'mine' })
  const e = s.message(mine)
  await p.mail.sent(mine.wire, e.event, AT)
  p.store.messages.put = real
  assert.equal((await p.mail.content(mine.id))?.text, 'mine')
  p.time.ms = 400 * DAY
  assert.equal(await p.mail.hold(m.id), false)
})

test('a longer retention brings back nothing that expired while the shorter one was in force', async () => {
  const { t, ana, ben, s, p } = await acme()
  await p.mail.event(s.record(await t.add('settings', ana, { retentionDays: 30 })))
  const [a, b] = [await write(t, ben, ana.person), await write(t, ben, ana.person)]
  await p.mail.event(s.message(a))
  p.time.ms = 20 * DAY
  await p.mail.event(s.message(b, later(20)))
  assert.equal(kept(p).length, 2)
  // Off for a while: the period became longer after the first had expired, and the service forgot its deletion
  s.record(await t.add('settings', ana, { retentionDays: 300, at: later(40) }))
  s.record(await t.add('settings', ana, { retentionDays: null, at: later(45) }))
  p.time.ms = 50 * DAY
  const q = await p.again()
  q.clock.hello(later(50))
  await q.resume()
  await q.mail.sweep()
  assert.deepEqual([kept(q), q.mail.all().map((i) => i.id)], [[b.id], [b.id]])
  await q.mail.older(null)
  assert.deepEqual(q.mail.all().map((i) => i.id), [b.id])
})

test('no room: in one answer the deletion after the messages counts, and one that moves nothing is not asked again', async () => {
  const { t, ana, ben, s, p } = await acme()
  const a = await write(t, ben, ana.person)
  await p.mail.event(s.message(a))
  p.store.messages.put = async () => false
  s.message(await write(t, ben, ana.person))
  s.event({ kind: 'deleted', id: a.id })
  const real = (p.mail as any).ask
  let asked = 0
  ;(p.mail as any).ask = async (f: any, to: string) => {
    const x = await real(f, to)
    if (f.type !== 'sync') return x
    assert.ok(++asked < 20, 'it goes round')
    return { ...x, more: true }
  }
  await p.mail.check()
  assert.deepEqual(p.mail.all(), [])
})

test('acknowledgements go a thousand at a time', async () => {
  const { s, p } = await acme()
  await p.store.blob('cursor').put({ at: s.next() - 1, passed: {}, acks: Array.from({ length: 2_500 }, () => newId()) })
  p.mail.load()
  await p.resume()
  assert.deepEqual(s.asked.flatMap((f) => (f.type === 'ack' ? [f.ids.length] : [])), [1_000, 1_000, 500])
})

test('a removal that comes to the log while the sync runs still waits for its event', async () => {
  const { t, ana, ben, cat, s, p } = await acme()
  const head = { epoch: 1, head: { seq: t.state.seq, hash: t.state.hash }, key: t.keys[0] }
  const before = await write(t, ben, ana.person, head)
  let once = true
  s.before = async (f) => {
    if (f.type !== 'sync' || !once) return
    once = false
    // Written after the log was read, and named by a message that comes before its event
    await t.remove(ana, { persons: [ben.person] })
    s.message(await write(t, cat, ana.person))
  }
  await p.resume()
  await p.mail.event(s.message(before))
  assert.deepEqual([p.news.length, whys(p)], [2, []])
})

test('deleted while it is held for another agent: it is not', async () => {
  const { t, ana, ben, s, p } = await acme()
  const m = await write(t, ben, ana.person)
  await p.mail.event(s.message(m))
  const table = p.store.table<string>('aside')
  const real = table.remove.bind(table)
  let once = true
  table.remove = async (id) => {
    if (once) { once = false; await p.mail.event(s.event({ kind: 'deleted', id: m.id }) as P.TeamEvent) }
    return real(id)
  }
  assert.equal(await p.mail.hold(m.id), false)
})

test('a conversation with a missing first message is asked for again on the next connection', async () => {
  const { t, ana, ben, s, p } = await acme()
  const [conversation, inReplyTo] = [newId(), newId()]
  const reply = () => write(t, ben, ana.person, { conversation, inReplyTo })
  await p.mail.event(s.message(await reply()))
  await p.mail.event(s.message(await reply()))
  assert.equal(s.count('history'), 1)
  await p.resume()
  await p.mail.event(s.message(await reply()))
  assert.equal(s.count('history'), 2)
})

test('a ready behind what was read already announces nothing of the past, of a computer that joined later', async () => {
  const { t, ana, ben, s } = await acme()
  for (let i = 0; i < 5; i++) s.message(await write(t, ben, ana.person, { text: 'past' }))
  const p = await plugin(ana, s)
  await p.resume()
  const ready = s.ready()
  const m = await write(t, ben, ana.person)
  s.message(m)
  // A check that was waiting reads one more than `ready` said
  await p.mail.check()
  await p.mail.resume(ready)
  assert.deepEqual([p.news.map((i) => i.id), p.mail.toHand().length, s.acks.filter((id) => id !== m.id)], [[m.id], 1, []])
})

test('a removal is not forgotten by a cursor that goes back', async () => {
  const { t, ana, ben, s, p } = await acme()
  const head = { epoch: 1, head: { seq: t.state.seq, hash: t.state.hash }, key: t.keys[0] }
  await p.mail.event(s.record(await t.remove(ana, { persons: [ben.person] })))
  await p.mail.event(s.message(await write(t, ben, ana.person, head)))
  assert.deepEqual(whys(p), ['proof'])
  s.events = s.events.filter((e) => e.kind !== 'record')
  s.more = 1
  const late = await write(t, ben, ana.person, head)
  s.message(late)
  await p.mail.resume({ ...s.ready(), event: 1 })
  assert.deepEqual([p.news, p.mail.all()], [[], []])
})

test("with this computer's clock years behind, a new message is not taken for an old one later", async () => {
  const { t, ana, ben, s } = await acme()
  s.record(await t.add('settings', ana, { retentionDays: 90 }))
  const data = new Map<string, string>()
  const p = await plugin(ana, s, { data })
  ;(p.clock as any).wall = () => Date.parse('2023-06-01T00:00:00.000Z')
  ;(p.clock as any).last = null
  await p.store.blob('clock').put(null)
  p.hello()
  await p.resume()
  const m = await write(t, ben, ana.person)
  await p.mail.event(s.message(m))
  assert.equal(p.mail.item(m.id)?.receivedAt, AT)
  ;(p.clock as any).wall = Date.now
  p.hello()
  await p.mail.sweep()
  assert.deepEqual(p.mail.toHand().map((i) => i.id), [m.id])
})

test('what is known and not here is not acknowledged, and a deletion refused for one not held marks nothing', async () => {
  const { t, ana, ben, s, p } = await acme()
  const real = p.store.messages.put
  p.store.messages.put = async () => true
  const old = await write(t, ben, ana.person, { at: '2020-01-01T00:00:00.000Z' })
  const e = s.message(old)
  await p.mail.event(e)
  p.store.messages.put = real
  await p.mail.event(s.event({ kind: 'message', message: old.wire, receivedAt: AT }) as P.TeamEvent)
  assert.deepEqual(s.acks, [])
  const m = await write(t, ben, ana.person)
  s.before = async (f) => { if (f.type === 'delete') throw new ServiceError('not_found') }
  await assert.rejects(p.mail.remove(m.id), { code: 'not_found' })
  await p.mail.event(s.message(m))
  assert.deepEqual(p.news.map((i) => i.id), [m.id])
})

test('a removal counted at the end of a sync refuses nothing that came before it', async () => {
  const { t, ana, ben, s, p } = await acme()
  const old = await write(t, ben, ana.person)
  s.message(old)
  await p.resume()
  await p.store.messages.remove(old.id)
  await t.remove(ana, { persons: [ben.person] })
  await p.resume()
  await p.mail.older(null)
  assert.deepEqual([p.mail.all().map((i) => i.id), whys(p)], [[old.id], []])
})

test('when the numbers of a restored service start lower, a removal counts from the end of that sync', async () => {
  const { t, ana, ben, s, p } = await acme()
  const head = { epoch: 1, head: { seq: t.state.seq, hash: t.state.hash }, key: t.keys[0] }
  for (let i = 0; i < 6; i++) await p.mail.event(s.message(await write(t, ben, ana.person, head)))
  await p.mail.event(s.record(await t.remove(ana, { persons: [ben.person] })))
  const known = p.news.length
  s.events = []
  await p.mail.resume({ ...s.ready(), event: 1 })
  const late = await write(t, ben, ana.person, head)
  await p.mail.event({ ...(s.message(late) as any), event: 2 })
  assert.deepEqual([p.news.length, p.mail.item(late.id)], [known, null])
})

test('room that comes while the log is read again: the messages that waited still come, and the live ones after', async () => {
  const { t, ana, ben, s, p } = await acme()
  const real = p.store.messages.put.bind(p.store.messages)
  let room = 1
  p.store.messages.put = async (k, pinned) => (room-- > 0 ? real(k, pinned) : false)
  const [a, b, c] = [await write(t, ben, ana.person), await write(t, ben, ana.person), await write(t, ben, ana.person)]
  s.message(a)
  s.message(b)
  await p.resume()
  s.before = async (f) => { if (f.type === 'log') await soon(15) }
  const reading = p.team.catchUp()
  await soon(2)
  room = 9
  await p.mail.aside(a.id)
  await reading
  await soon(40)
  await p.mail.event(s.message(c))
  assert.deepEqual(p.news.map((i) => i.id), [a.id, b.id, c.id])
})

test('a service that cuts after so much, with many events: each connection goes on where the last one stopped, and nothing is told twice', async () => {
  const { t, ana, ben, s, p } = await acme({}, 2)
  await p.resume()
  const all = []
  for (let i = 0; i < 9; i++) all.push(await write(t, ben, ana.person))
  for (const m of all) s.message(m)
  let left = 0
  s.before = async (f) => { if (f.type === 'sync' && left-- <= 0) throw new ServiceError('lost') }
  let n = 0
  for (; n < 12 && kept(p).length < 9; n++) {
    left = 2
    await p.resume().catch(() => {})
  }
  assert.deepEqual([kept(p), p.news.length, n], [all.map((m) => m.id).reverse(), 9, 3])
})

test('with no room and a service that cuts after so much, what comes after is read to its end too', async () => {
  const { t, ana, ben, s, p } = await acme({}, 2)
  await p.resume()
  const a = await write(t, ben, ana.person)
  await p.mail.event(s.message(a))
  p.store.messages.put = async () => false
  for (let i = 0; i < 9; i++) s.message(await write(t, ben, ana.person))
  s.event({ kind: 'deleted', id: a.id })
  let left = 0
  s.before = async (f) => { if (f.type === 'sync' && left-- <= 0) throw new ServiceError('lost') }
  let n = 0
  for (; n < 12 && p.mail.all().length; n++) {
    left = 3
    await p.resume().catch(() => {})
  }
  assert.deepEqual([p.mail.all(), n < 6], [[], true])
})

test('with no room, and a restored service whose numbers start lower: what comes after is read from there', async () => {
  const { t, ana, ben, s, p } = await acme({}, 2)
  await p.resume()
  const a = await write(t, ben, ana.person)
  await p.mail.event(s.message(a))
  p.store.messages.put = async () => false
  const start = s.next()
  for (let i = 0; i < 6; i++) s.message(await write(t, ben, ana.person))
  await p.resume()
  assert.deepEqual(p.mail.all().map((i) => i.id), [a.id])
  // Another event with a number that was read already
  s.events = s.events.filter((e) => e.event <= start)
  s.more = 0
  s.event({ kind: 'deleted', id: a.id })
  await p.resume()
  assert.deepEqual(p.mail.all(), [])
})

const SHOP = { id: 'p:1', name: 'acme-shop' }

test('the project of a conversation stays when its messages leave the disk, and goes when they are deleted or past their time', async () => {
  const { t, ana, ben, s, p } = await acme()
  const [a, b] = [await write(t, ben, ana.person), await write(t, ben, ana.person)]
  for (const m of [a, b]) {
    await p.mail.event(s.message(m))
    await p.talks.choose(m.conversation, SHOP, m === a ? [] : p.mail.conversation(m.conversation))
    await p.store.table<object>('origins').put(m.conversation, { conversation: m.conversation, origin: null, at: 1 })
  }
  const next = await write(t, ben, ana.person, { conversation: a.conversation, inReplyTo: a.id })
  await p.mail.event(s.message(next))
  await p.mail.sweep()
  assert.deepEqual(p.talks.known(a.conversation).length, 2, 'what is here is known by the next sweep')
  await p.talks.choose(a.conversation, SHOP, p.mail.conversation(a.conversation))
  // To make room, as the store does it by itself
  await p.store.messages.remove(a.id)
  await p.mail.sweep()
  assert.deepEqual([p.talks.project(a.conversation), p.talks.known(a.conversation).length], [SHOP, 2])
  await p.mail.event(s.event({ kind: 'deleted', id: next.id }) as P.TeamEvent)
  assert.deepEqual(p.talks.project(a.conversation), SHOP)
  await p.mail.event(s.event({ kind: 'deleted', id: a.id }) as P.TeamEvent)
  assert.deepEqual([p.talks.project(a.conversation), p.store.table('origins').all().length], [null, 1], 'one that is not held takes it too')
  p.time.ms += 400 * DAY
  await p.mail.event(s.record(await t.add('settings', ana, { retentionDays: 30 })))
  await p.mail.sweep()
  assert.deepEqual([kept(p), ...['talks', 'projects', 'origins'].map((x) => p.store.table(x as 'talks').all().length)], [[], 0, 0, 0])
})

test('a record that the disk refuses to erase keeps its message, and the next sweep ends both', async () => {
  const { t, ana, ben, s, p } = await acme()
  const a = await write(t, ben, ana.person)
  await p.mail.event(s.message(a))
  await p.talks.choose(a.conversation, SHOP, p.mail.conversation(a.conversation))
  const real = p.talks.gone
  p.talks.gone = async () => { throw new StoreFailed() }
  await assert.rejects(p.mail.event(s.event({ kind: 'deleted', id: a.id }) as P.TeamEvent), StoreFailed)
  p.talks.gone = real
  assert.deepEqual([p.mail.all(), kept(p)], [[], [a.id]])
  await p.mail.sweep()
  assert.deepEqual([kept(p), p.talks.project(a.conversation), p.store.table('projects').all()], [[], null, []])
})

test('a deletion of a message that is not on the disk takes its record, and one that the disk refused goes at the next sweep', async () => {
  const { t, ana, ben, s, p } = await acme()
  const a = await write(t, ben, ana.person)
  const b = await write(t, ben, ana.person, { conversation: a.conversation, inReplyTo: a.id })
  for (const m of [a, b]) await p.mail.event(s.message(m))
  await p.talks.choose(a.conversation, SHOP, p.mail.conversation(a.conversation))
  for (const m of [a, b]) await p.store.messages.remove(m.id)
  const real = p.talks.gone
  p.talks.gone = async () => { throw new StoreFailed() }
  await assert.rejects(p.mail.event(s.event({ kind: 'deleted', id: a.id }) as P.TeamEvent), StoreFailed)
  // The next one comes by the reading that follows a failure, which does not erase the first again
  s.event({ kind: 'deleted', id: b.id })
  await assert.rejects(p.resume(), StoreFailed)
  p.talks.gone = real
  assert.deepEqual(p.talks.project(a.conversation), SHOP)
  await p.mail.sweep()
  assert.deepEqual([p.talks.project(a.conversation), p.store.table('projects').all()], [null, []])
})

test('the retention ends the record of a message that left the disk', async () => {
  const { t, ana, ben, s, p } = await acme()
  await p.mail.event(s.record(await t.add('settings', ana, { retentionDays: 30 })))
  const a = await write(t, ben, ana.person)
  await p.mail.event(s.message(a))
  await p.talks.choose(a.conversation, SHOP, p.mail.conversation(a.conversation))
  await p.store.messages.remove(a.id)
  p.time.ms = 30 * DAY
  await p.mail.sweep()
  assert.deepEqual(p.talks.project(a.conversation), SHOP)
  p.time.ms = 30 * DAY + 1
  await p.mail.sweep()
  assert.deepEqual([p.talks.project(a.conversation), p.store.table('projects').all()], [null, []])
})

test('what an agent had of a message that left the disk goes with the retention, or with its deletion once the disk takes it', async () => {
  const { t, ana, ben, s, p } = await acme()
  await p.mail.event(s.record(await t.add('settings', ana, { retentionDays: 30 })))
  const write_ = async (known: boolean, told: boolean) => {
    const a = await write(t, ben, ana.person)
    await p.mail.event(s.message(a))
    if (known) await p.talks.choose(a.conversation, SHOP, p.mail.conversation(a.conversation))
    // Handed over and answered a day later
    p.time.ms += DAY
    const d = await p.deliveries.make({ ...(told && { received: p.mail.item(a.id)!.receivedAt }), message: a.id, terminal: 'term_1', agent: 'claude', session: 's1', workspace: 'w1', tab: 'COORDINATOR', where: 'acme-shop \u00b7 main', title: null })
    await p.deliveries.opened(d.id)
    await p.drafts.add({ to: ben.person, conversation: a.conversation, inReplyTo: a.id, title: null, text: 'x', origin: { terminal: null, agent: null, session: null, tab: null, workspace: null } })
    p.time.ms -= DAY
    await p.store.messages.remove(a.id)
    return a
  }
  const left = () => [p.deliveries.all().length, p.drafts.all().length]
  await write_(true, false)
  await write_(false, true)
  // Nobody knows when this one came: no later than what is of it
  await write_(false, false)
  for (const [ms, n] of [[30 * DAY, 3], [30 * DAY + 1, 1], [31 * DAY, 1], [31 * DAY + 1, 0]]) {
    p.time.ms = ms
    await p.mail.sweep()
    assert.deepEqual(left(), [n, n], String(ms))
  }

  p.time.ms = 0
  const c = await write_(true, true)
  const { forget } = p.deliveries
  p.deliveries.forget = async () => { throw new StoreFailed() }
  await p.mail.event(s.event({ kind: 'deleted', id: c.id }) as P.TeamEvent).catch(() => {})
  p.deliveries.forget = forget
  assert.equal(p.deliveries.all().length, 1)
  await p.mail.sweep()
  assert.deepEqual([left(), p.talks.project(c.conversation)], [[0, 0], null])
})

test('an answer that came back unconfirmed goes with its question, deleted or past its time', async () => {
  for (const how of ['deleted', 'expired']) {
    const { t, ana, ben, s, p } = await acme()
    await p.mail.event(s.record(await t.add('settings', ana, { retentionDays: 30 })))
    const q = await write(t, ben, ana.person)
    await p.mail.event(s.message(q))
    const { receivedAt } = p.mail.item(q.id)!
    p.time.ms = 29 * DAY
    const answer = async (text: string) => {
      const d = (await p.drafts.add({ to: ben.person, conversation: q.conversation, inReplyTo: q.id, title: null, text, origin: { terminal: null, agent: null, session: null, tab: null, workspace: null }, received: receivedAt })) as { id: string }
      await p.outbox.press(d, text)
      await p.outbox.run()
    }
    s.before = async (f) => { if (f.type === 'send') throw new ServiceError('id_conflict') }
    await answer('one')
    assert.deepEqual(p.outbox.back().map((b) => [b.draft.text, b.why, b.draft.received]), [['one', 'unconfirmed', receivedAt]])
    await p.store.messages.remove(q.id)
    await p.mail.sweep()
    assert.equal(p.outbox.back().length, 1)
    s.before = async () => {}
    if (how === 'deleted') await p.mail.event(s.event({ kind: 'deleted', id: q.id }) as P.TeamEvent)
    else p.time.ms = 30 * DAY + 1
    await p.mail.sweep()
    assert.deepEqual([p.outbox.back(), p.store.table('outbox').all()], [[], []], how)
  }
})

test('a draft of an answer that the disk kept at the retention goes at the next sweep, not a month after it was written', async () => {
  const { t, ana, ben, s, p } = await acme()
  await p.mail.event(s.record(await t.add('settings', ana, { retentionDays: 30 })))
  const q = await write(t, ben, ana.person)
  await p.mail.event(s.message(q))
  const { receivedAt: received } = p.mail.item(q.id)!
  p.time.ms = 28 * DAY
  const h = await p.deliveries.make({ received, message: q.id, terminal: 't1', agent: 'claude', session: 's', workspace: 'w', tab: 'C', where: 'a', title: null })
  await p.deliveries.opened(h.id)
  await p.drafts.add({ to: ben.person, conversation: q.conversation, inReplyTo: q.id, title: null, text: 'x', origin: { terminal: null, agent: null, session: null, tab: null, workspace: null }, received })
  await p.store.messages.remove(q.id)
  p.time.ms = 30 * DAY + 1
  const { discard } = p.drafts
  p.drafts.discard = async () => { throw new StoreFailed() }
  await p.mail.sweep().catch(() => {})
  p.drafts.discard = discard
  assert.deepEqual([p.deliveries.all().length, p.drafts.all().length], [0, 1])
  await p.mail.sweep()
  assert.equal(p.drafts.all().length, 0)
})

test('the coordinator that an earlier version kept stays while a message of its conversation is here, and goes with the last one', async () => {
  const { t, ana, ben, s, p } = await acme()
  const a = await write(t, ben, ana.person)
  const b = await write(t, ben, ana.person, { conversation: a.conversation, inReplyTo: a.id })
  for (const m of [a, b]) await p.mail.event(s.message(m))
  const origins = p.store.table<object>('origins')
  await origins.put(a.conversation, { conversation: a.conversation, origin: null, at: 1 })
  await p.mail.sweep()
  await p.mail.event(s.event({ kind: 'deleted', id: a.id }) as P.TeamEvent)
  assert.equal(origins.all().length, 1)
  await p.mail.event(s.event({ kind: 'deleted', id: b.id }) as P.TeamEvent)
  assert.equal(origins.all().length, 0)
})

test('many messages of conversations with a project cost no write more than the others, and one for each conversation at the sweep', async () => {
  const { t, ana, ben, s, p } = await acme()
  const firsts = await Promise.all(Array.from({ length: 4 }, () => write(t, ben, ana.person)))
  for (const m of firsts) {
    await p.mail.event(s.message(m))
    await p.talks.choose(m.conversation, SHOP, p.mail.conversation(m.conversation))
  }
  const its = () => p.disk.writes.filter((k) => /^(talks|projects)\//.test(k)).length
  const before = its()
  for (let i = 0; i < 40; i++) s.message(await write(t, ben, ana.person, { conversation: firsts[i % 4].conversation, inReplyTo: firsts[i % 4].id }))
  await p.resume()
  assert.deepEqual([kept(p).length, its() - before], [44, 0])
  await p.mail.sweep()
  assert.deepEqual([its() - before, p.talks.known(firsts[0].conversation).length], [4, 11])
  p.time.ms += 400 * DAY
  await p.mail.sweep()
  assert.deepEqual([kept(p), p.store.table('talks').all()], [[], []])
  assert.ok(its() - before <= 9, String(its() - before))
})

test('what a search compares: no marks and in lower case, and a text of marks alone takes no time', () => {
  assert.equal(plain('\u00c7\u00e3o E\u0301 \u1ec7 \ud55c'), 'cao e e \ud55c'.normalize('NFD'))
  const before = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  const other: string[] = []
  for (let c = 0; c < 0x110000; c++) {
    if (c >= 0xd800 && c < 0xe000) continue
    const s = 'a' + String.fromCodePoint(c) + '\u0301\u0316b'
    if (plain(s) !== before(s)) other.push(c.toString(16))
  }
  assert.deepEqual(other, [])
  const start = performance.now()
  assert.equal(plain('a' + '\u0301\u0316'.repeat(200_000)), 'a')
  assert.ok(performance.now() - start < 2_000)
})
