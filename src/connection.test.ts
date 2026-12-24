import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { fakeServer, hello, READY, welcome, type Peer } from '../test-support/fake-server'
import { FRAME_BYTES, hostOf, randomBytes, signKey, toB64, verifyPayload } from '../protocol/index'
import { TeamClock } from './clock'
import { Connection, post, ServiceError, setTimersForTests, type Ask, type Line, type Login } from './connection'
import { service, SERVICE, setServiceForTests } from './service'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
  setServiceForTests(null)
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
  o: { who?: Login | null; ready?: (c: Connection) => Promise<void>; event?: (e: any, c: Connection) => Promise<void> } = {}
) {
  const server = await fakeServer(scripts)
  setServiceForTests(server.url)
  const lines: Line[] = []
  const events: number[] = []
  const clock = new TeamClock({ get: () => null, put: async () => {} }, () => 0)
  const c: Connection = new Connection(o.who === undefined ? LOGIN : o.who, {
    hello() {},
    ready: async () => o.ready?.(c),
    event: async (e) => {
      await o.event?.(e, c)
      events.push(e.event)
    },
    line: (l) => lines.push(l),
  }, clock)
  cleanups.push(server.stop, () => c.stop())
  c.start()
  const state = (s: Line['state'], why?: Line['why']) => until(() => c.line().state === s && (why === undefined || c.line().why === why), `${s} ${why}`)
  return { c, server, lines, events, clock, state }
}
const deleted = (event: number) => ({ type: 'event', event, kind: 'deleted', id: ID })
const lostOnes = (p: Promise<unknown>) => p.then(() => 'answered', (e) => (e instanceof ServiceError ? [e.code, e.retryAfter, e.message.includes('MARKER')] : e))

test('with no address chosen nothing is ever dialled, and a test can name this computer only', async () => {
  assert.ok(SERVICE.endsWith('.invalid'))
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
    await until(() => (time.w.set.length === 1) === again, code)
    if (again) assert.equal(time.w.set[0].ms, code === 'rate_limited' ? 90_000 : 1_000)
    await new Promise((r) => setTimeout(r, 10))
    assert.deepEqual(s.c.line(), { state: 'offline', why: code })
    if (!again) {
      // The owner may try again
      s.c.start()
      assert.equal(s.c.line().state, 'connecting')
    }
    s.c.stop()
    assert.equal(time.w.set.length, 0)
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

test('removed, or the team deleted: the log can still be read, and nothing is tried again', async () => {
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
    assert.equal(time.w.set.length, 0)
    s.c.stop()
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
    seen.push(`${req.method} ${req.url} ${body}`)
    const [status, said] = cases[at]
    res.writeHead(status).end(typeof said === 'string' ? said : JSON.stringify(said))
  })
  cleanups.push(server.stop)
  setServiceForTests(server.url)
  for (; at < cases.length; at++) assert.deepEqual(await lostOnes(post('/v1/owner-codes', { code: 'c' })), cases[at][2], String(at))
  assert.equal(seen[0], 'POST /v1/owner-codes {"code":"c"}')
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
  time.pass(30_000)
  assert.deepEqual(await waiting, ['lost', null, false])
  assert.equal(reached, 0)
})


test('events that a slow disk cannot take end the connection, and do not fill the memory', async () => {
  handTimers()
  const big = { type: 'event', event: 1, kind: 'message', message: { payload: 'x'.repeat(FRAME_BYTES - 300), sig: 's' }, receivedAt: '2026-01-01T00:00:00Z' }
  const s = await setup([async (p) => { await welcome(p); for (let i = 0; i < 34; i++) p.send(big) }], { event: () => new Promise(() => {}) })
  await s.state('offline', 'lost')
  assert.deepEqual(s.events, [])
})
