import { test } from 'node:test'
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
  assert.equal(allCases.length, expectedCount)
  assert.ok(allCases.length > 0, 'must have at least one case')
})

for (const c of allCases) {
  test(`${c.file}: ${c.name}`, async () => {
    await c.run()
  })
}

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
    for (const word of ['Math.random', 'Date.now', 'new Date()', 'console', 'process', 'Buffer', 'eval(', 'fetch(']) {
      if (new RegExp(`(?<![\\w.])${word.replace(/[.()]/g, '\\$&')}(?!\\w)`).test(text)) found.push(`${path}: ${word}`)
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

test('whatever comes in, only Refused comes out', async () => {
  // Functions from protocol/index.ts that read something from outside
  const {
    readJson, readPayload, readRecord, applyRecord, readMessage, readAuth,
    readCode, readRecovery, readClientFrame, readServerFrame,
    checkTime, checkFields,
    checkSignPub, checkBoxPub, hostOf, Refused
  } = await import('../protocol/index')

  // Values to test: inputs that should be invalid for all parsing functions
  // We exclude valid inputs like empty string for fromB64, or 'x' for checkName/checkTitle/checkText
  const nested100k = '['.repeat(100000) + ']'.repeat(100000)
  const allValues: unknown[] = [
    undefined, null, 0, 1.5, true, [], {},
    { payload: 5, sig: 5 },
    nested100k
  ]
  // For functions typed for string: only invalid strings
  const stringValues: unknown[] = ['', nested100k]
  // For functions typed for Uint8Array
  const bytesValues = stringValues.map(s => new TextEncoder().encode(s as string))

  // Functions to test and their applicable input sets
  // Excluded: fromB64 ('' is valid), checkName/checkTitle/checkText ('x' is valid)
  type Fn = (input: unknown) => unknown
  const fns: Array<[string, Fn, unknown[]]> = [
    ['readJson', (v) => readJson(v as Uint8Array), bytesValues],
    ['readPayload', (v) => readPayload(v), allValues],
    ['readRecord', (v) => readRecord(v), allValues],
    ['applyRecord', (v) => applyRecord(null, v), allValues],
    ['readMessage', (v) => readMessage(v), allValues],
    ['readAuth', (v) => readAuth(v), allValues],
    ['readCode', (v) => readCode(v), allValues],
    ['readRecovery', (v) => readRecovery(v), allValues],
    ['readClientFrame', (v) => readClientFrame(v as string), stringValues],
    ['readServerFrame', (v) => readServerFrame(v as string), stringValues],
    ['checkTime', (v) => checkTime(v), allValues],
    ['checkFields', (v) => checkFields(v, ['a'], []), allValues],
    ['checkSignPub', (v) => checkSignPub(v as string), stringValues],
    ['checkBoxPub', (v) => checkBoxPub(v as string), stringValues],
    ['hostOf', (v) => hostOf(v as string), stringValues]
  ]

  const failures: string[] = []

  for (const [name, fn, inputs] of fns) {
    for (const input of inputs) {
      const label = typeof input === 'string' && input.length > 50
        ? `${input.slice(0, 20)}...(${input.length} chars)`
        : JSON.stringify(input)
      try {
        const result = fn(input)
        // Handle async functions
        if (result instanceof Promise) {
          await result
        }
        // If we got here without throwing, it is a failure (unless Refused was returned, which does not happen)
        failures.push(`${name}(${label}): returned without throwing`)
      } catch (e) {
        if (!(e instanceof Refused)) {
          failures.push(`${name}(${label}): threw ${e instanceof Error ? e.constructor.name : typeof e} instead of Refused`)
        }
        // A Refused is correct, continue
      }
    }
  }

  assert.deepEqual(failures, [], 'All functions should throw Refused for bad inputs')
})
