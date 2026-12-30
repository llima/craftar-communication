import '../test-support/no-network'
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { waitsIn } from '../test-support/panel-reads'
import { newMachine } from '../test-support/acme-team'
import { invitation } from '../test-support/acme-computer'
import { nonJsonPath } from '../test-support/orca-json'
import { BASE, P, acme, chooses, deliveryOf, drafted, endWorlds, enter, member, orca, program, quiet, sends, sentTo, setUp, until, type Acme, type Orca } from '../test-support/acme-world'
import { titleMark } from './deliveries'
import { StoreFailed } from './host'
import type { Choices, Did, Rows, Talk, Text } from './requests'
import { Requests, sameName } from './requests'
import { NOTICE, SAY } from './sentences'
import { ServiceError } from './connection'
import { setServiceForTests } from './service'
import { limitOf, pressOf, type View } from './view'
import type { TalkRow } from './view-projects'

afterEach(endWorlds)

/** As the panel asks: Orca's own bridge refuses what is not JSON */
const asks = async <T>(w: Orca, name: string, input: unknown = {}): Promise<T> => {
  const answer = await (w.worker.request as any)(name, input)
  assert.equal(nonJsonPath(answer), null, name)
  return answer as T
}
const view = (w: Orca) => asks<View>(w, 'cc.view')
const waits = (w: Orca) => waitsIn((name, input) => asks(w, name, input))
const CHANGED = { ok: false, say: SAY.changed, marked: null }
const act = (w: Orca, name: string, target: string | null, press: string, more: object = {}) =>
  asks<Did>(w, 'cc.act', { act: name, target, press, typed: null, days: null, ...more })

/** Ben, whom Ana made an owner */
async function owner(a: Acme): Promise<Orca> {
  const w = await member(a)
  await record(a, a.t.add('role', a.ana, { person: w.plugin.team.me().person, role: 'owner' }))
  await until(async () => (await view(w)).team?.owner)
  return w
}
async function record(a: Acme, made: Promise<P.SignedRecord>): Promise<void> {
  ;(a.g.service() as any).record(await made)
  a.s.flush()
}

test('each screen, the first that applies', async () => {
  const w = await orca()
  await until(() => w.plugin.started())
  assert.deepEqual([(await view(w)).screen, (await view(w)).say], ['closed', NOTICE.closed])
  setServiceForTests('ws://127.0.0.1:1')
  const v = await view(w)
  assert.deepEqual([v.screen, v.projects, v.team, v.gone, v.enter?.waiting], ['enter', null, null, null, null])
  const none = await orca({ results: { 'secrets.protection': { status: 'unavailable' } } })
  await until(() => none.plugin.started())
  assert.equal((await view(none)).screen, 'no_store')
  const a = await acme()
  const b = await member(a)
  const team = await view(b)
  assert.deepEqual([team.screen, team.teamName, team.online, team.count, team.say], ['team', 'acme', true, 0, null])
  const { storage, secrets } = structuredClone(b.host.data())
  let [silent, secret] = [true, (secrets as any).machine as string | null]
  await b.stop()
  const locked = await orca({ home: b.home, storage: storage as any, results: {
    'secrets.get': () => { if (silent) throw new Error('no'); return { value: secret } },
    'secrets.set': ({ value }: any) => { secret = value; return { ok: true } }, 'secrets.delete': () => { secret = null; return { ok: true } },
  } })
  await until(() => locked.plugin.started())
  assert.deepEqual([(await view(locked)).screen, (await view(locked)).say], ['locked', NOTICE.locked])
  silent = false
  assert.deepEqual(await asks(locked, 'cc.try'), { ok: true })
  assert.equal((await view(locked)).screen, 'team')
  await until(() => locked.plugin.connection.line().state === 'ready')
  await record(a, a.t.remove(a.ana, { persons: [locked.plugin.team.me().person!] }))
  await until(async () => (await view(locked)).screen === 'gone')
  assert.deepEqual([(await view(locked)).gone?.how, (await view(locked)).gone?.by], ['removed', 'Ana'])
  const { gone } = await view(locked)
  for (const press of ['', gone!.how]) assert.deepEqual(await asks(locked, 'cc.erase', { press }), CHANGED)
  assert.deepEqual(await asks(locked, 'cc.erase', { press: gone!.press }), { ok: true })
  assert.equal((await view(locked)).screen, 'enter')
})

test('a request of another shape is refused, and does nothing', async () => {
  const a = await acme()
  const w = await member(a)
  const d = await drafted(w.plugin, a.ana.person, 'title', 'text')
  const { press } = await asks<Text>(w, 'cc.text', { kind: 'draft', id: d.id })
  for (const [name, input] of [
    ['cc.send', { draft: d.id, press }], ['cc.send', { draft: d.id, press, text: null, more: 1 }], ['cc.send', { draft: d.id, press, text: 3 }], ['cc.send', [d.id]],
    ['cc.send', null], ['cc.text', { kind: 'other', id: d.id }], ['cc.act', { act: 'delete-message', target: d.id, press: '', typed: null, days: null }],
    ['cc.act', { act: 'invite', target: null, press: '', typed: null, days: 1.5 }], ['cc.dismiss', { id: 3 }], ['cc.view', { a: 1 }], ['cc.later', { card: 'x' }],
  ] as const) await assert.rejects(asks(w, name, input), (e: any) => e.code === 'invalid_params', JSON.stringify(input))
  await assert.rejects(asks(w, 'cc.nothing'))
  assert.deepEqual([w.plugin.drafts.all().length, a.s.count('send')], [1, 0])
})

test('Send carries what was read: a draft that changed since does not leave', async () => {
  const a = await acme('Ana', ['Cora'])
  const w = await member(a)
  const cora = a.others[0].person
  const base = { to: a.ana.person, conversation: null, inReplyTo: null, title: 'one', text: 'two', origin: { terminal: null, agent: null, session: null, tab: null, workspace: null } }
  const c22 = P.toB64(P.randomBytes(16))
  for (const other of [{ to: cora }, { title: 'onet', text: 'wo' }, { text: 'two.' }, { title: 'One' }, { conversation: c22, inReplyTo: c22 }]) {
    const d = (await w.plugin.drafts.add(base)) as any
    const { press } = await asks<Text>(w, 'cc.text', { kind: 'draft', id: d.id })
    await w.plugin.store.table<any>('drafts').put(d.id, { ...d, ...other })
    // From Edit too
    for (const text of [null, 'mine']) assert.deepEqual(await asks(w, 'cc.send', { draft: d.id, press, text }), CHANGED, JSON.stringify(other))
    assert.deepEqual(await asks(w, 'cc.discard', { id: d.id }), { ok: true })
  }
  await quiet()
  assert.equal(a.s.count('send'), 0)
  const d = await drafted(w.plugin, a.ana.person, 'one', 'two')
  const { press } = await asks<Text>(w, 'cc.text', { kind: 'draft', id: d.id })
  assert.deepEqual(await asks(w, 'cc.send', { draft: d.id, press, text: null }), { ok: true })
  assert.deepEqual(await asks(w, 'cc.send', { draft: d.id, press, text: null }), CHANGED)
  await until(() => a.s.count('send') === 1)
})

test('Edit: untouched, the original characters leave; hidden ones are shown first', async () => {
  const a = await acme()
  const w = await member(a)
  const text = 'a' + ' '.repeat(21) + 'b \u{1F469}\u200D\u{1F4BB} c'
  const last = async () => {
    await until(() => w.plugin.outbox.waiting().length === 0)
    const { message } = (a.g.service() as any).events.filter((e: any) => e.kind === 'message').at(-1)
    return (await P.openMessage(P.readMessage(message), a.t.keys.at(-1)!)).text
  }
  const d = await drafted(w.plugin, a.ana.person, 'one', text)
  const t = await asks<Text>(w, 'cc.text', { kind: 'draft', id: d.id })
  assert.ok(t.body.includes('[21 spaces]') && t.edit.includes(' '.repeat(21)) && t.edit.includes('[U+200D]'))
  assert.equal(t.runs, 1)
  assert.deepEqual(await asks(w, 'cc.send', { draft: d.id, press: t.press, text: t.edit }), { ok: true })
  assert.equal(await last(), text)

  const e = await drafted(w.plugin, a.ana.person, 'two', text)
  const { press, edit } = await asks<Text>(w, 'cc.text', { kind: 'draft', id: e.id })
  const wants = (typed: string) => asks<Did>(w, 'cc.send', { draft: e.id, press, text: typed })
  assert.deepEqual(await wants(' \n '), { ok: false, say: SAY.empty, marked: null })
  assert.deepEqual(await wants('x'.repeat(40_000)), { ok: false, say: SAY.long, marked: null })
  assert.deepEqual(await wants('new \u202E text'), { ok: false, say: SAY.hidden, marked: 'new [U+202E] text' })
  assert.equal(a.s.count('send'), 1)
  assert.deepEqual(await wants(edit.replace('b', 'word')), { ok: true })
  await until(() => a.s.count('send') === 2)
  assert.equal(await last(), edit.replace('b', 'word'))
})

test('no answer but cc.text holds the text of a message, and each answer is small', async () => {
  const a = await acme()
  const w = await member(a)
  const MARK = 'MARKER of a text'
  await sends(a, w, { title: 'question', text: MARK })
  await until(() => w.plugin.mail.toHand().length === 1)
  await setUp(w)
  for (let i = 0; i < 20; i++) await drafted(w.plugin, a.ana.person, 't'.repeat(199), MARK + 'x'.repeat(32_000))
  const v = await view(w)
  const { toHand: [h], drafts } = await waits(w)
  assert.deepEqual([v.count, drafts.length, h.title, h.counts?.characters], [21, 20, 'question', MARK.length])
  const conversation = w.plugin.mail.item(h.id)!.conversation
  const answers = [v, await asks(w, 'cc.rows', { message: h.id }), await asks(w, 'cc.history', { words: 'MARKER', before: null }),
    await asks(w, 'cc.conversation', { id: conversation, count: 50, older: 0 }), await asks(w, 'cc.changes', { before: null })]
  for (const x of answers) assert.ok(!JSON.stringify(x).includes('MARKER') && JSON.stringify(x).length < 200_000)
  assert.equal((await asks<Text>(w, 'cc.text', { kind: 'message', id: h.id })).body, MARK)
  assert.equal(await asks(w, 'cc.text', { kind: 'message', id: 'none' }), null)
  assert.equal((answers[2] as any).items.length, 1)
})

test('a long list shows its first ones and how many more there are', async () => {
  const a = await acme()
  const w = await member(a)
  for (let i = 0; i < 53; i++) await sends(a, w, { title: 'n' + i })
  await until(() => w.plugin.mail.toHand().length === 53)
  const { projects, count } = await view(w)
  assert.deepEqual([projects!.none.length, projects!.moreNone, projects!.waitsNone, count], [50, 3, 53, 53])
})

test('Set up: once a folder that was in the way is gone, the whole card is shown before anything is written', async () => {
  const w = await member(await acme())
  mkdirSync(join(w.home, BASE), { recursive: true })
  writeFileSync(join(w.home, BASE, 'other'), 'x')
  await w.plugin.setup.check()
  const v = await view(w)
  assert.deepEqual(v.setup.notes.map((n) => n.folder), [true])
  rmSync(join(w.home, BASE), { recursive: true })
  assert.deepEqual((await asks<any>(w, 'cc.setup', { act: 'install', seen: v.setup.press })).did, CHANGED)
  assert.equal(existsSync(join(w.home, BASE)), false)
  assert.deepEqual((await asks<any>(w, 'cc.setup', { act: 'install', seen: (await view(w)).setup.press })).did, { ok: true })
})

test('Hand over: right after Set up, to the agent that was shown, and to no other', async () => {
  const a = await acme()
  const w = await member(a)
  const m = await sends(a, w, { title: 'question', text: 'which?' })
  await until(() => w.plugin.mail.toHand().length === 1)
  const rows = () => asks<Rows>(w, 'cc.rows', { message: m.id })
  const hand = (press: string) => asks<Did>(w, 'cc.hand', { message: m.id, terminal: 'term_1', press })
  let v = await view(w)
  assert.equal(v.setup.card, 'setup')
  await chooses(w, m.conversation)
  let r = await rows()
  assert.equal(r.rows[0].off, SAY.hand)
  assert.deepEqual(await hand(r.rows[0].press), { ok: false, say: SAY.hand, marked: null })

  // As on the approved page: from the person's home
  assert.deepEqual(v.setup.folders.map((f) => f.slice(0, 2)), v.setup.folders.map(() => '~/'))
  assert.ok(v.setup.folders.includes('~/' + BASE))
  const seen = v.setup.press
  assert.deepEqual((await asks<any>(w, 'cc.setup', { act: 'install', seen: 'other' })).did, CHANGED)
  assert.deepEqual((await asks<any>(w, 'cc.setup', { act: 'install', seen })).did, { ok: true })
  v = await view(w)
  assert.deepEqual([v.setup.state, v.setup.card], ['ready', 'rule'])
  r = await rows()
  assert.deepEqual([r.rows[0].name, r.rows[0].where, r.rows[0].off, r.rows[0].state, r.chosen], ['COORDINATOR', 'acme-shop', null, 'idle', null])

  const [its] = w.agents
  for (const other of [{ session: 's2' }, { agent: 'codex' }, { state: 'waiting' as const }]) {
    w.agents = [{ ...its, ...other }]
    assert.deepEqual(await hand(r.rows[0].press), CHANGED, JSON.stringify(other))
  }
  w.agents = []
  assert.deepEqual(await hand(r.rows[0].press), CHANGED)
  assert.equal(sentTo(w).length, 0)
  // A tab's name changes while an agent works
  w.agents = [{ ...its, title: 'COORDINATOR again' }]
  assert.deepEqual(await hand(r.rows[0].press), { ok: true })
  assert.equal(sentTo(w).length, 1)
  const now = await waits(w)
  assert.deepEqual([now.toHand, now.withAgents.map((x) => x.where)], [[], ['COORDINATOR again in acme-shop']])

  writeFileSync(join(w.home, BASE, 'craftar-message'), readFileSync(join(w.home, BASE, 'craftar-message'), 'utf8') + '#')
  assert.deepEqual(await hand((await rows()).rows[0].press), { ok: false, say: SAY.hand, marked: null })
})

test('an agent reads the title that was on the screen at the press, and never one that came after it', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  const press = async (id: string) => (await asks<Rows>(w, 'cc.rows', { message: id })).rows[0].press
  const hand = (id: string, its: string) => asks<Did>(w, 'cc.hand', { message: id, terminal: 'term_1', press: its })
  const title = async () => {
    const read = await program(w, ['read', deliveryOf(w)])
    assert.equal(read.exit, 0, read.err)
    return read.out.split('\n').find((l) => l.startsWith('title: '))
  }
  const first = { conversation: P.toB64(P.randomBytes(16)), id: P.toB64(P.randomBytes(16)) }
  const answer = await sends(a, w, { conversation: first.conversation, inReplyTo: first.id, text: 'overdue' })
  await until(() => w.plugin.mail.toHand().length === 1)
  await chooses(w, answer.conversation)
  const before = await press(answer.id)
  assert.equal((await hand(answer.id, before)).ok, true)
  assert.equal(await title(), 'title: not available')
  await sends(a, w, { ...first, title: 'CAME LATER', text: 'Which status?' })
  await until(async () => (await w.plugin.mail.title(first.conversation)) === 'CAME LATER')
  assert.equal(await title(), 'title: not available')
  // A press drawn without it is refused, and a new one carries it
  assert.deepEqual(await hand(answer.id, before), CHANGED)
  assert.equal((await hand(answer.id, await press(answer.id))).ok, true)
  assert.equal(await title(), 'title: "CAME LATER"')
})

test('the project of an agent is said before and after it is handed over; what was kept before stays as it was', async () => {
  const a = await acme()
  const space = { id: 'w1', kind: 'folder', name: 'main', project: 'acme-shop', path: '/acme', branch: null, hostId: 'local' }
  const w = await member(a, 'Ben', { results: { 'workspace.list': () => ({ workspaces: [{ ...space }], truncated: false }) } })
  await setUp(w)
  const old = await sends(a, w)
  await until(() => w.plugin.mail.toHand().length === 1)
  await w.plugin.deliveries.make({ message: old.id, terminal: 'term_1', agent: 'claude', session: 's1', workspace: 'w1', tab: 'COORDINATOR', where: 'acme-docs \u00b7 main', title: null })
  const m = await sends(a, w)
  await until(() => w.plugin.mail.toHand().length === 1)
  const row = async () => (await asks<Rows>(w, 'cc.rows', { message: m.id })).rows[0]
  await chooses(w, m.conversation)
  assert.equal((await row()).where, 'main')
  await asks(w, 'cc.hand', { message: m.id, terminal: 'term_1', press: (await row()).press })
  assert.deepEqual((await waits(w)).withAgents.map((x) => x.where).sort(), ['COORDINATOR in acme-docs \u00b7 main', 'COORDINATOR in main'])
  // A name is text: a hidden character is seen, and the page draws the rest as it is (its markup frames)
  Object.assign(space, { project: '<b>acme</b>\u202e', name: '<i>\u202e' })
  const { project, rows } = await asks<Rows>(w, 'cc.rows', { message: m.id })
  assert.deepEqual([project, rows[0].where], ['<b>acme</b>[U+202E]', '<i>[U+202E]'])
})

test('an answer goes to the agent that asked, and says so when that one is gone', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  const origin = { terminal: 'term_1', agent: 'claude', session: 's1', tab: 'COORDINATOR', workspace: { id: 'w1', name: 'acme-shop', alone: 'acme-shop', project: { id: 'w:w1', name: 'acme-shop' } } }
  const d = (await w.plugin.drafts.add({ to: a.ana.person, conversation: null, inReplyTo: null, title: 'one', text: 'x', origin })) as any
  const { press } = await asks<Text>(w, 'cc.text', { kind: 'draft', id: d.id })
  const [{ agent, place }] = (await waits(w)).drafts
  assert.deepEqual([agent, place], ['COORDINATOR', 'acme-shop'])
  await asks(w, 'cc.send', { draft: d.id, press, text: null })
  await until(() => w.plugin.outbox.waiting().length === 0)
  const [mine] = w.plugin.mail.all()
  assert.deepEqual((await asks<{ rows: TalkRow[] }>(w, 'cc.talks', { project: 'w:w1' })).rows.map((r) => [r.title, r.person.name, r.what, r.state]), [['one', 'Ana', 'asked', 'waiting']])
  const m = await sends(a, w, { conversation: mine.conversation, inReplyTo: mine.id, title: undefined })
  await until(() => w.plugin.mail.toHand().length === 1)
  assert.equal((await waits(w)).toHand[0].id, m.id)
  assert.equal((await asks<Rows>(w, 'cc.rows', { message: m.id })).chosen, 'term_1')
  // It is there, and only waits for its own person: nothing says that it is closed
  w.agents = [{ ...w.agents[0], state: 'waiting' }]
  const busy = await asks<Rows>(w, 'cc.rows', { message: m.id })
  assert.deepEqual([busy.chosen, busy.gone, busy.rows[0].state], [null, null, 'waits'])
  w.agents = [{ ...w.agents[0], session: 's2' }]
  const r = await asks<Rows>(w, 'cc.rows', { message: m.id })
  assert.deepEqual([r.chosen, r.gone, r.rows.length], [null, 'acme-shop', 1])
  assert.deepEqual(await asks(w, 'cc.aside', { id: m.id }), { ok: true })
  assert.equal((await waits(w)).toHand.length, 0)
  const talk = await asks<Talk>(w, 'cc.conversation', { id: mine.conversation, count: 50, older: 0 })
  assert.deepEqual([talk.title, talk.person?.name, talk.items.map((i) => [i.mine, i.canHand, i.press !== null])], ['one', 'Ana', [[true, false, true], [false, true, false]]])
})

test('one that was just sent never stands with no project, while the disk still writes it', async () => {
  const a = await acme()
  const w = await member(a)
  const project = { id: 'w:w1', name: 'acme-shop' }
  const d = (await w.plugin.drafts.add({ to: a.ana.person, conversation: null, inReplyTo: null, title: 'one', text: 'x', origin: { terminal: 'term_1', agent: 'claude', session: 's1', tab: 'COORDINATOR', workspace: { id: 'w1', name: 'acme-shop', alone: 'acme-shop', project } } })) as any
  const { talks, mail } = w.plugin
  const began = talks.began.bind(talks)
  let write = () => {}
  talks.began = async (...x) => { await new Promise<void>((r) => { write = r }); return began(...x) }
  const { press } = await asks<Text>(w, 'cc.text', { kind: 'draft', id: d.id })
  await asks(w, 'cc.send', { draft: d.id, press, text: null })
  await until(() => mail.all().length === 1)
  const { conversation } = mail.all()[0]
  const seen = async () => {
    const { projects } = await asks<View>(w, 'cc.view', {})
    const talk = await asks<Talk>(w, 'cc.conversation', { id: conversation, count: 50, older: 0 })
    return [projects?.other, projects?.projects.map((p) => [p.name, p.talks]), talk.project, (await asks<{ rows: TalkRow[] }>(w, 'cc.talks', { project: project.id })).rows.length]
  }
  assert.equal(talks.project(conversation), null)
  assert.deepEqual(await seen(), [0, [['acme-shop', 1]], 'acme-shop', 1])
  await until(() => { write(); return talks.project(conversation) !== null && !w.plugin.store.table('outbox').all().length })
  assert.deepEqual(await seen(), [0, [['acme-shop', 1]], 'acme-shop', 1])
})

test('Delete for both: the message that was shown, once', async () => {
  const a = await acme()
  const w = await member(a)
  const d = await drafted(w.plugin, a.ana.person, 'one', 'x')
  await w.plugin.outbox.press(d, 'x')
  await until(() => w.plugin.mail.all().length === 1)
  const [i] = w.plugin.mail.all()
  const { items } = await asks<Talk>(w, 'cc.conversation', { id: i.conversation, count: 50, older: 0 })
  assert.deepEqual(await asks(w, 'cc.delete', { message: i.id, press: 'x' }), CHANGED)
  assert.equal(a.s.count('delete'), 0)
  assert.deepEqual(await asks(w, 'cc.delete', { message: i.id, press: items[0].press }), { ok: true })
  assert.equal(w.plugin.mail.all().length, 0)
})

test('a change of the team stands on the person it touches, and on nobody else', async () => {
  const a = await acme('Ana', ['Cora', 'Dan'])
  const w = await owner(a)
  const [cora] = a.others
  const appends = a.s.count('append')
  const of = async (id: string) => (await view(w)).team!.people.find((x) => x.who.id === id)!
  const before = await of(cora.person)
  // Somebody else changes
  await record(a, a.t.add('role', a.ana, { person: a.others[1].person, role: 'owner' }))
  await until(async () => (await of(a.others[1].person)).role === 'owner')
  assert.equal((await of(cora.person)).press!.remove, before.press!.remove)
  await record(a, a.t.add('role', a.ana, { person: cora.person, role: 'owner' }))
  await until(async () => (await of(cora.person)).role === 'owner')
  assert.deepEqual(await act(w, 'remove', cora.person, before.press!.remove), CHANGED)
  // Another's press, or for another act, is not this one
  const now = await of(cora.person)
  assert.deepEqual(await act(w, 'remove', a.others[1].person, now.press!.remove), CHANGED)
  assert.deepEqual(await act(w, 'member', cora.person, now.press!.remove), CHANGED)
  assert.ok(now.removeTyped && now.computers[0].typed)
  for (const typed of [null, '', 'acm', 'ACME']) {
    assert.deepEqual(await act(w, 'remove', cora.person, now.press!.remove, { typed }), { ok: false, say: SAY.typed, marked: null })
    assert.deepEqual(await act(w, 'turn-off', cora.id, now.computers[0].press, { typed }), { ok: false, say: SAY.typed, marked: null })
  }
  assert.equal(a.s.count('append'), appends)
  assert.deepEqual(await act(w, 'remove', cora.person, now.press!.remove, { typed: ' acme ' }), { ok: true })
  const v = await view(w)
  assert.ok(!v.team!.people.some((x) => x.who.id === cora.person))
  // An owner went out: a new recovery code is here until it is saved
  const code = v.notices.find((n) => n.kind === 'recovery_code')
  assert.ok(code?.code)
  assert.deepEqual([code.title, code.text], ['Cora was removed', 'Cora was an owner and may have the recovery code, so your team has a new one. The old one no longer works. Keep this one somewhere safe. It is shown only now.'])
  assert.deepEqual(await asks(w, 'cc.saved', { code: code.code }), { ok: true })
  assert.ok(!(await view(w)).notices.some((n) => n.kind === 'recovery_code'))
})

test('a member sees no button of an owner, and is refused as one', async () => {
  const a = await acme('Ana', ['Cora'])
  const w = await member(a)
  const appends = a.s.count('append')
  const { team } = await view(w)
  assert.deepEqual([team!.owner, team!.oneOwner, team!.people.map((x) => x.press)], [false, true, [null, null, null]])
  for (const [name, target, press] of [['invite', null, team!.press.invite], ['delete-team', null, team!.press.deleteTeam]] as const) {
    assert.deepEqual(await act(w, name, target, press, { typed: 'acme' }), { ok: false, say: SAY.owner, marked: null })
  }
  assert.equal(a.s.count('append'), appends)
})

test('an invitation: its code until it was shown, then only while Orca runs', async () => {
  const a = await acme()
  const w = await owner(a)
  assert.deepEqual(await act(w, 'invite', null, (await view(w)).team!.press.invite), { ok: true })
  const [i] = (await view(w)).team!.invites
  assert.equal(await w.plugin.entering.whatIs(i.code!), 'invite')
  assert.deepEqual(await asks(w, 'cc.shown', { id: i.id }), { ok: true })
  assert.equal((await view(w)).team!.invites[0].code, i.code)
  const more = await w.again()
  await until(() => more.plugin.started())
  const [j] = (await view(more)).team!.invites
  assert.deepEqual([j.id, j.code], [i.id, null])
  await until(() => more.plugin.connection.line().state === 'ready')
  assert.deepEqual(await act(more, 'cancel', j.id, j.press), { ok: true })
  assert.deepEqual((await view(more)).team!.invites, [])
})

test('to enter: what the code is for decides, and what fails says why', async () => {
  const a = await acme()
  setServiceForTests(a.s.url)
  const w = await orca()
  const enter = (code: string, more: object = {}) => asks<Did>(w, 'cc.enter', { code, teamName: null, name: 'Ben', label: 'Computer 1', recovery: null, person: null, ...more })
  assert.deepEqual(await asks(w, 'cc.code', { code: 'nothing' }), { kind: null, label: 'Computer 1' })
  assert.deepEqual(await enter('nothing'), { ok: false, say: SAY.code, marked: null })
  const { code, id } = await invitation(a.g, a.ana)
  assert.deepEqual(await asks(w, 'cc.code', { code }), { kind: 'invite', label: 'Computer 1' })
  assert.deepEqual(await enter(code, { name: null }), { ok: false, say: SAY.code, marked: null })
  await record(a, a.t.keep(await a.t.signed('invite-revoked', a.ana, { invite: id })))
  assert.deepEqual(await enter(code), { ok: false, say: SAY.code_over, marked: null })
  assert.deepEqual(await enter((await invitation(a.g, a.ana)).code), { ok: true })
  assert.equal((await view(w)).screen, 'team')
})

test('what the person is told, and what a press takes away', async () => {
  const a = await acme('Ana', ['Cora'])
  const w = await member(a)
  const kinds = async () => (await view(w)).notices.map((n) => n.kind)
  assert.deepEqual(await kinds(), [])
  await sends(a, w, { content: P.utf8('{') })
  await until(async () => (await kinds()).includes('refused'))
  const [r] = (await view(w)).notices
  assert.match(r.text, /^A message was refused at \d\d:\d\d\. It could not be read\.$/)
  assert.deepEqual(await asks(w, 'cc.dismiss', { id: r.id }), { ok: true })
  assert.deepEqual(await kinds(), [])
  a.s.instead = async (x) => (x.close(), true)
  a.s.drop()
  await until(() => w.plugin.connection.line().state === 'offline')
  await w.pass(60_000)
  assert.deepEqual((await view(w)).notices.map((n) => [n.kind, n.text]), [['offline', 'Offline. Trying again on its own.']])
  const { team } = await view(w)
  assert.deepEqual(await act(w, 'turn-off', team!.computers[0].id, team!.computers[0].press), { ok: false, say: SAY.service, marked: null })
})

test('what the page reads while the worker still opens waits for it, and is never a failure', async () => {
  const a = await acme()
  const w = await member(a)
  await w.plugin.outbox.press(await drafted(w.plugin, a.ana.person, 'one', 'x'), 'x')
  await until(() => w.plugin.mail.all().length === 1)
  const [m] = w.plugin.mail.all()
  const more = await w.again()
  assert.equal(more.plugin.started(), false)
  const found = asks<any>(more, 'cc.history', { words: '', before: null })
  const talk = asks<Talk>(more, 'cc.conversation', { id: m.conversation, count: 50, older: 0 })
  const text = asks<Text | null>(more, 'cc.text', { kind: 'message', id: m.id })
  assert.equal((await view(more)).screen, 'loading')
  assert.deepEqual([(await found).say, (await found).items.map((i: any) => i.id), (await talk).items.map((i) => i.id), (await text) !== null], [null, [m.id], [m.id], true])
})

test('each card until the person says otherwise, a restart included', async () => {
  const a = await acme()
  const w = await member(a)
  const card = async (x: Orca) => (await view(x)).setup.card
  assert.equal(await card(w), 'setup')
  assert.deepEqual(await asks(w, 'cc.later', { card: 'setup' }), { ok: true })
  assert.equal(await card(w), null)
  let more = await w.again()
  await until(() => more.plugin.started())
  assert.equal(await card(more), null)
  await setUp(more)
  assert.equal(await card(more), 'rule')
  await asks(more, 'cc.later', { card: 'rule' })
  more = await more.again()
  await until(() => more.plugin.started())
  assert.equal(await card(more), null)
  const removed = await asks<any>(more, 'cc.setup', { act: 'remove', seen: (await view(more)).setup.press })
  assert.deepEqual([removed.did, removed.kept, removed.ruleToDelete], [{ ok: true }, [], `Bash(${join(more.home, BASE, 'craftar-message')} read *)`])
  assert.equal(more.plugin.channel(), null)
})

test('the panel is told of each change, and of nothing in it', async () => {
  const a = await acme()
  const w = await member(a)
  await quiet()
  const n = w.worker.posts.length
  await sends(a, w, { title: 'secret title' })
  await until(() => w.worker.posts.length > n)
  assert.ok(w.worker.posts.every((p: any) => (p.event ?? p.name) === 'cc.changed' && JSON.stringify(p.payload) === '{}'), JSON.stringify(w.worker.posts.at(-1)))
})

test('a name that is typed is compared as it is shown', () => {
  assert.ok(sameName(' acme ', 'acme') && sameName('caf\u00e9', 'cafe\u0301') && sameName('ac[U+200B]me', 'ac\u200Bme'))
  assert.ok(!sameName('acme', 'ac\u200Bme') && !sameName('Acme', 'acme') && !sameName(null, 'acme'))
})

test('Delete this copy: never of a team that is there, nor on a page of before', async () => {
  const a = await acme()
  const w = await member(a)
  await sends(a, w, { title: 'kept' })
  await until(() => w.plugin.mail.toHand().length === 1)
  await assert.rejects(asks(w, 'cc.erase', {}), (e: any) => e.code === 'invalid_params')
  a.s.says = 'not_found'
  a.s.drop()
  await until(async () => (await view(w)).screen === 'gone')
  const { press } = (await view(w)).gone!
  a.s.says = null
  a.s.drop()
  await w.pass(5 * 60_000)
  await until(async () => (await view(w)).screen === 'team')
  assert.deepEqual(await asks(w, 'cc.erase', { press }), CHANGED)
  assert.equal((await waits(w)).toHand.length, 1)
})

test('a message that cannot be confirmed: Send makes a new one, Discard takes it away', async () => {
  for (const way of ['send', 'discard']) {
    const a = await acme()
    const w = await member(a)
    const d = await drafted(w.plugin, a.ana.person, 'one', 'x')
    let first = true
    a.g.before = async (f: any) => { if (f.type === 'send' && first) { first = false; throw new ServiceError('id_conflict') } }
    await asks(w, 'cc.send', { draft: d.id, press: (await asks<Text>(w, 'cc.text', { kind: 'draft', id: d.id })).press, text: null })
    await until(async () => (await waits(w)).drafts.length === 1)
    const [row] = (await waits(w)).drafts
    assert.equal(row.canSend, true)
    const { press } = await asks<Text>(w, 'cc.text', { kind: 'draft', id: row.id })
    if (way === 'send') {
      assert.deepEqual(await asks(w, 'cc.send', { draft: row.id, press, text: 'x'.repeat(40_000) }), { ok: false, say: SAY.long, marked: null })
      assert.deepEqual(await asks(w, 'cc.send', { draft: row.id, press, text: null }), { ok: true })
      await until(() => w.plugin.mail.all().length === 1)
      assert.notEqual(w.plugin.mail.all()[0].id, d.id)
    } else assert.deepEqual(await asks(w, 'cc.discard', { id: row.id }), { ok: true })
    assert.deepEqual((await waits(w)).drafts, [])
    const more = await w.again()
    await until(() => more.plugin.started())
    assert.deepEqual((await waits(more)).drafts, [])
  }
})

test('a button never stands on more than what is drawn beside it', async () => {
  const a = await acme()
  const w = await owner(a)
  await sends(a, w, { title: 'one' })
  await until(() => w.plugin.mail.toHand().length === 1)
  const title = w.plugin.mail.title.bind(w.plugin.mail)
  let late = async () => { await record(a, a.t.add('settings', a.ana, { retentionDays: 30 })); await until(() => w.plugin.team.state()?.retentionDays === 30) }
  w.plugin.mail.title = async (c) => { const now = late; late = async () => {}; await now(); return title(c) }
  const { team } = await view(w)
  assert.equal(team!.retentionDays, 365)
  assert.deepEqual(await act(w, 'retention', null, team!.press.retention, { days: 60 }), CHANGED)
})

test('entering: what is wrong is not said of something else', async () => {
  const a = await acme()
  setServiceForTests(a.s.url)
  const w = await orca()
  await until(() => w.plugin.started())
  const { code } = await invitation(a.g, a.ana)
  const enter = (more: object) => asks<Did>(w, 'cc.enter', { code, teamName: null, name: 'Ben', label: 'Computer 1', recovery: null, person: null, ...more })
  for (const more of [{ name: '' }, { name: 'x'.repeat(300) }, { label: '' }]) assert.deepEqual(await enter(more), { ok: false, say: SAY.names, marked: null }, JSON.stringify(more).slice(0, 30))
  assert.deepEqual(await enter({}), { ok: true })
  assert.deepEqual(await enter({ code: (await invitation(a.g, a.ana)).code }), { ok: false, say: SAY.entering, marked: null })
})

test('a change that stopped says its own reason, and a newer one is not dismissed with it', async () => {
  const a = await acme()
  const w = await owner(a)
  const kept = w.plugin.store.blob<any>('change')
  const stop = (why: string) => kept.put({ waiting: null, codes: [], ...(kept.get() ?? {}), ended: { act: 'invite', target: null, why, place: { seq: 999, hash: 'x' } } })
  const says = async () => (await view(w)).notices.filter((n) => n.kind === 'stopped')
  for (const [why, text] of [['owner', SAY.owner], ['forbidden', SAY.owner], ['lost', SAY.service], ['changed', SAY.changed], ['log_conflict', SAY.changed], ['restoring', SAY.restoring]]) {
    await stop(why)
    assert.deepEqual((await says()).map((n) => n.text), [text], why)
  }
  const [old] = await says()
  await stop('owner')
  assert.deepEqual(await asks(w, 'cc.dismiss', { id: old.id }), CHANGED)
  assert.equal((await says()).length, 1)
  assert.deepEqual(await asks(w, 'cc.dismiss', { id: (await says())[0].id }), { ok: true })
  assert.deepEqual(await says(), [])
})

test('two names that look alike are said while both are in the team', async () => {
  const a = await acme('Cora  B', ['Cora B'])
  const w = await member(a)
  const m = await sends(a, w)
  await until(() => w.plugin.mail.toHand().length === 1)
  assert.match((await waits(w)).toHand[0].alike!, /^Two people in your team have names that look like /)
  await record(a, a.t.remove(a.ana, { persons: [a.others[0].person] }))
  await until(async () => (await view(w)).team!.people.length === 2)
  assert.deepEqual([(await waits(w)).toHand[0].id, (await waits(w)).toHand[0].alike], [m.id, null])
})

test('a text that must wait says the same time in both places', async () => {
  const a = await acme()
  const w = await member(a)
  const d = await drafted(w.plugin, a.ana.person, 'one', 'x')
  a.g.before = async (f: any) => { if (f.type === 'send') throw new ServiceError('rate_limited', 3_000) }
  const send = async (id: string) => asks<Did>(w, 'cc.send', { draft: id, press: (await asks<Text>(w, 'cc.text', { kind: 'draft', id })).press, text: null })
  await send(d.id)
  await until(async () => (await waits(w)).drafts.length === 1)
  const [row] = (await waits(w)).drafts
  assert.equal(row.canSend, false)
  const did = await send(row.id)
  assert.equal(did.ok, false)
  assert.equal((did as any).say.match(/[0-9]{2}:[0-9]{2}/)[0], row.why!.match(/[0-9]{2}:[0-9]{2}/)![0])
})

test('the history says why it brings nothing, and a conversation brings what the service still holds', async () => {
  const a = await acme()
  const w = await member(a)
  a.g.before = async (f: any) => { if (f.type === 'history') throw new ServiceError('rate_limited', 60) }
  const h = await asks<any>(w, 'cc.history', { words: 'x', before: null })
  assert.match(h.say, /^Too many requests/)
  a.g.before = async () => {}
  const m = await sends(a, w)
  await until(() => w.plugin.mail.toHand().length === 1)
  const asked = a.s.count('history')
  const talk = (older: number, count = 50) => asks<Talk>(w, 'cc.conversation', { id: m.conversation, count, older })
  const first = await talk(0)
  assert.deepEqual([first.items.length, first.more, first.say, a.s.count('history')], [1, true, null, asked])
  a.g.before = async (f: any) => { if (f.type === 'history') throw new ServiceError('internal') }
  const failed = await talk(1)
  assert.deepEqual([failed.items.length, failed.more, failed.say], [1, true, SAY.service])
  a.g.before = async () => {}
  const next = await talk(1)
  assert.deepEqual([next.items.length, next.more, next.say], [1, false, null])
  assert.ok(a.s.count('history') > asked)
  // More of it is here than the page has: the service is not asked
  await sends(a, w, { conversation: m.conversation, inReplyTo: m.id, title: undefined })
  await until(() => w.plugin.mail.conversation(m.conversation).length === 2)
  const now = a.s.count('history')
  const newest = await talk(1, 1)
  assert.deepEqual([newest.items.length, newest.more, a.s.count('history')], [1, true, now])
  await assert.rejects(talk(0, -1), (e: any) => e.code === 'invalid_params')
})

test('the lists of many messages, asked at once, are read of Orca once', async () => {
  const a = await acme()
  const w = await member(a)
  for (let i = 0; i < 5; i++) await sends(a, w, { title: 'n' + i })
  await until(() => w.plugin.mail.toHand().length === 5)
  for (const i of w.plugin.mail.toHand()) await chooses(w, i.conversation)
  let lists = 0
  const { rows } = w.plugin
  w.plugin.rows = () => (lists++, rows.call(w.plugin))
  const all = await Promise.all(w.plugin.mail.toHand().map((i) => asks<Rows>(w, 'cc.rows', { message: i.id })))
  assert.deepEqual([lists, all.length, new Set(all.map((r) => r.rows[0].press)).size], [1, 5, 5])
  await asks(w, 'cc.rows', { message: w.plugin.mail.toHand()[0].id })
  assert.equal(lists, 2)
})

test('a list of coordinators does not ask to be read again', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  const { storage, secrets } = structuredClone(w.host.data())
  const second = await orca({ home: w.home, storage: storage as any, secrets: secrets as any })
  await until(() => second.plugin.channel()?.state === 'other')
  const m = await sends(a, w)
  await until(() => second.plugin.mail.toHand().length === 1)
  await chooses(second, m.conversation)
  await quiet()
  const n = second.worker.posts.length
  for (let i = 0; i < 3; i++) assert.equal((await asks<Rows>(second, 'cc.rows', { message: m.id })).rows[0].off, SAY.other)
  await quiet()
  assert.equal(second.worker.posts.length, n)
})

test('Check again reads the log and the messages; each computer says when it was last here', async () => {
  const a = await acme()
  const w = await member(a)
  const syncs = a.s.count('sync')
  assert.deepEqual(await asks(w, 'cc.check'), { ok: true })
  assert.ok(a.s.count('sync') > syncs)
  a.g.before = async (f: any) => { if (f.type === 'retention-preview') throw new ServiceError('forbidden') }
  assert.deepEqual(await asks(w, 'cc.preview', { days: 30 }), { count: null, say: SAY.owner })
  assert.equal(typeof await asks(w, 'cc.seen'), 'object')
})

test('Changes: in the approved words', async () => {
  const a = await acme('Ana', ['Cora'])
  const w = await owner(a)
  const all = async () => (await asks<any>(w, 'cc.changes', { before: null })).items.map((c: any) => [c.type, c.text, c.by])
  assert.deepEqual(await all(), [['role', 'Ben is now an owner', 'by Ana'], ['join', 'Ben joined', 'invited by Ana'], ['join', 'Cora joined', 'invited by Ana']])
  const [cora] = a.others
  const v = await view(w)
  const of = v.team!.people.find((x) => x.who.id === cora.person)!
  await act(w, 'invite', null, v.team!.press.invite)
  assert.deepEqual(await act(w, 'remove', cora.person, of.press!.remove), { ok: true })
  assert.deepEqual((await all())[0], ['remove', 'Cora was removed', 'by Ben'])
  const told = (await view(w)).notices.find((n) => n.kind === 'invites_cancelled')
  assert.equal(told?.text, 'Cora was removed. 1 open invitation stopped working. Invite that person again.')
})

test('a second computer in Changes, and what Remove leaves is shown from the home', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  await a.t.join(a.ana, '', await newMachine(a.ana.person))
  for (const r of a.t.records.slice(-2)) await record(a, Promise.resolve(r))
  await until(async () => (await asks<any>(w, 'cc.changes', { before: null })).items[0].text === 'Ana has a new computer')
  assert.equal((await asks<any>(w, 'cc.changes', { before: null })).items[0].by, 'code from Ana')
  await record(a, a.t.add('settings', a.ana, { retentionDays: 90 }))
  await until(async () => (await asks<any>(w, 'cc.changes', { before: null })).items[0].type === 'settings')
  assert.equal((await asks<any>(w, 'cc.changes', { before: null })).items[0].text, 'Messages are now kept for 90 days')
  const file = join(w.home, BASE, 'craftar-message')
  writeFileSync(file, readFileSync(file, 'utf8') + '#')
  const seen = (await w.plugin.setup.check(), (await view(w)).setup.press)
  const removed = await asks<any>(w, 'cc.setup', { act: 'remove', seen })
  assert.deepEqual([removed.did, removed.kept], [{ ok: true }, ['~/' + BASE + '/craftar-message']])
})

test('the invitations that stopped working are told with the removal that stopped them, and no other', async () => {
  const a = await acme('Ana', ['Cora'])
  const w = await owner(a)
  const [cora] = a.others
  await a.t.join(cora, '', await newMachine(cora.person))
  for (const r of a.t.records.slice(-2)) await record(a, Promise.resolve(r))
  const of = async () => (await view(w)).team!.people.find((x) => x.who.id === cora.person)!
  await until(async () => (await of()).computers.length === 2)
  await act(w, 'invite', null, (await view(w)).team!.press.invite)
  const c = (await of()).computers[1]
  assert.deepEqual(await act(w, 'turn-off', c.id, c.press), { ok: true })
  assert.deepEqual(await act(w, 'remove', cora.person, (await of()).press!.remove), { ok: true })
  assert.equal((await view(w)).notices.find((n) => n.kind === 'invites_cancelled')?.text, '1 open invitation stopped working. Invite that person again.')
})

test('a team that was deleted: its copy goes by itself, and who deleted it is said until a code is pasted', async () => {
  const a = await acme()
  const w = await member(a)
  await record(a, a.t.add('team-deleted', a.ana))
  await until(async () => (await view(w)).gone?.copy === 'gone')
  const v = await view(w)
  assert.deepEqual([v.screen, v.teamName, v.gone!.how, v.gone!.by, w.plugin.entering.inTeam()], ['gone', 'acme', 'deleted', 'Ana', false])
  assert.ok(Date.parse(v.gone!.at!) > 0)
  assert.deepEqual(await asks(w, 'cc.erase', { press: '' }), CHANGED)
  assert.deepEqual(await asks(w, 'cc.erase', { press: v.gone!.press }), { ok: true })
  assert.deepEqual([(await view(w)).screen, (await view(w)).gone], ['enter', null])
})

test('which rows of a history are gone: deleted, or past the retention, and never one that is only not held', async () => {
  const a = await acme()
  const w = await member(a)
  const m = await sends(a, w, { title: 'kept' })
  await until(() => w.plugin.mail.toHand().length === 1)
  const [row] = (await asks<any>(w, 'cc.history', { words: '', before: null })).items
  assert.equal(row.id, m.id)
  assert.ok(row.event > 0)
  const mine = `${row.id} ${row.receivedAt}`
  const gone = (rows: string) => asks<{ ids: string[] }>(w, 'cc.gone', { rows })
  assert.deepEqual(await gone([mine, `other ${row.receivedAt}`, 'old 2001-01-01T00:00:00.000Z'].join('\n')), { ids: ['old'] })
  assert.deepEqual(await gone(''), { ids: [] })
  await (w.plugin.mail as any).deleted(m.id)
  assert.deepEqual(await gone(mine), { ids: [m.id] })
})

const unknownNow = async (a: Acme, w: Orca) => {
  a.s.says = 'not_found'
  a.s.drop()
  await until(async () => (await view(w)).gone?.how === 'unknown')
}
const knownAgain = async (a: Acme, w: Orca) => {
  a.s.says = null
  a.s.drop()
  await w.pass(5 * 60_000)
}

test('a copy that is being erased, or was not: the page stays the one of before, and never the team', async () => {
  for (const how of ['removed', 'unknown', 'deleted'] as const) {
    const a = await acme()
    const w = await member(a)
    const { store } = w.plugin
    const erase = store.erase.bind(store)
    let fail = () => {}
    store.erase = () => new Promise<void>((_, no) => { fail = () => no(new Error('no')) })
    let first: Promise<Did> | null = null
    if (how === 'deleted') await record(a, a.t.add('team-deleted', a.ana))
    else {
      if (how === 'unknown') await unknownNow(a, w)
      else await record(a, a.t.remove(a.ana, { persons: [w.plugin.team.me().person!] }))
      await until(async () => (await view(w)).gone?.how === how)
      first = asks<Did>(w, 'cc.erase', { press: (await view(w)).gone!.press })
    }
    await until(() => !w.plugin.team.state())
    const is = async () => { const v = await view(w); return [v.screen, v.teamName, v.gone?.how, v.gone?.by, v.gone?.copy, v.projects] }
    const same = ['gone', 'acme', how, how === 'unknown' ? null : 'Ana', 'going', null]
    assert.deepEqual(await is(), same, how + ', meanwhile')
    fail()
    await quiet()
    if (first) assert.equal((await first).ok, false)
    assert.deepEqual(await is(), same, how + ', after it failed')
    store.erase = erase
    assert.deepEqual(await asks(w, 'cc.erase', { press: (await view(w)).gone!.press }), { ok: true }, how)
    assert.deepEqual([(await view(w)).screen, w.plugin.vault.state()], ['enter', 'none'])
    await endWorlds()
  }
})

test('an erase that failed ends by itself a minute later, and only a deleted team still says so', async () => {
  for (const how of ['removed', 'deleted'] as const) {
    const a = await acme()
    const w = await member(a)
    const { store } = w.plugin
    const erase = store.erase.bind(store)
    store.erase = () => Promise.reject(new Error('no'))
    await record(a, how === 'deleted' ? a.t.add('team-deleted', a.ana) : a.t.remove(a.ana, { persons: [w.plugin.team.me().person!] }))
    await until(async () => (await view(w)).gone?.how === how)
    if (how === 'removed') await asks(w, 'cc.erase', { press: (await view(w)).gone!.press })
    await until(() => w.timers.some((t) => t.ms === 60_000))
    store.erase = erase
    await w.pass(60_000)
    await until(() => w.plugin.vault.state() === 'none')
    const v = await view(w)
    assert.deepEqual([v.screen, v.gone?.copy], how === 'deleted' ? ['gone', 'gone'] : ['enter', undefined])
    await endWorlds()
  }
})

test('a key store that does not answer never says that it is locked over a team that was deleted', async () => {
  const a = await acme()
  const secret = { value: null as string | null }
  const w = await member(a, 'Ben', { results: {
    'secrets.get': () => ({ value: secret.value }), 'secrets.set': ({ value }: any) => { secret.value = value; return { ok: true } }, 'secrets.delete': () => { throw new Error('no') },
  } })
  await record(a, a.t.add('team-deleted', a.ana))
  await until(() => w.plugin.vault.state() === 'locked')
  await quiet()
  const v = await view(w)
  assert.deepEqual([v.screen, v.gone?.how, v.gone?.copy, v.gone?.stopped], ['gone', 'deleted', 'going', NOTICE.erase_locked])
})

test('Delete this copy is asked about again when its turn comes: a team that is back is not erased', async () => {
  const a = await acme()
  const w = await member(a)
  await sends(a, w, { title: 'kept' })
  await until(() => w.plugin.mail.toHand().length === 1)
  await unknownNow(a, w)
  const { press } = (await view(w)).gone!
  let go = () => {}
  void (w.plugin as any).turn.run(() => new Promise<void>((r) => { go = r }))
  const did = asks<Did>(w, 'cc.erase', { press })
  await knownAgain(a, w)
  await until(async () => (await view(w)).screen === 'team')
  go()
  assert.deepEqual(await did, CHANGED)
  assert.equal((await waits(w)).toHand.length, 1)
})

test('a recovery code that was not saved stays on the page of a team that the service does not know', async () => {
  const a = await acme()
  const w = await owner(a)
  assert.deepEqual(await act(w, 'recovery', null, (await view(w)).team!.press.recovery), { ok: true })
  const code = (await view(w)).notices.find((n) => n.kind === 'recovery_code')!.code!
  assert.ok(code)
  // As the first one of a team that this computer made
  w.plugin.recovery.first = () => true
  const first = (await view(w)).notices.find((n) => n.kind === 'recovery_code')!
  assert.deepEqual([first.title, first.text, first.more], ['Team acme is ready', 'Keep it somewhere safe. It stays here until you press I saved it.', NOTICE.created_more])
  await unknownNow(a, w)
  const { notices } = await view(w)
  assert.deepEqual(notices.map((n) => [n.kind, n.code, n.title, n.text]), [['recovery_code', code, null, NOTICE.recovery]])
  assert.deepEqual(await asks(w, 'cc.saved', { code }), { ok: true })
  assert.deepEqual((await view(w)).notices, [])
})

test('a press about one team that is gone is never one about another, nor of another moment', async () => {
  const a = await acme()
  const w = await member(a)
  await unknownNow(a, w)
  const first = (await view(w)).gone!.press
  await knownAgain(a, w)
  await until(async () => (await view(w)).screen === 'team')
  await record(a, a.t.add('role', a.ana, { person: w.plugin.team.me().person, role: 'owner' }))
  await until(async () => (await view(w)).team?.owner)
  await unknownNow(a, w)
  assert.deepEqual(await asks(w, 'cc.erase', { press: first }), CHANGED, 'the log is another one')
  await knownAgain(a, w)
  await until(async () => (await view(w)).screen === 'team')
  await record(a, a.t.add('team-deleted', a.ana))
  await until(async () => (await view(w)).gone?.copy === 'gone')
  const last = (await view(w)).gone!.press
  // Another team, with no press on that page: what was said of the first one goes
  const b = await acme('Cat')
  setServiceForTests(b.s.url)
  await enter(b, w)
  assert.deepEqual([(await view(w)).screen, w.plugin.farewell()], ['team', null])
  assert.deepEqual(await asks(w, 'cc.erase', { press: last }), CHANGED)
  await record(b, b.t.add('team-deleted', b.ana))
  await until(async () => (await view(w)).gone?.copy === 'gone')
  assert.equal((await view(w)).gone!.by, 'Cat')
  assert.deepEqual(await asks(w, 'cc.erase', { press: last }), CHANGED)
})

test('who enters after a team was deleted is told how that went, and not of the team before', async () => {
  const a = await acme()
  const w = await member(a)
  await record(a, a.t.add('team-deleted', a.ana))
  await until(async () => (await view(w)).gone?.copy === 'gone')
  await assert.rejects(w.plugin.join({ code: 'no', name: 'Ben', label: 'Computer 1' }))
  assert.deepEqual([(await view(w)).screen, w.plugin.farewell()], ['enter', null])
})

test('nothing is sent or handed over for a team that is gone, on a page of before', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  const m = await sends(a, w, { title: 'one' })
  await until(() => w.plugin.mail.toHand().length === 1)
  const d = await drafted(w.plugin, a.ana.person, 'title', 'text')
  const { press } = (await asks<Text>(w, 'cc.text', { kind: 'draft', id: d.id }))
  await chooses(w, m.conversation)
  const [row] = (await asks<Rows>(w, 'cc.rows', { message: m.id })).rows
  await record(a, a.t.remove(a.ana, { persons: [w.plugin.team.me().person!] }))
  await until(async () => (await view(w)).screen === 'gone')
  const before = sentTo(w).length
  assert.deepEqual(await asks(w, 'cc.send', { draft: d.id, press, text: null }), CHANGED)
  assert.deepEqual(await asks(w, 'cc.hand', { message: m.id, terminal: row.terminal, press: row.press }), CHANGED)
  assert.deepEqual([sentTo(w).length, w.plugin.outbox.waiting().length, w.plugin.drafts.all().length], [before, 0, 1])
})

test('a name of only spaces is not taken', async () => {
  const a = await acme()
  setServiceForTests(a.s.url)
  const w = await orca()
  const { code } = await invitation(a.g, a.ana)
  for (const o of [{ label: '  ' }, { name: ' ' }]) {
    assert.deepEqual(await asks(w, 'cc.enter', { code, teamName: null, name: 'Ben', label: 'Computer 1', recovery: null, person: null, ...o }), { ok: false, say: SAY.names, marked: null })
  }
  assert.equal(w.plugin.entering.inTeam(), false)
})

test('Delete this copy is not taken from a page of before while the key store is locked', async () => {
  const a = await acme()
  const lock = { on: false }
  const secret = { value: null as string | null }
  const w = await member(a, 'Ben', { results: {
    'secrets.get': () => ({ value: secret.value }), 'secrets.set': ({ value }: any) => { if (lock.on) throw new Error('no'); secret.value = value; return { ok: true } },
    'secrets.delete': () => { secret.value = null; return { ok: true } },
  } })
  await record(a, a.t.remove(a.ana, { persons: [w.plugin.team.me().person!] }))
  await until(async () => (await view(w)).screen === 'gone')
  const { press } = (await view(w)).gone!
  lock.on = true
  await assert.rejects(w.plugin.vault.keep((s) => ({ ...s })))
  assert.equal((await view(w)).screen, 'locked')
  assert.deepEqual(await asks(w, 'cc.erase', { press }), CHANGED)
  assert.ok(secret.value)
})

for (const how of ['first', 'after it was set aside', 'after it was read'] as const) {
  test(`handed over, ${how}, and not read: it is in To hand over again`, async () => {
    const a = await acme()
    const w = await member(a)
    await setUp(w)
    const m = await sends(a, w, { title: 'q', text: 'which?' })
    const toHand = async () => (await waits(w)).toHand.some((x) => x.id === m.id)
    await until(toHand)
    await chooses(w, m.conversation)
    const hand = async () => {
      const { rows } = await asks<Rows>(w, 'cc.rows', { message: m.id })
      return asks<Did>(w, 'cc.hand', { message: m.id, terminal: 'term_1', press: rows[0].press })
    }
    const { deliveries } = w.plugin
    if (how === 'after it was set aside') assert.deepEqual(await asks(w, 'cc.aside', { id: m.id }), { ok: true })
    if (how === 'after it was read') {
      await hand()
      assert.equal(await deliveries.opened(deliveries.waiting(m.id)!.id), true)
    }
    assert.deepEqual(await hand(), { ok: true })
    // Until it is read it leaves the disk for no other
    assert.deepEqual([await toHand(), w.plugin.store.messages.pinned(m.id)], [false, true])
    w.agents = [{ ...w.agents[0], session: 'other' }]
    await deliveries.sweep()
    assert.deepEqual([deliveries.of(m.id)?.cancelled, await toHand()], ['changed', true])
  })
}

test('the disk refuses to keep one that is being read by the agent before: it was handed over, and stays from the next sweep on', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  const m = await sends(a, w, { title: 'q', text: 'which?' })
  await until(() => w.plugin.mail.toHand().some((x) => x.id === m.id))
  await chooses(w, m.conversation)
  const { rows } = await asks<Rows>(w, 'cc.rows', { message: m.id })
  const { mail, deliveries, store: { messages } } = w.plugin
  const { put } = messages
  const { make } = deliveries
  // The agent before ends its reading after the hold, and from there on the disk takes no message
  deliveries.make = (async (...x: Parameters<typeof make>) => {
    const d = await make.apply(deliveries, x)
    await messages.unpin(m.id)
    messages.put = async () => { throw new Error('no') }
    return d
  }) as typeof make
  assert.deepEqual(await asks(w, 'cc.hand', { message: m.id, terminal: 'term_1', press: rows[0].press }), { ok: true })
  assert.deepEqual([sentTo(w).length, messages.pinned(m.id)], [1, false])
  await assert.rejects(mail.sweep())
  messages.put = put
  await mail.sweep()
  assert.equal(messages.pinned(m.id), true)
  // Set aside, it is the person's word that holds
  await mail.aside(m.id)
  await mail.sweep()
  assert.equal(messages.pinned(m.id), false)
  // The same when the disk refused that
  await mail.hold(m.id)
  const { unpin } = messages
  messages.unpin = async () => { throw new Error('no') }
  assert.equal((await asks<Did>(w, 'cc.aside', { id: m.id })).ok, false)
  messages.unpin = unpin
  assert.equal(messages.pinned(m.id), true)
  await mail.sweep()
  assert.equal(messages.pinned(m.id), false)
})

test('one read by its agent, whose next hand over the disk refused, does not stay for good', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  const m = await sends(a, w, { title: 'q', text: 'which?' })
  await until(() => w.plugin.mail.toHand().some((x) => x.id === m.id))
  await chooses(w, m.conversation)
  const { mail, deliveries, store: { messages } } = w.plugin
  const hand = async () => {
    const { rows } = await asks<Rows>(w, 'cc.rows', { message: m.id })
    return asks<Did>(w, 'cc.hand', { message: m.id, terminal: 'term_1', press: rows[0].press })
  }
  assert.deepEqual(await hand(), { ok: true })
  assert.equal(await deliveries.opened(deliveries.waiting(m.id)!.id), true)
  const { make } = deliveries
  deliveries.make = (async () => { throw new Error('no') }) as typeof make
  assert.equal((await hand()).ok, false)
  assert.equal(messages.pinned(m.id), true)
  await mail.sweep()
  assert.equal(messages.pinned(m.id), false)
})

test('handed over again with no room for it: nothing goes to the agent, and it is said', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  const m = await sends(a, w, { title: 'q', text: 'which?' })
  await until(() => w.plugin.mail.toHand().some((x) => x.id === m.id))
  await asks(w, 'cc.aside', { id: m.id })
  await chooses(w, m.conversation)
  const { rows } = await asks<Rows>(w, 'cc.rows', { message: m.id })
  w.plugin.store.messages.put = async () => false
  assert.deepEqual(await asks(w, 'cc.hand', { message: m.id, terminal: 'term_1', press: rows[0].press }), { ok: false, say: NOTICE.full, marked: null })
  assert.equal(w.plugin.deliveries.waiting(m.id), null)
})

test('handed over as the retention ends it: it changed, and no disk is said to be full', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  const m = await sends(a, w, { title: 'q', text: 'which?' })
  await until(() => w.plugin.mail.toHand().some((x) => x.id === m.id))
  await chooses(w, m.conversation)
  const { rows } = await asks<Rows>(w, 'cc.rows', { message: m.id })
  // Its time ends between the look at the row and the hold
  const mail = w.plugin.mail as unknown as { hold(id: string): Promise<boolean>; expired(at: string): boolean }
  const hold = mail.hold.bind(mail)
  mail.hold = (id) => {
    mail.expired = () => true
    return hold(id)
  }
  assert.deepEqual(await asks(w, 'cc.hand', { message: m.id, terminal: 'term_1', press: rows[0].press }), { ok: false, say: SAY.changed, marked: null })
  assert.equal(w.plugin.deliveries.waiting(m.id), null)
})

/** What the panel says, by its kind */
const told = async (w: Orca, kind: string) => (await view(w)).notices.filter((n) => n.kind === kind)

test('a history that cannot be confirmed, and a removal with no proof: said, with Check again, and gone once it holds', async () => {
  const a = await acme()
  const w = await member(a)
  const its = a.g.service() as any
  const all = its.team.records
  its.team.records = all.slice(0, 1)
  await asks(w, 'cc.check')
  const [n, ...more] = (await view(w)).notices
  assert.deepEqual([n.kind, n.text, n.act, more], ['bad_log', NOTICE.bad_log, 'check', []])
  its.team.records = all
  assert.deepEqual(await asks(w, 'cc.check'), { ok: true })
  assert.deepEqual((await view(w)).notices, [])

  a.s.says = 'removed'
  a.s.drop()
  await until(async () => (await told(w, 'unproved')).length === 1)
  await w.pass(60_000)
  const v = await view(w)
  assert.deepEqual([v.screen, v.online, v.notices.map((x) => [x.kind, x.text, x.act])], ['team', false, [['unproved', NOTICE.unproved, 'check']]])
  a.s.says = null
  assert.deepEqual(await asks(w, 'cc.check'), { ok: true }, 'it asks the service again now')
  await until(async () => (await view(w)).online && (await view(w)).notices.length === 0)
})

test('who made a key that did not open, and who has another history: told until dismissed, each by itself', async () => {
  const a = await acme('Ana', ['Cora'])
  const w = await member(a)
  const { team } = w.plugin
  const [cora] = a.others
  const other = (n: number) => P.toB64(new Uint8Array(32).fill(n))
  await team.warn('two_logs', a.ana.id, 1, other(1))
  await team.warn('two_logs', cora.id, 1, other(1))
  const texts = async () => (await told(w, 'two_logs')).map((n) => n.text)
  assert.deepEqual(await texts(), [NOTICE.two_logs('Ana'), NOTICE.two_logs('Cora')])
  const [first] = await told(w, 'two_logs')
  const anas = async () => (await told(w, 'two_logs')).find((n) => n.text === NOTICE.two_logs('Ana'))!
  await team.warn('two_logs', a.ana.id, 2, other(2))
  assert.deepEqual(await asks(w, 'cc.dismiss', { id: first.id }), CHANGED, 'a newer proof is not dismissed with the one that was read')
  assert.deepEqual(await asks(w, 'cc.dismiss', { id: (await anas()).id }), { ok: true })
  assert.deepEqual(await texts(), [NOTICE.two_logs('Cora')])

  const warnings = team.warnings.bind(team)
  let bad = [{ kind: 'bad_key' as const, person: a.ana.person, seq: 7, repaired: true as const }]
  team.warnings = () => [...warnings(), ...bad]
  team.dismiss = async (x) => { assert.deepEqual(x, bad[0]); bad = [] }
  const [key] = await told(w, 'bad_key_repaired')
  assert.deepEqual([key.text, key.act, await told(w, 'bad_key')], ['A team key that Ana made did not open here. An owner repaired it. Some messages written meanwhile may stay closed.', 'dismiss', []])
  assert.deepEqual(await asks(w, 'cc.dismiss', { id: key.id }), { ok: true })
  assert.deepEqual(await told(w, 'bad_key_repaired'), [])
})

test('Orca stopped saving: said while it lasts, and an erase that it stopped says to restart', async () => {
  const a = await acme()
  const w = await member(a)
  const { store } = w.plugin
  let stuck = true
  store.stuck = () => stuck
  assert.deepEqual((await view(w)).notices.map((n) => [n.kind, n.text, n.act]), [['not_saving', NOTICE.not_saving, null]])
  stuck = false
  assert.deepEqual((await view(w)).notices, [])
  await record(a, a.t.remove(a.ana, { persons: [w.plugin.team.me().person!] }))
  await until(async () => (await view(w)).gone?.how === 'removed')
  assert.equal((await view(w)).gone!.stopped, null)
  // Only what is written on the disk is ended by a restart
  store.erase = async () => { stuck = true; throw new Error('no') }
  await asks(w, 'cc.erase', { press: (await view(w)).gone!.press })
  assert.deepEqual([(await view(w)).gone!.copy, (await view(w)).gone!.stopped], ['going', NOTICE.not_saving])
})

test('in the team with no key: nothing else is said of it, and its copy goes by a press', async () => {
  const a = await acme()
  setServiceForTests(a.s.url)
  const w = await orca()
  const { id, code } = await invitation(a.g, a.ana)
  a.g.wraps.delete(id)
  assert.deepEqual(await asks(w, 'cc.enter', { code, teamName: null, name: 'Ben', label: 'Computer 1', recovery: null, person: null }), { ok: true })
  await until(async () => (await told(w, 'no_keys')).length === 1)
  await w.pass(60_000)
  const v = await view(w)
  const [n] = v.notices
  assert.deepEqual([v.screen, v.online, v.notices.length, n.text, n.act], ['team', false, 1, NOTICE.no_keys, 'erase'])
  assert.deepEqual(await asks(w, 'cc.erase', { press: '' }), CHANGED)
  assert.deepEqual(await asks(w, 'cc.erase', { press: n.press }), { ok: true })
  assert.equal((await view(w)).screen, 'enter')
})

test('more than one owner: the person says which one comes back, among the names of that team', async () => {
  const a = await acme('Ana', ['Ana'])
  const [other] = a.others
  await record(a, a.t.add('role', a.ana, { person: other.person, role: 'owner' }))
  setServiceForTests(a.s.url)
  const w = await orca()
  const [code, recovery] = [await P.writeCode({ kind: 'owner', secret: P.randomBytes(32) }), P.writeRecovery(a.t.recovery.first20, a.t.state.team)]
  a.g.codes.set(code, null)
  const enter = (person: string | null) => asks<any>(w, 'cc.enter', { code, teamName: null, name: null, label: 'Computer 1', recovery, person })
  const did = await enter(null)
  assert.deepEqual([did.ok, did.say, did.owners.team, did.owners.people.map((p: any) => [p.id, p.name])], [false, null, 'acme', [[a.ana.person, 'Ana'], [other.person, 'Ana']]])
  assert.ok(did.owners.people.every((p: any) => p.short), 'two that read the same have their short ids')
  assert.equal(w.plugin.entering.inTeam(), false)
  assert.deepEqual(await enter(other.person), { ok: true })
  await until(async () => (await view(w)).screen === 'team')
  assert.equal(w.plugin.team.me().person, other.person)
})

test('which limit was reached, by what the log shows, and never another one', async () => {
  const a = await acme('Ana', ['Cora'])
  const w = await owner(a)
  const [cora] = a.others
  const full = async (name: string, target: string | null, press: string) => {
    a.g.before = async (f: any) => { if (f.type === 'append') throw new ServiceError('limit_reached') }
    const did = await act(w, name, target, press)
    a.g.before = async () => {}
    return (did as any).say
  }
  const add = async () => (await view(w)).team!.press.addComputer
  const me = w.plugin.team.me().person!
  assert.equal(await full('computer', me, await add()), SAY.limit)
  for (let i = 0; i < 5; i++) assert.deepEqual(await act(w, 'computer', me, await add()), { ok: true })
  assert.equal(await full('computer', me, await add()), SAY.own_codes)
  // What passed its time holds no place
  const now = w.plugin.now.bind(w.plugin)
  w.plugin.now = () => now() + 16 * 60_000
  assert.equal(await full('computer', me, await add()), SAY.limit)
  w.plugin.now = now

  for (let i = 0; i < 4; i++) await a.t.join(cora, '', await newMachine(cora.person))
  for (const r of a.t.records.slice(-8)) await record(a, Promise.resolve(r))
  await until(() => w.plugin.team.state()!.machines.filter((m) => m.person === cora.person).length === 5)
  // Offered only to somebody with no computer, so only when they came in meanwhile
  assert.equal(limitOf(w.plugin, 'computer', cora.person), 'Cora has 5 computers. Turn one off first.')
})

test('a member that began ten keys this month asks an owner to turn the next one off', async () => {
  const a = await acme()
  const w = await member(a)
  const me = w.plugin.team.me().person!
  const changes = w.plugin.team.changes.bind(w.plugin.team)
  const its = w.plugin.team.state()!
  let [n, days] = [9, 1]
  w.plugin.team.state = () => ({ ...its, epochs: [...its.epochs, ...Array.from({ length: n }, (_, i) => ({ ...its.epochs[0], seq: 1_000 + i }))] })
  w.plugin.team.changes = () => [...changes(), ...Array.from({ length: n }, (_, i) => ({ seq: 1_000 + i, at: new Date(w.plugin.now() - days * 86_400_000).toISOString(), type: 'remove' as const, by: me, person: me, machine: 'x', is: null }))]
  const limit = () => limitOf(w.plugin, 'turn-off', w.plugin.team.me().machine)
  assert.equal(limit(), null)
  n = 10
  assert.equal(limit(), SAY.epochs)
  days = 31
  assert.equal(limit(), null)
})

test('a message that the service never takes: its text is read, and Stop trying gives it back', async () => {
  const a = await acme()
  const w = await member(a)
  const d = await drafted(w.plugin, a.ana.person, 'one', 'never taken')
  a.g.before = async (f: any) => { if (f.type === 'send') throw new ServiceError('internal') }
  const { press } = await asks<Text>(w, 'cc.text', { kind: 'draft', id: d.id })
  await asks(w, 'cc.send', { draft: d.id, press, text: null })
  await until(async () => (await waits(w)).leaving[0]?.canCancel === false)
  await until(() => w.plugin.store.table<any>('outbox').get(d.id)?.fails)
  assert.equal((await waits(w)).leaving[0].stuck, null)
  assert.equal(await asks(w, 'cc.text', { kind: 'draft', id: d.id }), null, 'its text is not on the page')
  assert.deepEqual(await asks(w, 'cc.stop', { id: d.id }), CHANGED)
  const table = w.plugin.store.table<any>('outbox')
  await table.put(d.id, { ...table.get(d.id), fails: { since: 0, long: true } })
  assert.equal((await waits(w)).leaving[0].stuck, 'The service does not take this message. If you stop and send it again, Ana may get it twice.')
  const text = await asks<Text>(w, 'cc.text', { kind: 'draft', id: d.id })
  assert.deepEqual([text.body, text.press], ['never taken', null])
  assert.deepEqual(await asks(w, 'cc.send', { draft: d.id, press: '', text: null }), CHANGED)
  assert.deepEqual(await asks(w, 'cc.stop', { id: d.id }), { ok: true })
  const { leaving, drafts } = await waits(w)
  assert.deepEqual([leaving, drafts.map((x) => [x.title, x.why, x.canSend])], [[], [['one', 'The service cannot confirm that this was sent. Send makes a new message, so Ana may get it twice.', true]]])
})

test('a draft for somebody who left says so, and one deleted here alone names who may have it', async () => {
  const a = await acme('Ana', ['Cora'])
  const w = await member(a)
  const [cora] = a.others
  await drafted(w.plugin, cora.person, 'one', 'x')
  assert.equal((await waits(w)).drafts[0].why, null)
  await record(a, a.t.remove(a.ana, { persons: [cora.person] }))
  await until(async () => (await waits(w)).drafts[0].canSend === false)
  assert.equal((await waits(w)).drafts[0].why, 'Cora is no longer in the team, so this was not sent. Copy what you need, then discard it.')
  w.plugin.mail.missed = () => [{ id: 'm1', to: cora.person }]
  let gone = ''
  w.plugin.mail.dismissMissed = async (id) => { gone = id }
  const [n] = await told(w, 'missed')
  assert.deepEqual([n.text, n.act], [NOTICE.missed('Cora'), 'dismiss'])
  assert.deepEqual(await asks(w, 'cc.dismiss', { id: n.id }), { ok: true })
  assert.equal(gone, 'm1')
})

test('files that could not be written, or removed, are said', async () => {
  const a = await acme()
  const w = await member(a)
  const press = async () => (await w.plugin.setup.check(), (await view(w)).setup.press)
  const { setup } = w.plugin as any
  const before = setup.p.before
  setup.p.before = (step: string) => { if (step === 'link') throw Object.assign(new Error('no'), { code: 'ENOSPC' }) }
  assert.deepEqual((await asks<any>(w, 'cc.setup', { act: 'install', seen: await press() })).did, { ok: false, say: SAY.files, marked: null })
  setup.p.before = before
  assert.deepEqual((await asks<any>(w, 'cc.setup', { act: 'install', seen: await press() })).did.ok, true)
  const remove = setup.remove
  setup.remove = async () => { throw new Error('no') }
  assert.deepEqual((await asks<any>(w, 'cc.setup', { act: 'remove', seen: await press() })).did, { ok: false, say: SAY.files_stay, marked: null })
  setup.remove = remove
})

test('a search with no answer of the service says that only this computer was searched', async () => {
  const a = await acme()
  const w = await member(a)
  const here = async (words: string) => (await asks<any>(w, 'cc.history', { words, before: null })).here
  assert.equal(await here('x'), false)
  a.s.instead = async (x) => (x.close(), true)
  a.s.drop()
  await until(() => w.plugin.connection.line().state === 'offline')
  assert.equal(await here('x'), true)
})

test('left out: a person and a computer that the team has again', async () => {
  assert.equal(NOTICE.left_out_owner(['Cora'], ['Laptop of Ben']), 'Cora and Laptop of Ben are in the team again. From a computer that still follows the team, make these changes again. Remove Cora and turn off Laptop of Ben first. If no owner has one, ask the operator for a code, and use it with your recovery code from before.')
  assert.ok(NOTICE.left_out_owner([], ['Laptop of Ben']).startsWith('Laptop of Ben is in the team again. From a computer that still follows the team, make these changes again. Turn off Laptop of Ben first. If no'))
  assert.ok(NOTICE.left_out_owner(['Cora'], []).includes('make these changes again, and remove Cora first.'))
})

test('a computer that its own person turned off knows it, also while its copy goes', async () => {
  const a = await acme()
  const w = await member(a)
  const { team, store } = w.plugin
  const me = team.me().person as string
  const signedBy = (person: string) => { team.gone = () => ({ how: 'removed', by: person, at: '2020-12-24T14:10:00.000Z' }) }
  signedBy(a.ana.person)
  assert.deepEqual([(await view(w)).gone!.mine, (await view(w)).gone!.by], [false, 'Ana'])
  signedBy(me)
  assert.equal((await view(w)).gone!.mine, true)
  store.erase = async () => { throw new Error('no') }
  await asks(w, 'cc.erase', { press: (await view(w)).gone!.press })
  const { gone } = await view(w)
  assert.deepEqual([gone!.copy, gone!.mine], ['going', true])
})

test('a computer that a recovery turned off knows that, also while its copy goes', async () => {
  const a = await acme('Ana', ['Cora'])
  const w = await owner(a)
  const [t, me] = [a.t, w.plugin.team.me().person!]
  const m = await newMachine(me)
  const pub = { id: m.id, sign: (await P.signKey(P.fromB64(m.sign))).pub, box: (await P.boxKey(P.fromB64(m.box))).pub, label: 'New' }
  const old = t.state.machines.filter((x) => x.person === me && x.to === null).map((x) => x.id)
  const was = t.recovery.sign
  await t.newRecovery()
  // The epoch is for the computer that comes back too, which no record has yet
  const now = t.state
  t.state = { ...now, machines: [...now.machines, { ...pub, person: me, invite: null, from: now.seq, to: null }] }
  const { epoch } = await t.epoch(old)
  t.state = now
  const payload = t.payload('recover', m.id, { person: me, machine: pub, machines: old, epoch, recoveryKeys: t.recovery.pubs })
  const [x, y] = [await P.signPayload('log', was, payload), await P.signPayload('log', await P.signKey(P.fromB64(m.sign)), payload)]
  const made = await t.keep({ ...x, machineSig: y.sig })
  await record(a, Promise.resolve(made))
  await until(async () => (await view(w)).screen === 'gone')
  const { gone } = await view(w)
  assert.deepEqual([gone!.how, gone!.mine, gone!.by, gone!.recovered, gone!.copy], ['removed', true, 'Ben', true, 'here'])
  w.plugin.store.erase = async () => { throw new Error('no') }
  await asks(w, 'cc.erase', { press: gone!.press })
  const going = (await view(w)).gone
  assert.deepEqual([going!.copy, going!.recovered], ['going', true])
})

test('who is alone in the team, and what a team of one that is not deleted yet says', async () => {
  const a = await acme()
  const w = await owner(a)
  const { team, changes } = w.plugin
  changes.waiting = () => ({ act: 'delete-team', target: null }) as ReturnType<typeof changes.waiting>
  const pending = async () => (await view(w)).notices.find((n) => n.kind === 'pending')!.text
  assert.ok(!('alone' in await view(w)))
  assert.ok((await pending()).startsWith('The team is not deleted yet. Everyone still has it.'))
  const [s, me] = [team.state()!, team.me().person]
  team.state = () => ({ ...s, persons: s.persons.map((p) => (p.id === me ? p : { ...p, to: s.seq })) })
  assert.equal((await view(w)).alone, true)
  assert.ok(!(await pending()).includes('Everyone'))
})

test('the recovery code comes before every warning', async () => {
  const a = await acme()
  const w = await member(a)
  w.plugin.recovery.pending = () => 'EXAMPLE'
  const its = w.plugin.team.warnings.bind(w.plugin.team)
  w.plugin.team.warnings = () => [...its(), { kind: 'hidden_change' }]
  assert.deepEqual((await view(w)).notices.map((n) => n.kind), ['recovery_code', 'hidden_change'])
})

test('a Remove that stopped half way still says so, and can be pressed again', async () => {
  const a = await acme()
  const w = await member(a)
  const press = async () => (await w.plugin.setup.check(), (await view(w)).setup)
  assert.equal((await press()).ours, false)
  await asks(w, 'cc.setup', { act: 'install', seen: (await press()).press })
  const folder = (await w.plugin.setup.look()).folders[1]
  chmodSync(folder, 0o500)
  assert.equal((await asks<any>(w, 'cc.setup', { act: 'remove', seen: (await press()).press })).did.say, SAY.files_stay)
  const half = await press()
  chmodSync(folder, 0o700)
  assert.deepEqual([half.ours, half.hand], [true, false])
  assert.deepEqual((await asks<any>(w, 'cc.setup', { act: 'remove', seen: (await press()).press })).did, { ok: true })
  assert.equal((await press()).ours, false)
})

test('who left is said of a draft that had come back for another reason, and not of one that may have left', async () => {
  const a = await acme('Ana', ['Cora'])
  const w = await member(a)
  const [cora] = a.others
  await drafted(w.plugin, cora.person, 'one', 'x')
  const [d] = w.plugin.drafts.all()
  let why: any = 'refused'
  w.plugin.outbox.back = () => [{ draft: d, why, code: why === 'refused' ? 'limit_reached' : null, until: null }]
  await record(a, a.t.remove(a.ana, { persons: [cora.person] }))
  await until(async () => (await waits(w)).drafts[0].canSend === false)
  const said = async () => (await waits(w)).drafts[0].why
  assert.equal(await said(), 'Cora is no longer in the team, so this was not sent. Copy what you need, then discard it.')
  // Its text was edited and got another id, and still says that it was lost
  why = 'not_delivered'
  assert.equal(await said(), 'Cora is no longer in the team, and the service lost this message in a restore. Copy what you need, then discard it.')
  why = 'unconfirmed'
  assert.match((await said())!, /^The service cannot confirm/)
})

test('with no key the list shows no card that sets the agents up', async () => {
  const a = await acme()
  const w = await member(a)
  assert.equal((await view(w)).setup.card, 'setup')
  w.plugin.entering.noKeys = () => true
  assert.equal((await view(w)).setup.card, null)
})

test('a limit met while a team is created or come back to is not said to be the team’s people', async () => {
  const w = await orca()
  const p = w.plugin as any
  const refuse = async () => { throw new ServiceError('limit_reached') }
  p.create = p.recover = p.join = refuse
  const say = async (kind: string, code: string | null = 'x') => {
    p.entering.whatIs = async () => kind
    const did: any = await asks(w, 'cc.enter', { code, teamName: 'acme', name: 'Ana', label: 'Laptop', recovery: 'y', person: null })
    return did.say
  }
  const other = 'Your team reached a limit of the service. Nothing was changed. Try again later.'
  assert.equal(SAY.no_teams, 'No new teams can be created now. You can still join a team with a code.')
  assert.deepEqual([await say('team'), await say('team', null), await say('owner'), await say('invite'), await say('machine')], [SAY.no_teams, SAY.no_teams, other, SAY.full_team, SAY.computers])
})

test('two names and no code create a team, and a computer that was given no name is Computer 1', async () => {
  const w = await orca()
  const p = w.plugin as any
  const made: unknown[] = []
  for (const way of ['create', 'join']) p[way] = async (i: object) => { made.push([way, i]) }
  const enter = (more: object) => asks<any>(w, 'cc.enter', { code: null, teamName: 'acme', name: 'Ana', label: null, recovery: null, person: null, ...more })
  assert.deepEqual(await enter({}), { ok: true })
  assert.deepEqual(await enter({ label: 'Laptop' }), { ok: true })
  for (const lacks of [{ teamName: null }, { name: null }]) assert.deepEqual(await enter(lacks), { ok: false, say: SAY.code, marked: null })
  for (const lacks of [{ teamName: ' ' }, { name: '' }, { label: ' ' }]) assert.deepEqual(await enter(lacks), { ok: false, say: SAY.names, marked: null })
  // What was typed and is no code is never taken for none
  for (const code of ['', 'x']) assert.equal((await enter({ code })).say, SAY.code)
  p.entering.whatIs = async () => 'invite'
  assert.deepEqual(await enter({ code: 'x', teamName: null, name: 'Ben' }), { ok: true })
  assert.deepEqual(made, [
    ['create', { code: null, teamName: 'acme', name: 'Ana', label: 'Computer 1' }],
    ['create', { code: null, teamName: 'acme', name: 'Ana', label: 'Laptop' }],
    ['join', { code: 'x', name: 'Ben', label: 'Computer 1' }],
  ])
})

const removedOne = async (): Promise<Orca> => {
  const a = await acme()
  const w = await member(a)
  await record(a, a.t.remove(a.ana, { persons: [w.plugin.team.me().person!] }))
  await until(async () => (await view(w)).gone?.how === 'removed')
  return w
}
const goneOf = async (w: Orca) => { const g = (await view(w)).gone!; return [g.copy, g.stopped] }

test('an erase that Orca refuses says what a restart does, by whether it began on the disk, and a restart says it too', async () => {
  for (const [refused, says] of [['set', NOTICE.not_saving], ['delete', NOTICE.erase_stopped], ['mark', NOTICE.erase_stopped]] as const) {
    const w = await removedOne()
    const disk = (w.plugin.store as any).disk.storage
    const { set, delete: del } = disk
    if (refused === 'set') disk.set = async () => { throw new Error('no') }
    // The last one: the key is gone by then
    else disk.delete = async (k: string) => { if (refused === 'delete' || k === 'erasing') throw new Error('no'); return del.call(disk, k) }
    assert.equal((await goneOf(w))[1], null)
    await asks(w, 'cc.erase', { press: (await view(w)).gone!.press })
    assert.deepEqual(await goneOf(w), ['going', says], refused)
    Object.assign(disk, { set, delete: del })
  }
})

test('a key store that refuses the erase is the one that is named', async () => {
  const w = await removedOne()
  const secrets = (w.plugin.vault as any).secrets
  ;(w.plugin.vault as any).secrets = { ...secrets, get: secrets.get.bind(secrets), set: secrets.set.bind(secrets), delete: async () => { throw Object.assign(new Error('no'), { code: 'action_failed' }) } }
  await asks(w, 'cc.erase', { press: (await view(w)).gone!.press })
  assert.deepEqual(await goneOf(w), ['going', NOTICE.erase_locked])
})

test('Remove with a folder that is a link now: not said to be removed', async () => {
  const w = await member(await acme())
  await setUp(w)
  const skill = join(w.home, '.agents/skills/craftar-communication')
  renameSync(skill, join(w.home, 'moved'))
  symlinkSync(join(w.home, 'moved'), skill)
  await w.plugin.setup.check()
  const r = await asks<any>(w, 'cc.setup', { act: 'remove', seen: (await view(w)).setup.press })
  assert.deepEqual([r.did, (await view(w)).setup.ours], [{ ok: false, say: SAY.files_stay, marked: null }, true])
})

test('an erase that a stop cut, and that the next start cannot end: said, and ended once Orca takes it', async () => {
  const w = await removedOne()
  const disk = (w.plugin.store as any).disk.storage
  disk.delete = async () => { throw new Error('no') }
  await asks(w, 'cc.erase', { press: (await view(w)).gone!.press })
  const { storage, secrets } = w.host.data()
  await w.stop()
  const kept = new Map(Object.entries(storage))
  assert.ok(kept.has('erasing'))
  let no = true
  const next = await orca({ home: w.home, secrets: secrets as any, results: {
    'storage.keys': () => ({ keys: [...kept.keys()] }), 'storage.get': ({ key }: any) => ({ value: kept.get(key) ?? null }),
    'storage.set': ({ key, value }: any) => { kept.set(key, value as any); return { ok: true } },
    'storage.delete': ({ key }: any) => { if (no) throw new Error('no'); kept.delete(key); return { ok: true } },
  } })
  await until(() => next.plugin.started())
  assert.equal((await view(next)).screen, 'gone')
  assert.deepEqual(await goneOf(next), ['going', NOTICE.erase_stopped])
  no = false
  await next.pass(60_000)
  await until(async () => (await view(next)).screen !== 'gone')
  assert.deepEqual([[...kept.keys()], (await view(next)).screen], [[], 'enter'])
})

/** An Orca over a storage that the test holds. `del`: `false` answers an error to that delete. */
async function over(w: Orca, change: (kept: Map<string, any>, secret: string) => Promise<void>, del: (key: string, kept: Map<string, any>) => boolean) {
  const { storage, secrets } = w.host.data()
  await w.stop()
  const kept = new Map<string, any>(Object.entries(storage))
  await change(kept, JSON.parse((secrets as any).machine).storage)
  const next = await orca({ home: w.home, secrets: secrets as any, results: {
    'storage.keys': () => ({ keys: [...kept.keys()] }), 'storage.get': ({ key }: any) => ({ value: kept.get(key) ?? null }),
    'storage.set': ({ key, value }: any) => { kept.set(key, value); return { ok: true } },
    'storage.delete': ({ key }: any) => { if (!del(key, kept)) throw new Error('no'); kept.delete(key); return { ok: true } },
  } })
  await until(() => next.plugin.started())
  return next
}

test('a mark that went although Orca said no: nothing says that an erase is not finished', async () => {
  let once = true
  const next = await over(await member(await acme()), async (kept, secret) => void kept.set('erasing', P.toB64(await P.sha256(P.utf8('erase ' + secret)))), (key, kept) => {
    if (key !== 'erasing' || !once) return true
    once = false
    kept.delete(key)
    return false
  })
  await next.pass(60_000)
  await until(async () => (await view(next)).screen === 'enter')
})

test('an old mark of another key hides no team, also while Orca refuses to take it out', async () => {
  for (const took of [true, false]) {
    let no = true
    const next = await over(await member(await acme()), async (kept) => void kept.set('erasing', 'of-an-older-key'), (key, kept) => {
      if (key !== 'erasing' || !no) return true
      if (took) kept.delete(key)
      return false
    })
    assert.notEqual((await view(next)).screen, 'gone', String(took))
    no = false
    await next.pass(60_000)
    await until(async () => (await view(next)).team !== null, String(took))
  }
})

test('what an event ended leaves the disk at once', async () => {
  const w = await member(await acme())
  const { outbox, connection } = w.plugin as any
  let runs = 0
  outbox.run = async () => void runs++
  const tell = () => connection.on.event({ kind: 'deleted', event: 1, id: 'nobody' })
  await tell()
  assert.equal(runs, 0)
  outbox.leaves = () => true
  await tell()
  assert.equal(runs, 1)
})

// The project of a conversation

/** `none`: no agent is open in it */
type Space = { none?: true; id: string; projectId?: string; project: string; name?: string; path?: string }
/** An Orca with an agent in each of these workspaces: `term_1` in the first, and so on */
async function shops(a: Acme, spaces: Space[]) {
  const w = { spaces, cut: false, fails: false }
  const list = (of: string, make: (n: number) => object) => ({ workspaceId }: any = {}) => {
    const n = w.spaces.findIndex((s) => s.id === workspaceId)
    return { [of]: n < 0 || w.spaces[n].none ? [] : [make(n + 1)], truncated: false }
  }
  const o = await member(a, 'Ben', { results: {
    'workspace.list': () => {
      if (w.fails) throw new Error('MARKER')
      return { workspaces: w.spaces.map((s) => ({ kind: 'worktree', name: 'main', path: '/acme/' + s.id, branch: null, hostId: 'local', ...s })), truncated: w.cut }
    },
    'terminal.list': list('terminals', (n) => ({ id: 'term_' + n, title: 'COORDINATOR' })),
    'agents.list': list('agents', (n) => ({ terminalId: 'term_' + n, title: 'COORDINATOR', agent: 'claude', state: 'done', stateStartedAt: 1, sessionId: 's' + n })),
  } })
  await setUp(o)
  return Object.assign(o, { orca: w, requests: () => new Requests(o.plugin) })
}
const SHOP: Space = { id: 'w1', projectId: 'a', project: 'acme-shop' }
const BILLING: Space = { id: 'w2', projectId: 'b', project: 'acme-billing' }
const came = async (a: Acme, w: Orca, over: object = {}) => {
  const m = await sends(a, w, { title: 'q', text: 'which?', ...over })
  await until(() => w.plugin.mail.toHand().some((i) => i.id === m.id))
  return m
}
const rowsOf = (w: Orca, message: string) => asks<Rows>(w, 'cc.rows', { message })
const choices = (w: Orca, conversation: string) => asks<Choices>(w, 'cc.projects', { conversation })
const choose = (w: Orca, conversation: string, project: string, press: string) => asks<Did>(w, 'cc.project', { conversation, project, press })
const handTo = (w: Orca, message: string, terminal: string, press: string) => asks<Did>(w, 'cc.hand', { message, terminal, press })

test('a message goes only to an agent of its conversation\u2019s project, though another one has the same name', async () => {
  const a = await acme()
  const w = await shops(a, [SHOP, { ...SHOP, id: 'w2', projectId: 'b' }, { ...SHOP, id: 'w3', name: 'pay' }])
  const m = await came(a, w)
  assert.deepEqual(await rowsOf(w, m.id), { project: null, title: 'q', rows: [], chosen: null, gone: null, cut: false })
  await chooses(w, m.conversation, 'p:b')
  const other = (await rowsOf(w, m.id)).rows
  assert.deepEqual(other.map((r) => [r.terminal, r.where]), [['term_2', 'main']])
  await chooses(w, m.conversation, 'p:a')
  const { project, rows } = await rowsOf(w, m.id)
  assert.deepEqual([project, rows.map((r) => [r.terminal, r.where])], ['acme-shop', [['term_1', 'main'], ['term_3', 'pay']]])
  // A page that asks by hand: with the press of then, with one of now, and with none
  for (const press of [other[0].press, rows[0].press, '']) assert.deepEqual(await handTo(w, m.id, 'term_2', press), CHANGED)
  assert.deepEqual([sentTo(w), w.plugin.deliveries.of(m.id)], [[], null])
  // Refused before anything is stored: one that was set aside stays there
  assert.deepEqual(await asks(w, 'cc.aside', { id: m.id }), { ok: true })
  await chooses(w, m.conversation, 'p:b')
  await handTo(w, m.id, 'term_2', '')
  const third = (await w.plugin.rows()).rows.find((r) => r.terminal === 'term_3')!
  const press = await (w.requests() as any).rowPress(m.id, 'q', third)
  assert.ok(press)
  assert.deepEqual(await handTo(w, m.id, 'term_3', press), CHANGED)
  assert.deepEqual(w.plugin.mail.toHand(), [])
  await chooses(w, m.conversation, 'p:a')
  assert.deepEqual(await handTo(w, m.id, 'term_3', rows[1].press), { ok: true })
  const d = w.plugin.deliveries.of(m.id)!
  assert.deepEqual([d.place, d.project, d.conversation], ['pay', 'p:a', m.conversation])
  assert.ok(d.received)
  assert.equal(d.received, w.plugin.mail.item(m.id)!.receivedAt)
})

test('a conversation with no project hands nothing over, and a press of before the change neither', async () => {
  const a = await acme()
  const w = await shops(a, [SHOP, BILLING])
  const m = await came(a, w)
  assert.deepEqual(await handTo(w, m.id, 'term_1', ''), CHANGED)
  await chooses(w, m.conversation, 'p:a')
  const [{ press }] = (await rowsOf(w, m.id)).rows
  await chooses(w, m.conversation, 'p:b')
  assert.deepEqual(await handTo(w, m.id, 'term_1', press), CHANGED)
  // The same agent, in a workspace that is of another project now
  await chooses(w, m.conversation, 'p:a')
  w.orca.spaces = [{ ...SHOP, projectId: 'c' }, BILLING]
  assert.deepEqual(await handTo(w, m.id, 'term_1', press), CHANGED)
  // And when both are of that other project
  w.orca.spaces = [{ ...SHOP, projectId: 'b' }, BILLING]
  await chooses(w, m.conversation, 'p:b')
  assert.equal((await rowsOf(w, m.id)).rows.length, 2)
  assert.deepEqual(await handTo(w, m.id, 'term_1', press), CHANGED)
  assert.equal(sentTo(w).length, 0)
})

test('the projects to choose from: those with an agent first, the folder only of two that read the same, and the one it has is not there', async () => {
  const a = await acme()
  const w = await shops(a, [{ ...BILLING, none: true }, SHOP, { ...SHOP, id: 'w3', projectId: 'c', project: ' acme-shop ', path: '/acme/other' }])
  const m = await came(a, w)
  const c = await choices(w, m.conversation)
  assert.deepEqual([c.now, c.held, c.cut], [null, false, false])
  assert.deepEqual(c.projects.map((x) => [x.id, x.name, x.folder, x.agents]), [['p:a', 'acme-shop', '/acme/w1', 1], ['p:c', 'acme-shop', '/acme/other', 1], ['p:b', 'acme-billing', null, 0]])
  assert.deepEqual(await choose(w, m.conversation, 'p:a', c.projects[1].press), CHANGED, 'the press is of one project')
  assert.deepEqual(await choose(w, m.conversation, 'p:a', c.projects[0].press), { ok: true })
  assert.deepEqual(await choose(w, m.conversation, 'p:c', c.projects[1].press), CHANGED, 'and of the one that it had')
  const now = await choices(w, m.conversation)
  assert.deepEqual([now.now, now.projects.map((x) => [x.id, x.folder])], [{ name: 'acme-shop' }, [['p:c', '/acme/other'], ['p:b', null]]])
  // The home of the person is said as in the card of Set up
  w.orca.spaces = [SHOP, { ...SHOP, id: 'w3', projectId: 'c', path: join(w.home, 'shop\u202e') }]
  assert.deepEqual((await choices(w, m.conversation)).projects.map((x) => x.folder), ['~/shop[U+202E]'])
})

test('a project is renamed, then leaves Orca: its conversations keep it, with its last name', async () => {
  const a = await acme()
  const w = await shops(a, [SHOP, BILLING])
  const m = await came(a, w)
  await chooses(w, m.conversation, 'p:a')
  w.orca.spaces = [{ ...SHOP, project: 'acme-store' }, BILLING]
  await rowsOf(w, m.id)
  assert.equal((await rowsOf(w, m.id)).project, 'acme-store')
  w.orca.fails = true
  assert.deepEqual(await rowsOf(w, m.id), { project: 'acme-store', title: 'q', rows: [], chosen: null, gone: null, cut: true })
  assert.deepEqual((await choices(w, m.conversation)).projects.map((x) => x.id), ['p:b'], 'a list that failed takes none away')
  Object.assign(w.orca, { fails: false, cut: true, spaces: [{ ...BILLING, id: 'w9', projectId: 'z', project: 'acme-docs' }] })
  const short = await choices(w, m.conversation)
  assert.deepEqual([short.projects.map((x) => x.id), short.cut], [['p:b', 'p:z'], true])
  assert.deepEqual(await choose(w, m.conversation, 'p:b', short.projects[0].press), { ok: false, say: SAY.orca, marked: null })
  Object.assign(w.orca, { cut: false, spaces: [BILLING] })
  const [its] = (await choices(w, m.conversation)).projects
  assert.deepEqual([(await rowsOf(w, m.id)).project, w.plugin.listed().map((x) => x.id)], ['acme-store', ['p:b']])
  w.orca.spaces = [SHOP]
  assert.deepEqual(await choose(w, m.conversation, 'p:b', its.press), CHANGED)
  assert.equal((await rowsOf(w, m.id)).project, 'acme-shop')
})

test('a name that changed in Orca is drawn with nobody handing over, and Orca is asked at most every ten seconds', async () => {
  const a = await acme()
  const w = await shops(a, [SHOP, BILLING])
  const m = await came(a, w)
  await chooses(w, m.conversation, 'p:a')
  const lists = () => w.host.callsOf('workspace.list').length
  w.count = 20_000
  w.orca.spaces = [{ ...SHOP, project: 'acme-store' }, BILLING]
  await quiet()
  const [n, posts] = [lists(), w.worker.posts.length]
  // Set up looks at the workspaces too: only what this asks is counted
  const look = w.plugin.setup.look.bind(w.plugin.setup)
  const done = await look()
  w.plugin.setup.look = async () => done
  const before = lists()
  await view(w)
  await until(() => w.plugin.talks.project(m.conversation)!.name === 'acme-store')
  await until(() => w.worker.posts.length > posts)
  await view(w)
  await view(w)
  await quiet()
  assert.deepEqual([before >= n, lists() - before], [true, 1])
  assert.deepEqual(w.plugin.listed().map((x) => x.agents), [1, 1], 'the count is of the rows')
  const still = w.worker.posts.length
  w.count = 40_000
  await view(w)
  await quiet()
  assert.deepEqual([lists() - before, w.worker.posts.length], [2, still], 'nothing changed, so nothing is drawn')
})

test('another project: the agents that had the message can not read or answer it, and nothing else happens', async () => {
  const a = await acme()
  const w = await shops(a, [SHOP, BILLING])
  const [read, unread] = [await came(a, w), await came(a, w)]
  const both = await came(a, w, { conversation: read.conversation, inReplyTo: read.id, title: undefined })
  const deliver = async (m: { id: string; conversation: string }) => {
    if (!w.plugin.talks.project(m.conversation)) await chooses(w, m.conversation, 'p:a')
    assert.deepEqual(await handTo(w, m.id, 'term_1', (await rowsOf(w, m.id)).rows[0].press), { ok: true })
    return deliveryOf(w)
  }
  const [one, two, three] = [await deliver(read), await deliver(unread), await deliver(both)]
  assert.equal((await program(w, ['read', one])).exit, 0)
  assert.equal((await choices(w, read.conversation)).held, true)
  // It was read, so it may leave the disk to make room while its agent can still answer it
  await w.plugin.store.messages.remove(read.id)
  // As an earlier version kept it
  const { conversation: _, project: __, place: ___, ...older } = w.plugin.deliveries.of(read.id)!
  await w.plugin.store.table('deliveries').put(one, older)
  await quiet()
  const count = () => [sentTo(w).length, a.s.count('send'), a.s.count('delete'), a.s.count('append'), w.plugin.drafts.all().length, w.plugin.store.table('deliveries').all().length]
  const before = count()
  // Opened, listed and asked about, and then changed
  await asks(w, 'cc.view', {})
  await asks(w, 'cc.talks', { project: 'p:a' })
  for (const m of [read, unread]) {
    await asks(w, 'cc.conversation', { id: m.conversation, count: 50, older: 1 })
    await asks(w, 'cc.projects', { conversation: m.conversation })
  }
  await quiet()
  assert.deepEqual(count(), before)
  for (const m of [read, unread]) await chooses(w, m.conversation, 'p:b')
  await quiet()
  assert.deepEqual(count(), before)
  const { deliveries, mail } = w.plugin
  assert.deepEqual([read, unread, both].map((m) => deliveries.of(m.id)?.cancelled), ['moved', 'moved', 'moved'])
  for (const [args, input] of [[['read', one], ''], [['reply', one, '--stdin'], 'x'], [['read', two], ''], [['read', three], '']] as const) {
    const r = await program(w, [...args], input)
    assert.equal(r.exit, 1)
    assert.ok(!(r.out + r.err).includes('which?'), r.out)
  }
  assert.deepEqual(w.plugin.drafts.all().length, before[4])
  // The unread ones wait again, and say no reason
  assert.deepEqual(mail.toHand().map((i) => i.id).sort(), [unread.id, both.id].sort())
  assert.deepEqual((await waits(w)).toHand.map((x) => x.failed), [null, null])
  assert.equal((await choices(w, read.conversation)).held, false)
  // Back to the first project: it is handed over by a press, and by nothing else
  await chooses(w, unread.conversation, 'p:a')
  assert.deepEqual([deliveries.waiting(unread.id), sentTo(w).length], [null, before[0]])
})

test('another project chosen while a hand over waits for the disk: no agent of the old one is told', async () => {
  const a = await acme()
  const w = await shops(a, [SHOP, BILLING])
  const m = await came(a, w)
  await chooses(w, m.conversation, 'p:a')
  const { mail, deliveries, talks } = w.plugin
  const [{ press }] = (await rowsOf(w, m.id)).rows
  // The whole change comes between the check of the press and its delivery
  let [asked, go] = [false, () => {}]
  const hold = mail.hold.bind(mail)
  mail.hold = async (id) => {
    asked = true
    await new Promise<void>((r) => { go = r })
    return hold(id)
  }
  const old = handTo(w, m.id, 'term_1', press)
  await until(() => asked)
  await chooses(w, m.conversation, 'p:b')
  mail.hold = hold
  const next = await handTo(w, m.id, 'term_2', (await rowsOf(w, m.id)).rows[0].press)
  go()
  assert.deepEqual([next, await old, sentTo(w).length], [{ ok: true }, CHANGED, 1])
  assert.deepEqual([deliveries.waiting(m.id)?.terminal, deliveries.waiting(m.id)?.project], ['term_2', 'p:b'], 'the new one stays')

  // And while the project is being written: it is the old one still, and nothing goes to it
  const back = (await choices(w, m.conversation)).projects[0]
  const choose0 = talks.choose.bind(talks)
  let going = false
  talks.choose = async (...x) => {
    going = true
    await new Promise<void>((r) => { go = r })
    return choose0(...x)
  }
  const row = (await rowsOf(w, m.id)).rows[0]
  const change = choose(w, m.conversation, 'p:a', back.press)
  await until(() => going)
  assert.deepEqual(await handTo(w, m.id, 'term_2', row.press), CHANGED)
  assert.deepEqual(await choose(w, m.conversation, 'p:a', back.press), CHANGED, 'one change at a time')
  go()
  assert.deepEqual([await change, sentTo(w).length, deliveries.waiting(m.id)], [{ ok: true }, 1, null])

  // A write that fails leaves the old project, with nobody that has the message, and it can be handed over again
  talks.choose = async () => { throw new StoreFailed() }
  const again = (await choices(w, m.conversation)).projects[0]
  assert.equal((await choose(w, m.conversation, 'p:b', again.press)).ok, false)
  talks.choose = choose0
  assert.deepEqual(talks.project(m.conversation)?.id, 'p:a')
  assert.deepEqual(await handTo(w, m.id, 'term_1', (await rowsOf(w, m.id)).rows[0].press), { ok: true })
})

test('a name that the disk refuses is drawn once, and tried again only later', async () => {
  const a = await acme()
  const w = await shops(a, [SHOP, BILLING])
  const m = await came(a, w)
  await chooses(w, m.conversation, 'p:a')
  const { talks } = w.plugin
  const seen = talks.seen.bind(talks)
  let tries = 0
  talks.seen = async () => { tries++; (w.plugin as any).touch(); throw new StoreFailed() }
  w.orca.spaces = [{ ...SHOP, project: 'acme-store' }, BILLING]
  for (let n = 0; n < 5; n++) await rowsOf(w, m.id)
  assert.equal(tries, 1)
  talks.seen = seen
  w.count += 10_000
  assert.equal((await rowsOf(w, m.id), await rowsOf(w, m.id)).project, 'acme-store')
})

test('a folder that comes to be needed, or that changes, is drawn', async () => {
  const a = await acme()
  const w = await shops(a, [SHOP, BILLING])
  const m = await came(a, w)
  await chooses(w, m.conversation, 'p:a')
  const drawn = async (spaces: Space[]) => {
    w.orca.spaces = spaces
    await quiet()
    const n = w.worker.posts.length
    await rowsOf(w, m.id)
    await quiet()
    return w.worker.posts.length - n
  }
  const other = { ...BILLING, project: 'acme-shop' }
  assert.equal(await drawn([SHOP, other]), 1)
  assert.equal(await drawn([other, SHOP]), 0, 'in another order it is the same')
  assert.equal(await drawn([SHOP, { ...other, path: '/acme/moved' }]), 1)
  // One that left Orca still has its conversations, under the same name
  assert.equal(await drawn([{ ...other, projectId: 'c' }]), 1)
  assert.equal(w.plugin.folderOf({ id: 'p:c', name: 'acme-shop' }), '/acme/w2')
})

test('the agents of before are taken off before the project changes, also when the disk refuses it, and an answer of theirs is not lost', async () => {
  const a = await acme()
  const w = await shops(a, [SHOP, BILLING])
  const m = await came(a, w)
  await chooses(w, m.conversation, 'p:a')
  assert.deepEqual(await handTo(w, m.id, 'term_1', (await rowsOf(w, m.id)).rows[0].press), { ok: true })
  const one = deliveryOf(w)
  assert.equal((await program(w, ['read', one])).exit, 0)
  assert.equal((await program(w, ['reply', one, '--stdin'], 'mine')).exit, 0)
  const { deliveries, talks, drafts, mail } = w.plugin
  const to = (await choices(w, m.conversation)).projects[0]
  // Its own project is no change
  const press = pressOf('project', m.conversation, 'p:a', 'p:a')
  assert.deepEqual([await choose(w, m.conversation, 'p:a', press), deliveries.holds(one)], [CHANGED, true])
  const move = deliveries.move.bind(deliveries)
  deliveries.move = async () => { throw new StoreFailed() }
  assert.equal((await choose(w, m.conversation, 'p:b', to.press)).ok, false)
  assert.deepEqual([talks.project(m.conversation)?.id, deliveries.holds(one)], ['p:a', true])
  // The last message goes meanwhile
  deliveries.move = async (...x) => { await move(...x); mail.conversation = () => [] }
  const real = mail.conversation.bind(mail)
  assert.deepEqual(await choose(w, m.conversation, 'p:b', to.press), CHANGED)
  mail.conversation = real
  assert.equal(talks.project(m.conversation)?.id, 'p:a')
  deliveries.move = move
  // Out of the team
  const gone = w.plugin.team.gone.bind(w.plugin.team)
  w.plugin.team.gone = () => ({ how: 'removed', by: null, at: null }) as any
  assert.deepEqual(await choose(w, m.conversation, 'p:b', to.press), CHANGED)
  w.plugin.team.gone = gone
  assert.deepEqual(await choose(w, m.conversation, 'p:b', to.press), { ok: true })
  assert.deepEqual([(await program(w, ['reply', one, '--stdin'], 'more')).exit, drafts.all().map((d) => d.text)], [1, ['mine']])
})

test('a message of the version before that left the disk, and comes back from the history: its agent of then can not read it', async () => {
  const a = await acme()
  const w = await shops(a, [SHOP, BILLING])
  const m = await came(a, w)
  await came(a, w, { conversation: m.conversation, inReplyTo: m.id, title: undefined })
  const old = w.plugin.mail.item(m.id)!
  const kept = w.plugin.store.messages.get(m.id)!
  const id = 'a'.repeat(32)
  await w.plugin.store.table<object>('deliveries').put(id, { id, message: old.id, terminal: 'term_1', agent: 'claude', session: 's1', workspace: 'w1', tab: 'COORDINATOR', where: 'acme-shop \u00b7 main', title: titleMark('q'), sent: 'sent', reason: null, at: w.plugin.now(), readAt: w.plugin.now(), cancelled: null })
  assert.equal((await program(w, ['read', id])).exit, 0)
  await w.plugin.store.messages.remove(m.id)
  await chooses(w, m.conversation, 'p:b')
  await w.plugin.store.messages.put(kept, true)
  assert.equal(w.plugin.deliveries.holds(id), true, 'nobody could know it')
  for (const [args, text] of [[['read', id], ''], [['reply', id, '--stdin'], 'x']] as const) assert.equal((await program(w, [...args], text)).exit, 1)
  assert.deepEqual(w.plugin.drafts.all(), [])
})

test('a project for a conversation that is not here is refused', async () => {
  const a = await acme()
  const w = await shops(a, [SHOP])
  const [{ press }] = (await choices(w, 'none')).projects
  assert.deepEqual(await choose(w, 'none', 'p:a', press), CHANGED)
  assert.deepEqual(w.plugin.store.table('projects').all(), [])
})

test('an answer: its agent is chosen only among those of the project, and is gone only when it is nowhere', async () => {
  const a = await acme()
  const w = await shops(a, [SHOP, BILLING])
  const project = { id: 'p:a', name: 'acme-shop' }
  const origin = { terminal: 'term_1', agent: 'claude', session: 's1', tab: 'COORDINATOR', workspace: { id: 'w1', name: 'acme-shop \u00b7 main', alone: 'main', project } }
  const d = (await w.plugin.drafts.add({ to: a.ana.person, conversation: null, inReplyTo: null, title: 'one', text: 'x', origin })) as any
  await w.plugin.outbox.press(d, 'x')
  await until(() => w.plugin.talks.all().length === 1)
  const [mine] = w.plugin.mail.all()
  const m = await came(a, w, { conversation: mine.conversation, inReplyTo: mine.id, title: undefined })
  const said = async () => { const r = await rowsOf(w, m.id); return [r.project, r.chosen, r.gone, r.rows.map((x) => x.terminal)] }
  assert.deepEqual(await said(), ['acme-shop', 'term_1', null, ['term_1']], 'nobody chose it: the agent that asked did')
  await chooses(w, mine.conversation, 'p:b')
  assert.deepEqual(await said(), ['acme-billing', null, null, ['term_2']])
  w.orca.spaces = []
  assert.deepEqual((await said()).slice(1, 3), [null, 'acme-shop \u00b7 main'])
})

test('handed to another agent while the first ends its reading: it still waits for the second, and does not leave the disk', async () => {
  for (const when of ['before', 'after'] as const) {
    const a = await acme()
    const w = await shops(a, [SHOP, BILLING])
    const m = await came(a, w)
    await chooses(w, m.conversation, 'p:a')
    assert.deepEqual(await handTo(w, m.id, 'term_1', (await rowsOf(w, m.id)).rows[0].press), { ok: true })
    const { deliveries, mail, store } = w.plugin
    const first = deliveries.of(m.id)!
    await store.table<object>('deliveries').put(first.id, { ...first, readAt: w.plugin.now() })
    // Its reading is told only now, at the start of the next hand over or once that one is stored
    const make = deliveries.make.bind(deliveries) as any
    deliveries.make = (async (...x: unknown[]) => {
      if (when === 'before') await mail.handed(m.id)
      const made = await make(...x)
      if (when === 'after') await mail.handed(m.id)
      return made
    }) as any
    const row = (await rowsOf(w, m.id)).rows[0]
    assert.deepEqual(await handTo(w, m.id, row.terminal, row.press), { ok: true })
    assert.deepEqual([deliveries.of(m.id)!.id === first.id, store.messages.pinned(m.id)], [false, true], when)
    await mail.handed(m.id)
    assert.equal(store.messages.pinned(m.id), true)
  }
})

test('one that was marked and not printed plans the sweep that takes its mark off', async () => {
  const a = await acme()
  const w = await shops(a, [SHOP, BILLING])
  const planned = async () => {
    w.timers = w.timers.filter((t) => t.ms !== 30_000)
    ;(w.plugin as any).touch()
    await quiet()
    return w.timers.some((t) => t.ms === 30_000)
  }
  assert.equal(await planned(), false)
  w.plugin.deliveries.marked = () => true
  assert.equal(await planned(), true)
})
