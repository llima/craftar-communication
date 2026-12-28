// How this computer enters a team (Spec 68 sections 6.2, 6.3 and 6.6): it makes one, joins by an invitation, or brings an owner
// back. What leaves is sealed here first, so that a stop, or an answer that is lost, ends in the team once or not at all.

import {
  aad, applyRecord, checkName, fromB64, inviteKeys, isCurrent, makeEpoch, matchesTeam, open, openRecovery,
  readCode, readRecord, readRecovery, recoveryKeys, Refused, signKey, boxKey, signPayload, toB64, unpackKeys,
  type Bytes, type Code, type Epoch, type ErrorCode, type LogState, type SignedRecord, type Wrap,
} from '../protocol/index'
import type { TeamClock } from './clock'
import { ServiceError, type Connection, type Line, type Login, type post, type Ready } from './connection'
import { StoreFailed } from './host'
import { newRecovery, type Recovery } from './recovery'
import type { Blob, Store } from './store'
import { NotSent, type Team } from './team'
import type { Vault } from './vault'

type Machine = { id: string; label: string }
/** `tried`: its record may have reached the service */
type Pending = { machine: Machine; tried: boolean } & (
  /** `wait`: when the service asked for time, by this computer's clock, and how long it was */
  | { kind: 'create'; code: string | null; record: SignedRecord; wait?: { until: number; ms: number } | null }
  | { kind: 'join'; code: string; person: { id: string; name: string } | null; record: SignedRecord | null }
  /** `touches`: what the first record stood on. In another place in the log it is signed again only while that is the same. */
  | { kind: 'recover'; code: string; recovery: string; person: string | null; record: SignedRecord | null; touches: string | null }
)
export type Entry = 'in' | 'waiting'

/** More than one owner could be the one who comes back: the person says which they are */
export class WhichOwner extends Error {
  readonly owners: { id: string; name: string }[]
  readonly team: string
  constructor(owners: { id: string; name: string }[], team: string) {
    super('which_owner')
    this.team = team
    this.owners = owners
  }
}

/** What a coming back touches is not what it was when the person pressed */
class Moved extends ServiceError {
  constructor() {
    super('log_conflict')
  }
}

/** Not a refusal of what was sent */
const LATER: readonly (ServiceError['code'] | 'garbage')[] = ['lost', 'garbage', 'internal', 'restoring', 'rate_limited']
const MINUTE = 60_000
type Press = { resolve(e: Entry): void; reject(e: unknown): void }

const secondsTo = (until: number | null) => (until === null ? null : Math.max(1, Math.ceil((until - Date.now()) / 1_000)))

export class Entering {
  private readonly vault: Vault
  private readonly store: Store
  private readonly team: Team
  private readonly recovery: Recovery
  private readonly clock: TeamClock
  private readonly connection: Pick<Connection, 'as' | 'ask' | 'line'>
  private readonly post: typeof post
  private readonly random: (n: number) => Bytes
  private readonly after: (ms: number, run: () => void) => void
  private readonly blob: Blob<Pending>
  /** While the panel waits for what the person pressed */
  private press: Press | null = null
  private pressed = 0
  /** Why the code's own connection was refused, after its record may have left: this computer's key is tried once more */
  private refusal: ErrorCode | null = null
  /** Why an entry ended while nobody waited for its press */
  private why: { kind: Pending['kind']; code: ServiceError['code'] } | null = null
  private role: Login['role'] = 'machine'
  private failures = 0
  /** The creation that waits for its time to be posted again: nothing posts it earlier */
  private due: string | null = null
  private keysMissing = false
  /** While `as` runs: what it tells is the wait of an earlier end, and says nothing of who dials now */
  private dialling = false
  /** This entry ended, and what is left of it goes once the disk and the key store take it */
  private over = false
  private clearing: Promise<void> | null = null
  /** What was read of the log when this connection was ready, and whether a cut was let pass since */
  private had = 0
  private passed = false
  /** The press that the service made wait before it went on */
  private patient: { press: Press; until: number | null } | null = null
  /** The epochs of the log, as read for a recovery code, with no wraps */
  private read: Epoch[] = []
  /** The last record that was read for them */
  private readTo = 0

  constructor(p: {
    vault: Vault; store: Store; team: Team; recovery: Recovery; clock: TeamClock; connection: Pick<Connection, 'as' | 'ask' | 'line'>
    post: typeof post; random(n: number): Bytes; after(ms: number, run: () => void): void
  }) {
    this.vault = p.vault
    this.store = p.store
    this.team = p.team
    this.recovery = p.recovery
    this.clock = p.clock
    this.connection = p.connection
    this.post = p.post
    this.random = p.random
    this.after = p.after
    this.blob = p.store.blob('pending')
  }

  /** What waits. One of another entry was brought back by an old disk: the key store knows which computer this is. */
  private kept(): Pending | null {
    const p = this.blob.get()
    if (!p || !this.inTeam()) return p
    return p.machine.id === this.vault.secret().machine.id ? p : null
  }

  private async dropOther(): Promise<void> {
    if (this.blob.get() && !this.kept()) await this.blob.put(null).catch(() => this.after(MINUTE, () => void this.dropOther()))
  }

  /** At a start, once the store is open */
  async resume(): Promise<void> {
    const p = this.kept()
    if (p && !this.inTeam()) {
      this.over = true
      return this.clear()
    }
    await this.dropOther()
    if (p?.kind === 'create') {
      const { until = 0, ms = 0 } = p.wait ?? {}
      const left = Math.min(until - Date.now(), ms)
      return left > 0 ? this.postIn(p, left) : void this.postTeam(p)
    }
    if (this.inTeam()) await this.asMachine()
  }

  inTeam(): boolean {
    return this.vault.state() === 'ready' && this.vault.secret().team !== null
  }

  waiting(): Pending['kind'] | null {
    return this.keysMissing ? null : (this.kept()?.kind ?? null)
  }

  /** This computer is in the log and got no key: an owner removes it and invites it again */
  noKeys(): boolean {
    return this.keysMissing
  }

  /** Why one that had been waiting ended out of the team, until the next press */
  stopped(): { kind: Pending['kind']; code: ServiceError['code'] } | null {
    return this.why
  }

  /** Somebody pressed, and it did not end */
  busy(): boolean {
    return this.pressed > 0
  }

  /** The copy is erased, or the plugin stops: nobody waits for what cannot come */
  close(): void {
    this.press?.reject(new ServiceError('lost'))
  }

  private async pressing(work: () => Promise<Entry>): Promise<Entry> {
    this.pressed++
    try {
      return await work()
    } finally {
      this.pressed--
    }
  }

  /** What a pasted code is for. It asks nobody. */
  async whatIs(code: string): Promise<Code['kind'] | null> {
    return readCode(code).then((c) => c.kind, () => null)
  }

  create(p: { code: string | null; teamName: string; name: string; label: string }): Promise<Entry> {
    return this.pressing(() => this.creates(p))
  }

  private async creates(p: { code: string | null; teamName: string; name: string; label: string }): Promise<Entry> {
    if (p.code !== null) await this.codeOf(p.code, ['team'])
    for (const s of [p.teamName, p.name, p.label]) checkName(s)
    const m = await this.newMachine()
    const [key, first20, person] = [this.random(32), this.random(20), this.id()]
    const { pubs } = await newRecovery(first20, toB64(new Uint8Array(32)))
    const epoch = await makeEpoch({ team: 'genesis', number: 1, key, keys: [], machines: [{ id: m.id, box: m.pub.box }], recoveryBox: pubs.box, random: this.random })
    // The one record made before any `hello`: the service does not check its time
    const at = new Date().toISOString()
    const record = await signPayload('log', m.sign, {
      v: 1, type: 'genesis', seq: 1, at, by: m.id, teamName: p.teamName, person: { id: person, name: p.name },
      machine: { id: m.id, ...m.pub, label: p.label }, retentionDays: 365, recoveryKeys: pubs, epoch,
    })
    const { state } = await applyRecord(null, record)
    const pending: Pending = { kind: 'create', code: p.code?.trim() ?? null, record, machine: { id: m.id, label: p.label }, tried: false }
    return this.begin(m, state.team, [key], pending, async () => this.postTeam(pending), async () => this.recovery.keep(await newRecovery(first20, state.team), 1))
  }

  join(p: { code: string; name: string | null; label: string }): Promise<Entry> {
    return this.pressing(() => this.joins(p))
  }

  private async joins(p: { code: string; name: string | null; label: string }): Promise<Entry> {
    const c = (await this.codeOf(p.code, ['invite', 'machine'])) as Extract<Code, { team: string }>
    checkName(p.label)
    if ((c.kind === 'invite') !== (p.name !== null)) throw new Refused('invalid', 'name')
    const person = p.name === null ? null : { id: this.id(), name: checkName(p.name) }
    const m = await this.newMachine()
    const pending: Pending = { kind: 'join', code: p.code.trim(), person, record: null, machine: { id: m.id, label: p.label }, tried: false }
    return this.begin(m, c.team, [], pending, () => this.byCode(pending))
  }

  /** `person`: after `WhichOwner` */
  recover(p: { code: string; recovery: string; label: string; person?: string }): Promise<Entry> {
    return this.pressing(() => this.recovers(p))
  }

  private async recovers(p: { code: string; recovery: string; label: string; person?: string }): Promise<Entry> {
    await this.codeOf(p.code, ['owner'])
    checkName(p.label)
    const { teamStart } = readRecovery(p.recovery)
    await this.free()
    const { team } = await this.post('/v1/owner-codes', { code: p.code.trim() })
    // The service's word is a hint: the code that the person holds names the team
    if (!matchesTeam(teamStart, team)) throw new Refused('code_invalid', 'recovery')
    const m = await this.newMachine()
    const pending: Pending = {
      kind: 'recover', code: p.code.trim(), recovery: p.recovery, person: p.person ?? null, touches: null, record: null, machine: { id: m.id, label: p.label }, tried: false,
    }
    return this.begin(m, team, [], pending, () => this.byCode(pending))
  }

  /** Whether the connection is this computer's own. A code's may read the log and enter, and nothing else. */
  byMachine(): boolean {
    return this.role === 'machine'
  }

  /** After `ready`, before anything else. `false`: it was not this computer's own connection, and nothing else is asked there. */
  async ready(r: Ready): Promise<boolean> {
    this.had = this.readSoFar()
    this.passed = false
    this.patient = null
    if (!this.byMachine() && this.team.restoring()) {
      // It was read to enter, and the entry did not end: the log of now is read in its place, and says whether it landed
      await this.team.begins()
      this.unread()
      this.had = this.readSoFar()
    }
    await this.team.catchUp(r.seq)
    const p = this.kept()
    if (this.role === 'machine') {
      await this.took(p, r.wrap)
      return true
    }
    if (p && p.kind !== 'create') await this.enter(p)
    return false
  }

  /** What the connection says of itself */
  async line(l: Line): Promise<void> {
    const p = this.kept()
    if (!p || this.dialling || this.over || this.keysMissing || l.state !== 'offline' || l.why === null) return
    const why = l.why
    if (LATER.includes(why)) {
      // A log may be longer than one connection brings: the press goes on while each one brings some of it
      if (!p.tried && (why === 'lost' || why === 'rate_limited') && !this.passed && this.readSoFar() > this.had) {
        this.passed = true
        return
      }
      // Before the next one brings anything it is told to wait: what was read stays, for a while
      if (!p.tried && why === 'rate_limited' && this.passed && this.press) return this.bear(this.press, l.until ?? null)
      // Nothing left: the press ends here, and is made again
      if (!p.tried && this.press) await this.undo(new ServiceError(why === 'garbage' ? 'lost' : (why as ErrorCode), secondsTo(l.until ?? null)))
      else this.press?.resolve('waiting')
      return
    }
    if (this.role !== 'machine') return this.codeRefused(p, why as ErrorCode)
    if (why === 'removed' || why === 'team_deleted') return this.wentOut(why)
    // The record is not in the log: the code is tried again, and when that was refused too, this is the end
    // The log that was verified here names this computer: the service lost it, or lies, and nobody signed that it left. Another
    // reason says nothing of the record. After a restore the service may have lost it: its code is tried again.
    // That one refused too is no end: another computer may still offer what the service lost, so both are tried in turn.
    const named = this.team.me().person !== null
    const lost = named && why === 'unauthenticated' && this.team.restoring() && p.kind !== 'create' && !this.refusal
    if ((why !== 'unauthenticated' && why !== 'not_found') || (named && !lost)) {
      this.press?.resolve('waiting')
      if (named) this.refusal = null
      return this.after(Math.min(1_000 * 2 ** this.failures++, MINUTE), () => void this.asMachine().catch(() => {}))
    }
    if (this.refusal) return this.undo(new ServiceError(this.refusal))
    this.press?.resolve('waiting')
    if (p.kind === 'create') this.postTeam(p)
    else await this.byCode(p)
  }

  private bear(press: Press, until: number | null): void {
    if (this.patient?.press === press) {
      this.patient.until = until
      return
    }
    // Each time has its own two minutes
    const mine = (this.patient = { press, until })
    this.after(2 * MINUTE, () => {
      if (this.patient !== mine || this.press !== press) return
      void this.undo(new ServiceError('rate_limited', secondsTo(mine.until))).catch(() => {})
    })
  }

  /** It was in the team, and was taken out of it: only the log says so */
  private async wentOut(why: 'removed' | 'team_deleted'): Promise<void> {
    await this.team.refused(why).catch(() => {})
    const how = this.team.gone()?.how
    const known = how === 'removed' || how === 'deleted'
    if (known) await this.blob.put(null)
    this.press?.resolve(known ? 'in' : 'waiting')
  }

  // Beginning and ending

  private async codeOf(code: string, kinds: Code['kind'][]): Promise<Code> {
    const c = await readCode(code)
    if (!kinds.includes(c.kind)) throw new Refused('code_invalid', 'code')
    return c
  }

  /** Not in a team, and with a key store */
  private async free(): Promise<void> {
    if (this.press) throw new ServiceError('forbidden')
    if (this.over) await this.forget()
    if (this.kept()) throw new ServiceError('forbidden')
    if (this.vault.state() === 'missing') await this.vault.open((await this.store.look()) !== 'nothing')
    const state = this.vault.state()
    if (state !== 'none' && (state !== 'ready' || this.vault.secret().team !== null)) throw new ServiceError('forbidden')
  }

  private id(): string {
    return toB64(this.random(16))
  }

  private async newMachine() {
    const seeds = { sign: toB64(this.random(32)), box: toB64(this.random(32)) }
    const [sign, box] = [await signKey(fromB64(seeds.sign)), await boxKey(fromB64(seeds.box))]
    return { id: this.id(), seeds, sign, pub: { sign: sign.pub, box: box.pub } }
  }

  /** What waits first, then the team in the key store, read back, then the first try: a stop before the team is there ends the
   * entry, and after it nothing that the record needs is missing. `first`: what else has to be kept by then. */
  private async begin(m: Awaited<ReturnType<Entering['newMachine']>>, team: string, keys: Bytes[], pending: Pending, go: () => Promise<void>, first = async () => {}): Promise<Entry> {
    await this.free()
    // Two presses at a time
    if (this.press) throw new ServiceError('forbidden')
    const ended = new Promise<Entry>((resolve, reject) => {
      const mine: Press = {
        resolve: (e) => this.settle(mine, () => resolve(e)),
        reject: (e) => this.settle(mine, () => reject(e)),
      }
      this.press = mine
    })
    ended.catch(() => {})
    this.refusal = null
    this.keysMissing = false
    this.why = null
    this.failures = 0
    this.unread()
    try {
      const mine = { team, machine: { id: m.id, ...m.seeds } }
      // Nothing of an earlier entry is on its way to the disk meanwhile
      await this.team.alone(async () => {
        if (this.vault.state() === 'none') {
          await this.vault.create({ v: 1, epochs: 0, storage: toB64(this.random(32)), ...mine, team: null })
        }
        await this.openStore()
        await this.blob.put(pending)
        await this.team.keys.replace(keys.map(toB64))
        await first()
        await this.vault.keep((s) => ({ ...s, ...mine, epochs: 0 }))
        await this.team.load()
      })
      // What the disk had already is not something that a connection brought
      this.had = this.readSoFar()
      this.passed = false
      await go()
    } catch (e) {
      await this.undo(e)
    }
    return ended
  }

  /** Also after a press whose store did not open */
  private async openStore(): Promise<void> {
    if (this.store.isOpen()) return
    await this.store.open()
    await this.team.load()
  }

  private settle(mine: Press, tell: () => void): void {
    if (this.press === mine) this.press = null
    tell()
  }

  private async undo(e: unknown): Promise<void> {
    this.connection.as(null)
    const kind = this.kept()?.kind
    this.over = true
    // Another press may come while this one is cleared
    const { press } = this
    if (!press && kind && e instanceof ServiceError) this.why = { kind, code: e.code }
    await this.clear()
    press?.reject(e)
  }

  private async clear(): Promise<void> {
    if (this.over) await this.forget().catch(() => this.after(MINUTE, () => void this.clear()))
  }

  /** This computer is in no team, and another code may be tried. What waited goes last: a stop before it ends here again. */
  private forget(): Promise<void> {
    return (this.clearing ??= this.team.alone(() => this.forgetting()).finally(() => { this.clearing = null }))
  }

  private async forgetting(): Promise<void> {
    this.unread()
    if (this.vault.state() !== 'ready') {
      if (this.kept()) throw new StoreFailed()
      this.over = false
      return
    }
    await this.vault.keep((s) => ({ ...s, team: null, epochs: 0 }))
    await this.openStore()
    await this.team.keys.replace([])
    for (const name of ['log', 'records', 'recovery', 'pending'] as const) await this.store.blob(name).put(null)
    this.refusal = null
    this.over = false
    await this.team.load()
  }

  // Creating

  private postTeam(p: Extract<Pending, { kind: 'create' }>): void {
    if (this.due !== p.record.payload) void this.posted(p).catch(() => {})
  }

  private async posted(p: Extract<Pending, { kind: 'create' }>): Promise<void> {
    const first = !p.tried
    const tried: Pending = { ...p, tried: true, wait: null }
    // Until its answer it is the only one
    this.due = p.record.payload
    try {
      await this.blob.put(tried)
    } catch (e) {
      if (first) return this.undo(e)
      return this.later(p)
    }
    try {
      await this.post('/v1/teams', p.code === null ? { record: p.record } : { code: p.code, record: p.record })
    } catch (e) {
      const code = e instanceof ServiceError ? e.code : 'lost'
      if (first && (code === 'restoring' || code === 'rate_limited')) return this.undo(e)
      if (LATER.includes(code)) {
        this.press?.resolve('waiting')
        return this.later(tried, e instanceof ServiceError ? e.retryAfter : null)
      }
      if (first) return this.undo(e)
      // An earlier try may have made it
      this.refusal = code as ErrorCode
    }
    this.due = null
    await this.asMachine()
  }

  private later(p: Extract<Pending, { kind: 'create' }>, retryAfter: number | null = null): void {
    const now = this.kept()
    // It ended meanwhile, and nothing brings it back
    if (now?.kind !== 'create' || now.record.payload !== p.record.payload) return
    const asked = Math.min((retryAfter ?? 0) * 1_000, 24 * 60 * MINUTE)
    // A restart waits as long
    if (asked > 0) void this.blob.put({ ...p, wait: { until: Date.now() + asked, ms: asked } }).catch(() => {})
    this.postIn(p, Math.max(Math.min(1_000 * 2 ** this.failures++, MINUTE), asked))
  }

  private postIn(p: Extract<Pending, { kind: 'create' }>, ms: number): void {
    this.due = p.record.payload
    this.after(ms, () => {
      if (this.due === p.record.payload) this.due = null
      if (this.kept()?.kind === 'create') this.postTeam(p)
    })
  }

  // Joining, and bringing an owner back

  private async asMachine(): Promise<void> {
    const { team, machine } = this.vault.secret()
    if (team) this.connect({ team, role: 'machine', id: machine.id, key: await signKey(fromB64(machine.sign)) })
  }

  private async byCode(p: Pending): Promise<void> {
    const { team } = this.vault.secret()
    if (!team) return
    if (p.kind === 'join') {
      const c = (await readCode(p.code)) as Extract<Code, { team: string }>
      this.connect({ team, role: 'invite', id: c.invite, key: (await inviteKeys(c.secret, team)).sign })
    } else if (p.kind === 'recover') {
      this.connect({ team, role: 'recovery', code: p.code, key: (await recoveryKeys(readRecovery(p.recovery).first20)).sign })
    }
  }

  private unread(): void {
    this.read = []
    this.readTo = 0
  }

  private readSoFar(): number {
    return (this.team.state()?.seq ?? 0) + this.readTo
  }

  private connect(who: Login): void {
    this.role = who.role
    this.dialling = true
    this.connection.as(who)
    this.dialling = false
    // No address to dial: nobody will tell of it
    if (this.connection.line().state === 'off') void this.line({ state: 'offline', why: 'lost' }).catch(() => {})
  }

  private async codeRefused(p: Pending, why: ErrorCode): Promise<void> {
    if (!p.tried) return this.undo(new ServiceError(why))
    this.refusal = why
    await this.asMachine()
  }

  private async enter(p: Exclude<Pending, { kind: 'create' }>): Promise<void> {
    const before = p.tried
    let sent = false
    const state = this.team.state()
    const made = p.record && (await readRecord(p.record)).record
    try {
      // While its place in the log is free the same bytes go: an earlier try could still land beside a new record.
      // One made over a log that was restored since lands nowhere.
      if (p.record && made && state && made.seq === state.seq + 1 && 'prev' in made && made.prev === state.hash) {
        sent = true
        await this.team.again(p.record)
      } else {
        await this.team.append(async (s) => {
          const { record, prepare } = p.kind === 'join' ? await this.makeJoin(p, s) : await this.makeRecover(p, s, await this.oldKeys(p.recovery))
          return {
            record,
            secret: async () => {
              await prepare()
              // It ended meanwhile, and what it wrote is about to go
              if (this.over) throw new NotSent('lost')
              await this.blob.put({ ...p, record, tried: true })
              sent = true
            },
          }
        })
      }
    } catch (e) {
      // The press was told already
      if (this.over) return
      // Another record is in the place of the first one, which can never land
      if (e instanceof Moved) return this.undo(e)
      const code = e instanceof ServiceError && !(e instanceof NotSent) ? e.code : null
      if (!sent && (code === 'lost' || code === 'rate_limited') && this.readSoFar() > this.had) throw e
      // Cut after the last page came: the connection that follows makes it
      if (!sent && this.passed && e instanceof NotSent) throw e
      if (!before && (!sent || code === null || code === 'restoring' || code === 'rate_limited')) return this.undo(e)
      // The connection ends, and waits before the next
      if (code === null) throw e
      if (code !== 'log_conflict' && !LATER.includes(code)) return before ? this.codeRefused(p, code as ErrorCode) : this.undo(e)
      this.press?.resolve('waiting')
      // It was not stored, and the connection holds the wait that was asked for
      if (code === 'rate_limited') throw e
      // This computer's own key says whether it was stored. Thrown, it could reach nobody: the service closes after a join.
    }
    if (!this.over) await this.asMachine()
  }

  private async makeJoin(p: Extract<Pending, { kind: 'join' }>, s: LogState) {
    const c = (await readCode(p.code)) as Extract<Code, { team: string }>
    const { sign } = await inviteKeys(c.secret, s.team)
    const payload = { ...this.next('join', s), invite: c.invite, machine: await this.machineRef(p.machine), ...(p.person && { person: p.person }) }
    return { record: await this.signedTwice(sign, payload), prepare: async () => {} }
  }

  private async makeRecover(p: Extract<Pending, { kind: 'recover' }>, s: LogState, old: (Bytes | null)[]) {
    const { sign } = await recoveryKeys(readRecovery(p.recovery).first20)
    if (sign.pub !== s.recoveryKeys.sign) throw new ServiceError('code_invalid')
    const owners = s.persons.filter((x) => x.role === 'owner' && isCurrent(x, s.seq))
    // Whoever the first record brought back is an owner no more
    if (p.touches !== null && !owners.some((x) => x.id === p.person)) throw new Moved()
    const owner = p.person === null ? (owners.length === 1 ? owners[0] : null) : owners.find((x) => x.id === p.person)
    if (!owner) throw new WhichOwner(owners.map(({ id, name }) => ({ id, name })), s.teamName)
    const here = s.machines.filter((m) => isCurrent(m, s.seq))
    const touches = JSON.stringify([owner.id, s.recoveryKeys.sign, here.filter((m) => m.person === owner.id).map((m) => m.id)])
    if (p.touches !== null && p.touches !== touches) throw new Moved()
    const machine = await this.machineRef(p.machine)
    const next = await newRecovery(this.random(20), s.team)
    const [key, number] = [this.random(32), s.epochs.length + 1]
    const keys = s.epochs.map((_, i) => old[i] ?? null)
    const epoch = await makeEpoch({
      team: s.team, number, key, keys, recoveryBox: next.pubs.box, random: this.random,
      machines: [...here.filter((m) => m.person !== owner.id), machine].map(({ id, box }) => ({ id, box })),
    })
    const machines = here.filter((m) => m.person === owner.id).map((m) => m.id)
    const record = await this.signedTwice(sign, { ...this.next('recover', s), person: owner.id, machine, machines, recoveryKeys: next.pubs, epoch })
    Object.assign(p, { person: owner.id, touches })
    return {
      record,
      prepare: async () => {
        await this.keepKeys(keys)
        await this.recovery.keep(next, s.seq + 1)
      },
    }
  }

  private next(type: string, s: LogState) {
    const at = this.clock.now()
    if (!at) throw new NotSent('lost')
    return { v: 1, type, team: s.team, seq: s.seq + 1, prev: s.hash, at, by: this.vault.secret().machine.id }
  }

  private async machineRef(m: Machine) {
    const own = this.vault.secret().machine
    return { id: m.id, sign: (await signKey(fromB64(own.sign))).pub, box: (await boxKey(fromB64(own.box))).pub, label: m.label }
  }

  /** By the code's key, and by the new computer's */
  private async signedTwice(code: Awaited<ReturnType<typeof signKey>>, payload: object): Promise<SignedRecord> {
    const own = await signKey(fromB64(this.vault.secret().machine.sign))
    const [a, b] = [await signPayload('log', code, payload as Record<string, unknown>), await signPayload('log', own, payload as Record<string, unknown>)]
    return { ...a, machineSig: b.sig }
  }

  /** Every key that the recovery code opens. The newest epoch's comes first, and each earlier one fills what it lacks. */
  private async oldKeys(recovery: string): Promise<(Bytes | null)[]> {
    const { first20 } = readRecovery(recovery)
    const { team, epochs } = this.team.state() as LogState
    const checks = epochs.map((e) => e.check)
    // A long log may not come in one connection: the next one goes on from here
    if (this.read.some((e, i) => e.check !== checks[i])) this.unread()
    const found = this.read
    for await (const epoch of this.team.past(this.readTo, (seq) => { this.readTo = seq })) found.push({ ...epoch, wraps: [] })
    const keys: (Bytes | null)[] = checks.map(() => null)
    for (const e of [...found].reverse()) {
      if (!keys.slice(0, e.number).includes(null)) continue
      for (const [i, k] of (await openRecovery(first20, team, e, checks)).entries()) keys[i] ??= k
    }
    return keys
  }

  // The keys of a team that was entered

  private async took(p: Pending | null, wrap: Wrap | null): Promise<void> {
    const { machine } = this.vault.secret()
    const state = this.team.state()
    const me = state?.machines.find((m) => m.id === machine.id)
    // The log is not whole, or does not have this computer: nothing is over
    if (!state || !me) return void this.press?.resolve('waiting')
    // Out of the team already, by a signed record: its keys are of no use, and nobody has to hear that they were stored
    if (state.deleted || me.to !== null) {
      if (p) await this.blob.put(null)
      return void this.press?.resolve('in')
    }
    const invite = state.invites.find((i) => i.id === me.invite)
    if (wrap && invite && p?.kind === 'join') {
      const c = (await readCode(p.code)) as Extract<Code, { team: string }>
      const keys = await this.opened(c, wrap, state, invite.epoch)
      if (keys) await this.keepKeys(keys)
    }
    // The epoch it entered in came by the invitation alone, and a later one by its own record
    const whole = !invite || !!this.team.key(invite.epoch)
    this.keysMissing = !whole && !this.team.key(state.epochs.length)
    if (this.keysMissing) return void this.press?.resolve('in')
    if (wrap && whole) await this.connection.ask({ type: 'keys-stored' }, 'ok')
    if (p) await this.blob.put(null)
    this.refusal = null
    this.press?.resolve('in')
  }

  private async opened(c: Extract<Code, { team: string }>, wrap: Wrap, s: LogState, epoch: number): Promise<(Bytes | null)[] | null> {
    try {
      const key = (await inviteKeys(c.secret, s.team)).wrap
      const plain = await open(key, fromB64(wrap.nonce, 12), fromB64(wrap.ct), aad.invite(s.team, c.invite, epoch))
      return await unpackKeys(plain, s.epochs.slice(0, epoch).map((e) => e.check))
    } catch (e) {
      if (e instanceof Refused) return null
      throw e
    }
  }

  /** Each was tested against its epoch's check */
  private keepKeys(keys: (Bytes | null)[]): Promise<void> {
    return this.team.keys.add(keys.map((k) => k && toB64(k)))
  }
}
