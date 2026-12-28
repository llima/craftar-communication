import '../test-support/no-network'
import { test } from 'node:test'
import * as limits from '../protocol/limits'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cases } from '../protocol/vectors/runner'

const thisDir = dirname(fileURLToPath(import.meta.url))
const vectorDir = join(thisDir, '..', 'protocol', 'vectors')

function load(file: string): unknown {
  const path = join(vectorDir, file)
  return JSON.parse(readFileSync(path, 'utf8'))
}

const allCases = cases(load)

// Count the total cases in each JSON file to verify we loaded them all
const files = ['encoding.json', 'keys.json', 'codes.json', 'log.json', 'message.json', 'frames.json']
let expectedCount = 0
for (const file of files) {
  const data = load(file) as { cases: unknown[] }
  expectedCount += data.cases.length
}

test('vector count matches', () => {
  assert.deepEqual(readdirSync(vectorDir).filter(f => f.endsWith('.json')).sort(), [...files].sort(), 'every file of vectors is run')
  assert.equal(allCases.length, expectedCount)
  assert.ok(allCases.length > 0, 'must have at least one case')
})

for (const c of allCases) {
  test(`${c.file}: ${c.name}`, async () => {
    await c.run()
  })
}

test('the limits are the contract\'s', () => {
  assert.deepEqual({ ...limits }, {
    LEVELS: 16, TEXT_BYTES: 32768, TITLE_CHARS: 200, NAME_CHARS: 60, CT_BYTES: 73728, FRAME_BYTES: 1048576,
    RECORD_BYTES: 720000, MESSAGE_BYTES: 102400, WRAP_BYTES: 524288, SMALL_RECORD_BYTES: 4096, RECORDS_PER_DAY: 200,
    OFFER_RECORDS: 1000, OFFER_BYTES: 8 * 1048576, MESSAGES_PER_HOUR: 60, PERSONS: 100, MACHINES: 5, OPEN_INVITES: 20,
    RETENTION_MIN: 30, RETENTION_MAX: 36500
  })
})

// ---- the folder itself: both sides run this code, so it must run anywhere and depend on nothing outside

type Files = Map<string, string>   // the path from protocol/, with /, and the text

function readFolder(): Files {
  const root = join(thisDir, '..', 'protocol')
  const files: Files = new Map()
  const walk = (folder: string) => {
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const path = folder === '' ? entry.name : `${folder}/${entry.name}`
      if (entry.isDirectory()) walk(path)
      else files.set(path, readFileSync(join(root, path), 'utf8'))
    }
  }
  walk('')
  return files
}

const IMPORTS = /\bfrom\s*['"]([\w@./:-]+)['"]|\bimport\s*\(?\s*['"]([\w@./:-]+)['"]|\brequire\s*\(\s*['"]([\w@./:-]+)['"]/g

function importsOf(text: string): string[] {
  return [...text.matchAll(IMPORTS)].map(m => m[1] ?? m[2] ?? m[3] ?? '')
}

function staysInside(path: string, target: string): boolean {
  if (!target.startsWith('./') && !target.startsWith('../')) return false
  let depth = path.split('/').length - 1
  for (const part of target.split('/')) {
    if (part === '..') depth -= 1
    else if (part !== '.') depth += 1
    if (depth < 0) return false
  }
  return true
}

function problems(files: Files): string[] {
  const found: string[] = []
  for (const [path, text] of files) {
    if (/[\u2013\u2014]/.test(text)) found.push(`${path}: a dash`)
    if (path === 'vectors/generate.mjs' && importsOf(text).some(t => !t.startsWith('node:'))) found.push(`${path}: not independent`)
    if (!path.endsWith('.ts')) continue
    for (const target of importsOf(text)) if (!staysInside(path, target)) found.push(`${path}: imports ${target}`)
    if (path !== 'crypto.ts' && /\bsubtle\b|\bgetRandomValues\b/.test(text)) found.push(`${path}: its own cryptography`)
    for (const word of ['Math.random', 'Date.now', 'new Date()', 'console', 'process', 'Buffer', 'eval(', 'fetch(', 'XMLHttpRequest', 'WebSocket', 'setTimeout']) {
      const end = /\w$/.test(word) ? '(?!\\w)' : ''
      if (new RegExp(`(?<!\\w|(?<!globalThis)\\.)${word.replace(/[.()]/g, '\\$&')}${end}`).test(text)) found.push(`${path}: ${word}`)
    }
  }
  return found
}

test('the folder keeps its own rules', () => {
  const files = readFolder()
  assert.ok(files.has('log.ts') && files.has('vectors/generate.mjs'), 'the folder was read')
  assert.deepEqual(problems(files), [])
})

for (const [name, path, text, expected] of [
  ['an en dash', 'README.md', 'a \u2013 b', 'README.md: a dash'],
  ['an em dash', 'log.ts', '// a \u2014 b', 'log.ts: a dash'],
  ['a module of Node', 'log.ts', "import { createHash } from 'node:crypto'", 'log.ts: imports node:crypto'],
  ['a package', 'log.ts', "import 'acme'", 'log.ts: imports acme'],
  ['a file outside', 'log.ts', "import { x } from '../src/worker'", 'log.ts: imports ../src/worker'],
  ['a file outside, from the vectors', 'vectors/runner.ts', "export * from '../../src/worker'", 'vectors/runner.ts: imports ../../src/worker'],
  ['a dynamic import', 'log.ts', "await import('node:fs')", 'log.ts: imports node:fs'],
  ['cryptography in another file', 'log.ts', 'crypto.subtle.digest', 'log.ts: its own cryptography'],
  ['chance', 'log.ts', 'const a = Math.random()', 'log.ts: Math.random'],
  ['the clock', 'log.ts', 'const a = Date.now()', 'log.ts: Date.now'],
  ['the clock, by a date', 'log.ts', 'const a = new Date()', 'log.ts: new Date()'],
  ['a log line', 'log.ts', 'console.log(1)', 'log.ts: console'],
  ['a log line, by the global object', 'log.ts', 'globalThis.console.log(1)', 'log.ts: console'],
  ['the process', 'log.ts', 'process.exit()', 'log.ts: process'],
  ['a class of Node', 'log.ts', 'Buffer.alloc(1)', 'log.ts: Buffer'],
  ['text run as code', 'log.ts', 'eval(code)', 'log.ts: eval('],
  ['a request', 'log.ts', 'await fetch(url)', 'log.ts: fetch('],
  ['an older request', 'log.ts', 'new XMLHttpRequest()', 'log.ts: XMLHttpRequest'],
  ['a connection', 'log.ts', 'new WebSocket(url)', 'log.ts: WebSocket'],
  ['a timer', 'log.ts', 'setTimeout(f, 1)', 'log.ts: setTimeout'],
  ['a generator that imports the code it checks', 'vectors/generate.mjs', "import { seal } from '../crypto.ts'", 'vectors/generate.mjs: not independent']
] as const) {
  test(`the folder's rules notice ${name}`, () => {
    assert.deepEqual(problems(new Map([[path, text]])), [expected])
  })
}

test('every reason to refuse appears in a vector', () => {
  const source = readFolder().get('refused.ts') ?? ''
  const union = source.slice(source.indexOf('export type Reason'), source.indexOf('export class'))
  const reasons = [...union.matchAll(/'([a-z_]+)'/g)].map(m => m[1])
  assert.ok(reasons.length > 10, 'the reasons were read')
  const seen = new Set(files.flatMap(f => (load(f) as { cases: { refuse?: string }[] }).cases.map(c => c.refuse)))
  assert.deepEqual(reasons.filter(r => !seen.has(r)), [])
})

test('protocol/index.ts gives everything the other files export', async () => {
  const names = (text: string) => [...text.matchAll(/^export (?:async )?(?:function|const|class|type) (\w+)/gm)].map(m => m[1])
  const folder = readFolder()
  const modules = [...folder.keys()].filter(p => p.endsWith('.ts') && !p.includes('/') && p !== 'index.ts')
  const index = folder.get('index.ts') ?? ''
  assert.deepEqual(modules.filter(m => !index.includes(`export * from './${m.slice(0, -3)}'`)), [])
  assert.equal(names(index).length, 0, 'index.ts holds no code')
  const all = modules.flatMap(m => names(folder.get(m) ?? ''))
  assert.deepEqual(all.filter((n, i) => all.indexOf(n) !== i), [], 'one name, one meaning')
})

test('whatever comes in, a reader answers or refuses, and never throws anything else', async () => {
  const p = await import('../protocol/index')
  const deep = '['.repeat(100000) + ']'.repeat(100000)
  const bytes = (text: string) => p.utf8(text)
  const signed = { payload: 'e30', sig: p.toB64(new Uint8Array(64)) }
  const texts = ['', 'x', 'null', '[]', '{}', '\ud800', deep]
  const values: unknown[] = [
    undefined, null, 0, 1.5, -1, NaN, true, [], {}, { payload: 5, sig: 5 }, signed, { ...signed, payload: p.toB64(bytes(deep)) }, ...texts
  ]
  const readers: [string, (v: never) => unknown, unknown[]][] = [
    ['fromB64', v => p.fromB64(v), values], ['fromB64 of 32', v => p.fromB64(v, 32), values],
    ['readJson', v => p.readJson(v), texts.map(bytes)], ['fromUtf8', v => p.fromUtf8(v), [...texts.map(bytes), new Uint8Array([0xff])]],
    ['checkName', v => p.checkName(v), values], ['checkTitle', v => p.checkTitle(v), values], ['checkText', v => p.checkText(v), values],
    ['checkTime', v => p.checkTime(v), values], ['checkFields', v => p.checkFields(v, ['a'], []), values],
    ['checkSignPub', v => p.checkSignPub(v), values], ['checkBoxPub', v => p.checkBoxPub(v), values],
    ['readPayload', v => p.readPayload(v), values], ['readRecord', v => p.readRecord(v), values], ['applyRecord', v => p.applyRecord(null, v), values],
    ['readMessage', v => p.readMessage(v), values], ['readAuth', v => p.readAuth(v), values], ['checkAuth', v => p.checkAuth({} as never, v), values],
    ['readCode', v => p.readCode(v), values], ['readRecovery', v => p.readRecovery(v), values],
    ['readClientFrame', v => p.readClientFrame(v), values], ['readServerFrame', v => p.readServerFrame(v), values], ['hostOf', v => p.hostOf(v), values],
    ['parseJson', v => p.parseJson(v), values], ['readTeamRequest', v => p.readTeamRequest(v), values], ['readOwnerRequest', v => p.readOwnerRequest(v), values]
  ]
  const wrong: string[] = []
  for (const [name, read, inputs] of readers) {
    for (const [i, input] of inputs.entries()) {
      try {
        await read(input as never)
      } catch (e) {
        if (!(e instanceof p.Refused)) wrong.push(`${name}, input ${i}: ${e instanceof Error ? e.name : typeof e}`)
      }
    }
  }
  assert.deepEqual(wrong, [])
})
