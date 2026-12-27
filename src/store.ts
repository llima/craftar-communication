// What this computer keeps (Spec 69 section 7.2): every entry sealed by the vault but `setup`, within the limits of Orca's storage.
//
// One queue writes. A job knows what the disk has, since every job before it ended, and undoes only its own change.
// A write that failed may have taken effect: its entry is made again as it should be, or deleted, before anything else is written.

import type { StorageApi } from 'orca'
import { fromUtf8, sha256, toB64, utf8, type Signed } from '../protocol/index'
import type { Table } from './deliveries'
import { HostStore, Queue, StoreFailed } from './host'
import type { LogEvent } from './log'
import type { Recorded } from './setup'
import type { Vault, VaultState } from './vault'

const TABLES = ['drafts', 'deliveries', 'outbox', 'aside', 'origins', 'returned', 'talks', 'projects'] as const
const BLOBS = ['log', 'keys', 'records', 'cursor', 'ids', 'refusals', 'clock', 'pending', 'change', 'recovery', 'notices', 'cards'] as const
export type TableName = (typeof TABLES)[number]
export type BlobName = Exclude<(typeof BLOBS)[number], 'cards'>

/** Of plain JSON in one value: sealed and in base64url it is 240,041 bytes, and Orca takes 262,144 */
const PAGE = 180_000
/** Orca's 5 MiB, less a margin for how it counts */
const ALL = 5 * 1024 * 1024 - 64 * 1024
const MESSAGES = 4 * 1024 * 1024
/** What the team's log and its keys may still grow by when everything else has filled the room: some thousands of changes */
const GROWS = 768 * 1024
/** A mark on an item adds less: it may take half of that room, so that a full computer can still hand over, set aside and send */
const SMALL = 4_096
/** What the messages that may not leave let the person write: a few long drafts, or many short ones */
const DRAFTS = 256 * 1024
const ERASING = 'erasing'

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
  newest(): Kept[]
  /** `false`: what may not leave fills the room, and it was not kept. One that is not pinned and is older than all the
   * others makes no room for itself: it is not kept either, but the answer is `true`, since nothing is full for a new one. */
  put(k: Kept, pinned: boolean): Promise<boolean>
  remove(id: string): Promise<void>
  unpin(id: string): Promise<void>
  pinned(id: string): boolean
}

export class Store {
  readonly cards: { get(): Cards; put(c: Cards): Promise<void> }
  readonly setup: { load(): Promise<Recorded | null>; save(r: Recorded | null): Promise<void> }
  readonly messages: MessageStore
  /** The team's, which `Keys` alone reads and writes */
  readonly keys: Whole<(string | null)[]>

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
    this.keys = this.blobs.get('keys') as Whole<(string | null)[]>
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
      load: () => this.disk.queue.run(async () => (await this.disk.host.read(() => storage.get('setup'))) as Recorded | null),
      save: (r) => this.disk.queue.run(() => this.disk.host.write(() => (r ? storage.set('setup', r) : storage.delete('setup')))),
    }
  }

  /** By the entries' names, before the vault opens. `erasing`: a stop cut an erase, and `erase` comes before anything else. */
  look(): Promise<'nothing' | 'sealed' | 'erasing'> {
    return this.disk.queue.run(async () => {
      const names = await this.disk.names()
      return names.includes(ERASING) ? 'erasing' : names.length > 0 ? 'sealed' : 'nothing'
    })
  }

  /** Whether its entries were read */
  isOpen(): boolean {
    return this.disk.ready
  }

  /** An erase that began is on the disk, and the next start ends it */
  erasing(): boolean {
    return this.disk.erasing
  }

  /** Orca did not answer a write: nothing is written until it does, or before a restart of Orca */
  stuck(): boolean {
    return !this.disk.host.settled()
  }

  /** Reads every entry once, after the vault is ready. When Orca refuses a read nothing is open, and it may be called again. */
  open(): Promise<void> {
    return this.disk.queue.run(async () => {
      this.clear()
      if (!this.disk.host.settled() || (await this.disk.names()).includes(ERASING)) throw new StoreFailed()
      try {
        const read = await this.disk.load()
        for (const [name, t] of this.tables) t.load(read.filter((e) => e.name === name))
        for (const [name, b] of this.blobs) b.load(read.filter((e) => e.name === name))
        this.kept.load(read.filter((e) => e.name === 'messages'))
        this.disk.ready = true
      } catch {
        this.clear()
        throw new StoreFailed()
      }
      // What a stop left behind
      await this.disk.repair().catch(() => {})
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
      // A key is no draft: what does not open stays for whoever can look at it
      for (const entry of [...this.disk.broken]) if (!entry.startsWith('keys/')) await this.disk.delete(entry)
    })
  }

  /** In bytes, as they are stored: the messages, and everything else that is ours */
  size(): { log: number; messages: number; full: boolean } {
    return { log: this.disk.used('messages', false), messages: this.disk.used('messages', true), full: this.kept.full || this.disk.short.size > 0 }
  }

  /** Nothing of it is read or written from now on, until it is opened again */
  close(): void {
    this.clear()
  }

  /** Every sealed entry, then `key`, which erases the vault: a stop between the two would bring an empty team back.
   * `setup` stays, or our own files would look like somebody else's. */
  erase(key: () => Promise<void>): Promise<void> {
    return this.disk.queue.run(async () => {
      this.clear()
      this.dismissed = { setup: false, rule: false, update: null }
      await this.disk.empty(key)
    })
  }

  /** The end of one that a stop cut, once the key store was read. Its mark names the key that it was erasing: with another one
   * there the mark came back with an old copy of the disk, and only the mark goes. */
  endErase(vault: VaultState, key: () => Promise<void>): Promise<void> {
    return this.disk.queue.run(async () => {
      if (vault !== 'none' && vault !== 'ready') throw new StoreFailed()
      if (await this.due(vault)) await this.disk.empty(key)
      else await this.disk.unmark()
    })
  }

  /** Whether a start would end an erase, and not only take an old mark out */
  erases(vault: VaultState): Promise<boolean> {
    return this.disk.queue.run(() => this.due(vault))
  }

  private async due(vault: VaultState): Promise<boolean> {
    return vault === 'none' || (vault === 'ready' && (await this.disk.marked()))
  }

  private clear(): void {
    this.disk.ready = false
    this.disk.short.clear()
    for (const t of this.tables.values()) t.load([])
    for (const b of this.blobs.values()) b.load([])
    this.kept.load([])
  }
}

/** A blob that did not open is read again or made again: only the others are a loss */
const anyLost = (broken: Set<string>) => [...broken].some((entry) => !BLOBS.some((name) => entry.startsWith(name + '/')))

type Entry = { name: string; entry: string; at: number[]; plain: string | null }

/** The entries as they are on the disk. Its methods are called by the job that runs, never beside one. */
class Disk {
  readonly queue = new Queue()
  readonly host = new HostStore()
  readonly broken = new Set<string>()
  /** Entries that may not be as they should: their last write failed, or a stop left them */
  readonly doubtful = new Set<string>()
  /** What each entry should hold, by the name it begins with; `null` when it should not be there */
  readonly truth = new Map<string, (entry: string) => string | null>()
  readonly log: (event: LogEvent) => void
  ready = false
  /** Lets messages leave until this many bytes fit, or lets none leave and says `false` */
  room: (bytes: number) => Promise<boolean> = async () => true
  /** What the team is known by, and found no room: it is no failure of the disk */
  readonly short = new Set<string>()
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
        await this.repair()
        return await work()
      } catch {
        this.log('store_failed')
        // At once when Orca lets it: a stop could come before the next one
        await this.repair().catch(() => {})
        throw new StoreFailed()
      }
    })
  }

  async fit(name: string, bytes: number): Promise<void> {
    if (await this.room(bytes)) return void this.short.delete(name)
    if (name === 'log' || name === 'keys') this.short.add(name)
    throw new StoreFailed()
  }

  async names(): Promise<string[]> {
    return (await this.host.read(() => this.storage.keys())).filter((k) => k === ERASING || place(k) !== null)
  }

  async repair(): Promise<void> {
    const wrong = [...this.doubtful].map((entry) => ({ entry, right: this.truth.get(entry.split('/')[0])?.(entry) ?? null }))
    // First what stays: until its old head is back, a blob needs the parts that go
    for (const { entry, right } of wrong) if (right !== null) await this.set(entry, right)
    for (const { entry, right } of wrong) {
      // Nobody reads a part that no head names, so one that stays harms nothing
      if (right === null) await this.delete(entry).catch((e) => { if (entry.split('/').length < 3) throw e })
    }
  }

  /** Its mark is on the disk */
  erasing = false

  /** The mark first and last: a stop in between is ended by the next start */
  async empty(key: () => Promise<void>): Promise<void> {
    const names = await this.names()
    const all = names.filter((e) => e !== ERASING)
    // One that failed after the key store closed keeps the name it had
    const mark = await this.mark()
    if (mark !== null || !names.includes(ERASING)) await this.host.write(() => this.storage.set(ERASING, mark ?? true))
    this.erasing = true
    for (const entry of all) await this.host.write(() => this.storage.delete(entry)).catch(() => {})
    if ((await this.names()).some((e) => e !== ERASING)) throw new StoreFailed()
    await key()
    await this.host.write(() => this.storage.delete(ERASING))
    this.erasing = false
    this.sizes.clear()
    this.broken.clear()
    this.doubtful.clear()
  }

  private async mark(): Promise<string | null> {
    const key = this.vault.named()
    return key === null ? null : toB64(await sha256(utf8('erase ' + key)))
  }

  async marked(): Promise<boolean> {
    return (await this.host.read(() => this.storage.get(ERASING))) === (await this.mark())
  }

  async unmark(): Promise<void> {
    await this.host.write(() => this.storage.delete(ERASING))
  }

  async load(): Promise<Entry[]> {
    this.sizes.clear()
    this.broken.clear()
    this.doubtful.clear()
    const all: Entry[] = []
    for (const entry of await this.names()) {
      const value = await this.host.read(() => this.storage.get(entry))
      const plain = typeof value === 'string' ? await this.vault.unseal(entry, value) : null
      this.sizes.set(entry, weight(entry, value))
      if (plain === null) this.broken.add(entry)
      all.push({ ...(place(entry) as { name: string; at: number[] }), entry, plain })
    }
    return all
  }

  async set(entry: string, plain: string): Promise<void> {
    const value = await this.vault.seal(entry, plain)
    if (!entry.startsWith('messages/')) await this.fit(entry.split('/')[0], weight(entry, value) - (this.sizes.get(entry) ?? 0))
    this.doubtful.add(entry)
    // Counted even when it fails: it may be there
    this.sizes.set(entry, Math.max(weight(entry, value), this.sizes.get(entry) ?? 0))
    await this.host.write(() => this.storage.set(entry, value))
    // Something leaves, or is given up, because a key is here
    if (entry.startsWith('keys/') && (await this.host.read(() => this.storage.get(entry))) !== value) throw new StoreFailed()
    this.doubtful.delete(entry)
    this.sizes.set(entry, weight(entry, value))
    this.broken.delete(entry)
  }

  async delete(entry: string): Promise<void> {
    this.doubtful.add(entry)
    await this.host.write(() => this.storage.delete(entry))
    this.doubtful.delete(entry)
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

  /** For the team's log, and its keys, to be written again beside their earlier copy, once in each: no other entry takes it */
  forLog(small = false): number {
    return this.used('log', true) + this.used('keys', true) + (small ? GROWS : 2 * GROWS)
  }

  used(name: string, its: boolean): number {
    let n = 0
    for (const [entry, size] of this.sizes) if (entry.startsWith(name + '/') === its) n += size
    return n
  }
}

/** Of a value once sealed: 12 bytes of nonce, 16 of tag, base64url, the mark and the quotes */
const sealed = (entry: string, bytes: number) => Math.ceil(((bytes + 28) * 4) / 3) + 5 + entry.length + 8
const weight = (entry: string, value: unknown) => entry.length + JSON.stringify(value ?? null).length + 8

function place(entry: string): { name: string; at: number[] } | null {
  const [name, ...at] = entry.split('/')
  const ours = name === 'messages' || [...TABLES, ...BLOBS].some((n) => n === name)
  return ours && at.length > 0 && at.length < 3 && at.every((x) => /^\d{1,15}$/.test(x)) ? { name, at: at.map(Number) } : null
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
  /** The last change of each item that is still on its way */
  private readonly turns = new Map<string, object>()

  constructor(disk: Disk, name: string) {
    this.disk = disk
    this.name = name
    disk.truth.set(name, (entry) => {
      const page = this.pages.get(Number(entry.split('/')[1]))
      return page ? pageText(page) : null
    })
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
    // Never back: a change on its way has its number already
    this.stamp = Math.max(this.stamp, all.at(-1)?.[1].stamp ?? 0)
  }

  get(id: string): unknown {
    return this.seen.get(id)?.value ?? null
  }

  all(): unknown[] {
    return [...this.seen.values()].map((x) => x.value)
  }

  put(id: string, value: unknown): Promise<void> {
    const text = JSON.stringify(value) as string | undefined
    if (!this.disk.ready || text === undefined) return Promise.reject(new StoreFailed())
    const cell = { text, stamp: ++this.stamp }
    this.seen.delete(id)
    this.seen.set(id, { ...cell, value })
    return this.job(id, async () => {
      const olds = this.having(id)
      const at = this.pageFor(id, cell, olds)
      const had = olds.length ? (this.pages.get(olds.at(-1) as number)?.get(id) as Cell).text : ''
      // Of the item, not of its page: one that moves takes no more room in the end
      const grows = Math.ceil(((utf8(text).length - utf8(had).length) * 4) / 3)
      if (grows > 0) await this.disk.fit(this.name, grows + this.disk.forLog(grows <= SMALL))
      await this.write(at, new Map(this.pages.get(at)).set(id, cell))
      // It is kept from here on: an older one that stays loses to it, and goes with the next change
      for (const old of olds) if (old !== at) await this.without(old, id).catch(() => {})
    })
  }

  remove(id: string): Promise<void> {
    if (!this.disk.ready) return Promise.reject(new StoreFailed())
    this.seen.delete(id)
    return this.job(id, async () => {
      // The oldest first: a stop in between brings back the newest or nothing
      for (const at of this.having(id)) await this.without(at, id)
    })
  }

  private async job(id: string, work: () => Promise<void>): Promise<void> {
    const mine = {}
    this.turns.set(id, mine)
    try {
      await this.disk.job(work)
    } finally {
      if (this.turns.get(id) === mine) {
        this.turns.delete(id)
        if (this.disk.ready) this.show(id)
      }
    }
  }

  /** As the disk has it: a change that failed is undone, and one made while the store opened again is not lost */
  private show(id: string): void {
    const at = this.having(id).at(-1)
    const cell = at === undefined ? undefined : this.pages.get(at)?.get(id)
    const seen = this.seen.get(id)
    if (seen?.stamp === cell?.stamp) return
    if (!cell) return void this.seen.delete(id)
    this.seen.set(id, { ...cell, value: JSON.parse(cell.text) })
    this.seen = new Map([...this.seen].sort(([, a], [, b]) => a.stamp - b.stamp))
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
export class Whole<T = unknown> implements Blob<T> {
  private readonly disk: Disk
  private readonly name: string
  private seen: { text?: string; value: T | null } = { value: null }
  /** The last change, on its way or not */
  private turn: object | null = null
  private onDisk: { text: string; generation: number; parts: number } | null = null
  private generation = 0
  /** Of the keys: earlier or later parts, which stay until `forget`. No other place has some of them. */
  private readonly kept = new Set<string>()
  private texts: string[] = []

  constructor(disk: Disk, name: string) {
    this.disk = disk
    this.name = name
    disk.truth.set(name, (entry) => {
      const [, generation, part] = entry.split('/').map(Number)
      if (!this.onDisk || (part !== undefined && generation !== this.onDisk.generation)) return null
      return part === undefined ? headText(this.onDisk) : (cut(this.onDisk.text)[part - 1] ?? null)
    })
  }

  load(entries: Entry[]): void {
    this.seen = { value: null }
    this.onDisk = null
    const generations = [...new Set(entries.filter((e) => e.at.length === 2).map((e) => e.at[0]))].sort((a, b) => b - a)
    this.generation = generations[0] ?? 0
    this.kept.clear()
    this.texts = []
    if (this.name === 'keys') for (const e of entries) if (e.at.length === 2) this.kept.add(e.entry)
    this.current(entries)
    for (const g of this.kept.size > 0 ? generations : []) {
      if (g === this.inForce()) continue
      let text = ''
      for (let i = 1; ; i++) {
        const part = entries.find((e) => e.at[0] === g && e.at[1] === i)?.plain
        if (part == null) break
        text += part
      }
      if (text) this.texts.push(text)
    }
  }

  private inForce(): number | undefined {
    return this.onDisk?.generation
  }

  private current(entries: Entry[]): void {
    const head = entries.find((e) => e.at.length === 1 && e.plain !== null)
    // Its head went and a stop kept the parts. One whose head does not open is left as it is.
    if (!head) return entries.some((e) => e.at.length === 1) ? undefined : this.leave()
    const [generation, parts] = JSON.parse(head.plain as string) as [number, number]
    const its = Array.from({ length: parts }, (_, i) => entries.find((e) => e.at[0] === generation && e.at[1] === i + 1)?.plain ?? null)
    if (its.some((x) => x === null)) return
    this.onDisk = { text: its.join(''), generation, parts }
    this.seen = this.shown()
    this.leave()
  }

  get(): T | null {
    return this.seen.value
  }

  /** What the disk has beside the one in force, each as far as its parts go */
  others(): string[] {
    return this.texts
  }

  forget(): void {
    if (!this.kept.size) return
    this.kept.clear()
    this.texts = []
    this.leave()
  }

  put(value: T | null): Promise<void> {
    const text = JSON.stringify(value) as string | undefined
    if (!this.disk.ready || text === undefined) return Promise.reject(new StoreFailed())
    const mine = {}
    this.turn = mine
    this.seen = value === null ? { value } : { text, value }
    return this.disk
      .job(async () => {
        const head = `${this.name}/0`
        if (value === null) {
          if (this.disk.has(head)) await this.disk.delete(head)
          this.onDisk = null
        } else {
          const parts = cut(text)
          const next = { text, generation: ++this.generation, parts: parts.length }
          const entry = (i: number) => `${this.name}/${next.generation}/${i + 1}`
          await this.disk.fit(this.name, parts.reduce((n, part, i) => n + sealed(entry(i), utf8(part).length), sealed(head, 40)) + (this.name === 'log' || this.name === 'keys' ? 0 : this.disk.forLog(this.name !== 'records')))
          try {
            for (const [i, part] of parts.entries()) await this.disk.set(entry(i), part)
            await this.disk.set(head, headText(next))
          } catch (e) {
            // The parts that were written go with the failed one
            this.leave()
            throw e
          }
          this.onDisk = next
        }
        this.leave()
        // It is kept: what stays of the earlier one goes before the next write
        await this.disk.repair().catch(() => {})
      })
      .finally(() => {
        if (!this.disk.ready || this.turn !== mine) return
        if (this.seen.text !== this.onDisk?.text) this.seen = this.shown()
      })
  }

  private shown(): { text?: string; value: T | null } {
    return this.onDisk ? { text: this.onDisk.text, value: JSON.parse(this.onDisk.text) } : { value: null }
  }

  /** Every part of another generation is to go */
  private leave(): void {
    for (const entry of this.disk.of(this.name)) if (!this.kept.has(entry) && this.disk.truth.get(this.name)?.(entry) == null) this.disk.doubtful.add(entry)
  }
}

const headText = (b: { generation: number; parts: number }) => JSON.stringify([b.generation, b.parts])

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
    disk.truth.set('messages', (entry) => {
      const held = [...this.held.values()].find((h) => `messages/${h.at}` === entry)
      return held ? messageText(held) : null
    })
    disk.room = async (bytes) => {
      const leaving = this.leaving(ALL - bytes - disk.used('messages', false))
      for (const id of leaving ?? []) await this.drop(id)
      return leaving !== null
    }
  }

  load(entries: Entry[]): void {
    this.full = false
    this.held = new Map()
    for (const { at, plain } of entries) {
      if (plain === null) continue
      const [k, pinned] = JSON.parse(plain) as [Kept, boolean]
      if (this.held.has(k.id)) this.disk.doubtful.add(`messages/${at[0]}`)
      else this.held.set(k.id, { k, pinned, at: at[0] })
    }
  }

  get(id: string): Kept | null {
    return this.held.get(id)?.k ?? null
  }

  pinned(id: string): boolean {
    return this.held.get(id)?.pinned ?? false
  }

  newest(): Kept[] {
    return this.sorted().reverse()
  }

  put(k: Kept, pinned: boolean): Promise<boolean> {
    const mine = structuredClone(k)
    return this.disk.job(async () => {
      const old = this.held.get(mine.id)
      const at = old?.at ?? this.free()
      const held = { k: mine, pinned, at }
      const bytes = utf8(messageText(held)).length
      if (bytes > PAGE) throw new StoreFailed()
      const size = sealed(`messages/${at}`, bytes)
      const others = this.disk.used('messages', false)
      const leaving = this.leaving(Math.min(MESSAGES, ALL - others) - size, mine.id)
      // What may not leave never takes the log's room, nor what the known ids need to be written again
      const fits = !pinned || old?.pinned || this.pinnedSize(mine.id) + size <= ALL - others - this.disk.forLog() - DRAFTS - this.disk.used('ids', true)
      if (!leaving || !fits) {
        this.full = true
        return false
      }
      const last = leaving.at(-1)
      if (!old && !pinned && last !== undefined && before(mine, this.get(last) as Kept)) return true
      for (const id of leaving) await this.drop(id)
      await this.write(held)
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
      if (old?.pinned) await this.write({ ...old, pinned: false })
      this.full = false
    })
  }

  private async write(held: Held): Promise<void> {
    await this.disk.set(`messages/${held.at}`, messageText(held))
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

  private pinnedSize(but: string): number {
    let n = 0
    for (const h of this.held.values()) if (h.pinned && h.k.id !== but) n += this.disk.size(`messages/${h.at}`)
    return n
  }

  private free(): number {
    let at = 1
    while (this.disk.has(`messages/${at}`)) at++
    return at
  }
}

const messageText = (h: Held) => JSON.stringify([h.k, h.pinned])
/** By the service's time, then by its order */
const before = (a: Kept, b: Kept) => (a.receivedAt !== b.receivedAt ? a.receivedAt < b.receivedAt : a.event < b.event)
