import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ACCEPTED, openChannel, PROGRAM_VERSION, proofs, type Channel } from './channel'

const NONCE = Buffer.alloc(32, 1).toString('base64url')
const QUICK = { whole: 300, hello: 200 }

function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'acme-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const run = join(dir, 'run')
  mkdirSync(run, { mode: 0o700 })
  return run
}

async function open(t: TestContext, run: string, answer = async (r: unknown) => ({ exit: 0 as const, text: JSON.stringify(r) }), times = QUICK) {
  const events: string[] = []
  const channel = await openChannel(run, answer, (e) => void events.push(e), times)
  t.after(() => channel.close())
  return { channel, events }
}

/** A raw client: what came back, line by line, until the worker closed */
class Client {
  socket: Socket
  got = ''
  closed: Promise<void>
  constructor(run: string) {
    this.socket = connect(join(run, 'worker.sock'))
    this.socket.on('data', (c) => (this.got += c))
    this.socket.on('error', () => {})
    this.closed = new Promise((r) => this.socket.on('close', () => r()))
  }
  async line(n: number): Promise<Record<string, any>> {
    for (let i = 0; i < 400 && this.got.split('\n').length <= n; i++) await new Promise((r) => setTimeout(r, 5))
    return JSON.parse(this.got.split('\n')[n - 1])
  }
  say(o: unknown): void {
    this.socket.write(JSON.stringify(o) + '\n')
  }
  /** The proof of a client that knows the secret on disk */
  async proof(run: string): Promise<string> {
    this.say({ v: 1, nonce: NONCE })
    const { nonce, mac } = await this.line(1)
    const both = proofs(readFileSync(join(run, 'secret'), 'utf8'), NONCE, nonce)
    assert.equal(mac, both.worker)
    return both.program
  }
}

async function works(run: string): Promise<void> {
  const c = new Client(run)
  c.say({ mac: await c.proof(run), request: 'still here' })
  assert.deepEqual(await c.line(2), { exit: 0, text: '"still here"' })
  await c.closed
}

test('the proofs of the plan', () => {
  const secret = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0')).join('')
  assert.deepEqual(proofs(secret, NONCE, Buffer.alloc(32, 2).toString('base64url')), {
    worker: '7677a2b5f57f0a85514aa6c0cdf2c95f8594adc0bf4616bfb9bc4fb645f0a87d',
    program: '71d51de5edcafaf6cde8d108c4bc0ffed23221c57e81b530123b960862caddcf',
  })
  assert.equal(PROGRAM_VERSION, 1)
  assert.deepEqual(ACCEPTED, [1])
})

test('a socket and a new secret, for this account only, and nothing left after close', async (t) => {
  const run = folder(t)
  const { channel, events } = await open(t, run)
  assert.equal(channel.state, 'ours')
  assert.equal(channel.ours(), true)
  assert.deepEqual(readdirSync(run).sort(), ['secret', 'worker.sock'])
  for (const f of ['secret', 'worker.sock']) assert.equal(statSync(join(run, f)).mode & 0o777, 0o600)
  const secret = readFileSync(join(run, 'secret'), 'utf8')
  assert.match(secret, /^[0-9a-f]{64}$/)
  await works(run)
  await channel.close()
  assert.deepEqual(readdirSync(run), [])
  assert.deepEqual(events, [])
  await open(t, run)
  assert.notEqual(readFileSync(join(run, 'secret'), 'utf8'), secret)
})

test('a request with letters cut in the middle, byte by byte, arrives whole', async (t) => {
  const run = folder(t)
  await open(t, run, undefined, { whole: 5_000, hello: 200 })
  const c = new Client(run)
  const line = Buffer.from(JSON.stringify({ mac: await c.proof(run), request: 'é\u{1F600}"\\' }) + '\n')
  for (const byte of line) {
    c.socket.write(Uint8Array.of(byte))
    await new Promise((r) => setImmediate(r))
  }
  assert.deepEqual(await c.line(2), { exit: 0, text: JSON.stringify('é\u{1F600}"\\') })
})

test('a client that breaks a rule is closed with no answer, and the next one is served', async (t) => {
  const run = folder(t)
  let asked = 0
  await open(t, run, async (r) => {
    if (r !== 'still here') asked++
    return { exit: 0, text: JSON.stringify(r) }
  })
  const breaks: [string, (c: Client) => unknown][] = [
    ['not JSON', (c) => c.socket.write('hello\n')],
    ['not an object', (c) => c.say([1])],
    ['not UTF-8', (c) => c.socket.write(Uint8Array.of(0xff, 10))],
    ['a short nonce', (c) => c.say({ v: 1, nonce: 'abc' })],
    ['no nonce', (c) => c.say({ v: 1 })],
    ['a wrong secret', async (c) => c.say({ mac: (await c.proof(run)).replace(/./g, (x) => (x === '0' ? '1' : '0')), request: 1 })],
    ['a proof that is not one', async (c) => (await c.proof(run), c.say({ mac: 7, request: 1 }))],
    ['the proof of the worker', async (c) => (await c.proof(run), c.say({ mac: (await c.line(1)).mac, request: 1 }))],
    ['nothing at all', () => {}],
    ['half a line', (c) => c.socket.write('{"v":1')],
    ['262,145 bytes', (c) => c.socket.write('a'.repeat(262_145))],
  ]
  for (const [name, act] of breaks) {
    const c = new Client(run)
    await act(c)
    await c.closed
    assert.ok(c.got.split('\n').length <= 2, name)
  }
  assert.equal(asked, 0)
  await works(run)
})

test('a second line that was right once is refused on another connection', async (t) => {
  const run = folder(t)
  let asked = 0
  await open(t, run, async () => ({ exit: 0, text: String(++asked) }))
  const first = new Client(run)
  const line = { mac: await first.proof(run), request: 1 }
  first.say(line)
  await first.closed
  const second = new Client(run)
  second.say({ v: 1, nonce: NONCE })
  await second.line(1)
  second.say(line)
  await second.closed
  assert.equal(asked, 1)
})

test('one request for each connection', async (t) => {
  const run = folder(t)
  const asked: unknown[] = []
  await open(t, run, async (r) => (asked.push(r), { exit: 0, text: '' }))
  const c = new Client(run)
  const mac = await c.proof(run)
  c.socket.write(JSON.stringify({ mac, request: 1 }) + '\n' + JSON.stringify({ mac, request: 2 }) + '\n')
  await c.closed
  assert.deepEqual(asked, [1])
})

test('exactly 256 KiB is taken', async (t) => {
  const run = folder(t)
  await open(t, run, async (r) => ({ exit: 0, text: String((r as string).length) }), { whole: 5_000, hello: 200 })
  const c = new Client(run)
  const mac = await c.proof(run)
  const used = JSON.stringify({ v: 1, nonce: NONCE }).length + 1 + JSON.stringify({ mac, request: '' }).length + 1
  c.say({ mac, request: 'a'.repeat(262_144 - used) })
  assert.deepEqual(await c.line(2), { exit: 0, text: String(262_144 - used) })
})

test('a slow client is closed at 5 seconds, even while it goes on writing', async (t) => {
  const run = folder(t)
  // With the times it has in the plugin
  const channel = await openChannel(run, async () => ({ exit: 0, text: '' }), () => {})
  t.after(() => channel.close())
  assert.equal(channel.state, 'ours')
  const c = new Client(run)
  const from = Date.now()
  const drip = setInterval(() => c.socket.write(' '), 100)
  await c.closed
  clearInterval(drip)
  const took = Date.now() - from
  assert.ok(took > 4_500 && took < 6_500, String(took))
})

test('eight connections at once, the ninth closed at once', async (t) => {
  const run = folder(t)
  await open(t, run, undefined, { whole: 5_000, hello: 200 })
  const eight = Array.from({ length: 8 }, () => new Client(run))
  const macs = await Promise.all(eight.map((c) => c.proof(run)))
  const ninth = new Client(run)
  await ninth.closed
  assert.equal(ninth.got, '')
  eight.forEach((c, i) => c.say({ mac: macs[i], request: i }))
  for (const [i, c] of eight.entries()) assert.deepEqual(await c.line(2), { exit: 0, text: String(i) })
  await Promise.all(eight.map((c) => c.closed))
  await works(run)
})

test('a handler that fails, at once or later, gives no answer, and the next request works', async (t) => {
  const run = folder(t)
  await open(t, run, (r) => {
    if (r === 'now') throw new Error('MARKER')
    if (r === 'later') return Promise.reject(new Error('MARKER'))
    return Promise.resolve({ exit: 0, text: JSON.stringify(r) })
  })
  for (const request of ['now', 'later']) {
    const c = new Client(run)
    c.say({ mac: await c.proof(run), request })
    await c.closed
    assert.ok(!c.got.includes('MARKER'))
    assert.equal(c.got.split('\n').length, 2)
  }
  await works(run)
})

test('another version of the program is told to be updated, before anything is proved', async (t) => {
  const run = folder(t)
  await open(t, run)
  for (const v of [2, 0, '1', undefined]) {
    const c = new Client(run)
    c.say({ v, nonce: NONCE })
    await c.closed
    assert.deepEqual(JSON.parse(c.got), { exit: 1, text: "Press Update the agents' files in Craftar Communication." })
  }
})

test('a second Orca leaves the first one as it is', async (t) => {
  const run = folder(t)
  const first = await open(t, run)
  const secret = readFileSync(join(run, 'secret'), 'utf8')
  const second = await open(t, run)
  assert.equal(second.channel.state, 'other')
  assert.equal(second.channel.ours(), false)
  await second.channel.close()
  assert.equal(readFileSync(join(run, 'secret'), 'utf8'), secret)
  assert.deepEqual(readdirSync(run).sort(), ['secret', 'worker.sock'])
  assert.equal(first.channel.ours(), true)
  await works(run)
})

test('several that start at once: one has the channel, the others see it, and it works', async (t) => {
  const run = folder(t)
  const all = await Promise.all(Array.from({ length: 4 }, () => open(t, run)))
  const states = all.map((o) => o.channel.state).sort()
  assert.deepEqual(states, ['other', 'other', 'other', 'ours'])
  await works(run)
  assert.deepEqual(readdirSync(run).sort(), ['secret', 'worker.sock'])
})

test('a socket left by a worker that stopped is replaced, with no secret, a wrong one or the old one', async (t) => {
  for (const secret of [null, 'not a secret', 'a'.repeat(64)]) {
    const run = folder(t)
    const dead = createServer()
    await new Promise<void>((r) => dead.listen(join(run, 'before.sock'), r))
    renameSync(join(run, 'before.sock'), join(run, 'worker.sock'))
    await new Promise((r) => dead.close(r))
    assert.ok(existsSync(join(run, 'worker.sock')))
    if (secret) writeFileSync(join(run, 'secret'), secret)
    assert.equal((await open(t, run)).channel.state, 'ours')
    await works(run)
  }
})

test('one replaced knows it, and does not remove the socket and the secret of the other', async (t) => {
  const run = folder(t)
  const first = await open(t, run)
  unlinkSync(join(run, 'worker.sock'))
  const second = await open(t, run)
  assert.equal(first.channel.ours(), false)
  assert.equal(second.channel.ours(), true)
  await first.channel.close()
  await works(run)
})

test('a folder open to others, a link, a file or nothing: no channel, and nothing written', async (t) => {
  const made: [string, (run: string) => void][] = [
    ['0755', (run) => chmodSync(run, 0o755)],
    ['0770', (run) => chmodSync(run, 0o770)],
    ['a link', (run) => (renameSync(run, run + '2'), symlinkSync(run + '2', run))],
    ['a file', (run) => (rmSync(run, { recursive: true }), writeFileSync(run, ''))],
    ['nothing', (run) => rmSync(run, { recursive: true })],
  ]
  for (const [name, change] of made) {
    const run = folder(t)
    change(run)
    const { channel, events } = await open(t, run)
    assert.equal(channel.state, 'failed', name)
    assert.equal(channel.ours(), false)
    assert.deepEqual(events, ['channel_failed'])
    if (name === '0755' || name === '0770' || name === 'a link') assert.deepEqual(readdirSync(run), [])
  }
})

test('a file or a link where the socket goes is left alone', async (t) => {
  for (const kind of ['file', 'link']) {
    const run = folder(t)
    const path = join(run, 'worker.sock')
    if (kind === 'file') writeFileSync(path, 'mine')
    else symlinkSync('/nonexistent', path)
    assert.equal((await open(t, run)).channel.state, 'failed')
    assert.deepEqual(readdirSync(run), ['worker.sock'])
  }
})

test('close ends a connection that is still open', async (t) => {
  const run = folder(t)
  const { channel } = await open(t, run, undefined, { whole: 5_000, hello: 200 })
  const c = new Client(run)
  await c.proof(run)
  const from = Date.now()
  await (channel as Channel).close()
  await c.closed
  assert.ok(Date.now() - from < 1_000)
})

test('a live worker that is busy or says nothing is left alone', async (t) => {
  const run = folder(t)
  const first = await open(t, run, undefined, { whole: 5_000, hello: 200 })
  const eight = Array.from({ length: 8 }, () => new Client(run))
  await Promise.all(eight.map((c) => c.proof(run)))
  assert.equal((await open(t, run)).channel.state, 'other')
  assert.equal(first.channel.ours(), true)

  // One that listens and never answers, as a worker that is paused, or has not written its secret yet
  const other = folder(t)
  const silent = createServer(() => {})
  await new Promise<void>((r) => silent.listen(join(other, 'worker.sock'), r))
  t.after(() => silent.close())
  assert.equal((await open(t, other)).channel.state, 'other')
  assert.deepEqual(readdirSync(other), ['worker.sock'])
})

test('a secret that is no longer its own is written again', async (t) => {
  const run = folder(t)
  const { channel } = await open(t, run)
  writeFileSync(join(run, 'secret'), 'b'.repeat(64))
  assert.equal(channel.ours(), true)
  assert.equal(statSync(join(run, 'secret')).mode & 0o777, 0o600)
  await works(run)
  unlinkSync(join(run, 'secret'))
  assert.equal(channel.ours(), true)
  await works(run)
})

test('the handler is told when whoever asked is gone', async (t) => {
  const run = folder(t)
  const seen: boolean[] = []
  let done = () => {}
  const over = new Promise<void>((r) => (done = r))
  const events: string[] = []
  const channel = await openChannel(run, async (_, there) => {
    seen.push(there())
    await new Promise((r) => setTimeout(r, 500))
    seen.push(there())
    done()
    return { exit: 0, text: '' }
  }, (e) => void events.push(e), QUICK)
  t.after(() => channel.close())
  const c = new Client(run)
  c.say({ mac: await c.proof(run), request: 1 })
  await c.closed
  await over
  assert.deepEqual(seen, [true, false])
})

test('what a killed worker left half made goes, and nothing else', async (t) => {
  const run = folder(t)
  const old = new Date(Date.now() - 120_000)
  for (const f of ['w0a1b2.sock', 's0a1b2', 'something']) {
    writeFileSync(join(run, f), '')
    utimesSync(join(run, f), old, old)
  }
  writeFileSync(join(run, 'sfffff'), '')
  await open(t, run)
  assert.deepEqual(readdirSync(run).sort(), ['secret', 'sfffff', 'something', 'worker.sock'])
})
