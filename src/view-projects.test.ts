import '../test-support/no-network'
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { nonJsonPath } from '../test-support/orca-json'
import { acme, chooses, endWorlds, hands, member, sends, setUp, until, type Acme, type Orca } from '../test-support/acme-world'
import type { Origin } from './deliveries'
import type { Choices, Rows, Talk } from './requests'
import { NOTICE } from './sentences'
import type { View } from './view'
import type { Projects, TalkRow } from './view-projects'

afterEach(endWorlds)

const asks = async <T>(w: Orca, name: string, input: unknown = {}): Promise<T> => {
  const answer = await (w.worker.request as any)(name, input)
  assert.equal(nonJsonPath(answer), null, name)
  return answer as T
}
const view = async (w: Orca): Promise<Projects> => (await asks<View>(w, 'cc.view')).projects!
const rowsIn = (w: Orca, project: string | null) => asks<{ rows: TalkRow[]; more: number }>(w, 'cc.talks', { project })
const talk = (w: Orca, id: string) => asks<Talk>(w, 'cc.conversation', { id, count: 50, older: 0 })
const line = (r: TalkRow) => [r.what, r.agent, r.state]
const lines = (rows: TalkRow[]) => rows.map((r) => [r.title, ...line(r)])

/** The projects of this Orca: `a` has the agent that is open */
const SPACES = [{ id: 'w1', projectId: 'a', project: 'acme-shop' }, { id: 'w2', projectId: 'b', project: 'acme-billing' }]
async function shop(a: Acme, spaces = SPACES) {
  const w = await member(a, 'Ben', { results: {
    'workspace.list': () => ({ workspaces: spaces.map((s) => ({ kind: 'worktree', name: 'main', path: '/acme/' + s.id, branch: null, hostId: 'local', ...s })), truncated: false }),
  } })
  await setUp(w)
  await w.plugin.rows()
  return w
}
const origin = (id: string, name: string, over: object = {}): Origin =>
  ({ terminal: 'term_1', agent: 'claude', session: 's1', tab: 'COORDINATOR', workspace: { id: 'w1', name: name + ' \u00b7 main', alone: 'main', project: { id, name } }, ...over })
const inShop = origin('p:a', 'acme-shop')
const NOWHERE: Origin = { terminal: null, agent: null, session: null, tab: null, workspace: null }

const came = async (a: Acme, w: Orca, over: object = {}) => {
  const m = await sends(a, w, { title: 'q', text: 'which?', ...over })
  await until(() => w.plugin.mail.toHand().some((i) => i.id === m.id))
  return m
}
const draft = async (a: Acme, w: Orca, title: string | null, from: Origin, over: object = {}) =>
  (await w.plugin.drafts.add({ to: a.ana.person, conversation: null, inReplyTo: null, title, text: 'x', origin: from, ...over })) as { id: string }
/** Its press, until all that it does is done: it is seen before its row goes */
async function leaves(w: Orca, d: { id: string }) {
  await w.plugin.outbox.press(d, 'x')
  await until(() => w.plugin.mail.item(d.id) !== null && w.plugin.store.table('outbox').get(d.id) === null)
}
/** Ben asks from there, and the service has it */
async function asked(a: Acme, w: Orca, title: string, from: Origin = inShop) {
  const d = await draft(a, w, title, from)
  await leaves(w, d)
  return w.plugin.mail.item(d.id)!
}
const answers = (a: Acme, w: Orca, i: { id: string; conversation: string }, text = 'this') => came(a, w, { conversation: i.conversation, inReplyTo: i.id, title: null, text })

test('nothing at all', async () => {
  const w = await shop(await acme())
  assert.deepEqual(await view(w), { none: [], waitsNone: 0, moreNone: 0, projects: [], other: 0, leaving: [], moreLeaving: 0 })
  assert.deepEqual(await rowsIn(w, null), { rows: [], more: 0 })
  assert.deepEqual(await rowsIn(w, 'p:a'), { rows: [], more: 0 })
})

test('each conversation says what it waits for, the first that applies', async () => {
  const a = await acme()
  const w = await shop(a)
  // The first of the other person: with no project, and then with one
  const first = await came(a, w, { title: 'new' })
  let v = await view(w)
  assert.deepEqual([lines(v.none), v.waitsNone, v.projects], [[['new', 'new', null, 'choose a project']], 1, []])
  assert.deepEqual([v.none[0].id, v.none[0].person.name, v.none[0].at], [first.conversation, 'Ana', w.plugin.mail.item(first.id)!.at])
  await chooses(w, first.conversation, 'p:a')
  v = await view(w)
  assert.deepEqual([v.none, v.waitsNone, lines(v.projects[0].rows)], [[], 0, [['new', 'new', null, 'hand over']]])
  // An agent has it, and did not read it
  await hands(w, first.id)
  const handed = (await rowsIn(w, 'p:a')).rows
  assert.deepEqual([lines(handed), handed[0].at], [[['new', 'handed', 'COORDINATOR', 'waiting']], new Date(w.plugin.deliveries.of(first.id)!.at).toISOString()])
  // Read, with no answer
  await w.plugin.deliveries.opened(w.plugin.deliveries.of(first.id)!.id)
  assert.deepEqual(lines((await rowsIn(w, 'p:a')).rows), [['new', 'with', null, 'received']])
  // Its agent wrote an answer, and then it left
  const reply = await draft(a, w, null, inShop, { conversation: first.conversation, inReplyTo: first.id })
  const wrote = (await view(w)).projects[0].rows
  assert.deepEqual([lines(wrote), wrote[0].at], [[['new', 'wrote', null, 'send']], new Date(w.plugin.drafts.get(reply.id)!.at).toISOString()])
  await leaves(w, reply)
  assert.deepEqual(lines((await rowsIn(w, 'p:a')).rows), [['new', 'with', null, 'answered']])
  // A question that left, its answer, and the answer set aside
  const mine = await asked(a, w, 'mine')
  assert.deepEqual(lines((await rowsIn(w, 'p:a')).rows)[0], ['mine', 'asked', null, 'waiting'])
  assert.equal((await talk(w, mine.conversation)).person?.name, 'Ana')
  const m = await answers(a, w, mine)
  assert.deepEqual(lines((await view(w)).projects[0].rows)[0], ['mine', 'answered you', null, 'hand over'])
  // Both of a message to hand over and a draft: counted as two
  await draft(a, w, null, inShop, { conversation: mine.conversation, inReplyTo: m.id })
  const both = (await view(w)).projects[0]
  assert.deepEqual([both.waits, lines(both.rows)[0]], [2, ['mine', 'answered you', null, 'hand over']])
  await w.plugin.drafts.discard(w.plugin.drafts.all()[0].id)
  await w.plugin.mail.aside(m.id)
  assert.deepEqual(lines((await rowsIn(w, 'p:a')).rows)[0], ['mine', 'with', null, 'answered'])
  // Set aside with no answer, and no project
  const other = await came(a, w, { title: 'aside' })
  await w.plugin.mail.aside(other.id)
  v = await view(w)
  assert.deepEqual([v.none, v.waitsNone, v.other, lines((await rowsIn(w, null)).rows)], [[], 0, 1, [['aside', 'with', null, 'received']]])
})

test('an answer with no project is still an answer, and waits for one', async () => {
  const a = await acme()
  const w = await shop(a)
  const mine = await asked(a, w, 'mine', NOWHERE)
  assert.deepEqual([(await view(w)).other, lines((await rowsIn(w, null)).rows)], [1, [['mine', 'asked', null, 'waiting']]])
  await answers(a, w, mine)
  const v = await view(w)
  assert.deepEqual([lines(v.none), v.other], [[['mine', 'answered you', null, 'choose a project']], 0])
})

test('a draft that begins a conversation is in its agent’s project, by the name of now, and one of nobody in none', async () => {
  const a = await acme()
  const w = await shop(a)
  const d = await draft(a, w, 'of the shop', origin('p:a', 'its name of before'))
  const old = await draft(a, w, 'older', { ...inShop, workspace: { id: 'w1', name: 'acme-shop' } })
  const gone = await draft(a, w, 'left Orca', origin('p:z', 'acme-old'))
  const v = await view(w)
  assert.deepEqual(v.projects.map((x) => [x.id, x.name, x.waits, x.talks, x.rows.map((r) => r.id)]).sort(), [['p:a', 'acme-shop', 1, 1, [d.id]], ['p:z', 'acme-old', 1, 1, [gone.id]]])
  assert.deepEqual([v.none.map((r) => [r.id, ...line(r)]), v.waitsNone], [[[old.id, 'wrote', null, 'send']], 1])
  // Only this computer knows a draft: the service is not asked about it
  const asked = a.s.count('history')
  const page = await asks<Talk>(w, 'cc.conversation', { id: d.id, count: 50, older: 1 })
  assert.deepEqual([page.say, a.s.count('history')], [null, asked])
  assert.deepEqual([page.items, page.leaving, page.title, page.person?.name, page.project], [[], [], 'of the shop', 'Ana', 'acme-shop'])
  assert.deepEqual(page.drafts.map((x) => [x.id, x.agent, x.place]), [[d.id, 'COORDINATOR', 'main']])
  // One whose project nobody knows says all that it knows
  assert.deepEqual((await talk(w, old.id)).drafts.map((x) => [x.agent, x.place]), [['COORDINATOR', 'acme-shop']])
  await w.plugin.drafts.discard(d.id)
  const none = await talk(w, d.id)
  assert.deepEqual([none.items, none.drafts, none.leaving, none.title, none.person, none.project], [[], [], [], null, null, null])
})

test('a draft of a conversation that left the disk still has its line', async () => {
  const a = await acme()
  const w = await shop(a)
  const m = await came(a, w)
  await chooses(w, m.conversation, 'p:a')
  const d = await draft(a, w, null, inShop, { conversation: m.conversation, inReplyTo: m.id })
  await w.plugin.store.messages.remove(m.id)
  const [its] = (await view(w)).projects
  assert.deepEqual([its.waits, its.rows.map((r) => [r.id, r.title, r.person.name, ...line(r)])], [1, [[m.conversation, null, 'Ana', 'wrote', null, 'send']]])
  assert.deepEqual((await talk(w, m.conversation)).drafts.map((x) => x.id), [d.id])
})

test('two drafts of one conversation: the newest gives its line, and none of them gives it a project', async () => {
  const a = await acme('Ana', ['Cora'])
  const w = await shop(a)
  const m = await came(a, w)
  await w.plugin.mail.aside(m.id)
  const table = w.plugin.store.table<object>('drafts')
  for (const [id, to, at] of [['1', a.ana.person, 2_000], ['2', a.others[0].person, 1_000]] as const) await table.put(id, { id, to, conversation: m.conversation, inReplyTo: m.id, title: null, text: 'x', origin: inShop, at })
  const v = await view(w)
  assert.deepEqual([v.projects, v.waitsNone, v.none.map((r) => [r.person.name, r.at])], [[], 2, [['Ana', new Date(2_000).toISOString()]]])
  assert.equal((await talk(w, m.conversation)).project, null)
})

test('a draft that has the id of another person’s message is not in that conversation', async () => {
  const a = await acme()
  const w = await shop(a)
  const m = await came(a, w)
  await w.plugin.store.table<object>('drafts').put(m.id, { id: m.id, to: a.ana.person, conversation: null, inReplyTo: null, title: 'mine', text: 'x', origin: NOWHERE, at: 1 })
  assert.deepEqual((await view(w)).none.map((r) => [r.id, r.what]).sort(), [[m.conversation, 'new'], [m.id, 'wrote']].sort())
  assert.deepEqual((await talk(w, m.conversation)).drafts, [])
})

test('a message whose key is not here waits like the others, with no title, and says why', async () => {
  const a = await acme()
  const w = await shop(a)
  const m = await came(a, w)
  const { mail } = w.plugin
  const all = [mail.item, mail.all, mail.toHand, mail.conversation].map((f) => f.bind(mail) as (x?: any) => any)
  const closed = (x: any): any => (Array.isArray(x) ? x.map(closed) : x && { ...x, key: 'no_key' })
  Object.assign(mail, { item: (i: string) => closed(all[0](i)), all: () => closed(all[1]()), toHand: () => closed(all[2]()), conversation: (i: string) => closed(all[3](i)), content: async () => null })
  assert.deepEqual(lines((await view(w)).none), [[null, 'new', null, 'choose a project']])
  const [i] = (await talk(w, m.conversation)).items
  assert.deepEqual([i.closed, i.hand !== null, i.counts, i.canHand], [NOTICE.no_key, true, null, false])
})

test('the numbers of the list are what waits for a press, with more than are drawn', async () => {
  const a = await acme()
  const w = await shop(a)
  // More than fifty with no project, two of one conversation, and some in projects
  const first = await came(a, w, { title: 'two' })
  await came(a, w, { conversation: first.conversation, inReplyTo: first.id, title: null })
  for (let n = 0; n < 52; n++) await sends(a, w, { title: 'n' + n })
  await until(() => w.plugin.mail.toHand().length === 54)
  for (let n = 0; n < 4; n++) await draft(a, w, 'd' + n, inShop)
  const chosen = w.plugin.mail.toHand()[0].conversation
  await chooses(w, chosen, 'p:b')
  const { projects: v, count } = await asks<View>(w, 'cc.view') as View & { projects: Projects }
  const sum = v.projects.reduce((n, x) => n + x.waits, 0)
  assert.deepEqual([v.none.length, v.moreNone, v.waitsNone, sum, count], [50, 2, 53, 5, 58])
  assert.deepEqual(v.projects.map((x) => [x.id, x.waits, x.talks, x.rows.length]).sort(), [['p:a', 4, 4, 3], ['p:b', 1, 1, 1]])
  assert.deepEqual([(await rowsIn(w, 'p:a')).rows.length, (await rowsIn(w, 'p:a')).more], [4, 0])
})

test('what waits comes first, and then the newest: projects and conversations', async () => {
  const a = await acme()
  const w = await shop(a, [...SPACES, { id: 'w3', projectId: 'c', project: 'acme-docs' }, { id: 'w4', projectId: 'd', project: 'acme-site' }])
  const at = (n: number) => `2026-01-0${n}T10:00:00.000Z`
  const put = async (title: string, project: string, day: number, aside: boolean) => {
    const m = await came(a, w, { title })
    // Its time and its place, as the service told them
    const k = w.plugin.store.messages.get(m.id)!
    await w.plugin.store.messages.put({ ...k, receivedAt: at(aside ? 10 - day : day), event: 1_000 + day }, !aside)
    await chooses(w, m.conversation, project)
    if (aside) await w.plugin.mail.aside(m.id)
  }
  await put('docs 9', 'p:c', 9, true)
  await put('shop 2', 'p:a', 2, false)
  await put('shop 8', 'p:a', 8, true)
  await put('shop 7', 'p:a', 7, true)
  await put('shop 3', 'p:a', 3, false)
  await put('site 8', 'p:d', 8, true)
  await put('billing 4', 'p:b', 4, false)
  const v = await view(w)
  assert.deepEqual(v.projects.map((x) => [x.name, x.waits, x.talks, x.rows.map((r) => r.title)]), [
    ['acme-billing', 1, 1, ['billing 4']], ['acme-shop', 2, 4, ['shop 3', 'shop 2', 'shop 8']], ['acme-docs', 0, 1, []], ['acme-site', 0, 1, []],
  ])
  assert.deepEqual((await rowsIn(w, 'p:a')).rows.map((r) => r.title), ['shop 3', 'shop 2', 'shop 8', 'shop 7'])
})

test('two projects of one name have their folders, and no other has', async () => {
  const a = await acme()
  const w = await shop(a, [...SPACES, { id: 'w3', projectId: 'c', project: 'acme-shop' }])
  for (const p of ['p:a', 'p:b', 'p:c']) await chooses(w, (await came(a, w)).conversation, p)
  assert.deepEqual((await view(w)).projects.map((x) => [x.id, x.name, x.folder]).sort(), [['p:a', 'acme-shop', '/acme/w1'], ['p:b', 'acme-billing', null], ['p:c', 'acme-shop', '/acme/w3']])
  // One that only a draft names: it left Orca, and its folder is not known
  await draft(a, w, 'from there', origin('p:z', 'acme-billing'))
  assert.deepEqual((await view(w)).projects.map((x) => [x.id, x.folder]).sort(), [['p:a', '/acme/w1'], ['p:b', '/acme/w2'], ['p:c', '/acme/w3'], ['p:z', null]])
})

test('a very long name reads the same in the list and on the page, and two that read the same have their folders', async () => {
  const a = await acme()
  const long = 'n'.repeat(70)
  const w = await shop(a, [{ id: 'w1', projectId: 'a', project: long + '1' }, { id: 'w2', projectId: 'b', project: long + '2' }])
  const all = [await came(a, w), await came(a, w)]
  for (const [n, p] of ['p:a', 'p:b'].entries()) await chooses(w, all[n].conversation, p)
  assert.deepEqual((await view(w)).projects.map((x) => [x.name, x.folder]).sort(), [['n'.repeat(60), '/acme/w1'], ['n'.repeat(60), '/acme/w2']])
  assert.equal((await talk(w, all[0].conversation)).project, 'n'.repeat(60))
})

test('a project that Orca does not name now has the last name that was kept, in the list and on the page of a draft', async () => {
  const a = await acme()
  const w = await shop(a)
  const m = await came(a, w)
  await chooses(w, m.conversation, 'p:a')
  await w.plugin.mail.aside(m.id)
  const d = await draft(a, w, 'one', origin('p:a', 'its name of before'))
  w.plugin.listed().splice(0)
  assert.deepEqual((await view(w)).projects.map((x) => x.name), ['acme-shop'])
  assert.deepEqual([(await talk(w, d.id)).project, (await talk(w, m.conversation)).project], ['acme-shop', 'acme-shop'])
  assert.deepEqual(w.plugin.talks.here().map((i) => i.conversation), [m.conversation], 'what makes room sees it')
})

test('a folded project opens no title, and an open one opens three', async () => {
  const a = await acme()
  const w = await shop(a)
  const { mail, talks, store } = w.plugin
  // In parts: each wait is short, also on a slow computer
  for (let n = 1; n <= 300; n++) {
    await sends(a, w, { title: 'n' + n })
    if (n % 25 === 0) await until(() => mail.toHand().length === n)
  }
  const [none, folded, open] = [mail.toHand().slice(0, 100), mail.toHand().slice(100, 200), mail.toHand().slice(200)]
  for (const i of folded) await store.table<string>('aside').put(i.id, i.id)
  for (const i of folded) await talks.choose(i.conversation, { id: 'p:b', name: 'acme-billing' }, [i])
  for (const i of open) await talks.choose(i.conversation, { id: 'p:a', name: 'acme-shop' }, [i])
  const opened: string[] = []
  const real = mail.content.bind(mail)
  mail.content = async (id) => { opened.push(id); return real(id) }
  const { projectsView } = await import('./view-projects')
  const v = await projectsView(w.plugin, w.plugin.team.state())
  assert.deepEqual([v.none.length, v.moreNone, v.projects.map((x) => [x.id, x.talks, x.rows.length])], [50, 50, [['p:a', 100, 3], ['p:b', 100, 0]]])
  assert.ok(opened.length <= 53, String(opened.length))
  assert.ok(none.length === 100 && !opened.some((id) => folded.some((i) => i.id === id)))
  assert.deepEqual([(await rowsIn(w, 'p:b')).rows.length, (await rowsIn(w, 'p:b')).more], [50, 50])
})

test('one conversation: who wrote, who read, who has it, what waits to be handed over', async () => {
  const a = await acme()
  const w = await shop(a)
  const mine = await asked(a, w, 'mine')
  const m = await answers(a, w, mine)
  let t = await talk(w, mine.conversation)
  assert.deepEqual([t.title, t.project, t.person?.name], ['mine', 'acme-shop', 'Ana'])
  assert.deepEqual(t.items.map((i) => [i.state, i.by, i.read, i.waits, i.hand !== null]), [['answered', { agent: 'COORDINATOR', place: null }, null, null, false], ['received', null, null, null, true]])
  await hands(w, m.id)
  const d = w.plugin.deliveries.of(m.id)!
  await w.plugin.deliveries.outcome(d.id, d.at, true, 'It has text you typed.')
  t = await talk(w, mine.conversation)
  assert.deepEqual([t.items[1].waits, t.items[1].read, t.items[1].hand], [{ by: 'COORDINATOR', place: 'main', note: 'It has text you typed.' }, null, null])
  await w.plugin.deliveries.opened(d.id)
  t = await talk(w, mine.conversation)
  assert.deepEqual([t.items[1].waits, t.items[1].read], [null, { by: 'COORDINATOR', place: 'main', at: new Date(w.plugin.deliveries.of(m.id)!.readAt!).toISOString() }])
  // An agent of another project answers, and then the conversation is of that one
  const reply = await draft(a, w, null, origin('p:b', 'acme-billing'), { conversation: mine.conversation, inReplyTo: m.id })
  t = await talk(w, mine.conversation)
  assert.deepEqual(t.drafts.map((x) => [x.id, x.agent, x.place]), [[reply.id, 'COORDINATOR', 'acme-billing \u00b7 main']])
  await leaves(w, reply)
  assert.deepEqual((await talk(w, mine.conversation)).items.map((i) => i.by), [{ agent: 'COORDINATOR', place: null }, null, { agent: 'COORDINATOR', place: 'acme-billing \u00b7 main' }])
  await chooses(w, mine.conversation, 'p:b')
  t = await talk(w, mine.conversation)
  assert.deepEqual([t.project, t.items.map((i) => i.by?.place), t.items[1].read?.place ?? null], ['acme-billing', ['acme-shop \u00b7 main', undefined, null], 'acme-shop \u00b7 main'], 'who read it did')
  // Nobody knows who wrote it
  const nobody = await asked(a, w, 'mine too', NOWHERE)
  assert.equal((await talk(w, nobody.conversation)).items[0].by, null)
})

test('what waits for a connection is in its conversation too, and in no list of what waits for the person', async () => {
  const a = await acme()
  const w = await shop(a)
  const m = await came(a, w)
  await chooses(w, m.conversation, 'p:a')
  await w.plugin.mail.aside(m.id)
  const d = await draft(a, w, null, inShop, { conversation: m.conversation, inReplyTo: m.id })
  w.plugin.outbox.run = async () => {}
  await w.plugin.outbox.press(d, 'x')
  const v = await view(w)
  assert.deepEqual([v.leaving.map((l) => l.id), v.projects.map((x) => x.waits), v.moreLeaving], [[d.id], [0], 0])
  const row = w.plugin.outbox.waiting()[0]
  const real = w.plugin.outbox.waiting.bind(w.plugin.outbox)
  w.plugin.outbox.waiting = () => Array.from({ length: 52 }, (_, n) => ({ ...row, id: 'l' + n, title: 't' }))
  const many = await view(w)
  assert.deepEqual([many.leaving.length, many.leaving[0].id, many.moreLeaving], [50, 'l51', 2], 'the newest first')
  w.plugin.outbox.waiting = real
  assert.deepEqual((await talk(w, m.conversation)).leaving.map((l) => [l.id, l.title, l.to.name]), [[d.id, 'q', 'Ana']])
  assert.deepEqual((await talk(w, 'nothing')).leaving, [])
})

test('one that a restore lost is sent again from its own conversation, and discarded it is passed over', async () => {
  const a = await acme()
  const w = await shop(a)
  const mine = await asked(a, w, 'mine')
  const { mail, outbox } = w.plugin
  const [item, all, isLost, back] = [mail.item.bind(mail), mail.all.bind(mail), mail.isLost.bind(mail), outbox.back.bind(outbox)]
  const lose = <T extends { id: string } | null>(i: T): T => (i?.id === mine.id ? { ...i, sent: 'lost' } : i)
  Object.assign(mail, { item: (id: string) => lose(item(id)), all: () => all().map(lose), isLost: (id: string) => id === mine.id || isLost(id) })
  const text = { id: mine.id, to: a.ana.person, conversation: null, inReplyTo: null, title: 'mine', text: 'x', origin: inShop, at: 5 }
  outbox.back = () => [...back(), { draft: text, why: 'not_delivered', code: null, until: null }]
  const [its] = (await view(w)).projects
  assert.deepEqual([its.waits, its.talks, its.rows.map((r) => [r.id, r.at, ...line(r)])], [1, 1, [[mine.conversation, new Date(5).toISOString(), 'wrote', null, 'send']]])
  assert.deepEqual((await talk(w, mine.conversation)).drafts.map((x) => x.id), [mine.id])
  outbox.back = back
  assert.deepEqual((await view(w)).projects, [])
  const m = await answers(a, w, mine)
  await mail.aside(m.id)
  assert.deepEqual((await rowsIn(w, 'p:a')).rows.map(line), [['with', null, 'answered']])
})

test('hidden characters in a name, a title or a place are shown', async () => {
  const a = await acme()
  const bad = 'x\u202ey'
  const w = await shop(a, [{ id: 'w1', projectId: 'a', project: bad }])
  const mine = await asked(a, w, bad, origin('p:a', bad, { tab: bad }))
  const d = await draft(a, w, bad, origin('p:a', bad, { tab: bad, workspace: { id: 'w1', name: bad, alone: bad } }))
  const elsewhere = await asked(a, w, bad, origin('p:q', bad, { tab: bad }))
  await chooses(w, elsewhere.conversation, 'p:a')
  assert.ok((await talk(w, elsewhere.conversation)).items[0].by?.place?.includes('[U+202E]'))
  const m = await came(a, w, { title: bad })
  await chooses(w, m.conversation, 'p:a')
  await w.plugin.store.table<object>('deliveries').put('d1', { id: 'd1', message: m.id, terminal: 'term_1', agent: 'claude', session: 's1', workspace: 'w1', tab: bad, where: bad, sent: 'sent', reason: bad, at: 1, readAt: null, cancelled: null })
  assert.deepEqual((await rowsIn(w, 'p:a')).rows.map((r) => r.what).sort(), ['asked', 'asked', 'handed'])
  const text = JSON.stringify([await view(w), await rowsIn(w, 'p:a'), await talk(w, mine.conversation), await talk(w, m.conversation), await talk(w, d.id)])
  assert.ok(!text.includes('\u202e') && text.includes('x'), text)
})

test('what the version before kept is listed, opened and said', async () => {
  const a = await acme()
  const w = await shop(a)
  const { store } = w.plugin
  const m = await came(a, w, { title: 'handed' })
  const read = await came(a, w, { title: 'read' })
  const old = { terminal: 'term_1', agent: 'claude', session: 's1', workspace: 'w1', tab: 'COORDINATOR', where: 'acme-shop \u00b7 main', sent: 'sent', reason: null, at: w.plugin.now(), cancelled: null }
  await store.table<object>('deliveries').put('d1', { ...old, id: 'd1', message: m.id, readAt: null })
  await store.table<object>('deliveries').put('d2', { ...old, id: 'd2', message: read.id, readAt: w.plugin.now() })
  const before: any = { ...inShop, workspace: { id: 'w1', name: 'acme-shop \u00b7 main' } }
  await store.table<object>('origins').put(m.conversation, { conversation: m.conversation, origin: before, at: 1 })
  const d = await draft(a, w, 'drafted', before)
  const v = await view(w)
  assert.deepEqual([v.projects, v.none.map((r) => [r.id, ...line(r)]), v.other], [[], [[d.id, 'wrote', null, 'send']], 2])
  assert.deepEqual(lines((await rowsIn(w, null)).rows).sort(), [['handed', 'handed', 'COORDINATOR', 'waiting'], ['read', 'with', null, 'received']])
  assert.deepEqual((await talk(w, m.conversation)).items[0].waits, { by: 'COORDINATOR', place: 'acme-shop \u00b7 main', note: null })
  assert.equal((await talk(w, read.conversation)).items[0].read?.place, 'acme-shop \u00b7 main')
  // The project chosen later does not say where that agent was
  await chooses(w, read.conversation, 'p:a')
  const later = await talk(w, read.conversation)
  assert.deepEqual([later.project, later.items[0].read?.place], ['acme-shop', 'acme-shop \u00b7 main'])
})

test('two messages of one conversation at two agents: the line names the one that has the newest', async () => {
  const a = await acme()
  const w = await shop(a)
  const m = await came(a, w)
  const n = await came(a, w, { conversation: m.conversation, inReplyTo: m.id, title: null })
  const row = { terminal: 'term_1', agent: 'claude', session: 's1', workspace: 'w1', where: 'main', sent: 'sent', reason: null, at: 1, readAt: null, cancelled: null }
  for (const [id, message, tab] of [['d1', m.id, 'first'], ['d2', n.id, 'second']]) await w.plugin.store.table<object>('deliveries').put(id, { ...row, id, message, tab })
  assert.deepEqual((await rowsIn(w, null)).rows.map(line), [['handed', 'second', 'waiting']])
})

test('a project that only a draft names has its new name, and its folder, drawn', async () => {
  const a = await acme()
  const spaces = SPACES.map((x) => ({ ...x }))
  const w = await shop(a, spaces)
  await draft(a, w, 'one', inShop)
  await view(w)
  const settled = () => new Promise((r) => setTimeout(r, 30))
  /** How often it is drawn, once Orca names them so */
  const drawn = async (...names: string[]) => {
    names.forEach((name, n) => { spaces[n].project = name })
    await settled()
    const before = w.worker.posts.length
    await w.plugin.rows()
    await settled()
    return w.worker.posts.length - before
  }
  const shows = async () => (await view(w)).projects.map((x) => [x.name, x.folder])
  assert.equal(await drawn('acme-shop', 'acme-billing'), 0)
  assert.equal(await drawn('acme-store', 'acme-billing'), 1)
  assert.deepEqual(await shows(), [['acme-store', null]])
  assert.equal(await drawn('acme-store', 'acme-store'), 1)
  assert.deepEqual(await shows(), [['acme-store', '/acme/w1']])
  // One that left Orca, and that only the draft names, still gives the other its folder
  spaces.splice(0, 1)
  assert.equal(await drawn('acme-shop'), 1)
  assert.deepEqual([await shows(), w.plugin.folderOf({ id: 'p:b', name: '' }, [{ id: 'p:a', name: 'acme-shop' }])], [[['acme-shop', null]], '/acme/w2'])
  Object.assign(spaces[0], { path: '/acme/moved' })
  assert.equal(await drawn('acme-shop'), 1)
})

test('the page of a draft that is discarded while it is open asks the service nothing', async () => {
  const a = await acme()
  const w = await shop(a)
  const d = await draft(a, w, 'one', inShop)
  const asked = a.s.count('history')
  await talk(w, d.id)
  await w.plugin.store.table('drafts').remove(d.id)
  await asks<Talk>(w, 'cc.conversation', { id: d.id, count: 50, older: 1 })
  assert.equal(a.s.count('history'), asked)
})

test('an answer goes to the agent that wrote its question, and to nobody in advance when another one wrote there since', async () => {
  const a = await acme()
  const w = await shop(a)
  w.agents.push({ terminal: 'term_2', title: 'OTHER', agent: 'claude', session: 's2', state: 'done' })
  const rows = async (m: { id: string }) => { const r = await asks<Rows>(w, 'cc.rows', { message: m.id }); return [r.chosen, r.gone] }
  const first = await asked(a, w, 'q1')
  const one = await answers(a, w, first)
  assert.deepEqual(await rows(one), ['term_1', null])
  // The same agent asks more there: each of its questions is still its own
  const more = await draft(a, w, null, inShop, { conversation: first.conversation, inReplyTo: one.id })
  await leaves(w, more)
  assert.deepEqual(await rows(await answers(a, w, first)), ['term_1', null])
  assert.deepEqual(await rows(await answers(a, w, w.plugin.mail.item(more.id)!)), ['term_1', null])
  const other = await draft(a, w, null, origin('p:a', 'acme-shop', { terminal: 'term_2', tab: 'OTHER', session: 's2' }), { conversation: first.conversation, inReplyTo: one.id })
  await leaves(w, other)
  assert.deepEqual(await rows(await answers(a, w, first)), [null, null])
  assert.deepEqual(await rows(await answers(a, w, w.plugin.mail.item(other.id)!)), ['term_2', null])
})

test('two projects whose names look the same show their folders', async () => {
  const a = await acme()
  for (const other of ['acme  shop', '\u0430cme shop', 'Acme shop']) {
    const w = await shop(a, [{ id: 'w1', projectId: 'a', project: 'acme shop' }, { id: 'w2', projectId: 'b', project: other }])
    const m = await came(a, w)
    const { projects } = await asks<Choices>(w, 'cc.projects', { conversation: m.conversation })
    assert.deepEqual(projects.map((x) => x.folder), ['/acme/w1', '/acme/w2'], other)
    await w.stop()
  }
})

test('a draft that begins a conversation shows the title that it leaves with, whatever came with its id', async () => {
  const a = await acme()
  const w = await shop(a)
  const d = await draft(a, w, 'mine', inShop)
  await came(a, w, { conversation: d.id, title: 'theirs' })
  const t = await talk(w, d.id)
  assert.deepEqual([t.title, t.told, t.drafts.length, t.items.length], ['mine', 'theirs', 1, 1])
})
