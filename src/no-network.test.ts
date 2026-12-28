import '../test-support/no-network'
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { service } from './service'

const ROOT = join(import.meta.dirname, '..')

/** The files that one brings with it, itself included. An import of types counts too: more is asked, never less. */
function broughtBy(file: string): Set<string> {
  const all = new Set<string>()
  for (const next = [file]; next.length; ) {
    const f = next.pop()!
    if (all.has(f)) continue
    all.add(f)
    // From the start of a line, since tests hold imports as text for rules of their own; or while it runs
    for (const [, path] of readFileSync(f, 'utf8').matchAll(/(?:^(?:import|export)\b(?:[^'"]*\bfrom)?\s*|\bimport\s*\(\s*)['"](\.[^'"]+)['"]/gm)) {
      const to = join(dirname(f), path!)
      const found = [to, to + '.ts', join(to, 'index.ts')].find((x) => existsSync(x) && statSync(x).isFile())
      if (found) next.push(found)
    }
  }
  return all
}
const CONNECTION = join(ROOT, 'src/connection.ts')
const reaches = (f: string) => broughtBy(f).has(CONNECTION)
/** Its first import, for what it does and not for a name: that one is never left out when the file runs */
const guarded = (text: string) => /^import\b.*/m.exec(text.replace(/\/\*[^]*?\*\//g, ''))?.[0] === "import '../test-support/no-network'"
/** An import() of anything but one whole text */
const late = (text: string) => /\bimport\s*\((?!\s*(?:'[^'\n]*'|"[^"\n]*")?\s*\))/.test(text)
/** The files that Orca's runner takes for tests, wherever they are */
function tests(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'dist') return []
    if (e.isDirectory()) return tests(join(dir, e.name))
    return /\.test\.(?:[cm]?[jt]s|[jt]sx)$/.test(e.name) ? [join(dir, e.name)] : []
  })
}

test('every test file that reaches the connection imports the guard, and before anything else', () => {
  // two-sided.mjs makes a test of this one
  const files = [...tests(ROOT), join(ROOT, 'test-support/two-sided.ts')]
  assert.ok(files.filter(reaches).length > 10)
  assert.deepEqual(files.filter((f) => reaches(f) && !guarded(readFileSync(f, 'utf8'))).map((f) => relative(ROOT, f)), [])
  // A path made while it runs is not followed, so who has one, itself or in what it brings, imports the guard too
  const made = files.filter((f) => [...broughtBy(f)].some((b) => late(readFileSync(b, 'utf8'))))
  assert.deepEqual(made.filter((f) => !guarded(readFileSync(f, 'utf8'))).map((f) => relative(ROOT, f)), [])
})

test('a path made while it runs is told from one that is written', () => {
  for (const text of ["import('./a')", 'import( "./a" )', 'import()']) assert.equal(late(text), false, text)
  for (const text of ["import('./' + name)", 'import(`./${name}`)', 'import(name)']) assert.equal(late(text), true, text)
})

test('an import of its types, or one that is not the first, is not the guard', () => {
  assert.equal(guarded("// what it is\nimport '../test-support/no-network'\nimport { x } from './x'\n"), true)
  for (const text of ["import type { x } from '../test-support/no-network'\n", "import { x } from './x'\nimport '../test-support/no-network'\n", "// import '../test-support/no-network'\n", "/*\nimport '../test-support/no-network'\n*/\n", '']) assert.equal(guarded(text), false, text)
})

test('with the guard alone there is no address', () => assert.equal(service(), null))

/** Another process with the plugin's own connection, as a test file would have it */
function run(address: string) {
  const at = (file: string) => JSON.stringify(pathToFileURL(join(ROOT, file)).href)
  // What would leave is told and goes nowhere: were the guard broken, this test must not be the one that dials
  const code = `
    const left = (url) => { console.log('left: ' + new URL(url).host); throw new Error('no network') }
    globalThis.WebSocket = class { constructor(url) { left(url) } }
    globalThis.fetch = async (url) => left(url)
    await import(${at('test-support/no-network.ts')})
    const { randomBytes, signKey } = await import(${at('protocol/index.ts')})
    const { TeamClock } = await import(${at('src/clock.ts')})
    const { Connection, post } = await import(${at('src/connection.ts')})
    const { setServiceForTests } = await import(${at('src/service.ts')})
    setServiceForTests(${address})
    const who = { team: 'x', role: 'machine', id: 'x', key: await signKey(randomBytes(32)) }
    const c = new Connection(who, { hello() {}, async ready() {}, async event() {}, line() {} }, new TeamClock({ get: () => null, async put() {} }, () => 0))
    c.start()
    await c.idle()
    const why = await post('/v1/teams', {}).catch((e) => e.code)
    c.stop()
    console.log('went on: ' + why)
  `
  const loader = process.execArgv.filter((a, i, all) => a.startsWith('--import') || all[i - 1] === '--import')
  const { NODE_TEST_CONTEXT: _, ...env } = process.env
  return spawnSync(process.execPath, [...loader, '--input-type=module', '-e', code], { encoding: 'utf8', timeout: 20_000, env })
}

test('a test that dials the real address is stopped before it leaves, and its file fails', () => {
  const r = run('null')
  // Both ways out, and the plugin hid each error as it should
  assert.equal(r.stdout, 'went on: lost\n', r.stderr)
  assert.match(r.stderr, /^dialled by a test, and refused: relay\.craftar\.dev, relay\.craftar\.dev$/m)
  assert.equal(r.status, 1)
})

test('this computer is let through, and with no address nothing is dialled', () => {
  for (const [address, left] of [["'ws://127.0.0.1:1'", 'left: 127.0.0.1:1\n'.repeat(2)], ["'none'", '']] as const) {
    const r = run(address)
    assert.equal(r.stdout, left + 'went on: lost\n', r.stderr)
    assert.deepEqual([r.status, r.stderr.includes('refused:')], [0, false], r.stderr)
  }
})
