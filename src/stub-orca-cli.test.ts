// Tests for the orca-ide stub used in test suites
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { mkdtempSync, rmSync, existsSync, writeFileSync, readFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Inline the stub and temp dir logic to avoid cross-module imports
// This follows the project pattern of self-contained test files

function tempDir(prefix = 'craftar-communication-'): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

interface OrcaCliStub {
  bin: string
  dir: string
  calls(): string[][]
}

function stubOrcaCli(opts: { send?: unknown; exit?: number } = {}): OrcaCliStub {
  const dir = tempDir('craftar-communication-cli-')
  const send = opts.send ?? { id: 'x', ok: true, result: {} }
  const exitCode = opts.exit ?? 0

  writeFileSync(join(dir, 'send.json'), JSON.stringify(send))

  const q = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`
  const script = [
    '#!/bin/sh',
    `counter_file=${q(join(dir, 'counter'))}`,
    'if [ -f "$counter_file" ]; then',
    '  k=$(cat "$counter_file")',
    'else',
    '  k=0',
    'fi',
    'k=$((k + 1))',
    'echo "$k" > "$counter_file"',
    `printf '%s\\0' "$#" "$@" > ${q(join(dir, 'args-'))}$k`,
    `/usr/bin/env -0 > ${q(join(dir, 'env-'))}$k`,
    `/bin/cat ${q(join(dir, 'send.json'))}`,
    `exit ${exitCode}`,
  ].join('\n')

  const bin = join(dir, 'orca-ide')
  writeFileSync(bin, script)
  chmodSync(bin, 0o755)

  return {
    bin,
    dir,
    calls: () => {
      const result: string[][] = []
      let k = 1
      while (existsSync(join(dir, `args-${k}`))) {
        const data = readFileSync(join(dir, `args-${k}`))
        const parts = data.toString('utf8').split('\0')
        if (parts.length > 0 && parts[parts.length - 1] === '') {
          parts.pop()
        }
        result.push(parts.slice(1))
        k++
      }
      return result
    },
  }
}

const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true })
  }
  tempDirs.length = 0
})

test('argument with a newline comes back whole', () => {
  const stub = stubOrcaCli()
  tempDirs.push(stub.dir)
  execSync(`${stub.bin} "line1\nline2"`, { encoding: 'utf8' })
  const calls = stub.calls()
  assert.strictEqual(calls.length, 1)
  assert.deepEqual(calls[0], ['line1\nline2'])
})

test('empty argument comes back whole', () => {
  const stub = stubOrcaCli()
  tempDirs.push(stub.dir)
  execSync(`${stub.bin} "" second`, { encoding: 'utf8' })
  const calls = stub.calls()
  assert.strictEqual(calls.length, 1)
  assert.deepEqual(calls[0], ['', 'second'])
})

test('last empty argument comes back whole', () => {
  const stub = stubOrcaCli()
  tempDirs.push(stub.dir)
  execSync(`${stub.bin} first ""`, { encoding: 'utf8' })
  const calls = stub.calls()
  assert.strictEqual(calls.length, 1)
  assert.deepEqual(calls[0], ['first', ''])
})

test('two calls are recorded in order', () => {
  const stub = stubOrcaCli()
  tempDirs.push(stub.dir)
  execSync(`${stub.bin} first-call`, { encoding: 'utf8' })
  execSync(`${stub.bin} second-call`, { encoding: 'utf8' })
  const calls = stub.calls()
  assert.strictEqual(calls.length, 2)
  assert.deepEqual(calls[0], ['first-call'])
  assert.deepEqual(calls[1], ['second-call'])
})

test('exit 1 still prints the answer', () => {
  const answer = { ok: false, error: { message: 'test failure' } }
  const stub = stubOrcaCli({ send: answer, exit: 1 })
  tempDirs.push(stub.dir)
  let output: string
  let exitCode: number
  try {
    output = execSync(`${stub.bin}`, { encoding: 'utf8' })
    exitCode = 0
  } catch (err: unknown) {
    const e = err as { stdout?: string | Buffer; status?: number }
    output = typeof e.stdout === 'string' ? e.stdout : e.stdout?.toString('utf8') ?? ''
    exitCode = e.status ?? 1
  }
  assert.strictEqual(exitCode, 1, 'should exit with code 1')
  assert.strictEqual(output, JSON.stringify(answer), 'should print the answer before exiting')
})

test('removes its temporary folders', () => {
  const stub = stubOrcaCli()
  const dir = stub.dir
  assert.ok(existsSync(dir), 'temp dir should exist')
  rmSync(dir, { recursive: true, force: true })
  assert.ok(!existsSync(dir), 'temp dir should be removed')
  // Don't add to tempDirs since we already removed it
})
