// The whole plugin as Orca starts it, over a throwaway home, a stub of Orca's CLI, a service on loopback and time in a test's hand.

import { mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { mockHost, mountWorker, type MockHost } from 'orca/testing'
import * as P from '../protocol/index'
import * as main from '../src/worker'
import { setTimersForTests } from '../src/connection'
import type { Plugin, World } from '../src/plugin'
import { setServiceForTests } from '../src/service'
import { service, invitation } from './acme-computer'
import { gate } from './acme-gate'
import { acmeServer } from './acme-server'
import { AcmeTeam, newMachine, type Machine } from './acme-team'
import { stubOrcaCli, type StubOptions } from './stub-orca-cli'
import { removeTempDirs, tempDir } from './tmp'

const ends: (() => unknown)[] = []
export async function endWorlds(): Promise<void> {
  for (const end of ends.splice(0).reverse()) await end()
  main.setWorldForTests(null)
  setServiceForTests(null)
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
  const w = { agents: [COORDINATOR] as Agent[], count: 0, timers: [] as { ms: number; run: () => void }[], unhandled: [] as unknown[] }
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
      'workspace.list': { workspaces: [{ id: 'w1', kind: 'folder', name: 'acme-shop', path: home, branch: null, hostId: 'local' }], truncated: false },
      'terminal.list': () => ({ terminals: w.agents.map((a) => ({ id: a.terminal, title: a.title })), truncated: false }),
      'agents.list': () => ({ agents: w.agents.map((a) => ({ terminalId: a.terminal, title: a.title, agent: a.agent, state: a.state, stateStartedAt: 1, sessionId: a.session })) }),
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
  assert.equal(await w.plugin.entering.join({ code, name, label: 'Computer 1' }), 'in')
  await until(() => w.plugin.connection.line().state === 'ready')
}

/** Every form in which a text could be on a disk or in a line */
export function finds(where: string, marker: string): boolean {
  const bytes = Buffer.from(marker)
  const base64 = [0, 1, 2].map((n) => Buffer.concat([Buffer.alloc(n), bytes]).toString('base64').slice(Math.ceil((n * 4) / 3) + (n ? 1 : 0), -4))
  const forms = [marker, JSON.stringify(marker).slice(1, -1), bytes.toString('hex'), ...base64, ...base64.map((s) => s.replace(/\+/g, '-').replace(/\//g, '_'))]
  return forms.some((f) => f.length > 5 && where.includes(f))
}
export { P }
