import '../test-support/no-network'
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const ROOT = join(import.meta.dirname, '..')

/** The files that one brings with it, itself included. An import of types counts too: more is asked, never less. */
function broughtBy(file: string, text = (f: string) => readFileSync(f, 'utf8')): Set<string> {
  const all = new Set<string>()
  for (const next = [file]; next.length; ) {
    const f = next.pop()!
    if (all.has(f)) continue
    all.add(f)
    for (const [, path] of text(f).matchAll(/\b(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
      const to = join(dirname(f), path!)
      const found = [to, to + '.ts', join(to, 'index.ts')].find((x) => existsSync(x) && statSync(x).isFile())
      if (found) next.push(found)
    }
  }
  return all
}
const CONNECTION = join(ROOT, 'src/connection.ts')
const GUARD = join(ROOT, 'test-support/no-network.ts')
const unguarded = (files: string[], text?: (f: string) => string) =>
  files.filter((f) => { const b = broughtBy(f, text); return b.has(CONNECTION) && !b.has(GUARD) }).map((f) => relative(ROOT, f))

test('every test file that reaches the connection brings the guard with it', () => {
  const files = ['src', 'protocol', 'program', 'test-support', 'scripts'].filter((d) => existsSync(join(ROOT, d)))
    .flatMap((d) => (readdirSync(join(ROOT, d), { recursive: true }) as string[]).map((f) => join(ROOT, d, f))).filter((f) => /\.test\.\w+$/.test(f))
  // two-sided.mjs makes a test of this one
  files.push(join(ROOT, 'test-support/two-sided.ts'))
  assert.ok(files.filter((f) => broughtBy(f).has(CONNECTION)).length > 10)
  assert.deepEqual(unguarded(files), [])
  // and it would say which one does not
  const worker = join(ROOT, 'src/panel-team.test.ts')
  assert.deepEqual(unguarded([worker], (f) => readFileSync(f, 'utf8').replaceAll('no-network', 'nothing')), ['src/panel-team.test.ts'])
})

/** Another process with the plugin's own connection, as a test file would have it */
function run(address: string) {
  const at = (file: string) => JSON.stringify(pathToFileURL(join(ROOT, file)).href)
  const code = `
    import ${at('test-support/no-network.ts')}
    import { randomBytes, signKey } from ${at('protocol/index.ts')}
    import { TeamClock } from ${at('src/clock.ts')}
    import { Connection, post } from ${at('src/connection.ts')}
    import { setServiceForTests } from ${at('src/service.ts')}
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
  // both ways out, and the plugin hid each error as it should
  assert.match(r.stdout, /^went on: lost$/m, r.stderr)
  assert.match(r.stderr, /^dialled by a test, and refused: relay\.craftar\.dev, relay\.craftar\.dev$/m)
  assert.equal(r.status, 1)
})

test('this computer is let through, and with no address nothing is dialled', () => {
  for (const address of ["'ws://127.0.0.1:1'", "'none'"]) {
    const r = run(address)
    assert.match(r.stdout, /^went on: lost$/m, r.stderr)
    assert.deepEqual([r.status, r.stderr.includes('refused:')], [0, false], r.stderr)
  }
})
