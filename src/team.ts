// The team's log on this computer (Spec 68 section 5): verified record by record, then kept.
//
// The service only stores and orders it. Nothing it says of who belongs is believed without the signed record.

import { applyRecord, boxKey, fromB64, keyCheck, openEpoch, readRecord, Refused, toB64 } from '../protocol/index'
import type { Bytes, Epoch, ErrorCode, LogRecord, LogState, SignedRecord, Wrap } from '../protocol/index'
import type { TeamClock } from './clock'
import { ServiceError, type Connection, type Hello } from './connection'
import { Queue, StoreFailed } from './host'
import type { Blob, Store } from './store'
import type { Secret, Vault } from './vault'

/** `bad_log`: what the service shows is shorter than what is held here, or another history, or holds a record nobody may make */
export type Warning = 'hidden_change' | 'two_logs' | 'bad_key' | 'bad_log' | 'update' | 'restoring'
export type Warned = { kind: Warning; person?: string; seq?: number; hash?: string }
export type Gone = { how: 'removed' | 'deleted' | 'unknown'; by: string | null; at: string | null }
/** One for each person or computer that a record touched */
export type Change = { seq: number; at: string; type: LogRecord['type']; by: string | null; person: string | null; machine: string | null }
/** `secret` runs before the record leaves, to keep what its answer could lose */
export type Make = (s: LogState) => Promise<{ record: SignedRecord; wrap?: Wrap; secret?: () => Promise<void> }>

/** What a message proved, by the computer that signed it */
type Said = { kind: 'two_logs' | 'hidden_change'; machine: string; seq: number; hash: string }
type Held = { state: LogState; incarnation: string; hashes: string[]; changes: Change[]; said: Said[] }
/** `at`: when it came, by the service's time */
type KeptRecord = { seq: number; record: SignedRecord; at: string | null }
type Stop = 'update' | 'bad_log'

const KEPT_MS = 30 * 24 * 60 * 60_000
/** In characters: the largest record there can be fits */
const KEPT_ROOM = 1_000_000

export class Team {
  private readonly vault: Vault
  private readonly ask: Connection['ask']
  private readonly clock: TeamClock
  private readonly log: Blob<Held>
  private readonly recordsBlob: Blob<KeptRecord[]>
  private readonly queue = new Queue()
  private held: Held | null = null
  private records: KeptRecord[] = []
  private incarnation: string | null = null
  private stop: Stop | null = null
  private unknown = false

  constructor(p: { vault: Vault; store: Store; ask: Connection['ask']; clock: TeamClock }) {
    this.vault = p.vault
    this.ask = p.ask
    this.clock = p.clock
    this.log = p.store.blob<Held>('log')
    this.recordsBlob = p.store.blob<KeptRecord[]>('records')
    this.load()
  }

  /** Again after the store opened, or was erased */
  load(): void {
    this.held = this.log.get()
    this.records = this.recordsBlob.get() ?? []
    this.stop = null
    this.unknown = false
  }

  /** Before anything is read on a connection */
  hello(h: Hello): void {
    this.incarnation = h.incarnation
  }

  state(): LogState | null {
    return this.held?.state ?? null
  }

  hashAt(seq: number): string | undefined {
    return this.held?.hashes[seq - 1]
  }

  key(epoch: number): Bytes | null {
    const key = this.vault.secret().keys[epoch - 1]
    return key ? fromB64(key) : null
  }

  /** `person` is `null` until the log names this computer */
  me(): { person: string | null; machine: string } {
    const machine = this.vault.secret().machine.id
    return { person: this.machine(machine)?.person ?? null, machine }
  }

  /** Reads the log to its head */
  catchUp(): Promise<void> {
    return this.queue.run(() => this.read())
  }

  /** A connection's error with no question of ours: a hint to read, never a fact */
  async refused(code: ErrorCode): Promise<void> {
    if (code === 'not_found') this.unknown = true
    if (code === 'removed' || code === 'team_deleted') await this.catchUp()
  }

  /** One that came as an event */
  record(r: SignedRecord): Promise<void> {
    return this.queue.run(async () => {
      if (this.restoring()) return
      const seq = await readRecord(r).then((x) => x.record.seq, () => 0)
      if (seq > this.seq() + 1) return this.read()
      this.stop = await this.take([r]) ?? this.stop
    })
  }

  /** A new record: when others came first it is made once more, in its new place, and `make` looks again at what it touches */
  append(make: Make): Promise<LogState> {
    return this.queue.run(async () => {
      for (let first = true; ; first = false) {
        const made = await make(this.writable())
        await made.secret?.()
        try {
          return await this.send(made.record, made.wrap)
        } catch (e) {
          if (!first || !(e instanceof ServiceError) || e.code !== 'log_conflict') throw e
        }
      }
    })
  }

  /** The same bytes, after an answer that did not come */
  again(record: SignedRecord, wrap?: Wrap): Promise<LogState> {
    return this.queue.run(async () => {
      this.writable()
      return this.send(record, wrap)
    })
  }

  /** What a message with a good signature proved: another record at that place, or one that the service did not give */
  warn(kind: Said['kind'], machine: string, seq: number, hash: string): Promise<void> {
    return this.queue.run(async () => {
      if (!this.held) return
      await this.keep({ ...this.held, said: [...this.held.said.filter((s) => s.machine !== machine || s.kind !== kind), { kind, machine, seq, hash }] })
    })
  }

  /** Whether the log goes on: not while it is restored, nor after a record that this version or its rules do not accept */
  following(): boolean {
    return this.held !== null && !this.stop && !this.restoring()
  }

  warnings(): Warned[] {
    const held = this.held
    const out: Warned[] = []
    if (held && this.restoring()) out.push({ kind: 'restoring', seq: held.state.seq, hash: held.state.hash })
    if (this.stop) out.push({ kind: this.stop })
    if (!held) return out
    const bad = this.badKey(held.state)
    if (bad) out.push({ kind: 'bad_key', person: held.changes.find((c) => c.seq === bad)?.by ?? undefined, seq: bad })
    for (const { kind, machine, seq, hash } of held.said) {
      const m = this.machine(machine)
      const here = held.hashes[seq - 1]
      if (!m || m.to !== null || here === hash) continue
      out.push({ kind: here ? 'two_logs' : kind, person: m.person, seq, hash })
    }
    return out
  }

  gone(): Gone | null {
    const held = this.held
    const at = held?.state.deleted ? held.state.seq : held && this.removedAt(this.vault.secret().machine.id)
    if (held && at) {
      const c = held.changes.find((x) => x.seq === at)
      return { how: held.state.deleted ? 'deleted' : 'removed', by: c?.by ?? null, at: c?.at ?? null }
    }
    return this.unknown ? { how: 'unknown', by: null, at: null } : null
  }

  /** The `seq` of the record that removed it */
  removedAt(machine: string): number | null {
    return this.machine(machine)?.to ?? null
  }

  changes(): Change[] {
    return this.held?.changes ?? []
  }

  private machine(id: string): LogState['machines'][number] | undefined {
    return this.held?.state.machines.find((m) => m.id === id)
  }

  private seq(): number {
    return this.held?.state.seq ?? 0
  }

  /** The database behind the service was replaced: until it is confirmed nothing it shows is kept (Spec 68 section 8.4) */
  private restoring(): boolean {
    return this.held !== null && this.incarnation !== null && this.held.incarnation !== this.incarnation
  }

  /** The `seq` of the last epoch when its key does not open here. A computer that joined later waits for its invitation's keys. */
  private badKey(state: LogState): number | null {
    const epoch = state.epochs[state.epochs.length - 1]
    const m = this.machine(this.vault.secret().machine.id)
    return m && m.to === null && epoch.seq >= m.from && !this.key(epoch.number) ? epoch.seq : null
  }

  private writable(): LogState {
    if (this.restoring()) throw new ServiceError('restoring')
    const gone = this.gone()?.how
    if (gone === 'deleted') throw new ServiceError('team_deleted')
    if (gone === 'removed') throw new ServiceError('removed')
    if (this.stop === 'update') throw new ServiceError('unsupported_version')
    if (!this.held || this.stop) throw new ServiceError('log_conflict')
    return this.held.state
  }

  private async send(record: SignedRecord, wrap?: Wrap): Promise<LogState> {
    const { record: r, hash } = await readRecord(record)
    try {
      await this.ask({ type: 'append', record, ...(wrap && { wrap }) }, 'ok')
    } catch (e) {
      if (!(e instanceof ServiceError) || e.code !== 'log_conflict') throw e
      // The answer to an earlier try may have been lost
      await this.read()
      if (this.hashAt(r.seq) !== hash) throw e
    }
    if (r.seq === this.seq() + 1) await this.take([record])
    if (this.hashAt(r.seq) !== hash) await this.read()
    if (this.hashAt(r.seq) !== hash) throw new ServiceError('log_conflict')
    return (this.held as Held).state
  }

  private async read(): Promise<void> {
    if (!this.incarnation) throw new ServiceError('lost')
    if (this.restoring()) return
    // From the last one held, which must still be there
    let after = Math.max(0, this.seq() - 1)
    for (let first = true; ; first = false) {
      const a = await this.ask({ type: 'log', after }, 'records')
      this.unknown = false
      this.stop = (await this.take(a.records)) ?? (first && a.records.length === 0 ? 'bad_log' : null)
      if (this.stop || !a.more) return
      if (this.seq() <= after) return void (this.stop = 'bad_log')
      after = this.seq()
    }
  }

  /** Keeps the records that hold, up to the first that does not. A failure of the disk or of the key store is thrown, and says nothing of a record. */
  private async take(records: SignedRecord[]): Promise<Stop | null> {
    const secret = this.vault.secret()
    const own = await boxKey(fromB64(secret.machine.box))
    let stop: Stop | null = null
    let state = this.state()
    const [hashes, changes, taken] = [[...(this.held?.hashes ?? [])], [...this.changes()], [] as SignedRecord[]]
    const epochs: { epoch: Epoch; key: Bytes | null }[] = []
    for (const r of records) {
      try {
        const read = await readRecord(r)
        if (state && read.record.seq <= state.seq) {
          if (hashes[read.record.seq - 1] === read.hash) continue
          throw new Refused('log_conflict', 'hash')
        }
        const next = await applyRecord(state, r)
        // The code that this computer entered with names the first record
        if (next.state.team !== secret.team) throw new Refused('log_conflict', 'team')
        const epoch = 'epoch' in next.record && next.record.epoch
        if (epoch) epochs.push({ epoch, key: await openEpoch(own, secret.machine.id, next.state.team, epoch) })
        changes.push(...changesOf(next.record, next.state))
        hashes.push(next.hash)
        taken.push(r)
        state = next.state
      } catch (e) {
        stop = e instanceof Refused && e.reason.startsWith('unknown_') ? 'update' : 'bad_log'
        break
      }
    }
    if (!state || !taken.length) return stop
    // First: a state that names a key which nobody has could not be read again
    await this.keepKeys(secret, epochs)
    await this.keep({ state, incarnation: this.incarnation as string, hashes, changes, said: this.held?.said ?? [] })
    await this.keepRecords(taken, state.seq - taken.length)
    return stop
  }

  private async keepKeys(secret: Secret, epochs: { epoch: Epoch; key: Bytes | null }[]): Promise<void> {
    const keys = [...secret.keys]
    for (const { epoch, key } of epochs) {
      const had = keys[epoch.number - 1]
      while (keys.length < epoch.number) keys.push(null)
      if (key) keys[epoch.number - 1] = toB64(key)
      // It may be here already, by an invitation or before a log that is read again
      else if (had && (await keyCheck(fromB64(had), epoch.number)) !== epoch.check) keys[epoch.number - 1] = null
    }
    if (JSON.stringify(keys) !== JSON.stringify(secret.keys)) await this.vault.keep((s) => ({ ...s, keys }))
  }

  private async keep(held: Held): Promise<void> {
    await this.log.put(held)
    this.held = held
  }

  /** For a service that is restored to an earlier moment. They serve nothing else: without room, or a disk that takes them, the log goes on. */
  private async keepRecords(taken: SignedRecord[], after: number): Promise<void> {
    const now = this.clock.atLeast()
    const all = [...this.records, ...taken.map((record, i) => ({ seq: after + i + 1, record, at: now }))]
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

/** After the record */
function changesOf(r: LogRecord, s: LogState): Change[] {
  const owner = (machine: string) => s.machines.find((m) => m.id === machine)?.person ?? null
  const change = (person: string | null = null, machine: string | null = null): Change => ({ seq: r.seq, at: r.at, type: r.type, by: owner(r.by), person, machine })
  switch (r.type) {
    case 'genesis':
    case 'join':
    case 'recover':
      return [change(owner(r.machine.id), r.machine.id)]
    case 'invite':
      return [change(r.person)]
    case 'invite-revoked':
      return [change(s.invites.find((i) => i.id === r.invite)?.person)]
    case 'role':
      return [change(r.person)]
    case 'remove':
      return [...r.persons.map((p) => change(p)), ...r.machines.map((m) => change(owner(m), m))]
    default:
      return [change()]
  }
}
