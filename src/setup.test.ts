import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { frame } from './frame'
import type { Node } from './node-finder'
import { Setup, WHY, type Look, type Recorded } from './setup'

const PLUGIN = fileURLToPath(new URL('..', import.meta.url))
const BASE = '.local/share/craftar/communication'
const CLAUDE = '.claude/skills/craftar-communication'
const AGENTS = '.agents/skills/craftar-communication'
const UID = process.getuid!()
const GID = process.getgid!()
const OURS = { passwd: `acme:x:${UID}:${GID}::/:/bin/sh\n`, group: `acme:x:${GID}:\n` }
const REAL = [CLAUDE, AGENTS, BASE].map((f) => join(homedir(), f))
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')

/** Everything under a folder: kind, mode and content */
function tree(folder: string): Record<string, string> {
  const all: Record<string, string> = {}
  const walk = (at: string, name: string) => {
    const its = lstatSync(at)
    const mode = (its.mode & 0o777).toString(8)
    if (its.isSymbolicLink()) all[name] = `link ${readlinkSync(at)}`
    else if (its.isDirectory()) {
      all[name] = `folder ${mode}`
      for (const f of readdirSync(at)) walk(join(at, f), join(name, f))
    } else if (its.isFile()) all[name] = `file ${mode} ${hash(readFileSync(at))}`
    // The socket of a plugin that is in use on this computer: it cannot be read
    else all[name] = `other ${mode}`
  }
  if (existsSync(folder)) walk(folder, '.')
  return all
}
const before = REAL.map(tree)

function place(t: TestContext, name = 'home') {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'acme-')))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  const home = join(top, name)
  mkdirSync(home, { mode: 0o700 })
  mkdirSync(join(home, '.claude'), { mode: 0o700 })
  const node = (n: string) => {
    const path = join(top, n)
    writeFileSync(path, '#!/bin/sh\n', { mode: 0o755 })
    return { path, asOrca: false }
  }
  const w = {
    top, home, nodes: [node('node1'), node('node2')] as Node[], bad: [] as string[], changed: [] as string[], ran: [] as string[], saves: [] as (Recorded | null)[],
    record: null as Recorded | null, plugin: PLUGIN, version: '1.0.0', platform: 'linux', groups: OURS as typeof OURS | null, uid: UID, time: 0,
    before: (_step: string, _path: string): void => {},
    make: () =>
      new Setup({
        home, plugin: w.plugin, version: w.version, platform: w.platform, uid: w.uid, now: () => w.time,
        candidates: async () => w.nodes.filter((n) => existsSync(n.path)),
        passes: async (n) => (w.ran.push(n.path), !w.bad.includes(n.path)),
        load: async () => structuredClone(w.record),
        save: async (r) => void (w.saves.push(structuredClone(r)), (w.record = structuredClone(r))),
        still: (n) => existsSync(n.path) && !w.changed.includes(n.path),
        groups: () => w.groups,
        before: (step, path) => w.before(step, path),
      }),
    /** Looks, as the panel does, then presses */
    press: async (act: 'install' | 'update' = 'install'): Promise<Look> => {
      const s = w.make()
      return s[act](await s.look())
    },
    at: (f: string) => join(home, f),
  }
  return w
}
const whys = (l: Look) => l.notes.map((n) => n.why)

test('the sentences of the plan', () => {
  assert.deepEqual(WHY, {
    folder: 'Another program put a folder there.',
    link: 'It is a link.',
    edited: 'It was changed by hand. Delete it, then press Set up again.',
    open: 'Other accounts of this computer can write there.',
    long: 'The path is too long.',
    letters: 'The path has a character that cannot be used here.',
    disk: 'That disk does not allow it.',
    old: 'That Node did not answer as version 22 or later. This one is next.',
    node: 'No Node of version 22 or later was found.',
  })
})

test('looking writes nothing and runs nothing, and names the three folders and the Node', async (t) => {
  const w = place(t)
  const was = tree(w.home)
  const l = await w.make().look()
  assert.deepEqual(l, { state: 'none', hand: false, ours: false, node: w.nodes[0], folders: [w.at(BASE), w.at(AGENTS), w.at(CLAUDE)], notes: [], rule: null })
  assert.deepEqual(tree(w.home), was)
  assert.deepEqual([w.ran, w.saves], [[], []])
})

test('Set up writes the three folders, for this account only, and records each', async (t) => {
  const w = place(t)
  const l = await w.press()
  assert.equal(l.state, 'ready')
  assert.equal(l.hand, true)
  assert.deepEqual(l.notes, [])
  assert.deepEqual(w.ran, [w.nodes[0].path])
  const all = tree(w.home)
  const files = Object.fromEntries(Object.entries(all).filter(([, v]) => v.startsWith('file')).map(([k, v]) => [k, v.split(' ')[1]]))
  assert.deepEqual(files, {
    [`${BASE}/craftar-message`]: '700', [`${BASE}/craftar-message.mjs`]: '600', [`${BASE}/node-path`]: '600',
    [`${AGENTS}/SKILL.md`]: '600', [`${CLAUDE}/SKILL.md`]: '600',
  })
  for (const f of [BASE, `${BASE}/run`, AGENTS, CLAUDE, '.agents', '.claude/skills']) assert.equal(all[f], 'folder 700', f)
  assert.equal(readFileSync(w.at(`${BASE}/node-path`), 'utf8'), w.nodes[0].path + '\n')
  assert.deepEqual(
    w.record!.files.map((f) => [f.path, f.sha256]).sort(),
    Object.keys(files).map((f) => [w.at(f), hash(readFileSync(w.at(f)))]).sort()
  )
  assert.equal(w.record!.version, '1.0.0')
  assert.equal(w.record!.protocol, 1)
  const again = await w.press()
  assert.equal(again.state, 'ready')
  assert.deepEqual(tree(w.home), all)
})

test('one path in the skill, the rule, the notice and the frame; and the skill grants itself nothing', async (t) => {
  for (const name of ['home', 'acme home \u00e9']) {
    const w = place(t, name)
    const { rule } = await w.press()
    const program = w.make().program()
    assert.equal(program, name === 'home' ? w.at(`${BASE}/craftar-message`) : `'${w.at(`${BASE}/craftar-message`)}'`)
    assert.equal(rule, `Bash(${program} read *)`)
    const skill = readFileSync(w.at(`${CLAUDE}/SKILL.md`), 'utf8')
    assert.equal(readFileSync(w.at(`${AGENTS}/SKILL.md`), 'utf8'), skill)
    assert.ok(skill.includes(`\n    ${program}\n`))
    assert.equal(skill.split(program).length - 1, 3)
    assert.doesNotMatch(skill, /\{\{|allowed-tools|hooks|CRAFTAR_/)
    const message = { id: 'm', conversation: 'c', from: 'b', title: 't', text: 'x', at: '2026-01-01T00:00:00Z' }
    const shown = frame(message, { to: 'Ben', short: null, shown: 'Ben' } as never, 'acme', 1, '0'.repeat(32), program, (n) => new Uint8Array(n))
    assert.ok(shown?.includes(`${program} reply `))
  }
})

test('with no ~/.claude its folder is skipped, and an update adds it once it exists', async (t) => {
  const w = place(t)
  rmSync(w.at('.claude'), { recursive: true })
  const l = await w.press()
  assert.equal(l.state, 'ready')
  assert.deepEqual(l.folders, [w.at(BASE), w.at(AGENTS)])
  assert.ok(!existsSync(w.at('.claude')))
  mkdirSync(w.at('.claude'), { mode: 0o700 })
  // Its skill is missing, and the panel offers it
  assert.deepEqual([(await w.make().look()).state, (await w.make().look()).hand], ['update', true])
  assert.equal((await w.press('update')).state, 'ready')
  assert.ok(existsSync(w.at(`${CLAUDE}/SKILL.md`)))
})

test('each reason: nothing is written, nothing is recorded, and what was there stays byte for byte', async (t) => {
  type Place = ReturnType<typeof place>
  const cases: [string, Look['notes'][0]['why'], (w: Place) => unknown][] = [
    ['a folder of another program', 'folder', (w) => mkdirSync(w.at(CLAUDE), { recursive: true, mode: 0o700 })],
    ['the same in ~/.agents', 'folder', (w) => mkdirSync(w.at(AGENTS), { recursive: true, mode: 0o700 })],
    ['the same for the program', 'folder', (w) => mkdirSync(w.at(BASE), { recursive: true, mode: 0o700 })],
    ['a file in its place', 'folder', (w) => (mkdirSync(w.at('.claude/skills'), { mode: 0o700 }), writeFileSync(w.at(CLAUDE), 'x'))],
    ['a file as a parent', 'folder', (w) => writeFileSync(w.at('.agents'), 'x')],
    ['a link in its place', 'link', (w) => (mkdirSync(w.at('.claude/skills'), { mode: 0o700 }), symlinkSync(w.top, w.at(CLAUDE)))],
    ['a link to nothing in its place', 'link', (w) => (mkdirSync(w.at('.claude/skills'), { mode: 0o700 }), symlinkSync('/nonexistent', w.at(CLAUDE)))],
    ['a parent that leads out of the home', 'link', (w) => (mkdirSync(join(w.top, 'out')), symlinkSync(join(w.top, 'out'), w.at('.agents')))],
    ['a parent that leads nowhere', 'link', (w) => symlinkSync('/nonexistent', w.at('.agents'))],
    ['a parent open to everyone', 'open', (w) => chmodSync(w.at('.claude'), 0o777)],
    ['a home open to everyone', 'open', (w) => chmodSync(w.home, 0o777)],
    ['a parent open to a group with others', 'open', (w) => (chmodSync(w.at('.claude'), 0o775), (w.groups = { ...OURS, group: `acme:x:${GID}:ben\n` }))],
    ['a parent open to a group nobody can tell', 'open', (w) => (chmodSync(w.at('.claude'), 0o775), (w.groups = null))],
    ['a parent of another account', 'open', (w) => (w.uid = UID + 1)],
    ['no Node', 'node', (w) => (w.nodes = [])],
  ]
  for (const [name, why, change] of cases) {
    const w = place(t)
    change(w)
    const was = tree(w.top)
    const l = await w.press()
    assert.equal(l.state, 'none', name)
    assert.ok(whys(l).includes(why), `${name}: ${whys(l)}`)
    assert.deepEqual(tree(w.top), was, name)
    assert.deepEqual([w.saves, w.ran, l.hand, l.rule], [[], [], false, null], name)
  }
  for (const [name, why] of [['h'.repeat(80), 'long'], ["it's", 'letters'], ['a$b', 'letters'], ['a\u200bb', 'letters']]) {
    const w = place(t, name)
    const was = tree(w.top)
    assert.ok(whys(await w.press()).includes(why as never), name)
    assert.deepEqual(tree(w.top), was)
    assert.equal(w.saves.length, 0)
  }
})

test('a long home with a letter that is not taken is told at once', async (t) => {
  const w = place(t, `${'a'.repeat(24)}$b`)
  const { user } = process.cpuUsage()
  const { notes } = await w.make().look()
  assert.ok(notes.some((n) => n.why === 'letters'))
  assert.ok(process.cpuUsage().user - user < 500_000, 'the time does not double with each letter')
})

test('the longest path a socket can have', async (t) => {
  const w = place(t, 'x')
  const room = 107 - Buffer.byteLength(join(w.home, BASE, 'run/worker.sock'))
  const at = async (more: number) => whys(await place(t, 'x' + 'y'.repeat(more)).make().look())
  assert.deepEqual(await at(room), [])
  assert.deepEqual(await at(room + 1), ['long'])
})

test('a parent that is a link inside the home is shown where it leads, and used', async (t) => {
  const w = place(t)
  rmSync(w.at('.claude'), { recursive: true })
  mkdirSync(w.at('dotfiles/claude'), { recursive: true, mode: 0o700 })
  symlinkSync('dotfiles/claude', w.at('.claude'))
  const l = await w.press()
  assert.equal(l.state, 'ready')
  assert.equal(l.folders[2], w.at('dotfiles/claude/skills/craftar-communication'))
  assert.ok(existsSync(w.at('dotfiles/claude/skills/craftar-communication/SKILL.md')))
})

test('folders of the person alone, as 0775 with their own group, are used', async (t) => {
  const w = place(t)
  chmodSync(w.at('.claude'), 0o775)
  assert.equal((await w.press()).state, 'ready')
})

test('a click does only what was shown before it', async (t) => {
  const w = place(t)
  const s = w.make()
  const shown = await s.look()
  assert.equal(shown.node!.path, w.nodes[0].path)
  w.nodes.shift()
  // The panel reads again before the click arrives, and the click still carries what was on the screen
  const now = await s.check()
  const l = await s.install(shown)
  assert.deepEqual([l.state, l.node, w.ran, w.saves], ['none', w.nodes[0], [], []])
  assert.equal((await s.install({ ...now, folders: now.folders.slice(1) })).state, 'none')
  assert.deepEqual(w.saves, [])
  assert.equal((await s.install({ folders: now.folders, node: { asOrca: false, path: now.node!.path } })).state, 'ready')
})

test('a Node that is too old is passed over on the click, and the next one is shown for another click', async (t) => {
  const w = place(t)
  w.bad = [w.nodes[0].path]
  const was = tree(w.home)
  const s = w.make()
  const first = await s.look()
  assert.deepEqual(first.node, w.nodes[0])
  const l = await s.install(first)
  assert.deepEqual([l.state, l.node, l.notes], ['none', w.nodes[1], [{ path: w.nodes[0].path, why: 'old' }]])
  assert.deepEqual(tree(w.home), was)
  assert.equal(w.saves.length, 0)
  w.bad = w.nodes.map((n) => n.path)
  const none = await s.install(l)
  assert.deepEqual([none.node, whys(none)], [null, ['node']])
  w.bad = []
  assert.equal((await s.install(none)).state, 'none')
  assert.equal((await w.press()).state, 'ready')
})

test('a look is kept for 60 seconds, or until the next act', async (t) => {
  const w = place(t)
  const s = w.make()
  assert.equal((await s.look()).notes.length, 0)
  chmodSync(w.at('.claude'), 0o777)
  w.time = 59_999
  assert.equal((await s.look()).notes.length, 0)
  w.time = 60_000
  assert.deepEqual(whys(await s.look()), ['open'])
  chmodSync(w.at('.claude'), 0o700)
  assert.deepEqual(whys(await s.look()), ['open'])
  // The click checks again by itself, whatever the kept look said
  assert.equal((await s.install(await s.look())).state, 'ready')
  assert.equal((await s.look()).state, 'ready')
  // What Hand over asks is never the kept one
  writeFileSync(w.at(`${BASE}/craftar-message`), 'mine')
  assert.equal((await s.look()).state, 'ready')
  const now = await s.check()
  assert.deepEqual([now.state, now.hand, now.rule], ['broken', false, null])
})

test('a crash at each step, then Set up again: whole, and nothing half made is left', async (t) => {
  let steps = 0
  for (let stop = 0; ; stop++) {
    const w = place(t)
    let n = 0
    w.before = () => {
      if (n++ === stop) throw new Error('crash')
    }
    const crashed = await w.press().then(() => false, (e) => e.message === 'crash')
    w.before = () => {}
    if (!crashed) {
      steps = stop
      break
    }
    const l = await w.press()
    assert.equal(l.state, 'ready', String(stop))
    assert.deepEqual(l.notes, [], String(stop))
    const left = Object.keys(tree(w.home)).filter((f) => f.endsWith('.new'))
    assert.deepEqual(left, [])
  }
  // The record, seven folders at least, five files, the last record
  assert.ok(steps >= 14, String(steps))
})

test('a crash at each step of an update, then Update again', async (t) => {
  for (let stop = 0; ; stop++) {
    const w = place(t)
    await w.press()
    next(w)
    w.nodes.shift()
    unlinkSync(join(w.top, 'node1'))
    let n = 0
    w.before = () => {
      if (n++ === stop) throw new Error('crash')
    }
    const crashed = await w.press('update').then(() => false, (e) => e.message === 'crash')
    w.before = () => {}
    if (!crashed) {
      assert.ok(stop >= 5, String(stop))
      break
    }
    const between = await w.make().look()
    assert.ok(['no_node', 'update'].includes(between.state), `${stop} ${between.state}`)
    assert.deepEqual(between.notes, [])
    assert.equal((await w.press('update')).state, 'ready', String(stop))
    assert.equal(readFileSync(w.at(`${BASE}/node-path`), 'utf8'), w.nodes[0].path + '\n')
    assert.equal(w.record!.files.length, 5)
  }
})

test('half a file that a stopped worker left goes, also after a new version or by Remove, and nothing else does', async (t) => {
  for (const how of ['same', 'new', 'remove']) {
    const w = place(t)
    const was = tree(w.home)
    w.before = (step) => {
      if (step === 'link') throw new Error('crash')
    }
    await assert.rejects(w.press())
    w.before = () => {}
    const [left] = readdirSync(w.at(BASE)).filter((f) => f.endsWith('.new'))
    assert.match(left, /^\.craftar-message\.mjs\.[0-9a-f]{16}\.new$/)
    writeFileSync(w.at(`${BASE}/${left}`), 'half')
    const other = w.at(`${BASE}/.craftar-message.mjs.0000000000000000.new`)
    if (how !== 'remove') writeFileSync(other, 'mine')
    if (how === 'new') next(w)
    if (how === 'remove') {
      await w.make().remove()
      assert.deepEqual(tree(w.home), was)
      continue
    }
    assert.equal((await w.press()).state, 'ready')
    assert.deepEqual(readdirSync(w.at(BASE)).filter((f) => f.endsWith('.new')), ['.craftar-message.mjs.0000000000000000.new'])
    assert.equal(readFileSync(other, 'utf8'), 'mine')
  }
})

test('a file made between the check and the write is left alone', async (t) => {
  const w = place(t)
  w.before = (step, path) => {
    if (step === 'link' && path.endsWith('node-path')) writeFileSync(path, 'mine')
  }
  const l = await w.press()
  assert.equal(l.state, 'broken')
  assert.deepEqual(l.notes, [{ path: w.at(`${BASE}/node-path`), why: 'edited' }])
  assert.equal(readFileSync(w.at(`${BASE}/node-path`), 'utf8'), 'mine')
  w.before = () => {}
  assert.equal((await w.press()).state, 'broken')
  assert.equal(readFileSync(w.at(`${BASE}/node-path`), 'utf8'), 'mine')
  unlinkSync(w.at(`${BASE}/node-path`))
  assert.equal((await w.press()).state, 'ready')
})

test('a folder made between the check and the write is left alone', async (t) => {
  const w = place(t)
  w.before = (step, path) => {
    if (step === 'folder' && path === w.at(CLAUDE)) mkdirSync(path)
  }
  const l = await w.press()
  assert.notEqual(l.state, 'ready')
  assert.deepEqual(l.notes.filter((n) => n.path === w.at(CLAUDE)).map((n) => n.why), ['folder'])
  assert.deepEqual(readdirSync(w.at(CLAUDE)), [])
  assert.ok(!w.record!.folders.includes(w.at(CLAUDE)))
})

/** A plugin of the next version, whose program and skill changed */
function next(w: ReturnType<typeof place>): void {
  const plugin = join(w.top, 'next')
  for (const f of ['program', 'skill']) cpSync(join(PLUGIN, f), join(plugin, f), { recursive: true })
  for (const f of ['program/craftar-message.mjs', 'skill/SKILL.md']) writeFileSync(join(plugin, f), readFileSync(join(plugin, f), 'utf8') + '\n')
  w.plugin = plugin
  w.version = '1.1.0'
}

test('a new version replaces nothing by itself, and Update replaces what still matches', async (t) => {
  const w = place(t)
  await w.press()
  const was = tree(w.home)
  next(w)
  const l = await w.make().look()
  assert.deepEqual([l.state, l.hand], ['update', true])
  assert.equal((await w.press('install')).state, 'update')
  assert.deepEqual(tree(w.home), was)
  w.record!.protocol = 0
  const old = await w.make().look()
  assert.deepEqual([old.state, old.hand, old.rule], ['update', false, null])
  w.ran = []
  const done = await w.press('update')
  assert.deepEqual([done.state, done.hand, w.record!.version, w.record!.protocol], ['ready', true, '1.1.0', 1])
  assert.deepEqual(w.ran, [])
  assert.equal(readFileSync(w.at(`${BASE}/craftar-message.mjs`), 'utf8'), readFileSync(join(w.plugin, 'program/craftar-message.mjs'), 'utf8'))
  assert.equal(statSync(w.at(`${BASE}/craftar-message`)).mode & 0o777, 0o700)
})

/** A plugin of another version, in a folder of its own, with one of its files changed or none */
function other(w: ReturnType<typeof place>, version: string, change?: { file: string; to: (was: string) => string }): void {
  const plugin = join(w.top, 'plugin ' + version)
  for (const f of ['program', 'skill']) cpSync(join(PLUGIN, f), join(plugin, f), { recursive: true })
  if (change) writeFileSync(join(plugin, change.file), change.to(readFileSync(join(plugin, change.file), 'utf8')))
  w.plugin = plugin
  w.version = version
}

test('a new version with the same files is up to date at each start, and writes nothing', async (t) => {
  const w = place(t)
  await w.press()
  const [was, saves] = [tree(w.home), w.saves.length]
  other(w, '1.0.1')
  for (let start = 0; start < 3; start++) {
    const l = await w.make().look()
    assert.deepEqual([l.state, l.hand, l.notes, l.rule !== null], ['ready', true, [], true], String(start))
  }
  assert.deepEqual(tree(w.home), was)
  assert.equal(w.saves.length, saves)
  assert.equal(w.record!.version, '1.0.0')
  // The one after it changed a file
  next(w)
  assert.equal((await w.make().look()).state, 'update')
  assert.equal((await w.press('update')).state, 'ready')
  assert.equal(w.record!.version, '1.1.0')
})

test('a new version that changed any one file is an update, which nothing but the press writes', async (t) => {
  for (const file of ['program/craftar-message.mjs', 'program/craftar-message', 'skill/SKILL.md']) {
    const w = place(t)
    await w.press()
    const [was, saves] = [tree(w.home), w.saves.length]
    other(w, '1.0.1', { file, to: (text) => text + '\n' })
    const l = await w.make().look()
    assert.deepEqual([l.state, l.hand], ['update', true], file)
    assert.deepEqual(tree(w.home), was, file)
    assert.equal(w.saves.length, saves, file)
    assert.equal((await w.press('update')).state, 'ready', file)
    assert.notDeepEqual(tree(w.home), was, file)
    assert.equal(w.record!.version, '1.0.1', file)
  }
})

test('with the same files in a new version, one gone or edited is still broken, and nobody writes over an edit', async (t) => {
  const w = place(t)
  await w.press()
  const [gone, edited] = [w.at(`${CLAUDE}/SKILL.md`), w.at(`${AGENTS}/SKILL.md`)]
  other(w, '1.0.1')
  unlinkSync(gone)
  assert.deepEqual([(await w.make().look()).state, (await w.make().look()).hand], ['broken', false])
  assert.ok(!existsSync(gone))
  writeFileSync(edited, 'mine')
  for (const act of ['install', 'update'] as const) {
    const l = await w.press(act)
    assert.deepEqual([l.state, l.notes], ['broken', [{ path: edited, why: 'edited' }]], act)
    assert.equal(readFileSync(edited, 'utf8'), 'mine', act)
    assert.ok(existsSync(gone), act)
  }
})

test('with the same files in a new version, a skill folder that was not there before is still offered', async (t) => {
  const w = place(t)
  rmSync(w.at('.claude'), { recursive: true })
  await w.press()
  other(w, '1.0.1')
  assert.equal((await w.make().look()).state, 'ready')
  mkdirSync(w.at('.claude'), { mode: 0o700 })
  assert.equal((await w.make().look()).state, 'update')
  assert.ok(!existsSync(w.at('.claude/skills')))
})

test('an update that stopped before its last record still has to end, though every file is the new one', async (t) => {
  const w = place(t)
  await w.press()
  next(w)
  w.before = (step) => {
    if (step === 'last') throw new Error('crash')
  }
  await assert.rejects(w.press('update'))
  w.before = () => {}
  assert.equal(readFileSync(w.at(`${CLAUDE}/SKILL.md`), 'utf8').endsWith('\n\n'), true)
  assert.equal((await w.make().look()).state, 'update')
  assert.equal((await w.press('update')).state, 'ready')
  assert.deepEqual([w.record!.version, w.record!.fresh], ['1.1.0', undefined])
})

test('other line ends are another file; on Windows a new version offers nothing', async (t) => {
  const w = place(t)
  await w.press()
  const [was, saves] = [tree(w.home), w.saves.length]
  other(w, '1.0.1', { file: 'skill/SKILL.md', to: (text) => text.replaceAll('\n', '\r\n') })
  assert.equal((await w.make().look()).state, 'update')
  w.platform = 'win32'
  const l = await w.make().look()
  assert.deepEqual([l.state, l.hand, l.notes], ['unsupported', false, []])
  assert.equal((await w.make().update(l)).state, 'unsupported')
  assert.deepEqual(tree(w.home), was)
  assert.equal(w.saves.length, saves)
})

test('an update leaves an edited file, before the click or between the check and the rename', async (t) => {
  for (const when of ['before', 'between']) {
    const w = place(t)
    await w.press()
    next(w)
    const path = w.at(`${CLAUDE}/SKILL.md`)
    if (when === 'before') writeFileSync(path, 'mine')
    else w.before = (step, at) => {
      if (step === 'rename' && at === path) writeFileSync(path, 'mine')
    }
    const l = await w.press('update')
    assert.equal(l.state, 'broken', when)
    assert.deepEqual(l.notes, [{ path, why: 'edited' }])
    assert.equal(readFileSync(path, 'utf8'), 'mine')
    assert.ok(readFileSync(w.at(`${AGENTS}/SKILL.md`), 'utf8').endsWith('\n\n'))
    assert.deepEqual(readdirSync(w.at(CLAUDE)), ['SKILL.md'])
    unlinkSync(path)
    w.before = () => {}
    assert.equal((await w.press()).state, 'ready')
    assert.equal(w.record!.version, '1.1.0')
  }
})

test('a file gone or changed is broken; Set up writes only what is missing', async (t) => {
  const w = place(t)
  await w.press()
  unlinkSync(w.at(`${CLAUDE}/SKILL.md`))
  writeFileSync(w.at(`${AGENTS}/SKILL.md`), 'mine')
  w.ran = []
  const l = await w.make().look()
  assert.deepEqual([l.state, l.hand], ['broken', false])
  const after = await w.press()
  assert.equal(after.state, 'broken')
  assert.ok(existsSync(w.at(`${CLAUDE}/SKILL.md`)))
  assert.equal(readFileSync(w.at(`${AGENTS}/SKILL.md`), 'utf8'), 'mine')
  assert.deepEqual(w.ran, [])
  // A link in the place of a file, to the very same content
  unlinkSync(w.at(`${AGENTS}/SKILL.md`))
  symlinkSync(w.at(`${CLAUDE}/SKILL.md`), w.at(`${AGENTS}/SKILL.md`))
  assert.deepEqual((await w.press()).notes, [{ path: w.at(`${AGENTS}/SKILL.md`), why: 'link' }])
  unlinkSync(w.at(`${AGENTS}/SKILL.md`))
  assert.equal((await w.press()).state, 'ready')
  rmSync(w.at(`${BASE}/run`), { recursive: true })
  assert.equal((await w.make().look()).state, 'broken')
  assert.equal((await w.press()).state, 'ready')
})

test('its Node gone: the next one is shown, and Update records it after it passes', async (t) => {
  const w = place(t)
  await w.press()
  unlinkSync(w.nodes[0].path)
  const l = await w.make().look()
  assert.deepEqual([l.state, l.hand, l.node], ['no_node', false, w.nodes[1]])
  w.bad = [w.nodes[1].path]
  const was = tree(w.home)
  assert.deepEqual(whys(await w.press('update')), ['node'])
  assert.deepEqual(tree(w.home), was)
  w.bad = []
  assert.equal((await w.press('update')).state, 'ready')
  assert.deepEqual(w.record!.node, w.nodes[1])
  assert.equal(readFileSync(w.at(`${BASE}/node-path`), 'utf8'), w.nodes[1].path + '\n')
})

test('Remove deletes what still matches and the empty folders it made, and gives the rule to delete', async (t) => {
  const w = place(t)
  const was = tree(w.home)
  await w.press()
  const rule = `Bash(${w.make().program()} read *)`
  const gone = await w.make().remove()
  assert.deepEqual([gone.look.state, gone.ruleToDelete, w.record], ['none', rule, null])
  assert.deepEqual(tree(w.home), was)
  assert.equal((await w.press()).state, 'ready')
})

test('Remove keeps an edited file and a folder that holds something else; Set up works again after', async (t) => {
  const w = place(t)
  await w.press()
  const skill = w.at(`${CLAUDE}/SKILL.md`)
  writeFileSync(skill, 'mine')
  writeFileSync(w.at('.agents/other'), 'mine')
  const { look } = await w.make().remove()
  assert.deepEqual([look.state, look.hand, look.notes], ['none', false, [{ path: skill, why: 'edited' }]])
  assert.equal(readFileSync(skill, 'utf8'), 'mine')
  assert.deepEqual(readdirSync(w.at('.agents')), ['other'])
  assert.ok(!existsSync(w.at(BASE)))
  unlinkSync(skill)
  assert.equal((await w.press()).state, 'ready')
  assert.equal(readFileSync(w.at('.agents/other'), 'utf8'), 'mine')
})

test('a folder moved away after Set up is not followed', async (t) => {
  const w = place(t)
  await w.press()
  const out = join(w.top, 'out')
  renameSync(dirname(w.at(CLAUDE)), out)
  symlinkSync(out, dirname(w.at(CLAUDE)))
  unlinkSync(join(out, 'craftar-communication/SKILL.md'))
  const was = tree(out)
  assert.ok(whys(await w.press()).includes('link'))
  assert.deepEqual(tree(out), was)
})

test('on Windows nothing is offered', async (t) => {
  const w = place(t)
  w.platform = 'win32'
  const none = { state: 'unsupported', hand: false, ours: false, node: null, folders: [], notes: [], rule: null }
  const s = w.make()
  assert.deepEqual(await s.look(), none)
  assert.deepEqual(await s.install(none), none)
  assert.deepEqual(await s.update(none), none)
  assert.deepEqual((await s.remove()).look, none)
  assert.equal(w.saves.length, 0)
})

test('two presses at once: one after the other', async (t) => {
  const w = place(t)
  const s = w.make()
  const l = await s.look()
  const all = await Promise.all([s.install(l), s.install(l), s.look()])
  assert.deepEqual(all.map((l) => l.state), ['ready', 'ready', 'ready'])
})

test('the folders of the person who runs this were not touched', () => {
  assert.deepEqual(REAL.map(tree), before)
})

test('a disk that takes no such link: said, and what was made is known to be ours', async (t) => {
  const w = place(t)
  w.before = (step) => {
    if (step === 'link') throw Object.assign(new Error('no'), { code: 'EPERM' })
  }
  const l = await w.press()
  assert.deepEqual([l.state, whys(l)], ['broken', ['disk']])
  assert.equal(Object.keys(tree(w.home)).some((f) => f.endsWith('.new')), false)
  w.before = () => {}
  assert.equal((await w.press()).state, 'ready')
})

test('not ready, and no Hand over, once anything of it is open, leads away or cannot run', async (t) => {
  type Place = ReturnType<typeof place>
  const cases: [string, (w: Place) => unknown][] = [
    ['the folder of the program open', (w) => chmodSync(w.at(BASE), 0o777)],
    ['a folder of a skill open', (w) => chmodSync(w.at('.claude/skills'), 0o777)],
    ['run that the channel would refuse', (w) => chmodSync(w.at(`${BASE}/run`), 0o755)],
    ['run open', (w) => chmodSync(w.at(`${BASE}/run`), 0o777)],
    ['run a file', (w) => (rmSync(w.at(`${BASE}/run`), { recursive: true }), writeFileSync(w.at(`${BASE}/run`), ''))],
    ['the folder of the program a link', (w) => (renameSync(w.at(BASE), join(w.top, 'out')), symlinkSync(join(w.top, 'out'), w.at(BASE)))],
    ['the launcher that does not run', (w) => chmodSync(w.at(`${BASE}/craftar-message`), 0o600)],
    ['the program open to others', (w) => chmodSync(w.at(`${BASE}/craftar-message.mjs`), 0o666)],
    ['a Node that others can now change', (w) => (w.changed = [w.nodes[0].path])],
  ]
  for (const [name, change] of cases) {
    const w = place(t)
    await w.press()
    change(w)
    const l = await w.make().check()
    assert.ok(['broken', 'no_node'].includes(l.state), `${name}: ${l.state}`)
    assert.deepEqual([l.hand, l.rule], [false, null], name)
  }
})

test('two skill folders that are one by a link are one place', async (t) => {
  for (const made of [true, false]) {
    const w = place(t)
    mkdirSync(w.at(made ? '.agents/skills' : '.agents'), { recursive: true, mode: 0o700 })
    if (made) symlinkSync(w.at('.agents/skills'), w.at('.claude/skills'))
    else (rmSync(w.at('.claude'), { recursive: true }), symlinkSync('.agents', w.at('.claude')))
    const was = tree(w.home)
    const l = await w.press()
    assert.deepEqual([l.state, l.notes, l.folders], ['ready', [], [w.at(BASE), w.at(AGENTS)]])
    assert.ok(existsSync(w.at(`${CLAUDE}/SKILL.md`)))
    await w.make().remove()
    assert.deepEqual(tree(w.home), was)
  }
})

test('a Node is never recorded without the one run before it', async (t) => {
  const w = place(t)
  await w.press()
  writeFileSync(w.at(`${BASE}/node-path`), 'mine')
  await w.make().remove()
  w.bad = w.nodes.map((n) => n.path)
  w.ran = []
  assert.equal((await w.press()).state, 'none')
  assert.equal(w.ran.length, 1)
  unlinkSync(w.at(`${BASE}/node-path`))
  for (const act of ['update', 'install'] as const) assert.equal((await w.press(act)).state, 'none')
  w.bad = []
  assert.equal((await w.press()).state, 'ready')
  // One that is gone from the record, and must be written again
  unlinkSync(w.at(`${BASE}/node-path`))
  w.ran = []
  assert.equal((await w.press('update')).state, 'ready')
  assert.equal(w.ran.length, 1)
})

test('Remove does not follow a folder that now leads away, and still knows it', async (t) => {
  const w = place(t)
  await w.press()
  const out = join(w.top, 'out')
  cpSync(w.at('.claude/skills'), out, { recursive: true })
  rmSync(w.at('.claude/skills'), { recursive: true })
  symlinkSync(out, w.at('.claude/skills'))
  const was = tree(out)
  const { look } = await w.make().remove()
  assert.deepEqual(tree(out), was)
  assert.deepEqual(whys(look), ['link'])
  assert.ok(!existsSync(w.at(BASE)))
  assert.ok(!existsSync(w.at(AGENTS)))
  assert.deepEqual(w.record!.files.map((f) => f.path), [w.at(`${CLAUDE}/SKILL.md`)])
  assert.equal(look.hand, false)
})

test('two skill folders joined by a link after Set up: Update still works', async (t) => {
  const w = place(t)
  await w.press()
  rmSync(w.at('.claude/skills'), { recursive: true })
  symlinkSync(w.at('.agents/skills'), w.at('.claude/skills'))
  assert.equal((await w.make().check()).state, 'ready')
  next(w)
  const l = await w.press('update')
  assert.deepEqual([l.state, l.notes], ['ready', []])
})
