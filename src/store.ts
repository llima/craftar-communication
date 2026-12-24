// What this computer keeps (Spec 69 section 7.2): every entry sealed by the vault but `setup`, within the limits of Orca's storage.
//
// One queue writes. A job knows what the disk has, since every job before it ended, and undoes only its own change.

import type { StorageApi } from 'orca'
import { utf8, fromUtf8, type Signed } from '../protocol/index'
import type { Table } from './deliveries'
import { hostCall, Queue, StoreFailed } from './host'
import type { LogEvent } from './log'
import type { Recorded } from './setup'
import type { Vault } from './vault'

const TABLES = ['drafts', 'deliveries', 'outbox', 'aside', 'origins', 'returned'] as const
const BLOBS = ['log', 'records', 'cursor', 'ids', 'acks', 'refusals', 'clock', 'pending', 'recovery', 'notices', 'cards'] as const
export type TableName = (typeof TABLES)[number]
export type BlobName = Exclude<(typeof BLOBS)[number], 'cards'>

/** Of plain JSON in one value: sealed and in base64url it is 240,041 bytes, and Orca takes 262,144 */
const PAGE = 180_000
/** Orca's 5 MiB, less a margin for how it counts */
const ALL = 5 * 1024 * 1024 - 64 * 1024
const MESSAGES = 4 * 1024 * 1024

export type Blob<T> = { get(): T | null; put(value: T | null): Promise<void> }
export type Cards = { setup: boolean; rule: boolean; update: string | null }
export type Kept = {
  id: string
  event: number
  receivedAt: string
  deliveredAt: string | null
  conversation: string
  from: string
  to: string
  /** As it crossed the network, encrypted */
  wire: Signed
}
export interface MessageStore {
  get(id: string): Kept | null
  /** The oldest first */
  byConversation(id: string): Kept[]
  newest(): Kept[]
  /** `false`: what may not leave fills the room, and it was not kept. One that is not pinned and is older than all the
   * others makes no room for itself: it is not kept either, but the answer is `true`, since nothing is full for a new one. */
  put(k: Kept, pinned: boolean): Promise<boolean>
  remove(id: string): Promise<void>
  unpin(id: string): Promise<void>
}

export class Store {
  readonly cards: { get(): Cards; put(c: Cards): Promise<void> }
  readonly setup: { load(): Promise<Recorded | null>; save(r: Recorded | null): Promise<void> }
  readonly messages: MessageStore

  private readonly disk: Disk
  private readonly tables = new Map<string, Pages>()
  private readonly blobs = new Map<string, Whole>()
  private readonly kept: Messages
  private dismissed: Cards = { setup: false, rule: false, update: null }

  constructor(storage: StorageApi, vault: Vault, log: (event: LogEvent) => void) {
    this.disk = new Disk(storage, vault, log)
    this.kept = new Messages(this.disk)
    this.messages = this.kept
    for (const name of TABLES) this.tables.set(name, new Pages(this.disk, name))
    for (const name of BLOBS) this.blobs.set(name, new Whole(this.disk, name))
    const cards = this.blobs.get('cards') as Whole
    this.cards = {
      get: () => (cards.get() as Cards | null) ?? this.dismissed,
      // Before a team there is no key to seal them with
      put: async (c) => {
        this.dismissed = c
        if (this.disk.ready) await cards.put(c)
      },
    }
    this.setup = {
      load: () => this.disk.queue.run(async () => (await hostCall(() => storage.get('setup'))) as Recorded | null),
      save: (r) => this.disk.queue.run(() => hostCall(() => (r ? storage.set('setup', r) : storage.delete('setup')))),
    }
  }

  /** By the entries' names, before the vault opens */
  hasSealed(): Promise<boolean> {
    return this.disk.queue.run(async () => (await this.disk.names()).length > 0)
  }

  /** Reads every entry once, after the vault is ready. When Orca refuses a read nothing is open, and it may be called again. */
  open(): Promise<void> {
    return this.disk.queue.run(async () => {
      this.clear()
      try {
        const read = await this.disk.load()
        for (const [name, t] of this.tables) t.load(read.filter((e) => e.name === name))
        for (const [name, b] of this.blobs) await b.load(read.filter((e) => e.name === name))
        this.kept.load(read.filter((e) => e.name === 'messages'))
        this.disk.ready = true
      } catch {
        this.clear()
        throw new StoreFailed()
      }
      if (anyLost(this.disk.broken)) this.disk.log('store_failed')
    })
  }

  table<T>(name: TableName): Table<T> {
    return this.tables.get(name) as unknown as Table<T>
  }

  blob<T>(name: BlobName): Blob<T> {
    return this.blobs.get(name) as unknown as Blob<T>
  }

  /** Whether a page of a table, or a message, did not open. It stays on the disk until the person dismisses the notice. */
  lost(): boolean {
    return anyLost(this.disk.broken)
  }

  dismissLost(): Promise<void> {
    return this.disk.job(async () => {
      for (const entry of [...this.disk.broken]) await this.disk.delete(entry)
    })
  }

  /** In bytes, as they are stored: the messages, and everything else that is ours */
  size(): { log: number; messages: number; full: boolean } {
    return { log: this.disk.used('messages', false), messages: this.disk.used('messages', true), full: this.kept.full }
  }

  /** Every sealed entry. `setup` stays, or our own files would look like somebody else's. */
  erase(): Promise<void> {
    return this.disk.queue.run(async () => {
      this.clear()
      let failed = false
      for (const entry of await this.disk.names()) await this.disk.delete(entry).catch(() => (failed = true))
      this.dismissed = { setup: false, rule: false, update: null }
      if (failed) throw new StoreFailed()
    })
  }

  private clear(): void {
    this.disk.ready = false
    for (const t of this.tables.values()) t.load([])
    for (const b of this.blobs.values()) b.clear()
    this.kept.load([])
  }
}

/** A blob that did not open is read again or made again: only the others are a loss */
const anyLost = (broken: Set<string>) => [...broken].some((entry) => !BLOBS.some((name) => entry.startsWith(name + '/')))

type Entry = { name: string; entry: string; at: number[]; plain: string | null }

/** The entries as they are on the disk. Its methods are called by the job that runs, never beside one. */
class Disk {
  readonly queue = new Queue()
  readonly broken = new Set<string>()
  readonly log: (event: LogEvent) => void
  ready = false
  /** Lets messages leave until this many bytes fit */
  room: (bytes: number) => Promise<void> = async () => {}
  private readonly storage: StorageApi
  private readonly vault: Vault
  private readonly sizes = new Map<string, number>()

  constructor(storage: StorageApi, vault: Vault, log: (event: LogEvent) => void) {
    this.storage = storage
    this.vault = vault
    this.log = log
  }

  job<T>(work: () => Promise<T>): Promise<T> {
    return this.queue.run(async () => {
      if (!this.ready) throw new StoreFailed()
      try {
        return await work()
      } catch {
        this.log('store_failed')
        throw new StoreFailed()
      }
    })
  }

  async names(): Promise<string[]> {
    return (await hostCall(() => this.storage.keys())).filter((k) => place(k) !== null)
  }

  async load(): Promise<Entry[]> {
    this.sizes.clear()
    this.broken.clear()
    const all: Entry[] = []
    for (const entry of await this.names()) {
      const value = await hostCall(() => this.storage.get(entry))
      const plain = typeof value === 'string' ? await this.vault.unseal(entry, value) : null
      this.sizes.set(entry, weight(entry, value))
      if (plain === null) this.broken.add(entry)
      all.push({ ...(place(entry) as { name: string; at: number[] }), entry, plain })
    }
    return all
  }

  async set(entry: string, plain: string): Promise<void> {
    const value = await this.vault.seal(entry, plain)
    if (!entry.startsWith('messages/')) await this.room(weight(entry, value) - (this.sizes.get(entry) ?? 0))
    // Counted even when it fails: it may be there
    this.sizes.set(entry, Math.max(weight(entry, value), this.sizes.get(entry) ?? 0))
    await hostCall(() => this.storage.set(entry, value))
    this.sizes.set(entry, weight(entry, value))
    this.broken.delete(entry)
  }

  async delete(entry: string): Promise<void> {
    await hostCall(() => this.storage.delete(entry))
    this.sizes.delete(entry)
    this.broken.delete(entry)
  }

  size(entry: string): number {
    return this.sizes.get(entry) ?? 0
  }

  has(entry: string): boolean {
    return this.sizes.has(entry)
  }

  of(name: string): string[] {
    return [...this.sizes.keys()].filter((e) => e.startsWith(name + '/'))
  }

  used(name: string, its: boolean): number {
    let n = 0
    for (const [entry, size] of this.sizes) if (entry.startsWith(name + '/') === its) n += size
    return n
  }
}

const weight = (entry: string, value: unknown) => entry.length + JSON.stringify(value ?? null).length + 8

function place(entry: string): { name: string; at: number[] } | null {
  const [name, ...at] = entry.split('/')
  const ours = name === 'messages' || [...TABLES, ...BLOBS].some((n) => n === name)
  return ours && at.length > 0 && at.length < 3 && at.every((x) => /^\d+$/.test(x)) ? { name, at: at.map(Number) } : null
}

/** One item: its JSON, and a number that is larger in a newer one */
type Cell = { text: string; stamp: number }

/** Small items by id, many in one page. The id is inside, never in the entry's name. */
class Pages implements Table<unknown> {
  private readonly disk: Disk
  private readonly name: string
  /** As everyone sees it */
  private seen = new Map<string, Cell & { value: unknown }>()
  /** As the disk has it. After a stop in the middle of a move an item is in two pages, and the newer one counts. */
  private pages = new Map<number, Map<string, Cell>>()
  private stamp = 0

  constructor(disk: Disk, name: string) {
    this.disk = disk
    this.name = name
  }

  load(entries: Entry[]): void {
    this.pages = new Map()
    for (const { at, plain } of entries) {
      if (plain === null) continue
      const page = Object.entries(JSON.parse(plain) as Record<string, [number, unknown]>)
      this.pages.set(at[0], new Map(page.map(([id, [stamp, value]]) => [id.slice(1), { stamp, text: JSON.stringify(value) }])))
    }
    const all = [...this.pages.values()].flatMap((p) => [...p]).sort(([, a], [, b]) => a.stamp - b.stamp)
    this.seen = new Map()
    for (const [id, cell] of all) {
      // Placed again, so that `all` gives the newest last
      this.seen.delete(id)
      this.seen.set(id, { ...cell, value: JSON.parse(cell.text) })
    }
    this.stamp = all.at(-1)?.[1].stamp ?? 0
  }

  get(id: string): unknown {
    return this.seen.get(id)?.value ?? null
  }

  all(): unknown[] {
    return [...this.seen.values()].map((x) => x.value)
  }

  put(id: string, value: unknown): Promise<void> {
    if (!this.disk.ready) return Promise.reject(new StoreFailed())
    const mine = { text: JSON.stringify(value), stamp: ++this.stamp, value }
    this.seen.set(id, mine)
    return this.job(id, mine, async () => {
      const cell = { text: mine.text, stamp: mine.stamp }
      const olds = this.having(id)
      const at = this.pageFor(id, cell, olds)
      await this.write(at, new Map(this.pages.get(at)).set(id, cell))
      // It is kept from here on: an older one that stays loses to it, and goes with the next change
      for (const old of olds) if (old !== at) await this.without(old, id).catch(() => {})
    })
  }

  remove(id: string): Promise<void> {
    if (!this.disk.ready) return Promise.reject(new StoreFailed())
    this.seen.delete(id)
    return this.job(id, undefined, async () => {
      // The oldest first: a stop in between brings back the newest or nothing
      for (const at of this.having(id)) await this.without(at, id)
    })
  }

  private job(id: string, mine: (Cell & { value: unknown }) | undefined, work: () => Promise<void>): Promise<void> {
    return this.disk.job(work).catch((e) => {
      if (this.disk.ready && this.seen.get(id) === mine) {
        const at = this.having(id).at(-1)
        const cell = at === undefined ? undefined : this.pages.get(at)?.get(id)
        if (cell) this.seen.set(id, { ...cell, value: JSON.parse(cell.text) })
        else this.seen.delete(id)
      }
      throw e
    })
  }

  /** The pages with this item, the newest one last */
  private having(id: string): number[] {
    const stamp = (at: number) => (this.pages.get(at)?.get(id) as Cell).stamp
    return [...this.pages].filter(([, p]) => p.has(id)).map(([at]) => at).sort((a, b) => stamp(a) - stamp(b))
  }

  private pageFor(id: string, cell: Cell, olds: number[]): number {
    const fits = (at: number) => utf8(pageText(new Map(this.pages.get(at)).set(id, cell))).length <= PAGE
    const at = [...olds].reverse().concat([...this.pages.keys()]).find(fits)
    if (at !== undefined) return at
    let free = 1
    while (this.pages.has(free) || this.disk.has(`${this.name}/${free}`)) free++
    if (!fits(free)) throw new StoreFailed()
    return free
  }

  private async write(at: number, page: Map<string, Cell>): Promise<void> {
    const entry = `${this.name}/${at}`
    if (page.size > 0) await this.disk.set(entry, pageText(page))
    else await this.disk.delete(entry)
    if (page.size > 0) this.pages.set(at, page)
    else this.pages.delete(at)
  }

  private without(at: number, id: string): Promise<void> {
    const page = new Map(this.pages.get(at))
    page.delete(id)
    return this.write(at, page)
  }
}

/** A mark before each id, so that no id is a number or a name that an object treats in its own way */
const pageText = (page: Map<string, Cell>) => `{${[...page].map(([id, c]) => `${JSON.stringify('.' + id)}:[${c.stamp},${c.text}]`).join(',')}}`

/** One value of any size: its parts, then the head that names them. A stop before the head leaves the earlier one whole. */
class Whole implements Blob<unknown> {
  private readonly disk: Disk
  private readonly name: string
  private seen: { value: unknown } = { value: null }
  private onDisk = 'null'
  private generation = 0

  constructor(disk: Disk, name: string) {
    this.disk = disk
    this.name = name
  }

  clear(): void {
    this.seen = { value: null }
    this.onDisk = 'null'
    this.generation = 0
  }

  async load(entries: Entry[]): Promise<void> {
    this.clear()
    this.generation = Math.max(0, ...entries.filter((e) => e.at.length === 2).map((e) => e.at[0]))
    const head = entries.find((e) => e.at.length === 1 && e.plain !== null)
    if (head) {
      const [generation, parts] = JSON.parse(head.plain as string) as [number, number]
      const its = Array.from({ length: parts }, (_, i) => entries.find((e) => e.at[0] === generation && e.at[1] === i + 1)?.plain ?? null)
      if (its.every((x) => x !== null)) {
        this.onDisk = its.join('')
        this.seen = { value: JSON.parse(this.onDisk) }
        // What a stop left behind
        await this.sweep(generation).catch(() => {})
      }
    }
  }

  get(): unknown {
    return this.seen.value
  }

  put(value: unknown): Promise<void> {
    if (!this.disk.ready) return Promise.reject(new StoreFailed())
    const mine = { value }
    this.seen = mine
    const text = JSON.stringify(value)
    return this.disk
      .job(async () => {
        const generation = value === null ? 0 : ++this.generation
        const parts = value === null ? [] : cut(text)
        for (const [i, part] of parts.entries()) await this.disk.set(`${this.name}/${generation}/${i + 1}`, part)
        const head = `${this.name}/0`
        if (value !== null) await this.disk.set(head, JSON.stringify([generation, parts.length]))
        else if (this.disk.has(head)) await this.disk.delete(head)
        this.onDisk = text
        await this.sweep(generation).catch(() => {})
      })
      .catch((e) => {
        if (this.disk.ready && this.seen === mine) this.seen = { value: JSON.parse(this.onDisk) }
        throw e
      })
  }

  private async sweep(generation: number): Promise<void> {
    const [head, its] = [`${this.name}/0`, `${this.name}/${generation}/`]
    for (const entry of this.disk.of(this.name)) if (entry !== head && !entry.startsWith(its)) await this.disk.delete(entry)
  }
}

/** In parts of at most a page of bytes, never inside a letter */
function cut(text: string): string[] {
  const bytes = utf8(text)
  const parts: string[] = []
  for (let from = 0; from < bytes.length; ) {
    let to = Math.min(from + PAGE, bytes.length)
    while (to < bytes.length && (bytes[to] & 0xc0) === 0x80) to--
    parts.push(fromUtf8(bytes.subarray(from, to)))
    from = to
  }
  return parts
}

type Held = { k: Kept; pinned: boolean; at: number }

/** One entry for each message. What is seen is what the disk has. */
class Messages implements MessageStore {
  full = false
  private readonly disk: Disk
  private held = new Map<string, Held>()

  constructor(disk: Disk) {
    this.disk = disk
    disk.room = async (bytes) => {
      for (const id of this.leaving(ALL - bytes - disk.used('messages', false)) ?? this.loose()) await this.drop(id)
    }
  }

  load(entries: Entry[]): void {
    this.full = false
    this.held = new Map()
    for (const { at, plain } of entries) {
      if (plain === null) continue
      const [k, pinned] = JSON.parse(plain) as [Kept, boolean]
      this.held.set(k.id, { k, pinned, at: at[0] })
    }
  }

  get(id: string): Kept | null {
    return this.held.get(id)?.k ?? null
  }

  byConversation(id: string): Kept[] {
    return this.sorted().filter((k) => k.conversation === id)
  }

  newest(): Kept[] {
    return this.sorted().reverse()
  }

  put(k: Kept, pinned: boolean): Promise<boolean> {
    const mine = structuredClone(k)
    return this.disk.job(async () => {
      const old = this.held.get(mine.id)
      const at = old?.at ?? this.free()
      const text = JSON.stringify([mine, pinned])
      if (utf8(text).length > PAGE) throw new StoreFailed()
      // As it will be once sealed: 12 bytes of nonce, 16 of tag, base64url, the mark and the quotes
      const size = Math.ceil(((utf8(text).length + 28) * 4) / 3) + 5 + `messages/${at}`.length + 8
      const limit = Math.min(MESSAGES, ALL - this.disk.used('messages', false))
      const leaving = this.leaving(limit - size, mine.id)
      if (!leaving) {
        this.full = true
        return false
      }
      const last = leaving.at(-1)
      if (!old && !pinned && last !== undefined && before(mine, this.get(last) as Kept)) return true
      for (const id of leaving) await this.drop(id)
      await this.write({ k: mine, pinned, at }, text)
      this.full = false
      return true
    })
  }

  remove(id: string): Promise<void> {
    return this.disk.job(() => this.drop(id))
  }

  unpin(id: string): Promise<void> {
    return this.disk.job(async () => {
      const old = this.held.get(id)
      if (old?.pinned) await this.write({ ...old, pinned: false }, JSON.stringify([old.k, false]))
      this.full = false
    })
  }

  private async write(held: Held, text: string): Promise<void> {
    await this.disk.set(`messages/${held.at}`, text)
    this.held.set(held.k.id, held)
  }

  private async drop(id: string): Promise<void> {
    const old = this.held.get(id)
    if (!old) return
    await this.disk.delete(`messages/${old.at}`)
    this.held.delete(id)
    this.full = false
  }

  private sorted(): Kept[] {
    return [...this.held.values()].map((h) => h.k).sort((a, b) => (before(a, b) ? -1 : 1))
  }

  /** Those that may leave, the oldest first */
  private loose(but?: string): string[] {
    return this.sorted().filter((k) => k.id !== but && !this.held.get(k.id)?.pinned).map((k) => k.id)
  }

  /** What leaves so that the messages, `but` one, take at most `limit` bytes; `null` when no more may leave */
  private leaving(limit: number, but?: string): string[] | null {
    const size = (id: string) => this.disk.size(`messages/${(this.held.get(id) as Held).at}`)
    let used = this.disk.used('messages', true) - (but !== undefined && this.held.has(but) ? size(but) : 0)
    const out: string[] = []
    for (const id of this.loose(but)) {
      if (used <= limit) break
      used -= size(id)
      out.push(id)
    }
    return used <= limit ? out : null
  }

  private free(): number {
    let at = 1
    while (this.disk.has(`messages/${at}`)) at++
    return at
  }
}

/** By the service's time, then by its order */
const before = (a: Kept, b: Kept) => (a.receivedAt !== b.receivedAt ? a.receivedAt < b.receivedAt : a.event < b.event)
