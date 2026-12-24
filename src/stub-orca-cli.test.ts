// Tests for the orca-ide stub used in test suites
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { stubOrcaCli } from '../test-support/stub-orca-cli'
import { removeTempDirs } from '../test-support/tmp'

afterEach(async () => {
  await removeTempDirs()
})

test('argument with a newline comes back whole', () => {
  const stub = stubOrcaCli()
  execFileSync(stub.bin, ['line1\nline2'], { encoding: 'utf8' })
  const calls = stub.calls()
  assert.strictEqual(calls.length, 1)
  assert.deepEqual(calls[0], ['line1\nline2'])
})

test('empty argument comes back whole', () => {
  const stub = stubOrcaCli()
  execFileSync(stub.bin, ['', 'second'], { encoding: 'utf8' })
  const calls = stub.calls()
  assert.strictEqual(calls.length, 1)
  assert.deepEqual(calls[0], ['', 'second'])
})

test('last empty argument comes back whole', () => {
  const stub = stubOrcaCli()
  execFileSync(stub.bin, ['first', ''], { encoding: 'utf8' })
  const calls = stub.calls()
  assert.strictEqual(calls.length, 1)
  assert.deepEqual(calls[0], ['first', ''])
})

test('two calls are recorded in order', () => {
  const stub = stubOrcaCli()
  execFileSync(stub.bin, ['first-call'], { encoding: 'utf8' })
  execFileSync(stub.bin, ['second-call'], { encoding: 'utf8' })
  const calls = stub.calls()
  assert.strictEqual(calls.length, 2)
  assert.deepEqual(calls[0], ['first-call'])
  assert.deepEqual(calls[1], ['second-call'])
})

test('exit 1 still prints the answer', () => {
  const answer = { ok: false, error: { message: 'test failure' } }
  const stub = stubOrcaCli({ send: answer, exit: 1 })
  let output: string
  let exitCode: number
  try {
    output = execFileSync(stub.bin, [], { encoding: 'utf8' })
    exitCode = 0
  } catch (err: unknown) {
    const e = err as { stdout?: string | Buffer; status?: number }
    output = typeof e.stdout === 'string' ? e.stdout : e.stdout?.toString('utf8') ?? ''
    exitCode = e.status ?? 1
  }
  assert.strictEqual(exitCode, 1, 'should exit with code 1')
  assert.strictEqual(output, JSON.stringify(answer), 'should print the answer before exiting')
})

test('env() returns names and values from the passed env plus only what /bin/sh adds', () => {
  const stub = stubOrcaCli()
  execFileSync(stub.bin, [], { encoding: 'utf8', env: { ACME_VAR: 'acme_value', OTHER: '123' } })
  const envs = stub.env()
  assert.strictEqual(envs.length, 1)
  const env = envs[0]
  assert.strictEqual(env['ACME_VAR'], 'acme_value')
  assert.strictEqual(env['OTHER'], '123')
  // /bin/sh may add PWD, OLDPWD, SHLVL, _
  const allowed = new Set(['ACME_VAR', 'OTHER', 'PWD', 'OLDPWD', 'SHLVL', '_'])
  for (const key of Object.keys(env)) {
    assert.ok(allowed.has(key), `env should not have ${key}`)
  }
})

test('delayMs delays', async () => {
  const stub = stubOrcaCli({ delayMs: 100 })
  const start = Date.now()
  execFileSync(stub.bin, [], { encoding: 'utf8' })
  const elapsed = Date.now() - start
  assert.ok(elapsed >= 90, `should delay at least 90ms, got ${elapsed}ms`)
})

test('removeTempDirs removes the stub folder', async () => {
  const stub = stubOrcaCli()
  const dir = dirname(stub.bin)
  assert.ok(existsSync(dir), 'stub dir should exist before removal')
  await removeTempDirs()
  assert.ok(!existsSync(dir), 'stub dir should be removed after removeTempDirs')
})
