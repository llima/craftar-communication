import '../test-support/no-network'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import * as P from '../protocol/index'
import {
  acme, BASE, COORDINATOR, deliveryOf, drafted, endWorlds, enter, finds, hands, member, orca, program, quiet, sends, sentTo, setUp, until, type Acme, type Orca,
} from '../test-support/acme-world'
import { AT } from '../test-support/acme-team'
import { fakeServer } from '../test-support/fake-server'
import { ServiceError } from './connection'
import { invitation } from '../test-support/acme-computer'
import { setServiceForTests } from './service'

afterEach(endWorlds)

const FIVE_MINUTES = 5 * 60_000
const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** What a computer may ask with nobody at it */
const BY_ITSELF = ['log', 'sync', 'history', 'ack', 'keys-stored']

/** The store and the key store as they are now, for another start */
const kept = (w: Orca) => structuredClone(w.host.data()) as { storage: any; secrets: any }
const deleted = async (a: Acme) => {
  ;(a.g.service() as any).record(await a.t.add('team-deleted', a.ana))
  a.s.flush()
}
const clean = (w: Orca) => w.plugin.vault.state() === 'none' && !w.plugin.entering.inTeam()

test('nothing of a test reaches the person\u2019s own Orca or folders', async () => {
  const real = [BASE, '.claude/skills/craftar-communication', '.agents/skills/craftar-communication'].map((f) => join(homedir(), f))
  const look = () => real.map((f) => (existsSync(f) ? statSync(f).mtimeMs : null))
  const before = look()
  const w = await orca()
  assert.equal(await w.worker.command('craftar-communication.open'), 'Opened.')
  assert.deepEqual(w.cli.calls(), [['plugin', 'open', 'local.craftar-communication', '--panel', 'communication', '--json']])
  await setUp(w)
  assert.ok(existsSync(join(w.home, BASE, 'run/worker.sock')))
  assert.deepEqual(look(), before)
})

test('the command says why the panel did not open', async () => {
  const w = await orca({ settings: { orcaCli: '/acme/not-there' } })
  assert.equal(await w.worker.command('craftar-communication.open'), "Orca\u2019s command was not found. Set its path in the settings of Craftar Communication.")
})

test('from an invitation to an answer: each step at its press, and no text in clear anywhere', async () => {
  const hosts: string[] = []
  const [socket, call] = [globalThis.WebSocket, globalThis.fetch]
  globalThis.WebSocket = class extends socket { constructor(u: string | URL) { super(u); hosts.push(new URL(u).host) } } as typeof WebSocket
  globalThis.fetch = (u, o) => (hosts.push(new URL(String(u)).host), call(u, o))
  try {
    const a = await acme()
    const w = await member(a)
    const p = w.plugin
    const MARK = ['MARKER-title', 'MARKER "text" \\ of acme', 'MARKER-answer', 'MARKER-refused', 'MARKER-draft']
    const [title, text, answered, refused, written] = MARK
    await sends(a, w, { content: P.utf8(JSON.stringify({ title: refused, text: refused, more: refused })) })
    await sends(a, w, { title: refused, text: refused, sign: a.t.recovery ? P.toB64(P.randomBytes(32)) : '' })
    ;(a.g.service() as any).message({ wire: { payload: P.toB64(P.utf8(JSON.stringify({ text: refused }))).slice(0, 30), sig: refused } })
    const m = await sends(a, w, { title, text })
    await until(() => p.mail.toHand().length === 1)
    assert.equal(p.mail.refusals().length, 3)
    await until(() => w.shown().length > 0)
    assert.deepEqual(w.shown(), [{ title: 'Craftar Communication', body: 'Ana sent you a message' }])
    await until(() => w.bar()?.text === '1')
    assert.deepEqual(w.bar(), { id: 'inbox', text: '1', tone: 'accent', tooltip: 'Craftar Communication: 1 to hand over' })

    await setUp(w)
    assert.deepEqual(w.cli.calls(), [])
    assert.equal((await hands(w, m.id)).state, 'waiting')
    assert.equal(sentTo(w).length, 1)
    assert.deepEqual(p.mail.toHand(), [])
    const read = await program(w, ['read', deliveryOf(w)])
    assert.equal(read.exit, 0, read.err)
    assert.ok(read.out.includes(title) && read.out.includes(text), read.out)
    assert.equal((await program(w, ['read', deliveryOf(w)], '', 'term_other')).exit, 1)

    const reply = await program(w, ['reply', deliveryOf(w), '--stdin'], answered + '\n')
    assert.equal(reply.exit, 0, reply.err)
    const people = await program(w, ['people'])
    assert.ok(people.out.includes('Ana') && people.out.includes('--to'), people.out)
    const send = await program(w, ['send', '--to', 'Ana', '--stdin'], `${written}\n\n${written}\n`)
    assert.equal(send.exit, 0, send.err)
    await until(() => w.bar()?.text === '2')
    await quiet()
    assert.equal(a.s.count('send'), 0, 'an answer waits for its press')

    const draft = p.drafts.all().find((d) => d.inReplyTo === m.id)!
    assert.equal(await p.outbox.press(draft, draft.text), true)
    await until(() => a.s.count('send') === 1 && p.outbox.waiting().length === 0)
    const stored = (a.g.service() as any).events.filter((e: any) => e.kind === 'message').at(-1).message
    assert.equal((await P.openMessage(P.readMessage(stored), a.t.keys[a.t.keys.length - 1])).text, answered)
    assert.equal(p.mail.conversation(m.conversation).length, 2)
    // One's own is never what an agent reads as received
    assert.equal(await (p as any).book().received(P.readMessage(stored).id), null)

    const files: string[] = []
    const walk = (at: string) => {
      for (const f of readdirSync(at)) {
        const its = lstatSync(join(at, f))
        if (its.isDirectory()) walk(join(at, f))
        else files.push(f + (its.isFile() ? readFileSync(join(at, f), 'latin1') : ''))
      }
    }
    walk(w.home)
    const surfaces = {
      storage: JSON.stringify(w.host.data().storage), log: w.worker.logs.join('\n'), files: files.join('\n'),
      notifications: JSON.stringify(w.shown()), bar: JSON.stringify(w.host.callsOf('statusBar.update')),
      child: JSON.stringify([w.cli.calls(), w.cli.env()]), posts: JSON.stringify(w.worker.posts), frames: JSON.stringify((a.g.service() as any).events),
    }
    // Nobody's name goes with the notice either
    assert.ok(!finds(surfaces.child, 'acme-shop') && !surfaces.child.includes('Ana'))
    for (const [where, all] of Object.entries(surfaces)) for (const mark of MARK) assert.ok(where === 'frames' && mark === refused ? true : !finds(all, mark), `${mark} in ${where}`)
    // The same search finds what is there
    assert.ok(finds(read.out, title) && finds(JSON.stringify({ [text]: 1 }), text) && finds(P.toB64(P.utf8('ab' + answered + 'cd')), answered))
    assert.ok(surfaces.storage.length > 1_000 && files.length > 4 && surfaces.log.includes('connected'))
    assert.ok(hosts.length > 1 && hosts.every((h) => h === new URL(a.s.url).host), String(hosts))
  } finally {
    globalThis.WebSocket = socket
    globalThis.fetch = call
  }
})

test('the names of a project, a workspace and a tab stay on this computer, sealed, and go with the last message', async () => {
  const sent: string[] = []
  const [socket, call] = [globalThis.WebSocket, globalThis.fetch]
  globalThis.WebSocket = class extends socket { send(x: any) { sent.push(String(x)); super.send(x) } } as typeof WebSocket
  globalThis.fetch = (u, o) => (sent.push(String(u) + String(o?.body)), call(u, o))
  try {
    const a = await acme()
    const [id, project, space, tab, folder] = ['MARKER-id', 'MARKER-project', 'MARKER-space', 'MARKER-tab', 'MARKER-folder']
    const MARK = [id, project, space, tab]
    const w = await member(a, 'Ben', { results: { 'workspace.list': (() => ({
      workspaces: [{ id: 'w1', kind: 'worktree', name: space, project, projectId: id, path: '/' + folder, branch: null, hostId: 'local' }], truncated: false,
    })) as unknown } })
    w.agents = [{ ...COORDINATOR, title: tab }]
    const p = w.plugin
    const m = await sends(a, w)
    await until(() => p.mail.toHand().length === 1)
    await setUp(w)
    const row = (await p.rows()).rows[0]
    assert.deepEqual([row.workspace.project, row.title], [{ id: 'p:' + id, name: project }, tab])
    await p.talks.choose(m.conversation, row.workspace.project, p.mail.conversation(m.conversation))
    assert.equal((await hands(w, m.id, row)).state, 'waiting')
    const told = [await program(w, ['read', deliveryOf(w)]), await program(w, ['reply', deliveryOf(w), '--stdin'], 'the answer\n'),
      await program(w, ['people']), await program(w, ['send', '--to', 'Ana', '--stdin'], 'a title\n\nthe text\n')]
    assert.deepEqual(told.map((t) => t.exit), [0, 0, 0, 0], JSON.stringify(told))
    for (const d of p.drafts.all()) assert.equal(await p.outbox.press(d, d.text), true)
    await until(() => a.s.count('send') === 2 && p.outbox.waiting().length === 0)
    const all = p.mail.all()
    const own = all.filter((i) => i.mine)
    // Its own event may show a message before the send is over
    await until(() => own.every((i) => p.talks.writer(i.id, i.conversation)))
    assert.deepEqual([all.length, own.length], [3, 2])
    for (const i of own) assert.deepEqual([p.talks.project(i.conversation), p.talks.writer(i.id, i.conversation)?.tab], [{ id: 'p:' + id, name: project }, tab])

    const names = ['drafts', 'deliveries', 'outbox', 'aside', 'origins', 'returned', 'talks', 'projects'] as const
    const opened = () => JSON.stringify([names.map((n) => p.store.table(n).all()), ['log', 'records', 'cursor', 'ids', 'refusals', 'notices'].map((n) => p.store.blob(n as 'log').get())])
    for (const mark of MARK) assert.ok(finds(opened(), mark), `${mark} is kept`)
    assert.ok(!finds(opened(), folder), 'the folder is never kept')
    const files: string[] = []
    const walk = (at: string) => {
      for (const f of readdirSync(at)) {
        const its = lstatSync(join(at, f))
        if (its.isDirectory()) walk(join(at, f))
        else files.push(f + (its.isFile() ? readFileSync(join(at, f), 'latin1') : ''))
      }
    }
    walk(w.home)
    const surfaces = {
      network: sent.join('\n'), service: JSON.stringify((a.g.service() as any).events), storage: JSON.stringify(w.host.data().storage), log: w.worker.logs.join('\n'),
      notifications: JSON.stringify(w.shown()), bar: JSON.stringify(w.host.callsOf('statusBar.update')), child: JSON.stringify([w.cli.calls(), w.cli.env()]),
      channel: JSON.stringify(told), files: files.join('\n'),
    }
    for (const [where, text] of Object.entries(surfaces)) for (const mark of [...MARK, folder]) assert.ok(text.length > 2 && !finds(text, mark), `${mark} in ${where}`)

    for (const i of own) await p.mail.remove(i.id)
    ;(a.g.service() as any).event({ kind: 'deleted', id: m.id })
    a.s.flush()
    await until(() => p.mail.all().length === 0)
    await quiet()
    for (const mark of MARK) assert.ok(!finds(opened(), mark), `${mark} is still kept`)
  } finally {
    globalThis.WebSocket = socket
    globalThis.fetch = call
  }
})

test('an answer is read with the title of its conversation, and with none once its first message is gone', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  const d = await drafted(w.plugin, a.ana.person, 'An invoice paid twice', 'Which status?')
  assert.equal(await w.plugin.outbox.press(d as any, 'Which status?'), true)
  await until(() => w.plugin.mail.all().length === 1)
  const [mine] = w.plugin.mail.all()
  const titleOf = async (id: string) => {
    await until(() => w.plugin.mail.toHand().some((i) => i.id === id))
    assert.equal((await hands(w, id)).state, 'waiting')
    const read = await program(w, ['read', deliveryOf(w)])
    assert.equal(read.exit, 0, read.err)
    return read.out.split('\n').find((l) => l.startsWith('title: '))
  }
  const answer = await sends(a, w, { conversation: mine.conversation, inReplyTo: mine.id, text: 'overdue' })
  assert.equal(await titleOf(answer.id), 'title: "An invoice paid twice"')
  await w.plugin.mail.remove(mine.id)
  const again = await program(w, ['read', deliveryOf(w)])
  assert.equal(again.exit, 0, again.err)
  assert.ok(again.out.split('\n').includes('title: not available'))
})

test('no reconnection, timer, event or command of an agent sends, hands over, signs or deletes', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  await sends(a, w, { title: 'one' })
  await until(() => w.plugin.mail.toHand().length === 1)
  assert.equal((await program(w, ['send', '--to', 'Ana', '--stdin'], 'title\n\ntext\n')).exit, 0)
  a.s.frames.length = 0
  for (let n = 0; n < 2; n++) {
    const logins = a.s.logins
    a.s.drop()
    await until(() => a.s.logins > logins && w.plugin.connection.line().state === 'ready')
    await sends(a, w, { title: 'more ' + n })
    for (const ms of [30_000, MINUTE, FIVE_MINUTES, HOUR, 5_000]) await w.pass(ms)
  }
  const more = await w.again()
  await until(() => more.plugin.connection.line().state === 'ready')
  await more.pass(HOUR)
  const asked = [...new Set(a.s.frames.map((f) => f.type))]
  assert.ok(asked.includes('sync') && asked.every((f) => BY_ITSELF.includes(f)), String(asked))
  assert.deepEqual([w.cli.calls(), more.cli.calls()], [[], []])
  assert.deepEqual([more.plugin.drafts.all().length, more.plugin.mail.toHand().length], [1, 3])
  // The same draft leaves at its press
  const [d] = more.plugin.drafts.all()
  await more.plugin.outbox.press(d, d.text)
  await until(() => a.s.count('send') === 1)
})

test('once connected: the log to its head, then what was missed, then what waits', async () => {
  const a = await acme()
  const w = await member(a)
  const p = w.plugin
  const person = a.ana.person
  const mine = await drafted(p, person, 'mine', 'x')
  await p.outbox.press(mine, 'x')
  await until(() => p.outbox.waiting().length === 0)
  // Down: a message is pressed, a deletion has no answer, and somebody enters
  a.g.after = async (f) => { if (f.type === 'delete') a.s.drop() }
  const seen = p.changes.view('delete-message', mine.id)
  a.s.instead = async (x) => (x.close(), true)
  const pressed = p.changes.press({ act: 'delete-message', target: mine.id, seen } as any).catch(() => null)
  await pressed
  await until(() => p.connection.line().state === 'offline')
  const other = await drafted(p, person, 'other', 'y')
  assert.equal(await p.outbox.press(other, 'y'), true)
  assert.equal(p.outbox.waiting().length, 1)
  assert.deepEqual(p.changes.waiting(), { act: 'delete-message', target: mine.id })
  a.g.after = async () => {}
  a.s.frames.length = 0
  a.s.instead = async () => false
  await until(() => p.connection.line().state === 'ready')
  const order = a.s.frames.map((f) => f.type).filter((f) => f !== 'ack')
  assert.deepEqual([order[0], order.indexOf('sync') < order.indexOf('send')], ['log', true], String(order))
  assert.ok(order.lastIndexOf('log') < order.indexOf('sync'), String(order))
  await until(() => p.changes.waiting() === null && p.outbox.waiting().length === 0)
})

test('a message pressed while the log is read leaves when it was read, with no timer', async () => {
  const a = await acme()
  const w = await member(a)
  const p = w.plugin
  let [given, asked] = [() => {}, false]
  const held = new Promise<void>((r) => (given = r))
  a.g.before = async (f) => { if (f.type === 'log') await ((asked = true), held) }
  // The second one shows that the first is missing
  await a.t.rekey(a.ana)
  ;(a.g.service() as any).record(await a.t.rekey(a.ana))
  a.s.flush()
  await until(() => asked)
  const d = await drafted(p, a.ana.person, 'one', 'x')
  await p.outbox.press(d, 'x')
  await quiet()
  assert.equal(p.outbox.waiting().length, 1)
  given()
  await until(() => p.outbox.waiting().length === 0)
  assert.equal(a.s.count('send'), 1)
})

test('a terminal that closed gives its unread message back within one timer', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  const m = await sends(a, w)
  await until(() => w.plugin.mail.toHand().length === 1)
  assert.equal(await w.pass(30_000), 0, 'nothing is with an agent yet')
  await hands(w, m.id)
  assert.equal(w.plugin.mail.toHand().length, 0)
  await until(() => w.timers.some((t) => t.ms === 30_000))
  await w.pass(30_000)
  assert.equal(w.plugin.mail.toHand().length, 0, 'its terminal is still open')
  await until(() => w.timers.some((t) => t.ms === 30_000))
  w.agents = []
  await w.pass(30_000)
  await until(() => w.plugin.mail.toHand().length === 1)
  await quiet()
  assert.ok(!w.timers.some((t) => t.ms === 30_000), 'nobody asks Orca for nothing')
})

test('a hand over that a stop cut is a failed one, and says so', async () => {
  const a = await acme()
  const w = await member(a, 'Ben', { cli: { delayMs: 400 } })
  await setUp(w)
  const m = await sends(a, w)
  await until(() => w.plugin.mail.toHand().length === 1)
  void hands(w, m.id).catch(() => {})
  // Orca is asked only once it is stored
  await until(() => sentTo(w).length === 1)
  assert.equal(w.plugin.deliveries.of(m.id)?.sent, 'sending')
  const { storage, secrets } = structuredClone(w.host.data())
  await w.stop()
  const more = await orca({ home: w.home, storage: storage as any, secrets: secrets as any })
  await until(() => more.plugin.deliveries.of(m.id)?.sent === 'failed')
  assert.equal(more.plugin.deliveries.of(m.id)?.reason, 'Orca did not answer. Try again.')
  assert.equal(more.plugin.mail.toHand().length, 1)
})

test('a second Orca leaves the first one\u2019s channel alone, and hands nothing over', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  const secret = readFileSync(join(w.home, BASE, 'run/secret'), 'utf8')
  const { storage, secrets } = w.host.data()
  const second = await orca({ home: w.home, storage: storage as any, secrets: secrets as any })
  await until(() => second.plugin.channel() !== null)
  assert.equal(second.plugin.channel()?.state, 'other')
  assert.equal(readFileSync(join(w.home, BASE, 'run/secret'), 'utf8'), secret)
  assert.equal((await program(w, ['people'])).exit, 0)
  await second.stop()
  assert.equal((await program(w, ['people'])).exit, 0)
  // Once the first one ends, the next to start serves
  await w.stop()
  const third = await orca({ home: w.home, storage: storage as any, secrets: secrets as any })
  await until(() => third.plugin.channel()?.state === 'ours')
  assert.equal((await program(third, ['people'])).exit, 0)
})

test('before Set up nothing is written outside Orca, and an agent outside a team is told so', async () => {
  const w = await orca()
  await quiet()
  assert.equal(w.bar()?.text, 'Messages')
  assert.deepEqual([readdirSync(w.home), readdirSync(join(w.home, '.claude')), w.plugin.channel()], [['.claude'], [], null])
  await setUp(w)
  const { exit, err } = await program(w, ['people'])
  assert.deepEqual([exit, err], [1, 'Craftar Communication is not in a team yet. Ask your user to open it in Orca.\n'])
  await w.plugin.closeChannel()
  assert.deepEqual([w.plugin.channel(), existsSync(join(w.home, BASE, 'run/worker.sock'))], [null, false])
})

test('with no key store nothing is kept and nobody is dialled', async () => {
  const a = await acme()
  setServiceForTests(a.s.url)
  const w = await orca({ results: { 'secrets.protection': { status: 'unavailable' } } })
  await quiet()
  assert.deepEqual([w.plugin.vault.state(), w.host.data().storage, w.host.data().secrets, a.s.server.w.connections], ['missing', {}, {}, 0])
  assert.equal(await w.worker.command('craftar-communication.open'), 'Opened.')
})

test('a key store that does not answer changes nothing, and trying again goes on from there', async () => {
  const a = await acme()
  const w = await member(a)
  const before = structuredClone(w.host.data())
  await w.stop()
  const logins = a.s.logins
  const lock = { on: true }
  const more = await orca({ home: w.home, storage: before.storage as any, secrets: before.secrets as any, results: { 'secrets.get': () => { if (lock.on) throw new Error('MARKER of the host'); return { value: before.secrets.machine } } } })
  await until(() => more.plugin.vault.state() === 'locked')
  await quiet()
  assert.equal(a.s.logins, logins)
  assert.equal(more.host.data().secrets.machine, before.secrets.machine)
  assert.deepEqual(Object.keys(more.host.data().storage), Object.keys(before.storage))
  await more.pass(MINUTE)
  assert.equal(more.plugin.offline(), true)
  assert.equal(more.bar()?.tone, 'warning')
  assert.ok(!more.worker.logs.join().includes('MARKER'))
  lock.on = false
  await more.plugin.retry()
  await until(() => more.plugin.connection.line().state === 'ready')
  assert.equal(more.plugin.offline(), false)
  assert.ok(more.plugin.team.me().person)
})

test('offline for a minute shows in the item, and not before', async () => {
  const a = await acme()
  const w = await member(a)
  await until(() => w.bar()?.tone === 'neutral')
  let tries = 0
  a.s.instead = async (p) => {
    // Refused twice, then silent: the wait between two tries grows
    if (tries++ < 2) p.drop()
    return true
  }
  a.s.drop()
  await until(() => tries === 3)
  await quiet()
  assert.notEqual(w.bar()?.tone, 'warning')
  await w.pass(MINUTE)
  await until(() => w.bar()?.tone === 'warning')
  a.s.instead = async () => false
  a.s.drop()
  await until(() => w.bar()?.tone === 'neutral')
  assert.ok(w.worker.logs.includes('offline'))
  assert.ok(w.worker.logs.filter((l) => l === 'offline').length < 3, 'one line, not one for each try')
})

test('whatever the service answers, the worker goes on', async () => {
  const garbage = [
    async (p: any) => p.send('{"type":'), async (p: any) => p.binary(P.randomBytes(500)), async (p: any) => p.close(1012), async (p: any) => p.drop(),
    async (p: any) => p.send({ type: 'hello', nonce: 'x' }), async (p: any) => p.send('['.repeat(100_000)), async () => {},
  ]
  const a = await acme()
  const w = await member(a)
  await w.stop()
  const server = await fakeServer(garbage)
  setServiceForTests(server.url)
  const more = await w.again()
  await until(() => server.w.connections === garbage.length)
  assert.equal(await more.worker.command('craftar-communication.open'), 'Opened.')
  for (const ms of [MINUTE, FIVE_MINUTES, HOUR]) await more.pass(ms)
  assert.ok(more.plugin.team.state())
  await more.stop()
  await server.stop()
})

test('notifications: none when they are off, for the past, for one\u2019s own or for a refused one', async () => {
  const a = await acme()
  const off = await member(a, 'Ben', { settings: { notify: false } })
  await sends(a, off)
  await until(() => off.plugin.mail.toHand().length === 1)
  assert.deepEqual(off.shown(), [])
  await off.stop()
  const w = await off.again()
  await until(() => w.plugin.connection.line().state === 'ready')
  await sends(a, w, { content: P.utf8('MARKER') })
  await until(() => w.plugin.mail.refusals().length === 1)
  const d = await drafted(w.plugin, a.ana.person, 't', 'x')
  await w.plugin.outbox.press(d, 'x')
  await until(() => a.s.count('send') === 1)
  a.s.flush()
  await quiet()
  assert.deepEqual(w.shown(), [])
  await sends(a, w)
  await until(() => w.shown().length === 1)
})

test('two names that look alike show their short ids in the notification', async () => {
  const a = await acme('Ana', ['\u0410na'])
  const w = await member(a)
  await sends(a, w)
  await until(() => w.shown().length === 1)
  assert.equal(w.shown()[0].body, `Ana \u00b7 ${a.ana.person.slice(0, 4)} sent you a message`)
})

test('the word of the service that this computer was removed, or the team deleted, changes nothing', async () => {
  for (const word of ['removed', 'team_deleted', 'not_found', 'unauthenticated']) {
    const a = await acme()
    const w = await member(a)
    await sends(a, w)
    await until(() => w.plugin.mail.toHand().length === 1)
    a.s.says = word
    const logins = a.s.logins
    a.s.drop()
    await until(() => a.s.logins > logins && w.plugin.connection.line().why === word)
    await quiet()
    assert.deepEqual([w.plugin.mail.toHand().length, w.plugin.vault.secret().team], [1, a.t.state.team], word)
    // It goes on trying by itself, though this answer is one that the connection does not repeat
    a.s.says = null
    a.s.drop()
    await w.pass(FIVE_MINUTES)
    await until(() => w.plugin.connection.line().state === 'ready', word + ': connected again')
  }
})

test('a signed removal ends the connection for good and keeps what was received', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  const m = await sends(a, w, { text: 'kept' })
  await until(() => w.plugin.mail.toHand().length === 1)
  const r = await a.t.remove(a.ana, { persons: [w.plugin.team.me().person as string] })
  ;(a.g.service() as any).record(r)
  a.s.flush()
  await until(() => w.plugin.connection.line().state === 'off')
  assert.equal(w.plugin.team.gone()?.how, 'removed')
  assert.equal((await w.plugin.mail.content(m.id))?.text, 'kept')
  assert.equal((await program(w, ['people'])).err, 'Craftar Communication is not in a team yet. Ask your user to open it in Orca.\n')
  const logins = a.s.logins
  for (const ms of [MINUTE, FIVE_MINUTES, HOUR]) await w.pass(ms)
  assert.equal(w.plugin.offline(), false, 'nobody waits for a connection')
  const more = await w.again()
  await until(() => more.plugin.team.gone()?.how === 'removed')
  for (const ms of [MINUTE, FIVE_MINUTES, HOUR]) await more.pass(ms)
  assert.equal(a.s.logins, logins)
  assert.equal((await more.plugin.mail.content(m.id))?.text, 'kept')
})

test('a removal read when it connects again ends it too', async () => {
  const a = await acme()
  const w = await member(a)
  const person = w.plugin.team.me().person as string
  await w.stop()
  ;(a.g.service() as any).record(await a.t.remove(a.ana, { persons: [person] }))
  const more = await w.again()
  await until(() => more.plugin.team.gone()?.how === 'removed' && more.plugin.connection.line().state === 'off')
  assert.ok(more.plugin.vault.secret().team)
})

test('a signed deletion of the team erases everything, and another team begins with nothing of it', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  await sends(a, w)
  await until(() => w.plugin.mail.toHand().length === 1)
  assert.equal((await program(w, ['send', '--to', 'Ana', '--stdin'], 'title\n\ntext\n')).exit, 0)
  ;(a.g.service() as any).record(await a.t.add('team-deleted', a.ana))
  a.s.flush()
  await until(() => !w.host.data().secrets.machine && !w.plugin.entering.inTeam() && w.plugin.vault.state() === 'none')
  assert.deepEqual(Object.keys(w.host.data().storage), ['setup'], 'our own files stay ours')
  assert.deepEqual([w.plugin.team.state(), w.plugin.drafts.all(), w.plugin.mail.all(), w.plugin.connection.line().state], [null, [], [], 'off'])
  assert.equal((await program(w, ['people'])).exit, 1)
  const b = await acme('Cat')
  setServiceForTests(b.s.url)
  await enter(b, w)
  await quiet()
  assert.ok(b.s.frames.every((f) => [...BY_ITSELF, 'append'].includes(f.type)))
  assert.deepEqual([w.plugin.drafts.all(), w.plugin.mail.all(), w.plugin.team.state()?.team], [[], [], b.t.state.team])
  assert.match((await program(w, ['people'])).out, /Cat/)
})

test('a change that waited belongs to its team: after the copy is erased nothing of it is tried', async () => {
  const a = await acme()
  const w = await member(a)
  const p = w.plugin
  const d = await drafted(p, a.ana.person, 't', 'x')
  await p.outbox.press(d, 'x')
  await until(() => p.outbox.waiting().length === 0)
  a.g.before = async (f) => { if (f.type === 'delete') a.s.drop() }
  a.s.instead = async (x) => (x.close(), true)
  await p.changes.press({ act: 'delete-message', target: d.id, seen: p.changes.view('delete-message', d.id) } as any).catch(() => null)
  assert.ok(p.changes.waiting())
  const e = await drafted(p, a.ana.person, 't', 'y')
  await p.outbox.press(e, 'y')
  await p.erase()
  assert.deepEqual([p.changes.waiting(), p.outbox.waiting(), p.vault.state(), w.host.data().storage], [null, [], 'none', {}])
  const b = await acme('Cat')
  setServiceForTests(b.s.url)
  await enter(b, w)
  for (const ms of [...new Set(w.timers.map((t) => t.ms))]) await w.pass(ms)
  assert.ok(b.s.frames.every((f) => [...BY_ITSELF, 'append'].includes(f.type)), JSON.stringify(b.s.frames))
  assert.equal(b.s.count('append'), 1)
})

test('an erase that a stop cut is ended by the next start, before anything is dialled', async () => {
  const a = await acme()
  const w = await member(a)
  await w.stop()
  const { storage, secrets } = w.host.data()
  const logins = a.s.logins
  const erasing = P.toB64(await P.sha256(P.utf8('erase ' + JSON.parse(secrets.machine as string).storage)))
  const more = await orca({ home: w.home, storage: { ...storage, erasing } as any, secrets: secrets as any })
  await until(() => more.plugin.vault.state() === 'none')
  assert.deepEqual([more.host.data().storage, more.host.data().secrets, a.s.logins], [{}, {}, logins])
  await enter(a, more, 'Ben')
})

test('a storage that did not open is opened again a minute later, and nobody is dialled before', async () => {
  const a = await acme()
  const w = await member(a)
  const before = structuredClone(w.host.data())
  await w.stop()
  const logins = a.s.logins
  const lock = { on: true }
  const more = await orca({ home: w.home, storage: before.storage as any, secrets: before.secrets as any, results: { 'storage.get': ({ key }: any) => { if (lock.on) throw new Error('no'); return { value: before.storage[key] ?? null } } } })
  await quiet()
  assert.deepEqual([a.s.logins, more.plugin.store.isOpen()], [logins, false])
  lock.on = false
  await more.pass(MINUTE)
  await until(() => more.plugin.connection.line().state === 'ready')
  assert.equal(more.plugin.team.state()?.hash, a.t.state.hash)
})

test('once it was stopped nothing is dialled, written or set again', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  await sends(a, w)
  await until(() => w.plugin.mail.toHand().length === 1)
  const logins = a.s.logins
  await w.stop()
  const calls = w.host.calls.length
  assert.deepEqual([w.timers, existsSync(join(w.home, BASE, 'run/worker.sock')), w.plugin.connection.line().state], [[], false, 'off'])
  await quiet(100)
  assert.deepEqual([w.host.calls.length, a.s.logins, w.timers], [calls, logins, []])
})

test('every hour what expired goes, after the change that waits was looked at', async () => {
  const a = await acme()
  const w = await member(a)
  const m = await sends(a, w)
  await until(() => w.plugin.mail.item(m.id) !== null)
  const [order, { changes, mail }] = [[] as string[], w.plugin]
  const [run, sweep] = [changes.run.bind(changes), mail.sweep.bind(mail)]
  changes.run = async () => (order.push('change'), run())
  mail.sweep = async () => (order.push('sweep'), sweep())
  await w.pass(HOUR)
  assert.deepEqual(order, ['change', 'sweep'])
  assert.ok(w.plugin.mail.item(m.id))
  w.count += 366 * 24 * HOUR
  await w.pass(HOUR)
  await until(() => w.plugin.mail.item(m.id) === null)
  void AT
})

test('whoever listens is told of each change', async () => {
  const a = await acme()
  const w = await member(a)
  let told = 0
  w.plugin.onChange(() => told++)
  await quiet()
  for (const act of [() => sends(a, w), () => a.s.drop()]) {
    told = 0
    await act()
    await until(() => told > 0)
    await quiet()
  }
})

test('a removal that finds no room for its key is not followed, and the panel can say why until it fits', async () => {
  const a = await acme('Ana', ['Cat'])
  const w = await member(a)
  const seq = w.plugin.team.state()?.seq as number
  // As thousands of changes would leave it: what the log alone may still take is taken
  const { sizes } = (w.plugin.store as any).disk
  sizes.set('origins/99', 5_177_000)
  ;(a.g.service() as any).record(await a.t.remove(a.ana, { persons: [a.others[0].person] }))
  a.s.flush()
  await until(() => w.plugin.store.size().full)
  assert.deepEqual([w.plugin.team.state()?.seq, w.plugin.vault.secret().epochs], [seq, 1])
  sizes.delete('origins/99')
  a.s.drop()
  await until(() => w.plugin.connection.line().state === 'ready' && w.plugin.team.state()?.seq === seq + 1)
  assert.deepEqual([w.plugin.store.size().full, w.plugin.vault.secret().epochs], [false, 2])
})

test('a write of the key store that is in doubt is made again a minute later, and nothing is lost', async () => {
  const a = await acme('Ana', ['Cat'])
  const lock = { on: false }
  let kept: string | null = null
  const secret = { get: () => ({ value: kept }), set: ({ value }: any) => { if (lock.on) throw new Error('no'); kept = value; return { ok: true } } }
  const w = await member(a, 'Ben', { results: { 'secrets.get': secret.get, 'secrets.set': secret.set } })
  lock.on = true
  ;(a.g.service() as any).record(await a.t.remove(a.ana, { persons: [a.others[0].person] }))
  a.s.flush()
  await until(() => w.plugin.vault.state() === 'locked')
  await until(() => w.timers.some((t) => t.ms === MINUTE))
  lock.on = false
  await w.pass(MINUTE)
  await until(() => w.plugin.vault.state() === 'ready' && w.plugin.team.state()?.hash === a.t.state.hash)
  assert.equal(w.plugin.vault.secret().epochs, 2)
  assert.ok(w.plugin.team.key(2))
})

test('stopped while it starts, or while it is about to dial: no connection is opened after that', async () => {
  const a = await acme()
  const w = await member(a)
  await w.stop()
  const real = globalThis.WebSocket
  let opened = 0
  globalThis.WebSocket = class extends real { constructor(u: string | URL) { super(u); opened++ } } as typeof WebSocket
  try {
    for (const wait of [0, 1, 2, 4, 8]) {
      const more = await orca({ home: w.home, storage: w.host.data().storage as any, secrets: w.host.data().secrets as any })
      await new Promise((r) => setTimeout(r, wait))
      await more.stop()
      const then = opened
      // What was on its way there when it was stopped
      await (more.plugin.entering as any).asMachine().catch(() => {})
      await quiet(30)
      assert.deepEqual([opened, more.plugin.connection.line().state, more.timers], [then, 'off', []], String(wait))
    }
  } finally {
    globalThis.WebSocket = real
  }
})

test('a late answer about an erased team does nothing to the next one', async () => {
  for (const late of ['code_invalid', 'lost']) {
    const a = await acme()
    setServiceForTests(a.s.url)
    const w = await orca()
    let answer = () => {}
    a.g.before = async (f) => {
      if (f.type !== '/v1/teams') return
      await new Promise<void>((go) => (answer = go))
      throw new ServiceError(late as 'lost')
    }
    const code = await P.writeCode({ kind: 'team', secret: P.randomBytes(32) })
    const first = w.plugin.create({ code, teamName: 'first', name: 'Ben', label: 'Computer 1' }).then(() => 'in', (e) => e.code)
    await until(() => a.g.posts.length === 1)
    await w.plugin.erase()
    assert.equal(await Promise.race([first, quiet(300).then(() => 'still waits')]), 'lost')
    await enter(a, w)
    const before = kept(w)
    answer()
    await quiet(150)
    assert.deepEqual([w.plugin.entering.inTeam(), w.plugin.entering.waiting(), w.plugin.connection.line().state], [true, null, 'ready'], late)
    assert.deepEqual(kept(w).secrets, before.secrets)
    await endWorlds()
  }
})

test('a signed deletion erases once', async () => {
  const a = await acme()
  let deletes = 0
  const secret = { value: null as string | null }
  const w = await member(a, 'Ben', { results: {
    'secrets.get': () => ({ value: secret.value }), 'secrets.set': ({ value }: any) => { secret.value = value; return { ok: true } },
    'secrets.delete': () => { deletes++; secret.value = null; return { ok: true } },
  } })
  await deleted(a)
  await until(() => clean(w))
  await quiet()
  assert.equal(deletes, 1)
})

test('a key store that does not delete: nobody is served the team that was erased, and it ends later', async () => {
  const a = await acme()
  const lock = { on: true }
  const secret = { value: null as string | null }
  const w = await member(a, 'Ben', { results: {
    'secrets.get': () => ({ value: secret.value }), 'secrets.set': ({ value }: any) => { secret.value = value; return { ok: true } },
    'secrets.delete': () => { if (lock.on) throw new Error('no'); secret.value = null; return { ok: true } },
  } })
  await setUp(w)
  await deleted(a)
  await until(() => w.plugin.vault.state() === 'locked')
  await quiet()
  assert.deepEqual([w.plugin.team.state(), (await program(w, ['people'])).out], [null, ''])
  await until(() => w.timers.some((t) => t.ms === MINUTE))
  await w.pass(MINUTE)
  assert.equal(w.plugin.team.state(), null)
  lock.on = false
  await until(() => w.timers.some((t) => t.ms === MINUTE))
  await w.pass(MINUTE)
  await until(() => clean(w))
  assert.equal(secret.value, null)
})

test('a draft that an agent began in an erased team does not reach the next one', async () => {
  const a = await acme()
  let go = () => {}
  let asked = 0
  const w = await member(a)
  await setUp(w)
  const agents = w.agents
  w.slow = async () => { asked++; await new Promise<void>((r) => (go = r)) }
  const sent = program(w, ['send', '--to', 'Ana', '--stdin'], 'title\n\ntext\n')
  await until(() => asked > 0)
  w.slow = null
  await w.plugin.erase()
  await enter(a, w)
  go()
  assert.equal((await sent).exit, 1)
  assert.deepEqual([w.plugin.drafts.all(), w.agents], [[], agents])
})

test('a mark of an erase that an old copy of the disk brings back does not erase the key of now', async () => {
  const a = await acme()
  const w = await member(a)
  const sealed = kept(w).storage
  await w.plugin.erase()
  await enter(a, w, 'Cat')
  await w.stop()
  const now = kept(w)
  const half = Object.fromEntries(Object.entries(sealed).slice(0, 3))
  for (const mark of [true, 'x', P.toB64(P.randomBytes(32))]) {
    const more = await orca({ home: w.home, storage: { ...half, erasing: mark }, secrets: now.secrets })
    await until(() => more.plugin.connection.line().state === 'ready')
    assert.deepEqual([kept(more).secrets, more.plugin.team.state()?.hash, 'erasing' in kept(more).storage], [now.secrets, a.t.state.hash, false], String(mark))
    await more.stop()
  }
})

test('an erase that a stop cut ends when the key is gone, and waits while the key store does not answer', async () => {
  const a = await acme()
  const w = await member(a)
  let copy: any = null
  const erase = w.plugin.vault.erase.bind(w.plugin.vault)
  w.plugin.vault.erase = async () => { copy = kept(w); return erase() }
  await w.plugin.erase()
  assert.equal(typeof copy.storage.erasing, 'string')
  assert.ok(copy.secrets.machine)
  await w.stop()
  const lock = { on: true }
  let deletes = 0
  const secret = { value: copy.secrets.machine as string | null }
  const more = await orca({ home: w.home, storage: copy.storage, results: {
    'secrets.get': () => { if (lock.on) throw new Error('no'); return { value: secret.value } }, 'secrets.delete': () => { deletes++; secret.value = null; return { ok: true } },
  } })
  await quiet()
  assert.deepEqual([deletes, more.plugin.vault.state(), 'erasing' in kept(more).storage], [0, 'locked', true])
  lock.on = false
  await more.pass(MINUTE)
  await until(() => clean(more))
  assert.deepEqual([deletes, 'erasing' in kept(more).storage], [1, false])
  await more.stop()
  const last = await orca({ home: w.home, storage: { ...copy.storage }, secrets: {} })
  await until(() => clean(last) && !('erasing' in kept(last).storage))
})

test('trying again while somebody enters does not take the place of what enters', async () => {
  const a = await acme()
  setServiceForTests(a.s.url)
  const w = await orca()
  let go = () => {}
  a.g.before = async (f) => { if (f.type === '/v1/owner-codes') await new Promise<void>((r) => (go = r)) }
  const code = await P.writeCode({ kind: 'owner', secret: P.randomBytes(32) })
  a.g.codes.set(code, null)
  const back = w.plugin.recover({ code, recovery: P.writeRecovery(a.t.recovery.first20, a.t.state.team), label: 'Computer 9' })
  await until(() => a.g.posts.length === 1)
  await w.plugin.retry()
  go()
  assert.equal(await back, 'in')
  await until(() => w.plugin.connection.line().state === 'ready')
  assert.equal(w.plugin.team.me().person, a.ana.person)
})

test('a removal ends a computer whose keys the service never says it stored', async () => {
  const a = await acme()
  setServiceForTests(a.s.url)
  const w = await orca()
  const { code } = await invitation(a.g, a.ana)
  a.g.blind = true
  a.g.before = async (f) => { if (f.type === 'keys-stored') throw new ServiceError('internal') }
  void w.plugin.join({ code, name: 'Ben', label: 'Computer 1' }).catch(() => {})
  await until(() => a.t.state.persons.length === 2 && w.plugin.team.me().person)
  ;(a.g.service() as any).record(await a.t.remove(a.ana, { persons: [w.plugin.team.me().person as string] }))
  a.s.drop()
  await until(() => w.plugin.team.gone()?.how === 'removed')
  await quiet()
  const { logins } = a.s
  await quiet(150)
  assert.equal(w.plugin.connection.line().state, 'off')
  assert.deepEqual([a.s.logins, w.plugin.entering.waiting()], [logins, null])
})

test('an entry that the disk still says waits, after its removal or the end of its team: the person is told, a restart included', async () => {
  for (const how of ['removed', 'deleted'] as const) for (const restarts of [false, true]) {
    const what = how + (restarts ? ', a restart' : '')
    const a = await acme()
    setServiceForTests(a.s.url)
    let w = await orca()
    const { code } = await invitation(a.g, a.ana)
    a.g.before = async (f) => { if (f.type === 'keys-stored') throw new ServiceError('internal') }
    const blob = (w.plugin.entering as any).blob
    const put = blob.put.bind(blob)
    let no = false
    blob.put = (v: unknown) => (no && v === null ? Promise.reject(new Error('no')) : put(v))
    void w.plugin.join({ code, name: 'Ben', label: 'Computer 1' }).catch(() => {})
    await until(() => a.t.state.persons.length === 2 && w.plugin.team.me().person)
    no = true
    ;(a.g.service() as any).record(await (how === 'deleted' ? a.t.add('team-deleted', a.ana) : a.t.remove(a.ana, { persons: [w.plugin.team.me().person as string] })))
    a.s.drop()
    await until(() => w.plugin.team.gone()?.how === how, what)
    await quiet()
    assert.equal(w.plugin.entering.waiting() !== null, true, what)
    if (restarts) w = await w.again()
    no = false
    for (let i = 0; i < 6 && w.plugin.entering.waiting(); i++) for (const ms of [MINUTE, FIVE_MINUTES]) await w.pass(ms)
    await until(() => (how === 'deleted' ? clean(w) : w.plugin.entering.waiting() === null && w.plugin.team.gone()?.how === 'removed'), what)
    await endWorlds()
  }
})

test('refused while the key store was locked: it is dialled once the key store opens', async () => {
  const a = await acme()
  const lock = { on: false }
  const secret = { value: null as string | null }
  const w = await member(a, 'Ben', { results: {
    'secrets.get': () => ({ value: secret.value }), 'secrets.set': ({ value }: any) => { if (lock.on) throw new Error('no'); secret.value = value; return { ok: true } },
  } })
  lock.on = true
  await assert.rejects(w.plugin.vault.keep((s) => ({ ...s })))
  assert.equal(w.plugin.vault.state(), 'locked')
  a.s.says = 'unauthenticated'
  a.s.drop()
  await until(() => w.plugin.connection.line().why === 'unauthenticated')
  await quiet()
  await w.pass(FIVE_MINUTES)
  a.s.says = null
  lock.on = false
  await until(() => w.timers.some((t) => t.ms === MINUTE))
  await w.pass(MINUTE)
  await until(() => w.plugin.connection.line().state === 'ready')
})

test('an unsigned word on a connection that stays open: another one is tried all the same', async () => {
  for (const word of ['removed', 'team_deleted']) {
    const a = await acme()
    const w = await member(a)
    a.s.says = word
    a.s.drop()
    await until(() => w.plugin.connection.line().why === word)
    for (let n = 0; n < 2; n++) {
      const { logins } = a.s
      await until(() => w.timers.some((t) => t.ms === FIVE_MINUTES))
      await w.pass(FIVE_MINUTES)
      await until(() => a.s.logins > logins && w.plugin.connection.line().why === word, word + n)
    }
    a.s.says = null
    await until(() => w.timers.some((t) => t.ms === FIVE_MINUTES))
    await w.pass(FIVE_MINUTES)
    await until(() => w.plugin.connection.line().state === 'ready', word)
  }
})

test('a refused code leaves nobody waiting for a connection', async () => {
  const a = await acme()
  setServiceForTests(a.s.url)
  const w = await orca()
  const { code, id } = await invitation(a.g, a.ana)
  await a.t.keep(await a.t.signed('invite-revoked', a.ana, { invite: id }))
  await assert.rejects(w.plugin.join({ code, name: 'Ben', label: 'Computer 1' }), { code: 'invite_closed' })
  await quiet()
  await w.pass(MINUTE)
  await quiet()
  assert.deepEqual([w.plugin.offline(), w.bar()?.tone], [false, 'neutral'])
})

test('a key store that fails while somebody enters is opened again by itself', async () => {
  const a = await acme()
  setServiceForTests(a.s.url)
  const lock = { after: 1 }
  const secret = { value: null as string | null }
  const w = await orca({ results: {
    'secrets.get': () => ({ value: secret.value }), 'secrets.set': ({ value }: any) => { if (lock.after-- <= 0) throw new Error('no'); secret.value = value; return { ok: true } },
  } })
  const { code } = await invitation(a.g, a.ana)
  await assert.rejects(w.plugin.join({ code, name: 'Ben', label: 'Computer 1' }))
  await until(() => w.plugin.vault.state() === 'locked')
  lock.after = Infinity
  await until(() => w.timers.some((t) => t.ms === MINUTE))
  for (let n = 0; n < 3; n++) await w.pass(MINUTE)
  await until(() => w.plugin.vault.state() === 'ready' && w.plugin.entering.waiting() === null)
  const next = await invitation(a.g, a.ana)
  assert.equal(await w.plugin.join({ code: next.code, name: 'Ben', label: 'Computer 1' }), 'in')
})

test('settings that do not answer do not turn the notifications on', async () => {
  const a = await acme()
  const s = { fail: true, notify: false }
  const w = await member(a, 'Ben', { settings: { notify: false } })
  const p = w.plugin as any
  p.orca = Object.create(p.orca, { settings: { value: { get: async () => { if (s.fail) throw new Error('no'); return { notify: s.notify } } } } })
  await sends(a, w)
  await until(() => w.plugin.mail.toHand().length === 1)
  await quiet()
  assert.deepEqual(w.shown(), [])
  s.fail = false
  s.notify = true
  await sends(a, w)
  await until(() => w.shown().length === 1)
  s.fail = true
  await w.pass(5_000)
  await sends(a, w)
  await until(() => w.shown().length === 2, 'the last answer holds')
})

test('an erased team is in no later notification, and the item is told again when Orca did not take it', async () => {
  const a = await acme()
  let fail = false
  const taken: any[] = []
  const w = await member(a, 'Ben', { results: { 'statusBar.update': (x: any) => { if (fail) throw new Error('no'); taken.push(x); return { ok: true } } } })
  await sends(a, w)
  await until(() => w.shown().length === 1)
  await sends(a, w)
  await until(() => w.plugin.mail.toHand().length === 2 && taken.at(-1)?.text === '2')
  fail = true
  await w.plugin.erase()
  await quiet()
  await w.pass(5_000)
  assert.equal(w.shown().length, 1)
  fail = false
  await until(() => w.timers.some((t) => t.ms === MINUTE))
  await w.pass(MINUTE)
  await until(() => taken.at(-1)?.text === 'Messages')
  assert.equal(w.timers.filter((t) => t.ms === MINUTE).length, 0)
})

test('a second Orca serves its agents once the first one ended', async () => {
  const a = await acme()
  const w = await member(a)
  await setUp(w)
  const { storage, secrets } = kept(w)
  const second = await orca({ home: w.home, storage, secrets })
  await until(() => second.plugin.channel()?.state === 'other')
  await w.stop()
  await second.pass(HOUR)
  await until(() => second.plugin.channel()?.state === 'ours')
})

test('entering at once, while the plugin still starts', async () => {
  const a = await acme()
  setServiceForTests(a.s.url)
  const { code } = await invitation(a.g, a.ana)
  const w = await orca()
  assert.equal(await w.plugin.join({ code, name: 'Ben', label: 'Computer 1' }), 'in')
})

test('an erase that the key store or the disk did not take is ended by itself, and the team does not come back', async () => {
  for (const no of ['locked at the start', 'a write in doubt', 'the names', 'the mark'] as const) {
    const a = await acme()
    const first = await member(a)
    const { storage, secrets } = kept(first)
    await first.stop()
    const lock = { on: no === 'locked at the start', keys: false, mark: false }
    const secret = { value: secrets.machine as string | null }
    const disk = new Map<string, unknown>(Object.entries(storage))
    const locked = () => { if (lock.on) throw new Error('no') }
    const w = await orca({ home: first.home, results: {
      'secrets.get': () => { locked(); return { value: secret.value } }, 'secrets.set': ({ value }: any) => { locked(); secret.value = value; return { ok: true } },
      'secrets.delete': () => { locked(); secret.value = null; return { ok: true } },
      'storage.keys': () => { if (lock.keys) throw new Error('no'); return { keys: [...disk.keys()] } },
      'storage.get': ({ key }: any) => ({ value: disk.get(key) ?? null }), 'storage.delete': ({ key }: any) => { disk.delete(key); return { ok: true } },
      'storage.set': ({ key, value }: any) => { if (lock.mark && key === 'erasing') throw new Error('no'); disk.set(key, value); return { ok: true } },
    } })
    if (no === 'locked at the start') await until(() => w.plugin.vault.state() === 'locked')
    else await until(() => w.plugin.connection.line().state === 'ready', no)
    lock.keys = no === 'the names'
    lock.mark = no === 'the mark'
    if (no === 'a write in doubt') {
      lock.on = true
      await assert.rejects(w.plugin.vault.keep((s) => ({ ...s })))
    }
    const { logins } = a.s
    await assert.rejects(w.plugin.erase(), no)
    if (no === 'a write in doubt') assert.equal(typeof disk.get('erasing'), 'string', 'the key that it held has a name')
    Object.assign(lock, { on: false, keys: false, mark: false })
    await until(() => w.timers.some((t) => t.ms === MINUTE))
    await w.pass(MINUTE)
    await until(() => clean(w), no)
    assert.deepEqual([secret.value, [...disk.keys()], a.s.logins], [null, [], logins], no)
    // It was that one's: the next team stays
    await enter(a, w, 'Cat')
    await w.plugin.retry()
    assert.equal(w.plugin.entering.inTeam(), true, no)
    await endWorlds()
  }
})

test('entering after a refused code, while the storage is still read', async () => {
  const a = await acme()
  setServiceForTests(a.s.url)
  const first = await orca()
  const closed = await invitation(a.g, a.ana)
  await a.t.keep(await a.t.signed('invite-revoked', a.ana, { invite: closed.id }))
  await assert.rejects(first.plugin.join({ code: closed.code, name: 'Ben', label: 'Computer 1' }), { code: 'invite_closed' })
  await quiet()
  const { storage, secrets } = kept(first)
  await first.stop()
  assert.equal(JSON.parse(secrets.machine).team, null)
  const disk = new Map<string, unknown>(Object.entries(storage))
  const { code } = await invitation(a.g, a.ana)
  const w = await orca({ home: first.home, secrets, storage, results: {
    'storage.get': async ({ key }: any) => (await quiet(20), { value: disk.get(key) ?? null }), 'storage.keys': () => ({ keys: [...disk.keys()] }),
    'storage.set': ({ key, value }: any) => { disk.set(key, value); return { ok: true } }, 'storage.delete': ({ key }: any) => { disk.delete(key); return { ok: true } },
  } })
  const again = w.plugin.retry()
  assert.equal(await w.plugin.join({ code, name: 'Ben', label: 'Computer 1' }), 'in')
  await again
})

test('an unsigned word while an entry waits, or while the key store is locked: another connection is made all the same', async () => {
  for (const locked of [false, true]) {
    const a = await acme()
    setServiceForTests(a.s.url)
    const lock = { on: false }
    const secret = { value: null as string | null }
    const w = await orca({ results: {
      'secrets.get': () => ({ value: secret.value }), 'secrets.set': ({ value }: any) => { if (lock.on) throw new Error('no'); secret.value = value; return { ok: true } },
    } })
    const { code } = await invitation(a.g, a.ana)
    if (!locked) a.g.before = async (f) => { if (f.type === 'keys-stored') throw new ServiceError('internal') }
    void w.plugin.join({ code, name: 'Ben', label: 'Computer 1' }).catch(() => {})
    await until(() => a.t.state.persons.length === 2 && w.plugin.team.me().person)
    if (locked) await until(() => w.plugin.connection.line().state === 'ready')
    a.s.says = 'removed'
    a.s.drop()
    await until(() => w.plugin.connection.line().why === 'removed')
    await quiet()
    if (locked) {
      lock.on = true
      await assert.rejects(w.plugin.vault.keep((s) => ({ ...s })))
    }
    await w.pass(FIVE_MINUTES)
    await quiet()
    lock.on = false
    a.s.says = null
    a.g.before = async () => {}
    if (locked) await w.pass(MINUTE)
    else await w.pass(FIVE_MINUTES)
    await until(() => w.plugin.connection.line().state === 'ready' && w.plugin.entering.waiting() === null, String(locked))
    await endWorlds()
  }
})

/** A key store and a disk that a test makes fail */
function faulty(from: { storage?: any; secrets?: any } = {}) {
  const f = { secret: (from.secrets?.machine ?? null) as string | null, disk: new Map<string, unknown>(Object.entries(from.storage ?? {})), keys: false, unmark: false, deletes: 0 }
  const results = {
    'secrets.get': () => ({ value: f.secret }), 'secrets.set': ({ value }: any) => { f.secret = value; return { ok: true } },
    'secrets.delete': () => { f.deletes++; f.secret = null; return { ok: true } },
    'storage.keys': () => { if (f.keys) throw new Error('no'); return { keys: [...f.disk.keys()] } }, 'storage.get': ({ key }: any) => ({ value: f.disk.get(key) ?? null }),
    'storage.set': ({ key, value }: any) => { f.disk.set(key, value); return { ok: true } },
    'storage.delete': ({ key }: any) => { if (f.unmark && key === 'erasing') throw new Error('no'); f.disk.delete(key); return { ok: true } },
  }
  return Object.assign(f, { results })
}

test('entering after an erase that failed: the erase ends first, and the team entered stays', async () => {
  const a = await acme()
  setServiceForTests(a.s.url)
  const f = faulty()
  const w = await orca({ results: f.results })
  f.keys = true
  await assert.rejects(w.plugin.erase())
  const early = await invitation(a.g, a.ana)
  await assert.rejects(w.plugin.join({ code: early.code, name: 'Ben', label: 'Computer 1' }))
  assert.equal(a.t.state.persons.length, 1, 'the invitation was not used')
  f.keys = false
  assert.equal(await w.plugin.join({ code: early.code, name: 'Ben', label: 'Computer 1' }), 'in')
  for (let n = 0; n < 3; n++) await w.pass(MINUTE)
  await w.plugin.retry()
  assert.equal(w.plugin.entering.inTeam(), true)
})

test('an erase while a join is on its way: that computer is not dialled again', async () => {
  const a = await acme()
  setServiceForTests(a.s.url)
  const w = await orca()
  const { code } = await invitation(a.g, a.ana)
  let stored = false
  a.g.after = async (f) => { if (f.type === 'append') { stored = true; await new Promise(() => {}) } }
  const press = w.plugin.join({ code, name: 'Ben', label: 'Computer 1' }).then(() => 'in', (e) => e.code)
  await until(() => stored)
  await w.plugin.erase()
  const { logins } = a.s
  assert.equal(await press, 'lost')
  a.g.after = async () => {}
  await quiet(150)
  assert.deepEqual([a.s.logins, w.plugin.connection.line().state, w.plugin.vault.state()], [logins, 'off', 'none'])
})

test('an erase made again leaves a key that is not the one it was for', async () => {
  const a = await acme()
  const f = faulty()
  const w = await member(a, 'Ben', { results: f.results })
  const other = JSON.stringify({ ...JSON.parse(f.secret!), storage: P.toB64(P.randomBytes(32)) })
  f.unmark = true
  await assert.rejects(w.plugin.erase())
  assert.equal(f.secret, null)
  f.secret = other
  f.unmark = false
  await until(() => w.timers.some((t) => t.ms === MINUTE))
  await w.pass(MINUTE)
  await until(() => !f.disk.has('erasing'))
  assert.deepEqual([f.secret, f.deletes], [other, 1])
})

test('an erase while a creation is being written: its code is not used', async () => {
  const a = await acme()
  setServiceForTests(a.s.url)
  const f = faulty()
  let go = () => {}
  let [held, writes] = [false, 0]
  const set = f.results['storage.set']
  const w = await orca({ results: { ...f.results, 'storage.set': async (p: any) => {
    // Two of them keep the press, and the third says that it is about to be posted
    if (/^pending/.test(p.key) && ++writes === 3) {
      held = true
      await new Promise<void>((r) => (go = r))
    }
    return set(p)
  } } })
  const code = await P.writeCode({ kind: 'team', secret: P.randomBytes(32) })
  const press = w.plugin.create({ code, teamName: 'first', name: 'Ben', label: 'Computer 1' }).then(() => 'in', (e) => e.code)
  await until(() => held)
  const erase = w.plugin.erase()
  await quiet(20)
  go()
  await erase
  assert.notEqual(await press, 'in')
  await quiet(50)
  assert.equal(a.g.posts.length, 0)
})

test('an erase, then a press to enter, then an erase: the last one counts', async () => {
  const a = await acme()
  const w = await member(a, 'Ben')
  const { code } = await invitation(a.g, a.ana)
  const first = w.plugin.erase()
  const press = w.plugin.join({ code, name: 'Cat', label: 'Computer 1' }).then(() => 'in', (e) => e.code)
  await Promise.all([first, w.plugin.erase(), press])
  await quiet(50)
  assert.deepEqual([w.plugin.entering.inTeam(), w.plugin.vault.state()], [false, 'none'])
})

test('a signed deletion that comes while a press to erase waits: the press is over, and the copy goes at once', async () => {
  const a = await acme()
  const w = await member(a, 'Ben')
  const p = w.plugin as any
  let open = () => {}
  void p.turn.run(() => new Promise<void>((r) => (open = r)))
  const press = w.plugin.erase(() => false).then(() => 'done', (e: any) => e.why ?? e.message)
  await deleted(a)
  await until(() => w.plugin.team.gone()?.how === 'deleted')
  open()
  assert.notEqual(await press, 'done')
  await until(() => clean(w))
})

test('a signed deletion seen again after a press to enter: what is entered is not erased', async () => {
  const a = await acme()
  const w = await member(a, 'Ben')
  const p = w.plugin as any
  const erased = p.erased.bind(p)
  let erases = 0
  p.erased = () => { erases++; return erased() }
  let open = () => {}
  void p.turn.run(() => new Promise<void>((r) => (open = r)))
  await deleted(a)
  await until(() => p.erasing !== null)
  const press = w.plugin.join({ code: 'no code', name: 'Ben', label: 'Computer 1' }).catch(() => {})
  assert.equal(p.settle(), true)
  open()
  await press
  await until(() => clean(w))
  await quiet(50)
  assert.equal(erases, 1)
})
