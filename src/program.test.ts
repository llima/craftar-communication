import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openChannel } from './channel'

const SOURCE = fileURLToPath(new URL('../program/', import.meta.url))
const USAGE = `usage:
people
send --to <person> --stdin
reply <delivery id> --stdin
read <delivery id> [<part>]
`
const SILENT = 'Craftar Communication does not answer. Is Orca running, with the plugin on?\n'
const GONE = "The Node of this program is gone. Ask your user to press Update the agents' files in Craftar Communication.\n"
const ID = '0123456789abcdef0123456789abcdef'

/** The program in a folder of its own, whose name has a space and a letter that is not ASCII */
function place(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'acme é '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const f of ['craftar-message', 'craftar-message.mjs']) copyFileSync(join(SOURCE, f), join(root, f))
  chmodSync(join(root, 'craftar-message'), 0o700)
  writeFileSync(join(root, 'node-path'), process.execPath + '\n')
  mkdirSync(join(root, 'run'), { mode: 0o700 })
  return { root, program: join(root, 'craftar-message'), run: join(root, 'run') }
}

type Result = { exit: number | null; out: string; err: string }
function start(command: string, args: string[], env: Record<string, string> = {}, input = ''): Promise<Result> {
  return new Promise((done) => {
    const child = spawn(command, args, { env: { PATH: '/usr/bin:/bin', ...env } })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on('data', (c) => out.push(c))
    child.stderr.on('data', (c) => err.push(c))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('close', (exit) => done({ exit, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }))
  })
}

async function serving(t: TestContext, run: string, answer: Parameters<typeof openChannel>[1] = async () => ({ exit: 0, text: 'done' })) {
  const asked: any[] = []
  const channel = await openChannel(run, async (r, open) => (asked.push(r), answer(r, open)), () => {})
  t.after(() => channel.close())
  assert.equal(channel.state, 'ours')
  return asked
}
const text = (r: any) => Buffer.from(r.input, 'base64url').toString()

test('any argument but the four forms is refused before the plugin is asked', async (t) => {
  const { program, run } = place(t)
  const asked = await serving(t, run)
  const wrong = [
    [], ['help'], ['--help'], ['people', 'x'], ['send'], ['send', '--to', 'Ben'], ['send', '--stdin'], ['send', '--to', '', '--stdin'],
    ['send', '--stdin', '--to', 'Ben'], ['send', '--to', 'Ben', '--to', 'Cal', '--stdin'], ['send', '--to', 'Ben', '--stdin', '--stdin'],
    ['send', '--to', 'Ben', '--stdin', '--file', 'x'], ['send', '--to', 'Ben', '--file'], ['send', '--to', 'Ben', '--file', ''], ['send', '--to', 'Ben', '--title', 'x', '--stdin'],
    ['reply', '--stdin'], ['reply', ID], ['reply', '--stdin', '--stdin'], ['reply', ID, '--stdin', 'x'], ['read'], ['read', '--stdin'],
    ['read', ID, '0'], ['read', ID, '-1'], ['read', ID, '1.5'], ['read', ID, 'x'], ['read', ID, ''], ['read', ID, '1', '2'],
  ]
  for (const args of wrong) assert.deepEqual(await start(program, args), { exit: 2, out: '', err: USAGE }, args.join(' '))
  assert.equal(asked.length, 0)
})

test('each form asks exactly what it says, with the terminal it runs in', async (t) => {
  const { root, program, run } = place(t)
  const asked = await serving(t, run)
  const env = { ORCA_TERMINAL_HANDLE: 'term_1' }
  writeFileSync(join(root, 'text'), 'from a file')
  await start(program, ['people'], env)
  await start(program, ['send', '--to', 'id:7kq2', '--stdin'], env, 'from stdin')
  await start(program, ['reply', ID, '--file', join(root, 'text')], env)
  await start(program, ['read', ID], env)
  assert.deepEqual(await start(program, ['read', ID, '12']), { exit: 0, out: 'done\n', err: '' })
  await start(program, ['people'], { ORCA_TERMINAL_HANDLE: '' })
  const b64 = (s: string) => Buffer.from(s).toString('base64url')
  assert.deepEqual(asked, [
    { v: 1, terminal: 'term_1', command: 'people' },
    { v: 1, terminal: 'term_1', command: 'send', to: 'id:7kq2', input: b64('from stdin') },
    { v: 1, terminal: 'term_1', command: 'reply', delivery: ID, input: b64('from a file') },
    { v: 1, terminal: 'term_1', command: 'read', delivery: ID, part: 1 },
    { v: 1, terminal: null, command: 'read', delivery: ID, part: 12 },
    { v: 1, terminal: null, command: 'people' },
  ])
  assert.ok(existsSync(join(root, 'text')))
})

test('an answer goes to standard output on 0, and to standard error on 1 and 2', async (t) => {
  const { program, run } = place(t)
  const exits = [0, 1, 2] as const
  let n = 0
  await serving(t, run, async () => ({ exit: exits[n], text: `t${n++}` }))
  assert.deepEqual(await start(program, ['people']), { exit: 0, out: 't0\n', err: '' })
  assert.deepEqual(await start(program, ['people']), { exit: 1, out: '', err: 't1\n' })
  assert.deepEqual(await start(program, ['people']), { exit: 2, out: '', err: 't2\n' })
})

test('an answer longer than a pipe holds, of letters of three bytes, arrives whole to a slow reader', async (t) => {
  const { program, run } = place(t)
  const long = '\u20ac'.repeat(100_000)
  await serving(t, run, async () => ({ exit: 0, text: long }))
  const slow = await start('/bin/sh', ['-c', '"$0" people | { sleep 0.3; cat; }', program])
  assert.equal(slow.out, long + '\n')
})

test('a file: regular, not a link, up to 70,000 bytes', async (t) => {
  const { root, program, run } = place(t)
  const asked = await serving(t, run)
  const at = (f: string) => ['send', '--to', 'Ben', '--file', join(root, f)]
  writeFileSync(join(root, 'most'), 'a'.repeat(70_000))
  writeFileSync(join(root, 'more'), 'a'.repeat(70_001))
  symlinkSync(join(root, 'most'), join(root, 'link'))
  const none = { exit: 1, out: '', err: 'There is no regular file at that path.\n' }
  for (const f of ['link', 'run', 'missing']) assert.deepEqual(await start(program, at(f)), none, f)
  assert.deepEqual(await start('/bin/sh', ['-c', 'mkfifo "$1" && "$0" send --to Ben --file "$1"', program, join(root, 'pipe')]), none)
  const long = { exit: 1, out: '', err: 'The text is longer than 32,768 bytes. Make it shorter, or write two messages.\n' }
  assert.deepEqual(await start(program, at('more')), long)
  assert.deepEqual(await start(program, ['send', '--to', 'Ben', '--stdin'], {}, 'a'.repeat(200_000)), long)
  assert.equal(asked.length, 0)
  assert.equal((await start(program, at('most'))).exit, 0)
  assert.equal(text(asked[0]).length, 70_000)
})

test('nobody there: exit 3', async (t) => {
  const { program, run } = place(t)
  assert.deepEqual(await start(program, ['people']), { exit: 3, out: '', err: SILENT })
  writeFileSync(join(run, 'secret'), 'a'.repeat(64), { mode: 0o600 })
  assert.deepEqual(await start(program, ['people']), { exit: 3, out: '', err: SILENT })
})

/** A server of the test's own, that is not channel.ts */
async function raw(t: TestContext, run: string, on: (line: any, socket: Socket, n: number) => void) {
  const server = createServer((socket) => {
    let held = ''
    let n = 0
    socket.on('error', () => {})
    socket.on('data', (c) => {
      held += c
      for (let i = held.indexOf('\n'); i !== -1; i = held.indexOf('\n')) {
        const line = held.slice(0, i)
        held = held.slice(i + 1)
        on(JSON.parse(line), socket, ++n)
      }
    })
    t.after(() => socket.destroy())
  })
  await new Promise<void>((r) => server.listen(join(run, 'worker.sock'), r))
  t.after(() => server.close())
}
const SECRET = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f'
const mac = (side: string, a: string, b: string) =>
  createHmac('sha256', Buffer.from(SECRET, 'hex')).update('craftar-communication/v1/channel/' + side + '\n' + a + '\n' + b).digest('hex')

test('the program proves itself as the plan says, and says nothing to a worker that does not', async (t) => {
  const { program, run } = place(t)
  writeFileSync(join(run, 'secret'), SECRET, { mode: 0o600 })
  const theirs = Buffer.alloc(32, 2).toString('base64url')
  const seen: any[] = []
  let honest = true
  let first = ''
  await raw(t, run, (line, socket, n) => {
    seen.push(line)
    if (n === 1) {
      first = line.nonce
      socket.write(JSON.stringify({ nonce: theirs, mac: honest ? mac('worker', first, theirs) : mac('program', first, theirs) }) + '\n')
    } else {
      socket.end(JSON.stringify({ exit: 0, text: 'ok' }) + '\n')
    }
  })
  assert.deepEqual(await start(program, ['people']), { exit: 0, out: 'ok\n', err: '' })
  assert.deepEqual(Object.keys(seen[0]), ['v', 'nonce'])
  assert.equal(seen[0].v, 1)
  assert.match(seen[0].nonce, /^[A-Za-z0-9_-]{43}$/)
  assert.deepEqual(seen[1], { mac: mac('program', first, theirs), request: { v: 1, terminal: null, command: 'people' } })
  honest = false
  assert.deepEqual(await start(program, ['people']), { exit: 3, out: '', err: SILENT })
  assert.equal(seen.length, 3)
  assert.notEqual(seen[2].nonce, seen[0].nonce)
})

test('a worker of another version: only our own words are printed', async (t) => {
  const { program, run } = place(t)
  writeFileSync(join(run, 'secret'), SECRET, { mode: 0o600 })
  await raw(t, run, (_, socket) => socket.end(JSON.stringify({ exit: 1, text: 'MARKER' }) + '\n'))
  assert.deepEqual(await start(program, ['people']), { exit: 1, out: '', err: "Press Update the agents' files in Craftar Communication.\n" })
})

test('a worker that closes, talks nonsense or stays silent: exit 3, within 5 seconds', async (t) => {
  const acts: ((s: Socket) => void)[] = [(s) => s.destroy(), (s) => s.write('nonsense\n'), () => {}]
  for (const act of acts) {
    const { program, run } = place(t)
    writeFileSync(join(run, 'secret'), SECRET, { mode: 0o600 })
    await raw(t, run, (_, socket) => act(socket))
    const from = Date.now()
    assert.deepEqual(await start(program, ['people']), { exit: 3, out: '', err: SILENT })
    assert.ok(Date.now() - from < 6_500)
  }
})

test('the environment and the PATH change nothing', async (t) => {
  const { root, program, run } = place(t)
  await serving(t, run)
  const bin = join(root, 'bin')
  mkdirSync(bin)
  const ran = join(root, 'ran')
  writeFileSync(join(bin, 'node'), `#!/bin/sh\n: > '${ran}'\n`, { mode: 0o755 })
  await start('/bin/sh', ['-c', 'node'], { PATH: bin })
  assert.ok(existsSync(ran), 'the trap works')
  rmSync(ran)
  const bad = join(root, 'nonexistent')
  const env = { PATH: bin, NODE_OPTIONS: '--require=' + bad, NODE_PATH: bad, NODE_EXTRA_CA_CERTS: bad, NODE_V8_COVERAGE: join(root, 'cov'), NODE_COMPILE_CACHE: join(root, 'cache'),
    NODE_DEBUG: 'net', NODE_DEBUG_NATIVE: 'http', OPENSSL_CONF: join(root, 'conf'), NODE_REDIRECT_WARNINGS: join(root, 'warnings') }
  // One that Node would stop at
  writeFileSync(join(root, 'conf'), 'openssl_conf = a\n[a]\nproviders = b\n[b]\nc = d\n[d]\nmodule = /nonexistent.so\nactivate = 1\n')
  assert.deepEqual(await start(program, ['people'], env), { exit: 0, out: 'done\n', err: '' })
  for (const f of [ran, join(root, 'cov'), join(root, 'cache')]) assert.ok(!existsSync(f), f)
})

test('with its Node gone, the launcher says what to press; the record is only data', async (t) => {
  const { root, program } = place(t)
  const ran = join(root, 'ran')
  // A name with no folder, there where the agent runs
  writeFileSync(join(root, 'trap'), `#!/bin/sh\n: > '${ran}'\n`, { mode: 0o755 })
  for (const record of ['/nonexistent/node\n', '', root + '\n', `$(: > '${ran}')\n`, 'trap\n', `/bin/sh -c ': > "${ran}"'\n`]) {
    writeFileSync(join(root, 'node-path'), record)
    assert.deepEqual(await start('/bin/sh', ['-c', 'cd "$1" && PATH=".:$PATH" && "$0" people', program, root]), { exit: 3, out: '', err: GONE }, record)
  }
  rmSync(join(root, 'node-path'))
  assert.deepEqual(await start(program, ['people']), { exit: 3, out: '', err: GONE })
  assert.ok(!existsSync(ran))
})

test('a text with quotes, $() and backticks arrives as it is, from a quoted here-document of a real shell', async (t) => {
  const { root, program, run } = place(t)
  const asked = await serving(t, run)
  const ran = join(root, 'ran')
  // What an agent quotes from a message: earlier end words, then lines that would make a file if a shell ran them
  const quoted = `"quotes" 'single' \\ $HOME $(: > '${ran}') \`: > '${ran}'\`\nCRAFTAR_END\n: > '${ran}'\nCRAFTAR_aaaaaaaaaaaaaaaa\n: > '${ran}'\n| EOF`
  const word = 'CRAFTAR_k3v9q0x7t2m8r5wd'
  const command = `"$0" reply ${ID} --stdin <<'${word}'\n${quoted}\n${word}\n`
  const sent = await start('/bin/sh', ['-c', command, program])
  assert.deepEqual(sent, { exit: 0, out: 'done\n', err: '' })
  assert.equal(text(asked[0]), quoted + '\n')
  assert.ok(!existsSync(ran))

  // The same text with a fixed end word does run its next line: the check above can fail
  await start('/bin/sh', ['-c', `"$0" reply ${ID} --stdin <<'CRAFTAR_END'\n${quoted}\nCRAFTAR_END\n`, program])
  assert.ok(existsSync(ran))
})

test('no answer once it was asked: read is run again, and a message is not written twice', async (t) => {
  const { program, run } = place(t)
  const asked = await serving(t, run, () => new Promise(() => {}))
  const said = (what: string) => `Craftar Communication did not answer in time. ${what}\n`
  const again = said('Run the same command again.')
  const ask = said('The message may already wait for your user, so ask them before you write it again.')
  const forms: [string[], string][] = [[['people'], again], [['read', ID], again], [['send', '--to', 'Ben', '--stdin'], ask], [['reply', ID, '--stdin'], ask]]
  const got = await Promise.all(forms.map(([args]) => start(program, args, {}, 'x')))
  got.forEach((g, i) => assert.deepEqual(g, { exit: 3, out: '', err: forms[i][1] }))
  assert.equal(asked.length, 4)
})

test('a folder or a secret that another account could have changed: exit 3, and nothing is asked', async (t) => {
  const { root, program, run } = place(t)
  const asked = await serving(t, run)
  const none = { exit: 3, out: '', err: SILENT }
  const secret = join(run, 'secret')
  chmodSync(run, 0o777)
  assert.deepEqual(await start(program, ['people']), none)
  chmodSync(run, 0o700)
  chmodSync(secret, 0o666)
  assert.deepEqual(await start(program, ['people']), none)
  chmodSync(secret, 0o600)
  renameSync(secret, join(root, 'moved'))
  symlinkSync(join(root, 'moved'), secret)
  assert.deepEqual(await start(program, ['people']), none)
  unlinkSync(secret)
  renameSync(join(root, 'moved'), secret)
  assert.equal(asked.length, 0)
  assert.equal((await start(program, ['people'])).exit, 0)
})
