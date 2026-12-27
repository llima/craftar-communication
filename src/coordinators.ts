// The agents of this computer a message can be handed over to (Spec 69 section 5.1)

import { basename } from 'node:path'
import type { HostApi } from 'orca/host'
import { cutName, type Live, type Origin, type Project } from './deliveries'
import { skeleton } from './shown-text'

type Host = HostApi<'worker'>

export type Row = {
  terminal: string
  workspace: Workspace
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
export const AT_MOST = 2_000
/** One call of the list. All of them have twice this. */
const CALL = 5_000

export const OFF = {
  none: "Orca cannot notify it. Turn on agent status in Orca\u2019s settings.",
  waits: 'Answer its question first.',
  hand: 'Your agents cannot read messages yet.',
  other: 'Another Orca on this computer already serves your agents.',
} as const

/** Why *Hand over* is off for a row, or null */
export function offReason(row: Pick<Row, 'state'>, on: { hand: boolean; channel: 'ours' | 'other' | 'failed' }): string | null {
  if (on.channel === 'other') return OFF.other
  if (!on.hand || on.channel === 'failed') return OFF.hand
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

/** `name`: with its project, as every place shows it and a delivery or a draft keeps it. `alone`: its own. */
type Workspace = { id: string; name: string; alone: string; project: Project }
/** `folder`: the path of its first workspace in Orca's answer. `agents`: its rows. */
export type Listed = Project & { folder: string; agents: number }
type Named = { id: string; name: string; project?: string | null; projectId?: string | null; path: string }

/** By its name in Orca's sidebar, or the folder when Orca names none */
const projectName = (w: Named): string => cutName(w.project?.trim() || basename(w.path).trim())

/** "acme-shop \u00b7 main". The same name is said once. */
const placeName = (w: Named): string => [...new Set([projectName(w), w.name.trim()])].filter((x) => x !== '').join(' \u00b7 ')

/** One with no id of a project is a project of its own: two projects may have one name, and an agent of another is never offered */
const projectOf = (w: Named): Project => ({ id: w.projectId?.trim() ? `p:${w.projectId}` : `w:${w.id}`, name: projectName(w) || cutName(w.name.trim()) })

async function localWorkspaces(host: Host, here: (path: string) => boolean): Promise<{ all: { workspace: Workspace; path: string }[]; cut: boolean }> {
  const { workspaces, truncated } = await patient(() => host.call('workspace.list'))
  const local = workspaces.filter((w) => w.hostId === 'local' || (w.hostId === null && here(w.path)))
  return { all: local.map((w) => ({ workspace: { id: w.id, name: placeName(w), alone: w.name.trim() || projectName(w), project: projectOf(w) }, path: w.path })), cut: truncated }
}

function projectsIn(all: { workspace: Workspace; path: string }[], rows: Row[]): Listed[] {
  const by = new Map<string, Listed>()
  for (const { workspace: { project }, path } of all) if (!by.has(project.id)) by.set(project.id, { ...project, folder: path, agents: 0 })
  for (const r of rows) by.get(r.workspace.project.id)!.agents++
  return [...by.values()]
}

/** Their names and folders as they are now: no terminal is asked about, and `agents` is 0. `null`: Orca did not answer. */
export function listProjects(host: Host, here: (path: string) => boolean, wait = CALL): Promise<{ projects: Listed[]; cut: boolean } | null> {
  return within(localWorkspaces(host, here).then(({ all, cut }) => ({ projects: projectsIn(all, []), cut })), null, wait)
}

/** The agent in a terminal: the newest, were Orca to name two */
function agentIn(agents: Agents['agents'], terminal: string): Agents['agents'][number] | undefined {
  return agents.filter((a) => a.terminalId === terminal).sort((a, b) => b.stateStartedAt - a.stateStartedAt)[0]
}

export async function listRows(
  host: Host,
  names: string[],
  here: (path: string) => boolean,
  wait = CALL
): Promise<{ rows: Row[]; projects: Listed[]; cut: boolean }> {
  const starts = names.map((n) => n.trim().toLowerCase()).filter((n) => n !== '')
  const first = (title: string) => starts.some((n) => title.trimStart().toLowerCase().startsWith(n))

  const until = Date.now() + 2 * wait
  const timely = <T>(work: () => Promise<T>) => {
    const left = Math.min(wait, until - Date.now())
    return left > 0 ? within<T | null>(work(), null, left) : Promise.resolve(null)
  }
  const found = await timely(() => localWorkspaces(host, here))
  if (!found) return { rows: [], projects: [], cut: true }
  let cut = found.cut

  // Two calls for each workspace, all of them in the same four lanes. One that is late is left out, and the list is cut.
  const calls = found.all.flatMap(({ workspace: { id } }) => [() => terminalsOf(host, id), () => agentsOf(host, id)])
  const answers = await each<() => Promise<Terminals | Agents>, Terminals | Agents | null>(calls, (call) => timely(call))

  const rows: Row[] = []
  found.all.forEach(({ workspace }, i) => {
    const terminals = answers[2 * i] as Terminals | null
    const agents = answers[2 * i + 1] as Agents | null
    if (!terminals || !agents || terminals.truncated) cut = true
    const row = (terminal: string, title: string, more: Pick<Row, 'agent' | 'session' | 'state' | 'since'>) =>
      rows.push({ terminal, workspace, title, ...more, coordinator: first(title), showSince: false })

    for (const a of agents?.agents ?? []) {
      if (a.terminalId === null || agentIn(agents!.agents, a.terminalId) !== a) continue
      const tab = terminals?.terminals.find((x) => x.id === a.terminalId)
      // Gone from a list that is whole: its terminal was closed
      if (!tab && terminals && !terminals.truncated) continue
      const agent = a.agent ?? ''
      const state = agent === '' ? 'none' : (STATES[a.state] ?? 'none')
      row(a.terminalId, tab?.title ?? a.title ?? '', { agent, session: a.sessionId ?? null, state, since: a.stateStartedAt })
    }
    // Only an answer that does not name it says that its status is off
    for (const x of (agents && terminals?.terminals) ?? []) {
      const title = x.title ?? ''
      if (first(title) && !rows.some((r) => r.terminal === x.id)) row(x.id, title, { agent: '', session: null, state: 'none', since: null })
    }
  })

  // As they look: a program can give its tab a title that differs only in spaces, hidden characters or look alike letters
  const seen = (s: string) => skeleton(s).replace(/\s+/g, ' ').trim()
  // Also when only the project tells them apart: the same tab in two workspaces named `main` still says since when
  const reads = (r: Row) => [r.workspace.name, r.workspace.alone].map((name, i) => JSON.stringify([i, seen(name), seen(r.title), r.state]))
  const times = new Map<string, number>()
  for (const key of rows.flatMap(reads)) times.set(key, (times.get(key) ?? 0) + 1)
  for (const r of rows) r.showSince = r.since !== null && reads(r).some((key) => times.get(key)! > 1)
  return { rows: [...rows.filter((r) => r.coordinator), ...rows.filter((r) => !r.coordinator)], projects: projectsIn(found.all, rows), cut }
}

type Terminals = Awaited<ReturnType<typeof terminalsOf>>
type Agents = Awaited<ReturnType<typeof agentsOf>>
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
export function look(host: Host, wait = AT_MOST): (terminal: string, workspace: string) => Promise<Live> {
  return (terminal, workspace) => {
    const ask = async (): Promise<Live> => {
      const [terminals, agents] = await Promise.all([terminalsOf(host, workspace), agentsOf(host, workspace)])
      const its = agentIn(agents.agents, terminal)
      const listed = terminals.terminals.some((x) => x.id === terminal)
      // Closed only when a whole list does not name it
      if (!listed && terminals.truncated && !its) return { answered: false }
      return { answered: true, open: listed || terminals.truncated, agent: its?.agent ?? null, session: its?.sessionId ?? null }
    }
    return within<Live>(ask(), { answered: false }, wait)
  }
}

/** Where a draft was written: whatever Orca does not say in time stays empty, and never stops the draft */
export function origin(host: Host, here: (path: string) => boolean = () => true, wait = AT_MOST): (terminal: string | null) => Promise<Origin> {
  return (terminal) => {
    const nowhere: Origin = { terminal, agent: null, session: null, tab: null, workspace: null }
    if (terminal === null) return Promise.resolve(nowhere)
    let over = false
    const ask = async (): Promise<Origin> => {
      const { all } = await localWorkspaces(host, here)
      const at = await new Promise<{ workspace: Workspace; tab: string | null } | null>((found) => {
        void each(all, async ({ workspace }) => {
          if (over) return
          const its = (await terminalsOf(host, workspace.id)).terminals.find((x) => x.id === terminal)
          if (!its) return
          over = true
          found({ workspace, tab: its.title ?? null })
        }).then(() => found(null))
      })
      if (!at) return nowhere
      const answer = await agentsOf(host, at.workspace.id).catch(() => null)
      const agent = answer && agentIn(answer.agents, terminal)
      return { terminal, agent: agent?.agent ?? null, session: agent?.sessionId ?? null, tab: at.tab, workspace: at.workspace }
    }
    return within(ask(), nowhere, wait).finally(() => (over = true))
  }
}
