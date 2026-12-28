// The whole plugin as Orca starts it, over a throwaway home, a stub of Orca's CLI, a service on loopback and time in a test's hand.

import './no-network'
import { spawn } from 'node:child_process'
import { mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { mockHost, mountWorker, type MockHost } from 'orca/testing'
import * as P from '../protocol/index'
import * as main from '../src/worker'
import { setTimersForTests } from '../src/connection'
import type { Row } from '../src/coordinators'
import { handOver } from '../src/hand-over'
import type { Plugin, World } from '../src/plugin'
import { setServiceForTests } from '../src/service'
import { service, invitation } from './acme-computer'
import { gate } from './acme-gate'
import { write, type Over } from './acme-mail'
import { acmeServer } from './acme-server'
import { AcmeTeam, newMachine, type Machine } from './acme-team'
import { stubOrcaCli, type StubOptions } from './stub-orca-cli'
import { removeTempDirs, tempDir } from './tmp'

const ends: (() => unknown)[] = []
export async function endWorlds(): Promise<void> {
  for (const end of ends.splice(0).reverse()) await end()
  main.setWorldForTests(null)
  setServiceForTests('none')
  setTimersForTests(null)
  await removeTempDirs()
}

export async function until(right: () => unknown, what = right.toString()): Promise<void> {
  for (let i = 0; i < 600; i++) {
    if (await right()) return
    await new Promise((r) => setTimeout(r, 5))
  }
  assert.fail('never: ' + what)
}
/** Long enough for whatever is on its way to arrive */
export const quiet = (ms = 60) => new Promise((r) => setTimeout(r, ms))

/** Ana owns the team at the service. The plugin's person is in none yet. */
export async function acme(ownerName = 'Ana', others: string[] = []) {
  const ana = await newMachine()
  const t = await AcmeTeam.create(ana, ownerName)
  const more: Machine[] = []
  for (const name of others) more.push(await t.join(ana, name, await newMachine()))
  const g = gate({ service: service(t), make: (made) => service(made) })
  const s = await acmeServer(g)
  ends.push(() => s.server.stop())
  return { t, ana, others: more, g, s }
}
export type Acme = Awaited<ReturnType<typeof acme>>

type Agent = { terminal: string; title: string; agent: string; session: string | null; state: 'done' | 'working' | 'waiting' }
export const COORDINATOR: Agent = { terminal: 'term_1', title: 'COORDINATOR', agent: 'claude', session: 's1', state: 'done' }

type Options = {
  home?: string; storage?: Record<string, any>; secrets?: Record<string, string>; settings?: Record<string, any>
  results?: Record<string, unknown>; cli?: StubOptions
}

/** One Orca on this computer */
export async function orca(o: Options = {}) {
  const home = o.home ?? join(realpathSync(tempDir('acme-')), 'h')
  mkdirSync(join(home, '.claude'), { recursive: true, mode: 0o700 })
  const cli = stubOrcaCli(o.cli)
  const w = { agents: [COORDINATOR] as Agent[], count: 0, timers: [] as { ms: number; run: () => void }[], unhandled: [] as unknown[],
    /** Before Orca names its agents */
    slow: null as (() => Promise<void>) | null }
  const bad = (e: unknown) => void w.unhandled.push(e)
  process.on('unhandledRejection', bad)
  const node = { path: realpathSync(process.execPath), asOrca: true }
  const world: World = {
    home,
    after: (ms, run) => {
      const t = { ms, run }
      w.timers.push(t)
      return () => void (w.timers = w.timers.filter((x) => x !== t))
    },
    count: () => w.count,
    nodes: { candidates: async () => [node], passes: async () => true, still: () => true },
  }
  main.setWorldForTests(world)
  // What waits at the connection comes at once; what cuts it never does
  setTimersForTests({
    after: (ms, run) => {
      const timer = setTimeout(run, ms === 30_000 || ms === 60_000 ? 60_000 : 0)
      timer.unref()
      return () => clearTimeout(timer)
    },
    // So that no wait between two tries is as long as one of those
    random: () => 0.1,
  })
  const host: MockHost = mockHost({
    settings: { orcaCli: cli.bin, coordinatorNames: 'COORDINATOR', notify: true, ...o.settings },
    storage: structuredClone(o.storage ?? {}),
    secrets: { ...o.secrets },
    results: {
      'workspace.list': { workspaces: [{ id: 'w1', kind: 'folder', name: 'acme-shop', project: 'acme-shop', path: home, branch: null, hostId: 'local' }], truncated: false },
      'terminal.list': () => ({ terminals: w.agents.map((a) => ({ id: a.terminal, title: a.title })), truncated: false }),
      'agents.list': async () => (await w.slow?.(), { agents: w.agents.map((a) => ({ terminalId: a.terminal, title: a.title, agent: a.agent, state: a.state, stateStartedAt: 1, sessionId: a.session })) }),
      ...o.results,
    },
  })
  const worker = await mountWorker(main as any, { host })
  const plugin = main.pluginForTests() as Plugin
  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    // The module stops the last one that it started
    if (main.pluginForTests() === plugin) await worker.deactivate()
    else await plugin.stop()
    process.off('unhandledRejection', bad)
    assert.deepEqual(w.unhandled, [])
  }
  ends.push(stop)
  /** Runs what was set for that long, as if it had passed */
  const pass = async (ms: number) => {
    const due = w.timers.filter((t) => t.ms === ms)
    w.timers = w.timers.filter((t) => t.ms !== ms)
    for (const t of due) t.run()
    await quiet(20)
    return due.length
  }
  const shown = () => host.callsOf('notifications.show') as { title: string; body: string }[]
  const bar = () => (host.callsOf('statusBar.update') as { id: string; text: string; tone: string; tooltip: string }[]).at(-1)
  const again = async (more: Options = {}) => {
    await stop()
    const { storage, secrets } = host.data()
    return orca({ home, storage: storage as any, secrets: secrets as any, ...more })
  }
  return Object.assign(w, { home, cli, host, worker, plugin, stop, pass, shown, bar, again })
}
export type Orca = Awaited<ReturnType<typeof orca>>

/** An Orca whose person entered Ana's team, as `name` */
export async function member(a: Acme, name = 'Ben', o: Options = {}) {
  setServiceForTests(a.s.url)
  const w = await orca(o)
  await enter(a, w, name)
  return w
}
export async function enter(a: Acme, w: Orca, name = 'Ben'): Promise<void> {
  const { code } = await invitation(a.g, a.ana)
  assert.equal(await w.plugin.join({ code, name, label: 'Computer 1' }), 'in')
  await until(() => w.plugin.connection.line().state === 'ready')
}

/** Every form in which a text could be on a disk or in a line */
export function finds(where: string, marker: string): boolean {
  const bytes = Buffer.from(marker)
  const base64 = [0, 1, 2].map((n) => Buffer.concat([Buffer.alloc(n), bytes]).toString('base64').slice(Math.ceil((n * 4) / 3) + (n ? 1 : 0), -4))
  const forms = [marker, JSON.stringify(marker).slice(1, -1), bytes.toString('hex'), ...base64, ...base64.map((s) => s.replace(/\+/g, '-').replace(/\//g, '_'))]
  return forms.some((f) => f.length > 5 && where.includes(f))
}

export const BASE = '.local/share/craftar/communication'
const NOWHERE = { terminal: null, agent: null, session: null, tab: null, workspace: null }
export async function drafted(p: Plugin, to: string, title: string, text: string): Promise<{ id: string }> {
  return (await p.drafts.add({ to, conversation: null, inReplyTo: null, title, text, origin: NOWHERE })) as { id: string }
}
export async function setUp(w: Orca) {
  const look = await w.plugin.setup.install(await w.plugin.setup.look())
  assert.equal(look.state, 'ready', JSON.stringify(look.notes))
  await w.plugin.openChannel()
  assert.equal(w.plugin.channel()?.state, 'ours')
}
/** The person's *Choose a project*, as the page asks for it */
export async function chooses(w: Orca, conversation: string, project = 'w:w1') {
  const ask = w.worker.request as (name: string, input: object) => Promise<any>
  const { projects } = await ask('cc.projects', { conversation })
  const its = projects.find((x: { id: string }) => x.id === project)
  assert.ok(its, JSON.stringify(projects))
  assert.deepEqual(await ask('cc.project', { conversation, project, press: its.press }), { ok: true })
}
export async function hands(w: Orca, message: string, row?: Row) {
  const p = w.plugin
  const { conversation, receivedAt } = p.mail.item(message)!
  if (!p.talks.project(conversation)) await chooses(w, conversation, row?.workspace.project.id)
  return handOver({
    message, conversation, received: receivedAt, title: await p.mail.titleOf(message), row: row ?? (await p.rows()).rows[0], deliveries: p.deliveries, program: p.setup.program(),
    there: () => p.mail.item(message) !== null, send: (f) => p.run(f),
  })
}
/** The program as an agent runs it */
export function program(w: Orca, args: string[], input = '', terminal = COORDINATOR.terminal): Promise<{ exit: number | null; out: string; err: string }> {
  return new Promise((done) => {
    const child = spawn(join(w.home, BASE, 'craftar-message'), args, { env: { PATH: '/usr/bin:/bin', ORCA_TERMINAL_HANDLE: terminal } })
    let [out, err] = ['', '']
    child.stdout.on('data', (c) => (out += c))
    child.stderr.on('data', (c) => (err += c))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('close', (exit) => done({ exit, out, err }))
  })
}
export const sentTo = (w: Orca) => w.cli.calls().filter((c) => c[1] === 'send')
export const deliveryOf = (w: Orca) => /[0-9a-f]{32}/.exec(sentTo(w).at(-1)!.join(' '))![0]

/** Ana writes to the person of that Orca */
export async function sends(a: Acme, w: Orca, over: Over = {}) {
  const m = await write(a.t, a.ana, w.plugin.team.me().person as string, over)
  ;(a.g.service() as any).message(m)
  a.s.flush()
  return m
}

export { P }
