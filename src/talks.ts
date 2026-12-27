// The project of each conversation, and who wrote each message of it (Spec 69 section 4.8): on this computer only, sealed, and
// gone with the conversation. Orca knows the projects by an id; the name is the last one that it gave.

import type { Origin, Project, Table } from './deliveries'
import { Queue } from './host'
import type { Store } from './store'

/** `where`: "project · workspace". `alone`: the workspace. `project`: its id. It holds its own words: no name is looked up for it. */
export type Writer = { tab: string | null; where: string; alone: string; project: string | null }
/** `at`: when the service received it */
type Said = { at: string; by: Writer | null }
/** A message that is on this computer */
type Here = { id: string; receivedAt: string }
type Kept = { conversation: string; project: string | null; messages: Record<string, Said> }

const CONVERSATIONS = 2_000
const MESSAGES = 50
/** Of JSON, in bytes: what the messages that may not leave let it take (`DRAFTS` in store.ts) */
const ALL = 256 * 1024
const NAME = 60
/** As it is kept: two that are the same here read the same */
export const projectName = (name: string): string => cut(name)
const cut = (s: string, most = NAME) => Array.from(s).slice(0, most).join('')
/** A row of the disk may lack what a later version reads */
const said = (k: Kept | null) => Object.entries(k?.messages ?? {})
const knows = (k: Kept, message: string) => k.messages != null && Object.hasOwn(k.messages, message)
const saidOf = (here: Here[]): Record<string, Said> => Object.fromEntries(here.map(({ id, receivedAt }) => [id, { at: receivedAt, by: null }]))
const newestOf = (k: Kept) => said(k).reduce((n, [, { at }]) => (at > n ? at : n), '')

export class Talks {
  private readonly table: Table<Kept>
  private readonly projects: Table<Project>
  /** The coordinator of each conversation, which `Outbox` writes: it holds names too */
  private readonly origins: Table<{ conversation: string }>
  private readonly leaving: Table<{ conversation: string }>
  private readonly sizes = new WeakMap<object, number>()
  /** Each change reads a row and then writes it */
  private readonly queue = new Queue()

  /** Every message that is here. A record learns of them only at the sweep, so what makes room looks at them too. */
  here: () => { conversation: string; receivedAt: string }[] = () => []

  constructor(store: Store) {
    this.table = store.table('talks')
    this.projects = store.table('projects')
    this.origins = store.table('origins')
    this.leaving = store.table('outbox')
  }

  /** `null`: none was ever chosen, or it is not kept any more */
  project(conversation: string): Project | null {
    const id = this.table.get(conversation)?.project
    return (id && this.projects.get(id)) || null
  }

  /** Every project that a conversation has */
  all(): Project[] {
    return this.projects.all()
  }

  writer(message: string, conversation: string): Writer | null {
    return said(this.table.get(conversation)).find(([id]) => id === message)?.[1].by ?? null
  }

  /** When the service received one that its record knows */
  at(message: string): string | null {
    return this.table.all().find((k) => knows(k, message))?.messages[message].at ?? null
  }

  /** The messages that its record knows */
  known(conversation: string): string[] {
    return said(this.table.get(conversation)).map(([id]) => id)
  }

  /** One of ours that the service has. The first one brings its agent's project, unless there is one already. Told twice, it changes nothing. */
  began(m: { conversation: string; id: string; at: string; first: boolean }, origin: Origin): Promise<void> {
    return this.queue.run(async () => {
      const old = this.table.get(m.conversation)
      const [w, its] = [origin.workspace, origin.workspace?.project]
      const by = w || origin.tab !== null
        ? { tab: origin.tab === null ? null : cut(origin.tab), where: cut(w?.name ?? '', 2 * NAME), alone: cut(w?.alone ?? w?.name ?? ''), project: its?.id ?? null }
        : null
      const project = old?.project ?? (m.first && its ? its.id : null)
      if (!old && !by && !project) return
      if (its && project === its.id && !this.projects.get(its.id)) await this.projects.put(its.id, { id: its.id, name: cut(its.name) })
      const before = old?.messages?.[m.id]
      await this.put({ conversation: m.conversation, project, messages: { ...old?.messages, [m.id]: { at: before?.at ?? m.at, by: before?.by ?? by } } })
    })
  }

  /** The person's choice. `messages`: those that are here now. */
  choose(conversation: string, project: Project, messages: Here[]): Promise<void> {
    return this.queue.run(async () => {
      const old = this.table.get(conversation)
      // The name first: a conversation never has a project that nobody can name
      await this.projects.put(project.id, { id: project.id, name: cut(project.name) })
      await this.put({ conversation, project: project.id, messages: { ...saidOf(messages), ...old?.messages } })
      if (old?.project) await this.unnamed(old.project).catch(() => {})
    })
  }

  /** Whether a record knows that message, held here or not */
  has(message: string): boolean {
    return this.table.all().some((k) => knows(k, message))
  }

  /** Deleted, or past its time: never one that left the disk to make room. `of`: its conversation, when it is held. `held`: what is left here of one. */
  gone(message: string, of: string | null, held: (conversation: string) => Here[]): Promise<void> {
    return this.queue.run(async () => {
      for (const k of this.table.all()) if (knows(k, message)) await this.keeps(k, (id) => id === message, held)
      if (of !== null && this.origins.get(of) && !this.table.get(of) && !held(of).length) await this.origins.remove(of)
    })
  }

  /** Whether one of ours has another name there */
  differ(projects: Project[]): boolean {
    return projects.some(({ id, name }) => { const old = this.projects.get(id); return old !== null && old.name !== cut(name) })
  }

  /** The names as Orca gives them now. Whether one of ours changed: one that the disk refuses waits for the next time. */
  seen(projects: Project[]): Promise<boolean> {
    return this.queue.run(async () => {
      let changed = false
      for (const { id, name } of projects) {
        const old = this.projects.get(id)
        if (!old || old.name === cut(name)) continue
        await this.projects.put(id, { id, name: cut(name) }).then(() => { changed = true }, () => {})
      }
      return changed
    })
  }

  /** Each record with what is here now: no message writes it as it comes. And what a stop, or a disk that refused, left behind.
   * `over`: deleted or past its time, held or not. `held`: what is here of a conversation, but for those. */
  sweep(over: (id: string, at: string) => boolean, held: (conversation: string) => Here[]): Promise<void> {
    return this.queue.run(async () => {
      const failed: unknown[] = []
      const each = async <T>(list: T[], work: (x: T) => Promise<void>) => { for (const x of list) await work(x).catch((e) => failed.push(e)) }
      // Each as it is at its turn: one before it may have taken its room
      await each(this.table.all().map((k) => k.conversation), async (c) => { const k = this.table.get(c); if (k) await this.keeps(k, over, held) })
      await each(this.projects.all(), ({ id }) => this.unnamed(id))
      const waits = new Set(this.leaving.all().map((l) => l.conversation))
      await each(this.origins.all(), async ({ conversation: c }) => { if (!waits.has(c) && !this.table.get(c) && !held(c).length) await this.origins.remove(c) })
      if (failed.length) throw failed[0]
    })
  }

  /** Without those that are over, and with those that are here. It goes with the last one. */
  private async keeps(k: Kept, over: (id: string, at: string) => boolean, held: (conversation: string) => Here[]): Promise<void> {
    const here = held(k.conversation)
    const messages = { ...saidOf(here), ...Object.fromEntries(said(k).filter(([id, { at }]) => !over(id, at))) }
    if (Object.keys(messages).length) return this.put({ ...k, project: k.project ?? null, messages })
    await this.leave(k)
    if (this.origins.get(k.conversation)) await this.origins.remove(k.conversation)
  }

  private async leave(k: Kept): Promise<void> {
    await this.table.remove(k.conversation)
    if (k.project) await this.unnamed(k.project)
  }

  /** The name of a project that no conversation has goes */
  private async unnamed(id: string): Promise<void> {
    if (this.projects.get(id) && !this.table.all().some((k) => k.project === id)) await this.projects.remove(id)
  }

  /** Of each row once: a table gives the same object until it changes */
  private size(row: object): number {
    const n = this.sizes.get(row) ?? Buffer.byteLength(JSON.stringify(row))
    this.sizes.set(row, n)
    return n
  }

  /** The newest messages of it, and then room for it: the conversation that was silent for longest goes back to no project, never this one */
  private async put(k: Kept): Promise<void> {
    const newest = said(k).sort(([, a], [, b]) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, MESSAGES)
    const now = { ...k, messages: Object.fromEntries(newest) }
    const old = this.table.get(k.conversation)
    if (old && old.project === now.project && same(old, now)) return
    await this.table.put(k.conversation, now)
    const every = this.table.all()
    let all = [...every, ...this.projects.all()].reduce((n, x) => n + this.size(x), 0)
    if (every.length <= CONVERSATIONS && all <= ALL) return
    const last = new Map(every.map((x) => [x.conversation, newestOf(x)]))
    for (const { conversation: c, receivedAt } of this.here()) if (receivedAt > (last.get(c) ?? receivedAt)) last.set(c, receivedAt)
    const others = every.filter((x) => x.conversation !== k.conversation).sort((a, b) => (last.get(a.conversation)! < last.get(b.conversation)! ? -1 : 1))
    for (let n = others.length + 1; n > CONVERSATIONS || all > ALL; n--) {
      const first = others.shift()
      if (!first) return
      all -= this.size(first)
      // It is tried again at the next change
      await this.leave(first).catch(() => {})
    }
  }
}

const same = (a: Kept, b: Kept) =>
  said(a).length === said(b).length && said(b).every(([id, { by }]) => knows(a, id) && ((a.messages[id].by ?? null) === null) === (by === null))
