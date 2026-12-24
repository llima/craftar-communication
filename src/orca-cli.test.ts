import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stubOrcaCli } from '../test-support/stub-orca-cli'
import { removeTempDirs, tempDir } from '../test-support/tmp'
import { findOrcaCli, notice, orcaCliName, ownPluginKey, runOrca, type SendForm } from './orca-cli'

afterEach(removeTempDirs)

const ID = '0123456789abcdef0123456789abcdef'
const SEND: SendForm = { kind: 'send', terminal: 'term_acme', program: '/acme/craftar-message', delivery: ID }
const NOT_FOUND = "Orca\u2019s command was not found. Set its path in the settings of Craftar Communication."
const NO_ANSWER = { ok: false, unclear: true, reason: 'Orca did not answer. Try again.' }

test('the notice, whole', () => {
  assert.equal(notice("'/acme é/craftar-message'", ID), `A message from your user's team was handed over to you. Read it with:\n'/acme é/craftar-message' read ${ID}`)
})

test('the send runs once, with exactly these arguments and only these variables', async () => {
  const stub = stubOrcaCli({ send: { ok: true, result: { id: 'x' } } })
  const env = {
    HOME: '/acme', PATH: '/usr/bin:/bin', USER: 'ana', LANG: 'C', XDG_CONFIG_HOME: '/acme/c', XDG_RUNTIME_DIR: '/acme/r', ORCA_USER_DATA_PATH: '/acme/o',
    ORCA_ENVIRONMENT: 'MARKER', ORCA_PAIRING_CODE: 'MARKER', ORCA_TERMINAL_HANDLE: 'MARKER', NODE_OPTIONS: 'MARKER', SECRET: 'MARKER',
  }
  assert.deepEqual(await runOrca(stub.bin, SEND, env), { ok: true, result: { id: 'x' } })
  assert.deepEqual(stub.calls(), [[
    'orchestration', 'send', '--environment', 'local', '--from', 'craftar-communication', '--to', 'term_acme', '--type', 'question',
    '--subject', 'Craftar Communication', '--body', notice('/acme/craftar-message', ID), '--json',
  ]])
  const got = stub.env()[0]
  // The shell of the stub adds these four
  const names = Object.keys(got).filter((k) => !['PWD', 'OLDPWD', 'SHLVL', '_'].includes(k))
  assert.deepEqual(names.sort(), ['HOME', 'LANG', 'ORCA_USER_DATA_PATH', 'PATH', 'USER', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR'])
  assert.ok(!JSON.stringify(got).includes('MARKER'))
})

test('a variable the worker does not have is not passed as empty', async () => {
  const stub = stubOrcaCli()
  await runOrca(stub.bin, SEND, { HOME: '/acme', PATH: '/usr/bin:/bin' })
  for (const k of ['USER', 'LANG', 'XDG_CONFIG_HOME', 'ORCA_USER_DATA_PATH']) assert.ok(!(k in stub.env()[0]), k)
})

test('opening the panel is the other form, and there is no third', async () => {
  const stub = stubOrcaCli()
  assert.equal((await runOrca(stub.bin, { kind: 'open', key: 'local.craftar-communication' })).ok, true)
  assert.deepEqual(stub.calls(), [['plugin', 'open', 'local.craftar-communication', '--panel', 'communication', '--json']])
  const wrong: unknown[] = [
    { kind: 'reset' }, { kind: 'check', terminal: 'term_acme' }, {}, { kind: 'open', key: 'local.another' }, { kind: 'open', key: '--help' }, { kind: 'open', key: '--x.craftar-communication' },
    { ...SEND, terminal: '--from' }, { ...SEND, terminal: '' }, { ...SEND, terminal: 'a b' }, { ...SEND, terminal: 'a\nb' },
    { ...SEND, delivery: 'x' }, { ...SEND, delivery: ID + '\nrun this' }, { ...SEND, program: '/a\nrun this' },
  ]
  for (const form of wrong) await assert.rejects(runOrca(stub.bin, form as SendForm), JSON.stringify(form))
  assert.equal(stub.calls().length, 1)
})

test('what Orca refuses comes back in its words, marked and cut', async () => {
  const no = (message: unknown, exit = 1) => runOrca(stubOrcaCli({ send: { ok: false, error: { message } }, exit }).bin, SEND)
  assert.deepEqual(await no('no such terminal'), { ok: false, unclear: false, reason: 'no such terminal' })
  const long = (await no('\u202e' + 'x'.repeat(5_000))) as { reason: string }
  assert.equal(Array.from(long.reason).length, 200)
  assert.ok(!long.reason.includes('\u202e'))
  assert.deepEqual(await no(''), NO_ANSWER)
  assert.deepEqual(await no(7), NO_ANSWER)
})

test('an answer that cannot be read, is too long or comes too late is unclear', async () => {
  for (const send of ['text', 7, [], {}, { ok: 'yes' }]) assert.deepEqual(await runOrca(stubOrcaCli({ send }).bin, SEND), NO_ANSWER)
  assert.deepEqual(await runOrca(stubOrcaCli({ send: { ok: true, result: 'x'.repeat(1_100_000) } }).bin, SEND), NO_ANSWER)
  const from = Date.now()
  assert.deepEqual(await runOrca(stubOrcaCli({ delayMs: 3_000 }).bin, SEND, process.env, 200), NO_ANSWER)
  assert.ok(Date.now() - from < 1_500)
})

test('with no command there, it says where to set it', async () => {
  const none = { ok: false, unclear: false, reason: NOT_FOUND }
  assert.deepEqual(await runOrca(null, SEND), none)
  assert.deepEqual(await runOrca('/nonexistent/orca-ide', SEND), none)
})

test('the command: the one set, or the first in an absolute entry of PATH', () => {
  const a = tempDir()
  const b = tempDir()
  mkdirSync(join(a, 'orca-ide'))
  const bin = join(b, 'orca-ide')
  writeFileSync(bin, '')
  chmodSync(bin, 0o755)
  assert.equal(findOrcaCli('', ['relative', '', a, b].join(':'), 'linux'), bin)
  assert.equal(findOrcaCli('', a, 'linux'), null)
  const c = tempDir()
  writeFileSync(join(c, 'orca-ide'), '', { mode: 0o600 })
  assert.equal(findOrcaCli('', [c, b].join(':'), 'linux'), bin)
  assert.equal(findOrcaCli(bin, '', 'linux'), bin)
  assert.equal(findOrcaCli('orca-ide', b, 'linux'), null)
  assert.equal(findOrcaCli('/nonexistent', b, 'linux'), null)
  assert.deepEqual([orcaCliName('linux'), orcaCliName('darwin')], ['orca-ide', 'orca'])
})

test('the name Orca knows this plugin by', () => {
  const sha = 'a'.repeat(64)
  assert.equal(ownPluginKey(`/x/plugins/llima.craftar-communication/${sha}/src/worker.ts`), 'llima.craftar-communication')
  assert.equal(ownPluginKey(`/x/plugins/llima.craftar-graph/${sha}/src/worker.ts`), 'local.craftar-communication')
  assert.equal(ownPluginKey('/work/src/worker.ts'), 'local.craftar-communication')
})

function script(text: string): string {
  const path = join(tempDir(), 'orca-ide')
  writeFileSync(path, `#!/bin/sh\n${text}\n`, { mode: 0o755 })
  return path
}

test('one that comes too late is stopped, with what it started', async () => {
  const mark = join(tempDir(), 'mark')
  // The one that would send is a child of the command
  const late = script(`(sleep 0.4; : > '${mark}') &\nwait`)
  assert.deepEqual(await runOrca(late, SEND, process.env, 100), NO_ANSWER)
  await new Promise((r) => setTimeout(r, 700))
  assert.ok(!existsSync(mark))
})

test('a good answer counts although something it started goes on', async () => {
  const from = Date.now()
  assert.deepEqual(await runOrca(script(`echo '{"ok":true,"result":1}'\nsleep 3 &`), SEND, process.env, 2_000), { ok: true, result: 1 })
  assert.ok(Date.now() - from < 1_500)
})

test('it runs at the root, and a relative entry of PATH chooses nothing', async () => {
  const said = join(tempDir(), 'said')
  await runOrca(script(`{ pwd; echo "$PATH"; } > '${said}'`), SEND, { HOME: '/acme', PATH: 'here:/usr/bin::./x:/bin' })
  assert.equal(readFileSync(said, 'utf8'), '/\n/usr/bin:/bin\n')
})

test('a command that the system refuses to start is a failed one', async () => {
  const path = join(tempDir(), 'orca-ide')
  writeFileSync(path, 'x', { mode: 0o600 })
  for (const p of [path, '/acme\0']) {
    const ran = await runOrca(p, SEND)
    assert.ok(!ran.ok && !ran.unclear && ran.reason !== '')
  }
})
