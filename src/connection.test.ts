import '../test-support/no-network'
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { fakeServer, hello, READY, welcome, type Peer } from '../test-support/fake-server'
import { FRAME_BYTES, hostOf, randomBytes, signKey, toB64, verifyPayload } from '../protocol/index'
import { TeamClock } from './clock'
import { Connection, post, ServiceError, setTimersForTests, type Ask, type Hello, type Line, type Login } from './connection'
import { service, SERVICE, setServiceForTests } from './service'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
  setServiceForTests('none')
  setTimersForTests(null)
})

/** Time that passes only when a test says so. Sockets stay real. */
function handTimers() {
  const w = { now: 0, chance: 1, set: [] as { at: number; ms: number; run: () => void }[] }
  setTimersForTests({
    after(ms, run) {
      const t = { at: w.now + ms, ms, run }
      w.set.push(t)
      return () => void (w.set = w.set.filter((x) => x !== t))
    },
    random: () => w.chance,
  })
  return {
    w,
    pass(ms: number) {
      const until = w.now + ms
      for (;;) {
        const next = w.set.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0]
        if (!next) break
        w.now = next.at
        w.set = w.set.filter((t) => t !== next)
        next.run()
      }
      w.now = until
    },
  }
}
async function until(right: () => unknown, what = right.toString()) {
  for (let i = 0; i < 400; i++) {
    if (right()) return
    await new Promise((r) => setTimeout(r, 5))
  }
  assert.fail('never: ' + what)
}

const TEAM = toB64(randomBytes(32))
const ID = toB64(randomBytes(16))
const SIGN = await signKey(randomBytes(32))
const LOGIN: Login = { team: TEAM, role: 'machine', id: ID, key: SIGN }

async function setup(
  scripts: ((p: Peer) => Promise<unknown>)[],
  o: { who?: Login | null; line?: (l: Line, c: Connection) => void; hello?: (h: Hello) => void; ready?: (c: Connection) => Promise<void>; event?: (e: any, c: Connection) => Promise<void> } = {}
) {
  const server = await fakeServer(scripts)
  setServiceForTests(server.url)
  const lines: Line[] = []
  const events: number[] = []
  const clock = new TeamClock({ get: () => null, put: async () => {} }, () => 0)
  const c: Connection = new Connection(o.who === undefined ? LOGIN : o.who, {
    hello: (h) => o.hello?.(h),
    ready: async () => o.ready?.(c),
    event: async (e) => {
      await o.event?.(e, c)
      events.push(e.event)
    },
    line: (l) => {
      lines.push(l)
      o.line?.(l, c)
    },
  }, clock)
  cleanups.push(server.stop, () => c.stop())
  c.start()
  const state = (s: Line['state'], why?: Line['why']) => until(() => c.line().state === s && (why === undefined || c.line().why === why), `${s} ${why}`)
  return { c, server, lines, events, clock, state }
}
const MINUTE = 60_000
const deleted = (event: number) => ({ type: 'event', event, kind: 'deleted', id: ID })
const lostOnes = (p: Promise<unknown>) => p.then(() => 'answered', (e) => (e instanceof ServiceError ? [e.code, e.retryAfter, e.message.includes('MARKER')] : e))

test('the address is the one that the user chose, and it is the one in use when a test names no other', () => {
  assert.equal(SERVICE, 'wss://relay.craftar.dev')
  setServiceForTests(null)
  assert.equal(service(), SERVICE)
})

test('with no address nothing is ever dialled, and a test can name this computer only', async () => {
  assert.equal(service(), null)
  for (const url of ['wss://acme.example', 'ws://acme.example:80', 'ws://127.0.0.1', 'ws://127.0.0.1:80/x', 'ws://127.0.0.1:80@acme.example']) assert.throws(() => setServiceForTests(url), url)
  const c = new Connection(LOGIN, { hello() {}, async ready() {}, async event() {}, line() {} }, new TeamClock({ get: () => null, async put() {} }, () => 0))
  c.start()
  assert.deepEqual(c.line(), { state: 'off', why: null })
  assert.deepEqual(await lostOnes(c.ask({ type: 'machines' }, 'machines')), ['lost', null, false])
  assert.deepEqual(await lostOnes(post('/v1/owner-codes', { code: 'x' })), ['lost', null, false])
})

test('it signs the nonce and the host it dialled, and is ready once the owner has read the log', async () => {
  let auth: any
  let go = () => {}
  const read = new Promise<void>((r) => (go = r))
  const hi = hello()
  const s = await setup([async (p) => {
    assert.equal(p.path, `/v1/teams/${TEAM}`)
    p.send(hi)
    auth = await p.next()
    p.send(READY)
  }], { ready: () => read })
  await s.state('reading')
  assert.equal(auth.type, 'auth')
  await verifyPayload('auth', SIGN.pub, { payload: auth.payload, sig: auth.sig })
  const payload = JSON.parse(Buffer.from(auth.payload, 'base64url').toString())
  assert.deepEqual(payload, { v: 1, nonce: hi.nonce, team: TEAM, host: hostOf(s.server.url), role: 'machine', id: ID })
  assert.equal(s.clock.now(), hi.time)
  go()
  await s.state('ready')
  assert.deepEqual(s.lines.map((l) => l.state), ['connecting', 'reading', 'ready'])
  assert.deepEqual(s.server.w.failed, [])
})

test('no team yet: nothing is dialled until there is somebody to connect as', async () => {
  const s = await setup([welcome], { who: null })
  assert.equal(s.c.line().state, 'off')
  assert.equal(s.server.w.connections, 0)
  s.c.as(LOGIN)
  await s.state('ready')
  s.c.as(null)
  assert.equal(s.c.line().state, 'off')
})

test('each question gets the answer with its number, in any order, and an error is its own', async () => {
  const s = await setup([async (p) => {
    await welcome(p)
    const [a, b, c] = [await p.next(), await p.next(), await p.next()]
    p.send({ type: 'error', n: c.n, code: 'rate_limited', retryAfter: 7 })
    p.send({ type: 'count', n: b.n, count: 3 })
    p.send({ type: 'machines', n: a.n, machines: [] })
  }])
  await s.state('ready')
  const all = await Promise.all([s.c.ask({ type: 'machines' }, 'machines'), s.c.ask({ type: 'retention-preview', days: 30 }, 'count'), lostOnes(s.c.ask({ type: 'machines' }, 'machines'))])
  assert.deepEqual([all[0].machines, all[1].count, all[2]], [[], 3, ['rate_limited', 7, false]])
  assert.equal(s.c.line().state, 'ready')
})

test('a question with the fields of another does not compile', () => {
  const right: Ask[] = [{ type: 'log', after: 0 }, { type: 'sync', after: 1 }, { type: 'ack', ids: [] }, { type: 'delete', id: ID }, { type: 'history' }, { type: 'keys-stored' }]
  // @ts-expect-error a delete has no `after`
  const wrong: Ask = { type: 'delete', after: 1 }
  // @ts-expect-error the number is the connection's
  const numbered: Ask = { type: 'machines', n: 1 }
  // @ts-expect-error nobody asks to sign in
  const auth: Ask = { type: 'auth', payload: '', sig: '' }
  assert.equal(right.length + [wrong, numbered, auth].length, 9)
})

test('events keep their order behind a slow handler and behind the reading of the log, and a handler may ask', async () => {
  let go = () => {}
  const read = new Promise<void>((r) => (go = r))
  const s = await setup([async (p) => {
    await welcome(p)
    for (const n of [1, 2, 3]) p.send(deleted(n))
    for (;;) p.send({ type: 'ok', n: (await p.next()).n })
  }], { ready: () => read, event: async (e, c) => {
    if (e.event === 1) await new Promise((r) => setTimeout(r, 30))
    await c.ask({ type: 'ack', ids: [ID] }, 'ok')
  } })
  await s.state('reading')
  await new Promise((r) => setTimeout(r, 40))
  assert.deepEqual(s.events, [])
  go()
  await until(() => s.events.length === 3)
  assert.deepEqual(s.events, [1, 2, 3])
})

test('a handler that fails ends the connection, so that the event comes again', async () => {
  const time = handTimers()
  let fails = true
  const s = await setup([async (p) => { await welcome(p); p.send(deleted(1)); p.send(deleted(2)) }], {
    event: async () => { if (fails) { fails = false; throw new Error('MARKER') } },
  })
  await s.state('offline', 'lost')
  assert.deepEqual(s.events, [])
  time.pass(1_000)
  await until(() => s.events.length === 2)
  assert.deepEqual(s.events, [1, 2])
})

test('what is not a frame of the service closes it as garbage, and what was asked is lost', async () => {
  const big = 'x'.repeat(FRAME_BYTES + 1 - JSON.stringify({ type: 'pad', x: '' }).length)
  const bad: [string, (p: Peer) => Promise<unknown>][] = [
    ['not JSON', async (p) => p.send('{')],
    ['an unknown type', async (p) => p.send({ type: 'acme' })],
    ['one byte too many', async (p) => p.send({ type: 'pad', x: big })],
    ['bytes', async (p) => p.binary(new Uint8Array(3))],
    ['a number nobody asked', async (p) => p.send({ type: 'ok', n: 99 })],
    ['an error to a number nobody asked', async (p) => p.send({ type: 'error', n: 99, code: 'invalid' })],
    ['another kind of answer', async (p) => p.send({ type: 'count', n: (await p.next()).n, count: 1 })],
    ['a second hello', async (p) => p.send(hello())],
    ['a second ready', async (p) => p.send(READY)],
  ]
  handTimers()
  for (const [what, then] of bad) {
    const s = await setup([async (p) => { await welcome(p); await then(p) }], { ready: async (c) => void c.ask({ type: 'machines' }, 'machines').catch(() => {}) })
    await s.state('offline', 'garbage').catch(() => assert.fail(what))
    assert.deepEqual(await lostOnes(s.c.ask({ type: 'machines' }, 'machines')), ['lost', null, false], what)
  }
  for (const first of [READY, deleted(1), { type: 'ok', n: 1 }]) {
    const s = await setup([async (p) => p.send(first)])
    await s.state('offline', 'garbage')
  }
  const s = await setup([async (p) => { p.send(hello()); await p.next(); p.send(deleted(1)) }])
  await s.state('offline', 'garbage')
})

test('what was asked is lost when the connection is, and never waits', async () => {
  handTimers()
  const s = await setup([async (p) => { await welcome(p); await p.next(); p.drop() }])
  await s.state('ready')
  assert.deepEqual(await lostOnes(s.c.ask({ type: 'machines' }, 'machines')), ['lost', null, false])
  await s.state('offline', 'lost')
})

test('ten bad frames in a row, each right after ready: the waits grow to a minute and never start again', async () => {
  const time = handTimers()
  const s = await setup([async (p) => { await welcome(p); p.send('{') }])
  const waits: number[] = []
  for (let i = 0; i < 10; i++) {
    await s.state('offline', 'garbage')
    assert.equal(time.w.set.length, 1)
    waits.push(time.w.set[0].ms)
    time.pass(time.w.set[0].ms)
    assert.equal(s.c.line().state, 'connecting')
  }
  assert.deepEqual(waits, [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000, 60_000])
})

test('a whole minute connected starts the waits over, and less does not', async () => {
  const time = handTimers()
  const peers: Peer[] = []
  const s = await setup([async (p) => { peers.push(p); await welcome(p) }])
  const again = async (connected: number) => {
    await s.state('ready')
    for (let left = connected; left > 0; left -= 10_000) {
      time.pass(Math.min(left, 10_000))
      await new Promise((r) => setTimeout(r, 5))
    }
    peers.at(-1)!.drop()
    await s.state('offline', 'lost')
    const [{ ms }] = time.w.set
    time.pass(ms)
    return ms
  }
  assert.deepEqual([await again(1_000), await again(59_000), await again(61_000), await again(0)], [1_000, 2_000, 1_000, 2_000])
})

test('the wait is a random part, so that a team does not come back at once', async () => {
  const time = handTimers()
  time.w.chance = 0.25
  const s = await setup([async (p) => p.drop()])
  await s.state('offline')
  assert.equal(time.w.set[0].ms, 250)
  time.pass(250)
  await s.state('offline')
  assert.equal(time.w.set[0].ms, 1_250, 'then between a half and the whole of the longest')
})

test('a socket that says nothing is noticed when two pings have no answer', async () => {
  const time = handTimers()
  const s = await setup([welcome])
  await s.state('ready')
  time.pass(30_000)
  await until(() => s.server.w.pings === 1)
  await new Promise((r) => setTimeout(r, 10))
  s.server.w.pongs = false
  time.pass(60_000)
  assert.equal(s.c.line().state, 'ready')
  time.pass(30_000)
  await s.state('offline', 'lost')
})

test('a service that never says hello, never answers the signature or never answers a question is left', async () => {
  const time = handTimers()
  for (const script of [async () => {}, async (p: Peer) => p.send(hello())]) {
    const s = await setup([script])
    await until(() => s.server.w.connections === 1)
    await new Promise((r) => setTimeout(r, 20))
    time.pass(30_000)
    await s.state('offline', 'lost')
    s.c.stop()
  }
  const s = await setup([welcome])
  await s.state('ready')
  const asked = lostOnes(s.c.ask({ type: 'machines' }, 'machines'))
  time.pass(29_000)
  await until(() => s.server.w.pings === 0)
  time.pass(1_000)
  await until(() => s.server.w.pings === 1)
  await new Promise((r) => setTimeout(r, 10))
  time.pass(29_000)
  assert.equal(s.c.line().state, 'ready')
  time.pass(1_000)
  assert.deepEqual(await asked, ['lost', null, false])
  await s.state('offline', 'lost')
})

test('which errors are tried again, and which wait for the owner', async () => {
  const time = handTimers()
  for (const [code, again] of [
    ['restoring', true], ['internal', true], ['rate_limited', true],
    ['unsupported_version', false], ['unauthenticated', false], ['not_found', false], ['invite_closed', false], ['code_invalid', false], ['forbidden', false],
  ] as const) {
    const s = await setup([async (p) => { p.send(hello()); if (code !== 'restoring') await p.next(); p.send({ type: 'error', code, ...(code === 'rate_limited' ? { retryAfter: 90 } : {}) }); p.close() }])
    await s.state('offline', code)
    await until(() => time.w.set.length === 1, code)
    if (again) assert.equal(time.w.set[0].ms, code === 'rate_limited' ? 90_000 : 1_000)
    await new Promise((r) => setTimeout(r, 10))
    const { until: at, ...said } = s.c.line()
    assert.deepEqual(said, { state: 'offline', why: code })
    assert.ok(code === 'rate_limited' ? Math.abs(at! - Date.now() - 90_000) < 2_000 : at === undefined, 'the time it asked for')
    if (!again) {
      time.pass(MINUTE)
      assert.deepEqual([s.c.line().state, time.w.set.length], ['offline', 0], 'by itself never')
      s.c.start()
      assert.equal(s.c.line().state, 'connecting', 'the owner may try again')
    }
    s.c.stop()
    time.pass(24 * 60 * MINUTE)
    assert.deepEqual([s.c.line().state, time.w.set.length], ['off', 0])
  }
})

test('a wait longer than a timer can hold is still a wait', async () => {
  const time = handTimers()
  const s = await setup([async (p) => { p.send(hello()); p.send({ type: 'error', code: 'rate_limited', retryAfter: Number.MAX_SAFE_INTEGER }) }])
  await s.state('offline', 'rate_limited')
  assert.equal(time.w.set[0].ms, 24 * 3_600_000)
})

test('a service with no version of ours is not signed to', async () => {
  handTimers()
  let signed = false
  const s = await setup([async (p) => { p.send(hello({ versions: [2] })); await p.next(); signed = true }])
  await s.state('offline', 'unsupported_version')
  assert.equal(signed, false)
})

test('removed, or the team deleted: the log can still be read, and is, until the owner stops', async () => {
  const time = handTimers()
  for (const code of ['removed', 'team_deleted']) for (const early of [true, false]) {
    const peers: Peer[] = []
    const s = await setup([async (p) => {
      peers.push(p)
      if (early) { p.send(hello()); await p.next() } else await welcome(p)
      p.send({ type: 'error', code })
      p.send({ type: 'records', n: (await p.next()).n, records: [], more: false })
    }])
    await s.state('offline', code as Line['why'])
    assert.equal((await s.c.ask({ type: 'log', after: 0 }, 'records')).more, false)
    peers[0].close()
    await peers[0].closed
    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(s.c.line(), { state: 'offline', why: code })
    // Until the owner has read the record that says so, a cut is only a cut
    time.pass(1_000)
    await until(() => peers.length === 2)
    await s.state('offline', code as Line['why'])
    s.c.stop()
    time.pass(MINUTE)
    assert.equal(peers.length, 2)
  }
})

test('after a join the service closes, and the same object connects as the new machine', async () => {
  const time = handTimers()
  const roles: string[] = []
  const role = async (p: Peer) => JSON.parse(Buffer.from((await welcome(p)).payload, 'base64url').toString()).role
  const s = await setup([
    async (p) => { roles.push(await role(p)); p.send({ type: 'ok', n: (await p.next()).n, seq: 2 }); p.close(1000) },
    async (p) => void roles.push(await role(p)),
  ], { who: { ...LOGIN, role: 'invite' } })
  await s.state('ready')
  await s.c.ask({ type: 'append', record: { payload: 'x', sig: 'x' } }, 'ok')
  await s.state('offline')
  assert.deepEqual([s.c.line().why, time.w.set.length], [null, 0])
  s.c.as(LOGIN)
  await s.state('ready')
  assert.deepEqual(roles, ['invite', 'machine'])
})

test('changed or stopped in the middle, the earlier socket says nothing more', async () => {
  handTimers()
  const peers: Peer[] = []
  const s = await setup([async (p) => { peers.push(p); await welcome(p) }])
  await s.state('ready')
  const asked = lostOnes(s.c.ask({ type: 'machines' }, 'machines'))
  s.c.as({ ...LOGIN })
  assert.deepEqual(await asked, ['lost', null, false])
  peers[0].send(deleted(1))
  await s.state('ready')
  s.c.stop()
  await Promise.all(peers.map((p) => p.closed))
  assert.deepEqual(s.events, [])
  assert.deepEqual(s.c.line(), { state: 'off', why: null })
  assert.equal(s.server.w.connections, 2)
})

test('a call: its answer, its error, and anything else is lost', async () => {
  const cases: [number, string | object, unknown][] = [
    [200, { team: TEAM }, 'answered'],
    [403, { type: 'error', code: 'code_invalid' }, ['code_invalid', null, false]],
    [429, { type: 'error', code: 'rate_limited', retryAfter: 3 }, ['rate_limited', 3, false]],
    [200, { team: 'MARKER' }, ['lost', null, false]],
    [200, { type: 'error', code: 'internal' }, ['lost', null, false]],
    [500, 'MARKER', ['lost', null, false]],
    [400, { type: 'hello' }, ['lost', null, false]],
    [200, JSON.stringify({ team: TEAM }).padEnd(FRAME_BYTES + 1), ['lost', null, false]],
  ]
  let at = 0
  const seen: string[] = []
  const server = await fakeServer([], (req, body, res) => {
    seen.push(`${req.method} ${req.url} ${req.headers['content-type']} ${body}`)
    const [status, said] = cases[at]
    res.writeHead(status).end(typeof said === 'string' ? said : JSON.stringify(said))
  })
  cleanups.push(server.stop)
  setServiceForTests(server.url)
  for (; at < cases.length; at++) assert.deepEqual(await lostOnes(post('/v1/owner-codes', { code: 'c' })), cases[at][2], String(at))
  assert.equal(seen[0], 'POST /v1/owner-codes application/json {"code":"c"}')
})

test('an error page in place of the service is a lost connection, tried again until the service is back', async () => {
  const time = handTimers()
  const page = '<html>Error 1027 MARKER</html>'
  const s = await setup([welcome])
  await s.state('ready')
  s.c.stop()
  s.server.w.refuses = `HTTP/1.1 429 Too Many Requests\r\ncontent-type: text/html\r\ncontent-length: ${page.length}\r\nconnection: close\r\n\r\n${page}`
  s.c.start()
  for (let i = 0; i < 3; i++) {
    await s.state('offline', 'lost')
    time.pass(MINUTE)
  }
  s.server.w.refuses = null
  await until(() => { time.pass(MINUTE); return s.c.line().state === 'ready' })
  const calls = await fakeServer([], (_req, _body, res) => res.writeHead(429, { 'content-type': 'text/html' }).end(page))
  cleanups.push(calls.stop)
  setServiceForTests(calls.url)
  assert.deepEqual(await lostOnes(post('/v1/teams', {})), ['lost', null, false])
})

test('a redirect is not followed, and a call that never ends is left', async () => {
  const time = handTimers()
  let reached = 0
  const server = await fakeServer([], (req, _body, res) => {
    if (req.url === '/other') reached++
    if (reached === 0 && req.url === '/v1/teams') res.writeHead(307, { location: '/other' }).end()
  })
  cleanups.push(server.stop)
  setServiceForTests(server.url)
  assert.deepEqual(await lostOnes(post('/v1/teams', {})), ['lost', null, false])
  const waiting = lostOnes(post('/v1/owner-codes', {}))
  await new Promise((r) => setTimeout(r, 20))
  time.pass(60_000)
  assert.deepEqual(await waiting, ['lost', null, false])
  assert.equal(reached, 0)
})


test('events that a slow disk cannot take end the connection, and do not fill the memory', async () => {
  handTimers()
  let go = () => {}
  const disk = new Promise<void>((r) => (go = r))
  const big = { type: 'event', event: 1, kind: 'message', message: { payload: 'x'.repeat(FRAME_BYTES - 300), sig: 's' }, receivedAt: '2026-01-01T00:00:00Z' }
  const s = await setup([async (p) => { await welcome(p); for (let i = 0; i < 34; i++) p.send(big) }], { event: () => disk })
  await s.state('offline', 'lost')
  assert.deepEqual(s.events, [])
  go()
})

const pause = (ms = 20) => new Promise((r) => setTimeout(r, ms))

test('stopped, or changed, by the owner while it is told of a change: that holds', async () => {
  const time = handTimers()
  for (const at of ['offline', 'connecting', 'reading'] as const) {
    let once = true
    const s = await setup([async (p) => { await welcome(p); await pause(5); p.drop() }], { line: (l, c) => { if (l.state === at && once) { once = false; c.stop() } } })
    await until(() => !once)
    time.pass(MINUTE)
    await pause()
    assert.deepEqual([s.c.line(), time.w.set.length], [{ state: 'off', why: null }, 0], at)
    assert.equal(s.lines.at(-1)?.state, 'off')
    await until(() => s.server.w.open() === 0)
  }
  let once = true
  const s = await setup([async (p) => { await welcome(p); await pause(5); p.drop() }, welcome], { line: (l, c) => { if (l.state === 'offline' && once) { once = false; c.as({ ...LOGIN }) } } })
  await until(() => !once)
  time.pass(1_000)
  await s.state('ready')
  time.pass(1_000)
  await pause()
  assert.deepEqual([s.c.line().state, s.server.w.connections], ['ready', 2])
})

test('a handler of the earlier connection ends before the next one is dialled, and what it asks is lost', async () => {
  const time = handTimers()
  for (const how of ['as', 'cut', 'stop'] as const) {
    let go = () => {}
    const disk = new Promise<void>((r) => (go = r))
    const [asked, got, order]: [unknown[], unknown[], string[]] = [[], [], []]
    let peer!: Peer
    const s = await setup([
      async (p) => { peer = p; await welcome(p); p.send(deleted(1)); p.send(deleted(2)) },
      async (p) => { order.push('dialled'); await welcome(p); for (;;) got.push(await p.next()) },
    ], { event: async (e, c) => {
      order.push('start ' + e.event)
      await disk
      asked.push(await lostOnes(c.ask({ type: 'ack', ids: [ID] }, 'ok')))
      order.push('end ' + e.event)
    } })
    await until(() => order.length === 1)
    let stopped = false
    if (how === 'as') s.c.as({ ...LOGIN })
    if (how === 'stop') { s.c.stop(); void s.c.idle().then(() => (stopped = true)) }
    if (how === 'cut') { peer.drop(); await s.state('offline'); time.pass(1_000) }
    await pause()
    assert.deepEqual([order, stopped], [['start 1'], false], how)
    go()
    if (how === 'stop') await until(() => stopped)
    else await s.state('ready')
    await pause()
    assert.deepEqual([asked, got], [[['lost', null, false]], []])
    assert.deepEqual(order, how === 'stop' ? ['start 1', 'end 1'] : ['start 1', 'end 1', 'dialled'])
    s.c.stop()
  }
})

test('an error to nobody: what was refused before its number was read ends nothing', async () => {
  handTimers()
  let peer!: Peer
  const s = await setup([async (p) => {
    peer = p
    await welcome(p)
    const { n } = await p.next()
    p.send({ type: 'error', code: 'invalid' })
    p.send({ type: 'error', code: 'too_large' })
    p.send({ type: 'machines', n, machines: [] })
  }])
  await s.state('ready')
  assert.deepEqual((await s.c.ask({ type: 'machines' }, 'machines')).machines, [])
  assert.deepEqual(s.c.line(), { state: 'ready', why: 'too_large' })
  // A cut after it is a cut
  peer.drop()
  await s.state('offline', 'lost')
})

test('a question too large for the service is refused here, and nothing else ends', async () => {
  handTimers()
  const s = await setup([welcome])
  await s.state('ready')
  assert.deepEqual(await lostOnes(s.c.ask({ type: 'ack', ids: Array(50_000).fill(ID) }, 'ok')), ['too_large', null, false])
  assert.deepEqual(s.c.line(), { state: 'ready', why: null })
})

test('an owner that throws when it is told, or a hello it can not take, stops no reconnection', async () => {
  const time = handTimers()
  const s = await setup([async (p) => p.drop(), welcome], { line: () => { throw new Error('MARKER') } })
  await s.state('offline', 'lost')
  time.pass(1_000)
  await s.state('ready')
  const told: Hello[] = []
  const t = await setup([welcome], { hello: (h) => { told.push(h); if (told.length === 1) throw new Error('MARKER') } })
  await t.state('offline', 'lost')
  time.pass(1_000)
  await t.state('ready')
  assert.equal(told.length, 2)
})

test('a service that never ends what was closed: only so many are left open', async () => {
  const time = handTimers()
  const s = await setup([async (p) => { p.deaf(); await welcome(p); p.send('{') }])
  for (let i = 0; i < 40; i++) {
    await until(() => s.c.line().state === 'offline')
    time.pass(MINUTE)
    await pause(2)
  }
  assert.equal(s.server.w.connections, 16)
  assert.ok(time.w.set.length > 0, 'and it goes on trying')

  const t = await setup([async (p) => { await welcome(p); p.send('{') }])
  for (let i = 0; i < 20; i++) {
    await until(() => t.c.line().state === 'offline')
    time.pass(MINUTE)
    await until(() => t.server.w.connections === i + 2)
    await until(() => t.server.w.open() <= 1)
  }
})

test('neither a start nor another role gets around a wait', async () => {
  const time = handTimers()
  const s = await setup([async (p) => { p.send(hello()); p.send({ type: 'error', code: 'rate_limited', retryAfter: 90 }) }])
  await s.state('offline', 'rate_limited')
  s.c.start()
  s.c.as({ ...LOGIN, role: 'invite' })
  time.pass(89_000)
  await pause()
  assert.equal(s.server.w.connections, 1)
  time.pass(1_000)
  await until(() => s.server.w.connections === 2)

  // Between two keys that are both refused
  const t = await setup([async (p) => { p.send(hello()); await p.next(); p.send({ type: 'error', code: 'unauthenticated' }) }])
  const waits: number[] = []
  for (let i = 0; i < 4; i++) {
    await t.state('offline', 'unauthenticated')
    t.c.as({ ...LOGIN, role: i % 2 ? 'machine' : 'invite' })
    waits.push(time.w.set.at(-1)!.ms)
    time.pass(waits[i])
    await t.state('connecting')
  }
  assert.deepEqual(waits, [1_000, 2_000, 4_000, 8_000])
})

test('a close with 1000 is expected only once the join was taken', async () => {
  const time = handTimers()
  for (const [role, script, why] of [
    ['invite', async (p: Peer) => { await welcome(p); p.close(1000) }, 'lost'],
    ['invite', async (p: Peer) => { await welcome(p); p.send({ type: 'records', n: (await p.next()).n, records: [], more: false }); p.close(1000) }, 'lost'],
    ['invite', async (p: Peer) => { await welcome(p); p.send({ type: 'ok', n: (await p.next()).n }); p.close(1001) }, 'lost'],
    ['machine', async (p: Peer) => { await welcome(p); p.send({ type: 'ok', n: (await p.next()).n }); p.close(1000) }, 'lost'],
    ['recovery', async (p: Peer) => { await welcome(p); p.send({ type: 'ok', n: (await p.next()).n }); p.close(1000) }, null],
  ] as const) {
    const s = await setup([script], { who: { ...LOGIN, role } })
    await until(() => s.lines.some((l) => l.state === 'ready'))
    if (role !== 'invite' || String(script).includes('ok')) await s.c.ask({ type: 'append', record: { payload: 'x', sig: 'x' } }, 'ok').catch(() => {})
    else await s.c.ask({ type: 'log', after: 0 }, 'records').catch(() => {})
    await s.state('offline')
    assert.deepEqual([s.c.line().why, time.w.set.length], [why, why ? 1 : 0], String(script))
    s.c.stop()
    time.pass(MINUTE)
  }
})

test('many small events, or a few that would grow when read, are held by their size on the way', async () => {
  handTimers()
  let go = () => {}
  const read = new Promise<void>((r) => (go = r))
  const s = await setup([async (p) => { await welcome(p); for (let i = 0; i < 140_000; i++) p.send(deleted(i + 1)) }], { ready: () => read })
  await s.state('offline', 'lost')
  go()
  // One after the other they are no crowd
  const t = await setup([async (p) => {
    await welcome(p)
    const big = { type: 'event', event: 1, kind: 'message', message: { payload: 'x'.repeat(FRAME_BYTES - 300), sig: 's' }, receivedAt: '2026-01-01T00:00:00Z' }
    for (let i = 0; i < 40; i++) { p.send(big); p.send(deleted(2)); await until(() => t.events.length === 2 * (i + 1)) }
  }])
  await until(() => t.events.length === 80)
  assert.equal(t.c.line().state, 'ready')
})

test('what was answered has no wait left behind, and a heartbeat goes on in every connection that is open', async () => {
  const time = handTimers()
  const s = await setup([async (p) => { await welcome(p); p.send({ type: 'machines', n: (await p.next()).n, machines: [] }) }])
  await s.state('ready')
  const before = time.w.set.length
  await s.c.ask({ type: 'machines' }, 'machines')
  assert.equal(time.w.set.length, before)
  s.c.start()
  assert.deepEqual([s.server.w.connections, s.c.line().state], [1, 'ready'], 'a start of what is live does nothing')

  const t = await setup([async (p) => { p.send(hello()); await p.next(); p.send({ type: 'error', code: 'removed' }) }])
  await t.state('offline', 'removed')
  time.pass(30_000)
  await until(() => t.server.w.pings === 1)

  const u = await setup([async (p) => p.send({ type: 'error', code: 'removed' })])
  await u.state('offline', 'removed')
  await until(() => u.server.w.open() === 0, 'before any hello nothing is served, so it ends')
})

test('who comes back says so with the operator\'s code, and a key that can not sign ends as a loss', async () => {
  handTimers()
  let auth: any
  const s = await setup([async (p) => void (auth = await welcome(p))], { who: { team: TEAM, role: 'recovery', code: 'ccm1-owner.x', key: SIGN } })
  await s.state('ready')
  const { role, code, id } = JSON.parse(Buffer.from(auth.payload, 'base64url').toString())
  assert.deepEqual([role, code, id], ['recovery', 'ccm1-owner.x', undefined])
  const t = await setup([welcome], { who: { ...LOGIN, key: { pub: SIGN.pub, sign: async () => { throw new Error('MARKER') } } } })
  await t.state('offline', 'lost')
})

test('stopped while it signs: the signature does not leave', async () => {
  let go = () => {}
  const slow = new Promise<void>((r) => (go = r))
  let got: unknown = null
  const s = await setup([async (p) => { p.deaf(); p.send(hello()); got = await p.next() }], { who: { ...LOGIN, key: { pub: SIGN.pub, sign: async (d) => { await slow; return SIGN.sign(d) } } } })
  await until(() => s.clock.now() !== null)
  s.c.stop()
  go()
  await pause()
  assert.equal(got, null)
  // Nor is anything believed of what a closed socket still says
  let peer!: Peer
  const told: Hello[] = []
  const t = await setup([async (p) => { p.deaf(); peer = p }], { hello: (h) => told.push(h) })
  await until(() => peer)
  await pause()
  t.c.stop()
  peer.send(hello())
  await pause()
  assert.deepEqual([told, t.clock.now()], [[], null])
})

test('stopped inside a handler, it can be started again', async () => {
  handTimers()
  let once = true
  const s = await setup([async (p) => { await welcome(p); p.send(deleted(1)) }], { event: async (_, c) => { if (once) { once = false; c.stop() } } })
  await until(() => !once)
  await s.c.idle()
  assert.equal(s.c.line().state, 'off')
  s.c.start()
  await until(() => s.events.length === 2)
  assert.equal(s.c.line().state, 'ready')
})

test('a stop gets around no wait, and nobody to connect as is said at once', async () => {
  const time = handTimers()
  const s = await setup([async (p) => { p.send(hello()); p.send({ type: 'error', code: 'rate_limited', retryAfter: 90 }) }])
  await s.state('offline', 'rate_limited')
  s.c.as(null)
  assert.deepEqual(s.c.line(), { state: 'off', why: null })
  s.c.stop()
  s.c.as(LOGIN)
  assert.deepEqual(s.c.line(), { state: 'offline', why: 'rate_limited' }, 'it waits, and says for what')
  time.pass(89_000)
  await pause()
  assert.equal(s.server.w.connections, 1)
  time.pass(1_000)
  await until(() => s.server.w.connections === 2)
})

test('an error about one frame hides nothing: not while the log is read, nor that this computer is out, and before ready it is an end', async () => {
  handTimers()
  let go = () => {}
  const read = new Promise<void>((r) => (go = r))
  const s = await setup([async (p) => { await welcome(p); p.send({ type: 'error', code: 'invalid' }) }], { ready: () => read })
  await until(() => s.c.line().why === 'invalid')
  assert.equal(s.c.line().state, 'reading')
  go()
  const t = await setup([async (p) => { await welcome(p); p.send({ type: 'error', code: 'removed' }); p.send({ type: 'error', code: 'invalid' }); p.send({ type: 'records', n: (await p.next()).n, records: [], more: false }) }])
  await t.state('offline', 'removed')
  await t.c.ask({ type: 'log', after: 0 }, 'records')
  assert.deepEqual(t.c.line(), { state: 'offline', why: 'removed' })
  const u = await setup([async (p) => { p.send(hello()); await p.next(); p.send({ type: 'error', code: 'invalid' }) }])
  await u.state('offline', 'invalid')
})

test('the time counted is kept while it is connected, with nobody looking', async () => {
  const time = handTimers()
  const s = await setup([welcome])
  await s.state('ready')
  let looked = 0
  const real = s.clock.atLeast.bind(s.clock)
  s.clock.atLeast = () => (looked++, real())
  time.pass(30_000)
  assert.ok(looked > 0)
})

test('an answer past its size is left there, not read to its end', async () => {
  let closed = false
  const server = await fakeServer([], (_req, _body, res) => {
    res.on('close', () => (closed = true))
    res.write('x'.repeat(FRAME_BYTES + 10))
  })
  cleanups.push(server.stop)
  setServiceForTests(server.url)
  assert.deepEqual(await lostOnes(post('/v1/teams', {})), ['lost', null, false])
  await until(() => closed)
})

test('a close with 1012, for one that received too much in a minute, is a loss like any other: it connects again', async () => {
  const time = handTimers()
  const asked: number[] = []
  const s = await setup([
    async (p) => { await welcome(p); asked.push((await p.next()).after); p.close(1012) },
    async (p) => { await welcome(p); asked.push((await p.next()).after) },
  ], { ready: async (c) => { await c.ask({ type: 'sync', after: asked.length }, 'events') } })
  await s.state('offline', 'lost')
  assert.equal(time.w.set.length, 1)
  time.pass(1_000)
  await until(() => asked.length === 2)
  assert.deepEqual(asked, [0, 1])
})

test('a reading that is asked to wait goes on by itself on the same connection, and nothing else does', async () => {
  const time = handTimers()
  const asked: any[] = []
  const { server, c } = await setup([async (p) => {
    await welcome(p)
    for (;;) {
      const f = await p.next()
      asked.push([f.type, f.after ?? null])
      if (asked.length > 2 && f.type !== 'history') p.send({ type: 'events', n: f.n, events: [], upTo: 9, more: false })
      else p.send({ type: 'error', n: f.n, code: 'rate_limited', retryAfter: 7 })
    }
  }])
  await until(() => c.line().state === 'ready')
  const read = c.ask({ type: 'sync', after: 4 }, 'events')
  await until(() => asked.length === 1 && time.w.set.some((t) => t.ms === 7_000))
  time.pass(6_999)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(asked.length, 1)
  time.pass(1)
  await until(() => asked.length === 2 && time.w.set.some((t) => t.ms === 7_000))
  time.pass(7_000)
  assert.equal((await read).upTo, 9)
  assert.deepEqual([asked, server.w.connections], [[['sync', 4], ['sync', 4], ['sync', 4]], 1])
  await assert.rejects(c.ask({ type: 'history' }, 'messages'), (e) => e instanceof ServiceError && e.code === 'rate_limited' && e.retryAfter === 7)
})

test('cut while a reading waits: it is told at once', async () => {
  const time = handTimers()
  const { c } = await setup([async (p) => {
    await welcome(p)
    const f = await p.next()
    p.send({ type: 'error', n: f.n, code: 'rate_limited', retryAfter: 7 })
  }])
  await until(() => c.line().state === 'ready')
  const read = c.ask({ type: 'log', after: 0 }, 'records').then(() => 'read', (e) => e.code)
  await until(() => time.w.set.some((t) => t.ms === 7_000))
  c.stop()
  assert.equal(await read, 'lost')
  assert.ok(!time.w.set.some((t) => t.ms === 7_000))
})

test('a reading that is told to wait again and again ends, and one told to wait long is not asked before', async () => {
  const time = handTimers()
  let retryAfter = 50
  let asked = 0
  const { c } = await setup([async (p) => {
    await welcome(p)
    for (;;) {
      const f = await p.next()
      asked++
      p.send({ type: 'error', n: f.n, code: 'rate_limited', retryAfter })
    }
  }])
  await until(() => c.line().state === 'ready')
  for (const [wait, times] of [[50, 3], [110, 2], [121, 1]]) {
    retryAfter = wait
    asked = 0
    let end: any = null
    void c.ask({ type: 'log', after: 0 }, 'records').catch((e) => (end = e))
    for (let n = 1; n < times; n++) {
      const its = () => time.w.set.find((t) => t.ms === wait * 1_000)
      await until(() => asked === n && its())
      // Its wait only: the pings of these minutes are another test's
      const t = its()!
      time.w.set = time.w.set.filter((x) => x !== t)
      t.run()
    }
    await until(() => end)
    assert.deepEqual([end.code, end.retryAfter, asked], ['rate_limited', wait, times])
  }
})

test('a wait that the service gave while a connection was made ready holds for the next one', async () => {
  const time = handTimers()
  const s = await setup([async (p) => { p.send(hello()); await p.next(); p.send(READY) }], { ready: async () => { throw new ServiceError('rate_limited', 121) } })
  await s.state('offline', 'rate_limited')
  assert.ok(time.w.set.some((t) => t.ms === 121_000))
})
