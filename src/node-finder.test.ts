import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { candidates, inside, openToOthers, ownGroup, passes, still } from './node-finder'

const UID = process.getuid!()
const GID = process.getgid!()
const OURS = { passwd: `acme:x:${UID}:${GID}::/:/bin/sh\n`, group: `acme:x:${GID}:\n` }

function place(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'acme-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
/** A stand-in for Node that says what it is told, and leaves a mark that it ran */
function stub(path: string, says: string): string {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeFileSync(path, `#!/bin/sh\n: > '${path}.ran'\n${says}\n`)
  chmodSync(path, 0o755)
  return path
}
/** A file that runs and is not a script. Nothing here starts it. */
function binary(path: string): string {
  stub(path, '')
  writeFileSync(path, '\x7fELF')
  return path
}
const find = (top: string, pathEnv: string, more: Partial<Parameters<typeof candidates>[0]> = {}) =>
  candidates({ groups: () => null, pathEnv, execPath: '/nonexistent', execVersion: 'v24.1.0', uid: UID, tmp: [], workspaces: [], top, ...more })

test('the own group: the four cases, and whatever cannot be read', () => {
  const is = (passwd: string, group: string) => ownGroup({ passwd, group }, 1000)
  const ana = 'ana:x:1000:1000::/home/ana:/bin/sh\n'
  assert.equal(is('root:x:0:0::/:/bin/sh\n' + ana, 'root:x:0:\nana:x:1000:\n'), 1000)
  assert.equal(is(ana, 'ana:x:1000:ana\n'), 1000)
  assert.equal(is(ana, 'ana:x:1000:ana,ben\n'), null)
  assert.equal(is(ana + 'ben:x:1001:1000::/home/ben:/bin/sh\n', 'ana:x:1000:\n'), null)
  assert.equal(is('ben:x:1001:1001::/:/bin/sh\n', 'ana:x:1000:\n'), null)
  assert.equal(is(ana, 'users:x:100:ana\n'), null)
  assert.equal(is(ana, 'ana:x:1000:\nalso:x:1000:ben\n'), null)
  assert.equal(is('', ''), null)
  assert.equal(ownGroup(null, 1000), null)
})

test('who can write: another owner, everyone, or a group with others', () => {
  const its = (uid: number, gid: number, mode: number) => ({ uid, gid, mode }) as never
  assert.equal(openToOthers(its(1000, 1000, 0o755), 1000, null), false)
  assert.equal(openToOthers(its(1000, 1000, 0o775), 1000, null), true)
  assert.equal(openToOthers(its(1000, 1000, 0o775), 1000, 1000), false)
  assert.equal(openToOthers(its(1000, 1001, 0o775), 1000, 1000), true)
  assert.equal(openToOthers(its(1000, 1000, 0o777), 1000, 1000), true)
  assert.equal(openToOthers(its(0, 0, 0o755), 1000, null), false)
  assert.equal(openToOthers(its(0, 0, 0o755), 1000, null, false), true)
  assert.equal(openToOthers(its(1001, 1000, 0o755), 1000, 1000), true)
})

test('inside is by whole names', () => {
  assert.equal(inside('/a/b', '/a'), true)
  assert.equal(inside('/a', '/a'), true)
  assert.equal(inside('/ab', '/a'), false)
  assert.equal(inside('/a', '/'), true)
})

test('in the order of PATH, links resolved, each once, then the one of Orca; and none ran', async (t) => {
  const top = place(t)
  const one = binary(join(top, 'one/node'))
  const two = binary(join(top, 'two/node'))
  const orca = binary(join(top, 'orca/orca'))
  mkdirSync(join(top, 'link'), { mode: 0o700 })
  symlinkSync(two, join(top, 'link/node'))
  mkdirSync(join(top, 'folder/node'), { recursive: true, mode: 0o700 })
  writeFileSync(join(top, 'node'), 'not one that runs', { mode: 0o600 })
  const path = ['relative', '', '.', join(top, 'none'), join(top, 'folder'), top, join(top, 'link'), join(top, 'one'), join(top, 'two')].join(':')
  assert.deepEqual(await find(top, path, { execPath: orca }), [
    { path: two, asOrca: false },
    { path: one, asOrca: false },
    { path: orca, asOrca: true },
  ])
  assert.deepEqual(await find(top, '', { execPath: orca, execVersion: 'v20.9.0' }), [])
})

test('one that others can change, itself or by any folder above it, does not count', async (t) => {
  const top = place(t)
  const node = binary(join(top, 'a/b/node'))
  const seen = async (groups: () => typeof OURS | null = () => null) => (await find(top, dirname(node), { groups })).length
  assert.equal(await seen(), 1)
  for (const at of [node, dirname(node), join(top, 'a'), top]) {
    chmodSync(at, 0o757)
    assert.equal(await seen(() => OURS), 0, at)
    // As nvm leaves its folders: right only for the group that is the person's alone
    chmodSync(at, 0o775)
    assert.equal(await seen(), 0, at)
    assert.equal(await seen(() => OURS), 1, at)
    assert.equal(await seen(() => ({ ...OURS, group: `acme:x:${GID}:ben\n` })), 0, at)
    chmodSync(at, 0o755)
  }
  // The whole way up to the root of the disk, and a temporary folder is open to everyone
  assert.deepEqual(await find('/', dirname(node)), [])
})

test('one in a temporary folder or in a workspace does not count, by a link either', async (t) => {
  const top = place(t)
  const node = binary(join(top, 'work/bin/node'))
  symlinkSync(join(top, 'work'), join(top, 'also'))
  mkdirSync(join(top, 'link'), { mode: 0o700 })
  symlinkSync(node, join(top, 'link/node'))
  const path = join(top, 'link')
  assert.equal((await find(top, path)).length, 1)
  for (const away of ['work', 'also']) {
    assert.deepEqual(await find(top, path, { workspaces: [join(top, away)] }), [])
    assert.deepEqual(await find(top, path, { tmp: [join(top, away)] }), [])
  }
})

test('a path with a line end does not count: the launcher reads one line', async (t) => {
  const top = place(t)
  const node = binary(join(top, 'a\nb/node'))
  assert.deepEqual(await find(top, dirname(node)), [])
})

test('version 22 or later, said in exactly one form, within the time and the size', async (t) => {
  const top = place(t)
  const one = (says: string, wait?: number) => passes({ path: stub(join(top, 'node'), says), asOrca: false }, wait)
  assert.equal(await passes({ path: process.execPath, asOrca: false }), true)
  for (const v of ['v22.0.0', 'v100.1.2']) assert.equal(await one(`echo ${v}`), true, v)
  for (const v of ['v20.11.1', 'v2.2.2', '22.0.0', 'v22.0', 'v22.0.0-nightly', 'x v22.0.0', 'v22.0.0 x', '']) assert.equal(await one(`echo '${v}'`), false, v)
  assert.equal(await one('echo v22.0.0; echo more'), false)
  assert.equal(await one('echo v22.0.0; exit 1'), false)
  assert.equal(await one('echo v22.0.0; while :; do echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; done'), false)
  const from = Date.now()
  assert.equal(await one('while :; do :; done', 200), false)
  assert.ok(Date.now() - from < 2_000)
  assert.equal(await passes({ path: join(top, 'none'), asOrca: false }), false)
})

test('it runs with nothing of the environment, at the root, and only --version', async (t) => {
  const top = place(t)
  const node = stub(join(top, 'node'), `{ echo "$#" "$1"; pwd; env | grep -v '^\\(PWD\\|SHLVL\\|_\\|OLDPWD\\)='; } > '${top}/said'\necho v22.0.0`)
  // `env` is found by the shell's own default PATH
  assert.equal(await passes({ path: node, asOrca: false }), true)
  const { readFileSync } = await import('node:fs')
  assert.equal(readFileSync(join(top, 'said'), 'utf8'), '1 --version\n/\n')
})

test('the one of Orca is not run', async (t) => {
  const node = stub(join(place(t), 'orca'), 'echo no')
  assert.equal(await passes({ path: node, asOrca: true }), true)
  assert.ok(!existsSync(node + '.ran'))
})

test('a script is not a Node: what it runs is chosen by PATH; and looking at it ran nothing', async (t) => {
  const top = place(t)
  const script = stub(join(top, 'one/node'), 'echo v22.0.0')
  const node = binary(join(top, 'two/node'))
  assert.deepEqual(await find(top, `${dirname(script)}:${dirname(node)}`), [{ path: node, asOrca: false }])
  assert.ok(!existsSync(script + '.ran'))
})

test('a recorded Node is still good only as it was', (t) => {
  const top = place(t)
  const path = binary(join(top, 'a/node'))
  const is = (at = path) => still({ path: at, asOrca: false }, OURS, UID, top)
  assert.equal(is(), true)
  chmodSync(dirname(path), 0o777)
  assert.equal(is(), false)
  chmodSync(dirname(path), 0o700)
  chmodSync(path, 0o600)
  assert.equal(is(), false)
  symlinkSync(path, join(top, 'link'))
  chmodSync(path, 0o700)
  assert.equal(is(join(top, 'link')), false)
  rmSync(path)
  assert.equal(is(), false)
})
