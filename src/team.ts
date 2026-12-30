// The team's log on this computer (Spec 68 section 5): verified record by record, then kept.
//
// The service only stores and orders it. Nothing it says of who belongs is believed without the signed record.

import { applyRecord, boxKey, fromB64, openEpoch, readRecord, Refused, toB64 } from '../protocol/index'
import type { Bytes, Epoch, ErrorCode, LogRecord, LogState, SignedRecord, Wrap } from '../protocol/index'
import type { TeamClock } from './clock'
import { ServiceError, type Connection, type Hello } from './connection'
import { Queue, StoreFailed } from './host'
import { Keys } from './keys'
import type { Blob, Store } from './store'
import type { Vault } from './vault'

/** `bad_log`: what the service shows is shorter than what is held here, or another history, or holds a record nobody may make.
 * `unproved`: it says that this computer, or the team, is out, and shows no signed record of it. `not_known`: it was restored to a moment before this
 * computer came. */
export type Warning = 'hidden_change' | 'two_logs' | 'bad_key' | 'bad_log' | 'unproved' | 'update' | 'restoring' | 'not_known'
/** `repaired`: a later epoch opens here */
export type Warned = { kind: Warning; person?: string; seq?: number; hash?: string; repaired?: true }
/** `unknown`: the service does not know the team. `left_out`: after a restore, the team's log is not the one that is here. */
export type Gone = { how: 'removed' | 'deleted' | 'unknown' | 'left_out'; by: string | null; at: string | null; /** Its person came back with the recovery code, which turned it off */ recovered?: true }
/** One for each person or computer that a record touched */
export type Change = { seq: number; at: string; type: LogRecord['type']; by: string | null; person: string | null; machine: string | null; is: Is }
/** A `join` of a new `person`; the role given; the days of `settings`; `recovery`: it brought another recovery code */
export type Is = 'person' | 'owner' | 'member' | 'recovery' | number | null
/** `secret` runs before the record leaves, to keep what its answer could lose */
export type Make = (s: LogState) => Promise<{ record: SignedRecord; wrap?: Wrap; secret?: () => Promise<void> }>

/** Nothing left this computer by this call, though an earlier one may have. Any other error of `append` and `again` but the disk's says what the service answered, and
 * with `lost` or `internal` the record may be there: the same bytes go again. */
export class NotSent extends ServiceError {}

/** What a message proved, by the computer that signed it */
type Said = { kind: 'two_logs' | 'hidden_change'; machine: string; seq: number; hash: string }
/** `bad`: by `seq`, the epochs whose key did not open here. `read`: those of them that the person dismissed. `out`: the last record that the
 * team's log and this one share, once a restored team was opened with another log. */
/** `opened`: the service's last record and event when a restored team was found to be open again */
type Held = { state: LogState; incarnation: string; hashes: string[]; changes: Change[]; said: Said[]; periods: Period[]; bad: number[]; read: number[]; out?: number; opened?: { seq: number; event: number } }
/** A retention that a longer one replaced at that time */
export type Period = { days: number; to: string }
/** `at`: when it came, by the service's time */
type KeptRecord = { seq: number; record: SignedRecord; at: string | null }
type Stop = 'update' | 'bad_log'

const KEPT_MS = 30 * 24 * 60 * 60_000
/** In characters: the largest record there can be fits */
const KEPT_ROOM = 1_000_000

export class Team {
  /** The team's, each tested against its epoch's check */
  readonly keys: Keys
  private readonly vault: Vault
  private readonly ask: Connection['ask']
  private readonly clock: TeamClock
  private readonly connected: () => boolean
  private readonly log: Blob<Held>
  private readonly recordsBlob: Blob<KeptRecord[]>
  private readonly queue = new Queue()
  private held: Held | null = null
  private records: KeptRecord[] = []
  private incarnation: string | null = null
  private stop: Stop | null = null
  private unknown = false
  /** The restored service does not know this computer */
  private stranger = false
  /** How many times in a row the service was closed before anything was asked */
  private closed = 0
  /** It let this computer in and is closed all the same, under the name it had: it may be about to be restored */
  private shut = false
  private unproved = false
  /** The log was read to its head since the last `hello` */
  private whole = false
  private hellos = 0
  /** What `ready` said. `null` until the log is asked for on this connection. */
  private head: number | null = null
  /** This computer, also while its key store does not answer */
  private own: string | null = null

  constructor(p: { vault: Vault; store: Store; ask: Connection['ask']; clock: TeamClock; connected(): boolean }) {
    this.vault = p.vault
    this.keys = new Keys({ ...p, checks: () => checksOf(this.state()) })
    this.ask = p.ask
    this.clock = p.clock
    this.connected = p.connected
    this.log = p.store.blob<Held>('log')
    this.recordsBlob = p.store.blob<KeptRecord[]>('records')
    void this.load()
  }

  /** Again after the store opened, or was erased. Until it is done no key opens anything. */
  load(): Promise<void> {
    this.keys.load()
    const team = this.vault.state() === 'ready' ? this.vault.secret().team : undefined
    const held = this.log.get()
    // An old disk may have the log of an entry that was over: the key store knows which team this is
    const other = held !== null && team !== undefined && held.state.team !== team
    this.held = other ? null : held
    // They go with their log: alone they may be of any team
    this.records = this.held ? (this.recordsBlob.get() ?? []) : []
    this.stop = null
    this.unknown = this.stranger = this.unproved = this.whole = this.shut = false
    this.closed = 0
    this.own = this.vault.state() === 'ready' ? this.vault.secret().machine.id : null
    // A disk that takes nothing now is asked again with the next reading
    return this.keys.add([]).catch(() => {})
  }

  /** With no reading or writing of the log on its way */
  alone<T>(work: () => Promise<T>): Promise<T> {
    return this.queue.run(work)
  }

  /** Before anything is read on a connection */
  hello(h: Hello): void {
    this.incarnation = h.incarnation
    this.whole = false
    this.hellos++
    this.head = null
  }

  /** The service let this computer in */
  served(): void {
    this.unknown = this.stranger = false
    this.closed = 0
  }

  state(): LogState | null {
    return this.held?.state ?? null
  }

  hashAt(seq: number): string | undefined {
    return this.held?.hashes[seq - 1]
  }

  key(epoch: number): Bytes | null {
    return this.keys.get(epoch)
  }

  /** `person` is `null` until the log names this computer */
  me(): { person: string | null; machine: string } {
    const machine = this.id()
    return { person: this.machine(machine)?.person ?? null, machine }
  }

  /** Reads the log to its head, `ready`'s at least. It also ends when the log stops: `following` says whether it is whole. */
  catchUp(head = 0): Promise<void> {
    const from = this.incarnation
    return this.queue.run(async () => {
      this.same(from)
      this.head = Math.max(this.head ?? 0, head)
      await this.read(head)
    })
  }

  /** A connection's error with no question of ours: a hint to read, never a fact */
  async refused(code: ErrorCode): Promise<void> {
    this.closed = code === 'restoring' ? this.closed + 1 : 0
    if (code === 'not_found') this.unknown = true
    if (code === 'unauthenticated') this.stranger = this.restoring()
    if (code !== 'removed' && code !== 'team_deleted') return
    try {
      await this.catchUp()
    } finally {
      // Also when it cuts the reading short
      this.unproved = this.gone() === null && !this.restoring()
    }
  }

  /** One that came as an event */
  record(r: SignedRecord): Promise<void> {
    const from = this.incarnation
    return this.queue.run(async () => {
      this.same(from)
      if (this.restoring()) return
      const seq = await readRecord(r).then((x) => x.record.seq, () => 0)
      if (seq > this.seq() + 1) return this.read(seq)
      this.stop = await this.take([r], from as string) ?? this.stop
    })
  }

  // After a restore

  /** The database behind the service was replaced: until it is confirmed nothing it shows is kept (Spec 68 section 8.4) */
  restoring(): boolean {
    return this.held !== null && this.incarnation !== null && (this.shut || this.held.incarnation !== this.incarnation)
  }

  opened(): { seq: number; event: number } | null {
    return this.held?.opened ?? null
  }

  /** The service whose log this is, and whose events are counted: another one after each restore */
  known(): string | null {
    return this.held?.incarnation ?? null
  }

  out(): number | null {
    return this.held?.out ?? null
  }

  /** How far the service's log and this one are the same. `whole`: that one has all that is here. `differs`: it goes on another
   * way. `head`: where the service said that it ends. Nothing of it is kept. */
  async compare(head: number): Promise<{ common: number; whole: boolean; differs: boolean }> {
    const own = this.seq()
    // The last record that both may have: each names the one before it
    const at = Math.min(own, head)
    const same = async (r: SignedRecord | undefined, seq: number) => {
      if (!r) return false
      const { record, hash } = await readRecord(r)
      return record.seq === seq && hash === this.hashAt(seq)
    }
    if (await same((await this.ask({ type: 'log', after: at - 1 }, 'records')).records[0], at)) return { common: at, whole: at === own, differs: false }
    for (let common = 0; ; ) {
      const { records, more } = await this.ask({ type: 'log', after: common }, 'records')
      for (const r of records) {
        if (!(await same(r, common + 1))) return { common, whole: false, differs: true }
        if (++common === own) return { common, whole: true, differs: false }
      }
      if (!more || records.length === 0) return { common, whole: false, differs: false }
    }
  }

  /** The records after that one, as they came. `null`: they are not all here any more. */
  after(seq: number): SignedRecord[] | null {
    const all = this.records.filter((r) => r.seq > seq)
    return all.length === this.seq() - seq ? all.map((r) => r.record) : null
  }

  shuts(): void {
    this.shut = this.held !== null
  }

  /** The team is open again, with a log that begins with this one */
  adopt(opened?: { seq: number; event: number }): Promise<void> {
    const from = this.incarnation
    return this.queue.run(async () => {
      this.same(from)
      const { out: _, opened: was, ...held } = this.held as Held
      // Closed for a while under the name it had, it is the same one: its events are where they were
      const last = held.incarnation === from ? was : opened
      await this.keep({ ...held, incarnation: from as string, ...(last && { opened: last }) })
      this.shut = false
    })
  }

  /** Before this computer entered, the log of a service that was restored is read from its beginning */
  begins(): Promise<void> {
    const from = this.incarnation
    return this.queue.run(async () => {
      this.same(from)
      await this.vault.keep((s) => ({ ...s, epochs: 0 }))
      await this.log.put(null)
      ;[this.held, this.records, this.stop] = [null, [], null]
      this.shut = this.whole = false
      await this.recordsBlob.put(null)
    })
  }

  /** It is open again without what is here: nothing leaves and nothing is read any more */
  leaveOut(common: number): Promise<void> {
    const from = this.incarnation
    return this.queue.run(async () => {
      this.same(from)
      if (this.held && this.held.out !== common) await this.keep({ ...this.held, out: common })
      this.shut = false
    })
  }

  /** A new record: when others came first it is made once more, in its new place, and `make` looks again at what it touches */
  append(make: Make): Promise<LogState> {
    return this.queue.run(async () => {
      for (let first = true; ; first = false) {
        const state = await this.writable()
        // Before anything is made: the service may be replaced meanwhile
        const from = this.incarnation as string
        const made = await make(state)
        await made.secret?.()
        try {
          return await this.send(from, made.record, made.wrap)
        } catch (e) {
          if (!first || !(e instanceof ServiceError) || e.code !== 'log_conflict') throw e
        }
      }
    })
  }

  /** The same bytes, after an answer that did not come */
  again(record: SignedRecord, wrap?: Wrap): Promise<LogState> {
    return this.queue.run(async () => {
      await this.writable()
      return this.send(this.incarnation as string, record, wrap)
    })
  }

  /** What a message with a good signature proved: another record at that place, or one that the service did not give */
  warn(kind: Said['kind'], machine: string, seq: number, hash: string): Promise<void> {
    return this.queue.run(async () => {
      if (!this.held) return
      const had = this.held.said.find((s) => s.machine === machine && s.kind === kind)
      // The later one stands for those before it: they come together, or none does
      if (had && had.seq > seq) return
      await this.keep({ ...this.held, said: [...this.held.said.filter((s) => s !== had), { kind, machine, seq, hash }] })
    })
  }

  /** Whether the log was read to its head, and goes on: not while it is restored, nor after a record that this version or its rules do not accept */
  following(): boolean {
    return this.held !== null && this.whole && !this.stop && !this.restoring() && this.out() === null
  }

  warnings(): Warned[] {
    const held = this.held
    const out: Warned[] = []
    if (held && this.stranger && !this.gone()) out.push({ kind: 'not_known' })
    else if (held && !this.gone() && (this.restoring() || this.isClosed())) out.push({ kind: 'restoring', seq: held.state.seq, hash: held.state.hash })
    if (this.stop) out.push({ kind: this.stop })
    if (this.unproved && !this.gone()) out.push({ kind: 'unproved' })
    if (!held) return out
    const bad = this.badKey(held.state)
    const by = (seq: number) => held.changes.find((c) => c.seq === seq)?.by ?? undefined
    if (bad) out.push({ kind: 'bad_key', person: by(bad), seq: bad })
    // Its key may have come another way
    const opens = (seq: number) => this.vault.state() === 'ready' && held.state.epochs.some((e) => e.seq === seq && this.key(e.number))
    // Whoever made it is told of also after another repaired it (Spec 68 section 5.1)
    for (const seq of held.bad) if (!bad && !held.read.includes(seq) && !opens(seq)) out.push({ kind: 'bad_key', person: by(seq), seq, repaired: true })
    for (const { kind, machine, seq, hash } of held.said) {
      const m = this.machine(machine)
      const here = held.hashes[seq - 1]
      if (!m || here === hash || this.outByUs(m.to)) continue
      out.push({ kind: here ? 'two_logs' : kind, person: m.person, seq, hash })
    }
    return out
  }

  /** The person read it. What is still so is told again. One that was ahead of the log may be of another kind by now. */
  dismiss(w: Warned): Promise<void> {
    return this.queue.run(async () => {
      if (!this.held) return
      const said = this.held.said.filter((s) => this.machine(s.machine)?.person !== w.person || s.seq !== w.seq || s.hash !== w.hash)
      const read = w.kind === 'bad_key' && w.repaired && w.seq ? [...new Set([...this.held.read, w.seq])] : this.held.read
      if (said.length !== this.held.said.length || read.length !== this.held.read.length) await this.keep({ ...this.held, said, read })
    })
  }

  gone(): Gone | null {
    const held = this.held
    const at = held?.state.deleted ? held.state.seq : held && this.removedAt(this.id())
    if (held && at) {
      const c = held.changes.find((x) => x.seq === at)
      return { how: held.state.deleted ? 'deleted' : 'removed', by: c?.by ?? null, at: c?.at ?? null, ...(c?.type === 'recover' && { recovered: true as const }) }
    }
    const how = this.out() !== null ? 'left_out' : this.unknown ? 'unknown' : null
    return how && { how, by: null, at: null }
  }

  /** The `seq` of the record that removed it */
  removedAt(machine: string): number | null {
    return this.machine(machine)?.to ?? null
  }

  /** What expired while one of them was in force is gone, whatever came after it (Spec 68 section 9.1) */
  periods(): Period[] {
    return this.held?.periods ?? []
  }

  changes(): Change[] {
    return this.held?.changes ?? []
  }

  private id(): string {
    if (this.vault.state() === 'ready' || !this.own) this.own = this.vault.secret().machine.id
    return this.own
  }

  /** A proof stands until this person removes the computer that gave it: whoever it speaks of may remove it too */
  private outByUs(seq: number | null): boolean {
    const me = this.me().person
    return seq !== null && me !== null && this.changes().some((c) => c.seq === seq && c.by === me)
  }

  /** What was asked or told on one connection is not kept as if it came on the next one, whose service may be another */
  private same(incarnation: string | null): void {
    if (!incarnation || incarnation !== this.incarnation) throw new ServiceError('lost')
  }

  private machine(id: string): LogState['machines'][number] | undefined {
    return this.held?.state.machines.find((m) => m.id === id)
  }

  private seq(): number {
    return this.held?.state.seq ?? 0
  }

  /** A service that is starting says so too, once */
  private isClosed(): boolean {
    return this.closed > 1
  }

  /** The `seq` of the last epoch when its key does not open here. A computer that joined later waits for its invitation's keys. */
  private badKey(state: LogState): number | null {
    const epoch = state.epochs[state.epochs.length - 1]
    // A key store that does not answer is nobody's fault
    if (this.vault.state() !== 'ready') return null
    const m = this.machine(this.id())
    return m && m.to === null && this.held?.bad.includes(epoch.seq) && !this.key(epoch.number) ? epoch.seq : null
  }

  private async writable(): Promise<LogState> {
    if (this.isClosed() || this.out() !== null) throw new NotSent('restoring')
    if (!this.connected()) throw new NotSent('lost')
    // A reading that failed is tried again: the connection may be a good one
    if (this.held && this.head !== null && !this.whole && !this.stop && !this.restoring()) await this.read(this.head).catch(() => {})
    if (this.restoring()) throw new NotSent('restoring')
    const gone = this.gone()?.how
    if (gone === 'deleted') throw new NotSent('team_deleted')
    if (gone === 'removed') throw new NotSent('removed')
    if (this.stop === 'update') throw new NotSent('unsupported_version')
    if (!this.held || !this.following()) throw new NotSent('lost')
    return this.held.state
  }

  private async send(from: string, record: SignedRecord, wrap?: Wrap): Promise<LogState> {
    const { record: r, hash } = await readRecord(record)
    if (from !== this.incarnation) throw new NotSent('lost')
    let stored = true
    try {
      await this.ask({ type: 'append', record, ...(wrap && { wrap }) }, 'ok')
    } catch (e) {
      if (!(e instanceof ServiceError) || e.code !== 'log_conflict') throw e
      // The answer to an earlier try may have been lost
      stored = false
    }
    try {
      if (stored && r.seq === this.seq() + 1) await this.take([record], from)
      if (this.hashAt(r.seq) !== hash) await this.read()
    } catch {
      // The service has it, and this computer does not
      throw new ServiceError('lost')
    }
    const there = this.hashAt(r.seq)
    if (there !== hash) throw new ServiceError(there ? 'log_conflict' : 'lost')
    return (this.held as Held).state
  }

  private async read(head = 0): Promise<void> {
    const from = this.incarnation
    if (!from) throw new ServiceError('lost')
    if (this.restoring()) return
    this.whole = false
    const hellos = this.hellos
    // From the last one held, which must still be there, and from where a stop cut the records
    const kept = this.recordsBlob.get() === null ? 0 : (this.records.at(-1)?.seq ?? this.seq())
    let after = Math.max(0, Math.min(this.seq() - 1, kept))
    for (let first = true; ; first = false) {
      const a = await this.ask({ type: 'log', after }, 'records')
      this.unknown = false
      this.stop = (await this.take(a.records, from)) ?? (first && a.records.length === 0 ? 'bad_log' : null)
      if (this.stop) return
      const last = a.records.length ? await readRecord(a.records.at(-1)).then((x) => x.record.seq, () => 0) : after
      if (a.more && last <= after) return void (this.stop = 'bad_log')
      after = last
      if (!a.more) break
    }
    // Also one that ends before what is held here
    if (after < Math.max(head, this.seq()) || (this.held?.state.epochs.length ?? 0) < this.vault.secret().epochs) return void (this.stop = 'bad_log')
    // Until each key is here the log is not whole, and it is read again before anything leaves
    await this.regain(from)
    // `ready` came: this computer is served as one of the team
    if (head) this.unproved = false
    this.whole = hellos === this.hellos
  }

  /** Keeps the records that hold, up to the first that does not. A failure of the disk or of the key store is thrown, and says nothing of a record. */
  private async take(records: SignedRecord[], from: string): Promise<Stop | null> {
    // Until they are kept the log is behind, and nothing may leave under what it still says
    const [whole, hellos] = [this.whole, this.hellos]
    this.whole = false
    const stop = await this.verified(records, from)
    if (hellos === this.hellos) this.whole = whole
    return stop
  }

  private async verified(records: SignedRecord[], from: string): Promise<Stop | null> {
    const secret = this.vault.secret()
    this.own = secret.machine.id
    const own = await boxKey(fromB64(secret.machine.box))
    let stop: Stop | null = null
    let state = this.state()
    const [hashes, changes, seen] = [[...(this.held?.hashes ?? [])], [...this.changes()], [] as { seq: number; record: SignedRecord }[]]
    const epochs: { epoch: Epoch; key: Bytes | null }[] = []
    const periods = [...this.periods()]
    const bad = [...(this.held?.bad ?? [])]
    const now = this.clock.now()
    for (const r of records) {
      try {
        const read = await readRecord(r)
        if (state && read.record.seq <= state.seq) {
          if (hashes[read.record.seq - 1] !== read.hash) throw new Refused('log_conflict', 'hash')
          seen.push({ seq: read.record.seq, record: r })
          continue
        }
        const next = await applyRecord(state, r)
        // The code that this computer entered with names the first record
        if (next.state.team !== secret.team) throw new Refused('log_conflict', 'team')
        const epoch = 'epoch' in next.record && next.record.epoch
        if (epoch) {
          const key = await openEpoch(own, secret.machine.id, next.state.team, epoch)
          epochs.push({ epoch, key })
          if (!key && epoch.wraps.some((w) => w.machine === secret.machine.id)) bad.push(next.record.seq)
        }
        changes.push(...changesOf(next.record, next.state))
        const [was, is] = [state?.retentionDays, next.state.retentionDays]
        if (was && (is === null || is > was)) periods.push({ days: was, to: now && next.record.at > now ? now : next.record.at })
        hashes.push(next.hash)
        seen.push({ seq: next.record.seq, record: r })
        state = next.state
      } catch (e) {
        stop = e instanceof Refused && e.reason.startsWith('unknown_') ? 'update' : 'bad_log'
        break
      }
    }
    this.same(from)
    if (state && state.seq > this.seq()) {
      // First: a state that names a key which nobody has could not be read again
      await this.keys.add(keysOf(epochs), checksOf(state))
      this.same(from)
      const n = state.epochs.length
      if (n > secret.epochs) await this.vault.keep((s) => ({ ...s, epochs: n }))
      this.same(from)
      const { opened } = this.held ?? {}
      await this.keep({ state, incarnation: from, hashes, changes, said: this.held?.said ?? [], periods, bad, read: this.held?.read ?? [], ...(opened && { opened }) })
    }
    await this.keepRecords(seen)
    return stop
  }

  /** The epochs since this computer came whose key is not here, though nobody made it wrong: the disk lost it, or has an earlier list */
  private missing(): number[] {
    const m = this.vault.state() === 'ready' ? this.machine(this.id()) : undefined
    if (!m || !this.held) return []
    const { state, bad } = this.held
    return state.epochs.filter((e) => e.seq >= m.from && (m.to === null || e.seq < m.to) && !bad.includes(e.seq) && !this.key(e.number)).map((e) => e.number)
  }

  /** Their wraps are in the log. The keys from before this computer came were in its invitation alone. */
  private async regain(from: string): Promise<void> {
    // Those that the disk has and that were not tested yet, whatever epoch they are of
    await this.keys.add([])
    const missing = this.missing()
    if (!missing.length || !this.held) return
    const { id, box } = this.vault.secret().machine
    const own = await boxKey(fromB64(box))
    const epochs: { epoch: Epoch; key: Bytes | null }[] = []
    const { team, epochs: all } = this.held.state
    let cut: unknown = null
    try {
      for await (const epoch of this.past(all[missing[0] - 1].seq - 1)) {
        if (missing.includes(epoch.number)) epochs.push({ epoch, key: await openEpoch(own, id, team, epoch) })
      }
    } catch (e) {
      cut = e
    }
    this.same(from)
    // Also when it was cut: a long log may not come in one connection
    if (epochs.length) await this.keys.add(keysOf(epochs))
    if (cut) throw cut
  }

  /** The epochs of the log that is held, as the service shows them once more: the very ones that were verified, or it throws.
   * `at` is told of each record that was read, before its epoch is given. */
  async *past(from = 0, at: (seq: number) => void = () => {}): AsyncGenerator<Epoch> {
    const head = this.seq()
    for (let after = from; after < head; ) {
      const { records } = await this.ask({ type: 'log', after }, 'records')
      let last = after
      for (const r of records) {
        const { record, hash } = await readRecord(r)
        if (record.seq > head) break
        if (record.seq !== last + 1 || hash !== this.hashAt(record.seq)) throw new ServiceError('lost')
        last = record.seq
        at(last)
        if ('epoch' in record && record.epoch) yield record.epoch
      }
      if (last === after) throw new ServiceError('lost')
      after = last
    }
  }

  private async keep(held: Held): Promise<void> {
    await this.log.put(held)
    this.held = held
  }

  /** For a service that is restored to an earlier moment. They serve nothing else: without room, or a disk that takes them, the log goes on. */
  private async keepRecords(seen: { seq: number; record: SignedRecord }[]): Promise<void> {
    const now = this.clock.atLeast()
    const all = [...this.records]
    // With no gap: what is missing is read again
    for (const { seq, record } of seen) if (!all.length || seq === (all.at(-1) as KeptRecord).seq + 1) all.push({ seq, record, at: now })
    if (all.length === this.records.length) return
    let [from, size] = [all.length, 0]
    while (from > 0) {
      const { at, record } = all[from - 1]
      size += record.payload.length + 300
      if (size > KEPT_ROOM || (now && at && Date.parse(now) - Date.parse(at) > KEPT_MS)) break
      from--
    }
    this.records = all.slice(from)
    await this.recordsBlob.put(this.records).catch((e) => {
      if (!(e instanceof StoreFailed)) throw e
    })
  }
}

const checksOf = (s: LogState | null) => s?.epochs.map((e) => e.check) ?? []

function keysOf(epochs: { epoch: Epoch; key: Bytes | null }[]): (string | null)[] {
  const keys: (string | null)[] = []
  for (const { epoch, key } of epochs) keys[epoch.number - 1] = key && toB64(key)
  return Array.from(keys, (k) => k ?? null)
}

/** After the record */
function changesOf(r: LogRecord, s: LogState): Change[] {
  const owner = (machine: string) => s.machines.find((m) => m.id === machine)?.person ?? null
  const change = (person: string | null = null, machine: string | null = null, is: Is = null): Change => ({ seq: r.seq, at: r.at, type: r.type, by: owner(r.by), person, machine, is })
  switch (r.type) {
    case 'genesis':
    case 'recover':
      return [change(owner(r.machine.id), r.machine.id, 'recovery')]
    case 'join':
      // It is signed by the one that enters: whoever made the code let it in
      return [{ ...change(owner(r.machine.id), r.machine.id, r.person ? 'person' : null), by: s.invites.find((i) => i.id === r.invite)?.by ?? null }]
    case 'invite':
      return [change(r.person)]
    case 'invite-revoked':
      return [change(s.invites.find((i) => i.id === r.invite)?.person)]
    case 'role':
      return [change(r.person, null, r.role)]
    case 'remove':
      return [...r.persons.map((p) => change(p, null, r.recoveryKeys ? 'recovery' : null)), ...r.machines.map((m) => change(owner(m), m))]
    case 'rekey':
      return [change(null, null, r.recoveryKeys ? 'recovery' : null)]
    case 'settings':
      return [change(null, null, r.retentionDays)]
    default:
      return [change()]
  }
}
