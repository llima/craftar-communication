// The agents of this computer a message can be handed over to (Spec 69 section 5.1)

import type { HostApi } from 'orca/host'
import type { Live, Origin } from './deliveries'

type Host = HostApi<'worker'>

export type Row = {
  terminal: string
  workspace: { id: string; name: string }
  title: string
  /** Empty when Orca does not say which: such an agent could never read the message again */
  agent: string
  session: string | null
  state: 'idle' | 'working' | 'waits' | 'none'
  since: number | null
  coordinator: boolean
  /** Another row reads the same, so this one also says since when */
  showSince: boolean
}

const STATES = { working: 'working', done: 'idle', blocked: 'waits', waiting: 'waits' } as const
const AT_ONCE = 4
const LONGEST_WAIT = 10_000
/** A question of the program waits 5 seconds in all, and may need two of these */
const QUESTION = 2_000

export const OFF = {
  none: "Orca cannot notify it. Turn on agent status in Orca's settings.",
  waits: 'Answer its question first.',
  hand: 'Your agents cannot read messages yet.',
  other: 'Another Orca on this computer already serves your agents.',
} as const

/** Why *Hand over* is off for a row, or null */
export function offReason(row: Pick<Row, 'state'>, on: { hand: boolean; otherOrca: boolean }): string | null {
  if (on.otherOrca) return OFF.other
  if (!on.hand) return OFF.hand
  return row.state === 'none' || row.state === 'waits' ? OFF[row.state] : null
}

/** The `coordinatorNames` setting */
export function coordinatorNames(setting: string): string[] {
  return setting.split(',').map((n) => n.trim()).filter((n) => n !== '')
}

/** One call, repeated once when Orca asks to wait */
async function patient<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (e) {
    const { code, retryAfterMs } = (e ?? {}) as { code?: string; retryAfterMs?: number }
    if (code !== 'rate_limited') throw e
    await new Promise((r) => setTimeout(r, Math.min(retryAfterMs ?? 1_000, LONGEST_WAIT)))
    return call()
  }
}

/** Does each, at most four at a time, and gives null for one that failed */
async function each<T, R>(all: T[], work: (one: T) => Promise<R>): Promise<(R | null)[]> {
  const done: (R | null)[] = all.map(() => null)
  let next = 0
  const lane = async () => {
    for (let i = next++; i < all.length; i = next++) done[i] = await work(all[i]).catch(() => null)
  }
  await Promise.all(Array.from({ length: AT_ONCE }, lane))
  return done
}

type Workspace = { id: string; name: string }

async function localWorkspaces(host: Host, here: (path: string) => boolean): Promise<{ all: Workspace[]; cut: boolean }> {
  const { workspaces, truncated } = await patient(() => host.call('workspace.list'))
  const local = workspaces.filter((w) => w.hostId === 'local' || (w.hostId === null && here(w.path)))
  return { all: local.map((w) => ({ id: w.id, name: w.name })), cut: truncated }
}

export async function listRows(host: Host, names: string[], here: (path: string) => boolean): Promise<{ rows: Row[]; cut: boolean }> {
  const starts = names.map((n) => n.trim().toLowerCase()).filter((n) => n !== '')
  const first = (title: string) => starts.some((n) => title.trimStart().toLowerCase().startsWith(n))

  const found = await localWorkspaces(host, here).catch(() => null)
  if (!found) return { rows: [], cut: true }
  let cut = found.cut

  // Two calls for each workspace, all of them in the same four lanes
  const calls = found.all.flatMap((w) => [
    () => patient(() => host.call('terminal.list', { workspaceId: w.id })),
    () => patient(() => host.call('agents.list', { workspaceId: w.id })),
  ])
  const answers = (await each<() => Promise<unknown>, unknown>(calls, (call) => call())) as unknown[]

  const rows: Row[] = []
  found.all.forEach((workspace, i) => {
    const terminals = answers[2 * i] as Awaited<ReturnType<typeof terminalsOf>> | null
    const agents = answers[2 * i + 1] as Awaited<ReturnType<typeof agentsOf>> | null
    if (!terminals || !agents || terminals.truncated) cut = true
    const row = (terminal: string, title: string, more: Pick<Row, 'agent' | 'session' | 'state' | 'since'>) =>
      rows.push({ terminal, workspace, title, ...more, coordinator: first(title), showSince: false })

    for (const a of agents?.agents ?? []) {
      if (a.terminalId === null || rows.some((r) => r.terminal === a.terminalId)) continue
      const tab = terminals?.terminals.find((x) => x.id === a.terminalId)
      // Gone from a list that is whole: its terminal was closed
      if (!tab && terminals && !terminals.truncated) continue
      const agent = a.agent ?? ''
      const state = agent === '' ? 'none' : (STATES[a.state] ?? 'none')
      row(a.terminalId, tab?.title ?? a.title ?? '', { agent, session: a.sessionId ?? null, state, since: a.stateStartedAt })
    }
    for (const x of terminals?.terminals ?? []) {
      const title = x.title ?? ''
      if (first(title) && !rows.some((r) => r.terminal === x.id)) row(x.id, title, { agent: '', session: null, state: 'none', since: null })
    }
  })

  const reads = (r: Row) => JSON.stringify([r.workspace.name, r.title, r.state])
  const times = new Map<string, number>()
  for (const r of rows) times.set(reads(r), (times.get(reads(r)) ?? 0) + 1)
  for (const r of rows) r.showSince = r.since !== null && times.get(reads(r))! > 1
  return { rows: [...rows.filter((r) => r.coordinator), ...rows.filter((r) => !r.coordinator)], cut }
}

const terminalsOf = (host: Host, workspaceId: string) => patient(() => host.call('terminal.list', { workspaceId }))
const agentsOf = (host: Host, workspaceId: string) => patient(() => host.call('agents.list', { workspaceId }))

/** What came within the time, or `late` */
function within<T>(work: Promise<T>, late: T, wait: number): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(late), wait)
    const end = (value: T) => {
      clearTimeout(timer)
      resolve(value)
    }
    work.then(end, () => end(late))
  })
}

/** What Orca says now of one terminal and the agent in it */
export function look(host: Host, wait = QUESTION): (terminal: string, workspace: string) => Promise<Live> {
  return (terminal, workspace) => {
    const ask = async (): Promise<Live> => {
      const [terminals, agents] = await Promise.all([terminalsOf(host, workspace), agentsOf(host, workspace)])
      const its = agents.agents.find((a) => a.terminalId === terminal)
      const listed = terminals.terminals.some((x) => x.id === terminal)
      // Closed only when a whole list does not name it
      if (!listed && terminals.truncated && !its) return { answered: false }
      return { answered: true, open: listed || terminals.truncated, agent: its?.agent ?? null, session: its?.sessionId ?? null }
    }
    return within<Live>(ask(), { answered: false }, wait)
  }
}

/** Where a draft was written: whatever Orca does not say in time stays empty, and never stops the draft */
export function origin(host: Host, here: (path: string) => boolean = () => true, wait = QUESTION): (terminal: string | null) => Promise<Origin> {
  return (terminal) => {
    const nowhere: Origin = { terminal, agent: null, session: null, tab: null, workspace: null }
    if (terminal === null) return Promise.resolve(nowhere)
    let left = false
    const ask = async (): Promise<Origin> => {
      const { all } = await localWorkspaces(host, here)
      let found: { workspace: Workspace; tab: string | null } | null = null
      await each(all, async (workspace) => {
        if (found || left) return
        const its = (await terminalsOf(host, workspace.id)).terminals.find((x) => x.id === terminal)
        if (its) found = { workspace, tab: its.title ?? null }
      })
      const at = found as { workspace: Workspace; tab: string | null } | null
      if (!at) return nowhere
      const agent = (await agentsOf(host, at.workspace.id).catch(() => null))?.agents.find((a) => a.terminalId === terminal)
      return { terminal, agent: agent?.agent ?? null, session: agent?.sessionId ?? null, tab: at.tab, workspace: at.workspace }
    }
    return within(ask(), nowhere, wait).finally(() => (left = true))
  }
}
