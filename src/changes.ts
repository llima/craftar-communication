// What a person changes in a team (Spec 69 section 6.6): records of its log, and a message deleted for both.
//
// One at a time, and none is shown as done before it is. What a press signed is sealed here before it leaves, and only those
// bytes go again, until the service or the log says how it ended.

import {
  aad, applyRecord, inviteKeys, isCurrent, makeEpoch, openInvites, packKeys, readRecord, RETENTION_MAX, RETENTION_MIN, Refused, seal, signKey,
  fromB64, signPayload, toB64, writeCode, type Bytes, type ErrorCode, type LogState, type SignedRecord, type Wrap,
} from '../protocol/index'
import type { TeamClock } from './clock'
import { ServiceError, type Connection } from './connection'
import { Queue, StoreFailed } from './host'
import type { Mail } from './mail'
import { newRecovery, type NewRecovery, type Recovery } from './recovery'
import type { Blob, Store } from './store'
import { NotSent, type Team } from './team'
import type { Vault } from './vault'

/** `computer`: a code for one of that person's. `owner` and `member`: their role. `target`: a person, a computer, an invitation or a message. */
export type Act =
  | 'invite' | 'computer' | 'cancel' | 'owner' | 'member' | 'remove' | 'turn-off' | 'recovery' | 'repair' | 'retention' | 'delete-team' | 'delete-message'
/** `seen`: what `view` gave when the button was drawn */
export type Press = { act: Act; target: string | null; seen: string; days?: number | null }
/** `busy`: another change is not done yet. */
export type No = 'changed' | 'owner' | 'busy' | 'no_key'
export class Stopped extends Error {
  readonly why: No
  constructor(why: No) {
    super(why)
    this.why = why
  }
}
export type Ended = { act: Act; target: string | null; why: 'changed' | 'owner' | 'lost' | ErrorCode }
type Place = { seq: number; hash: string }

/** `record`: `null` for a message; `place` is its own in the log. `owner`: only one may do it. `sent`: the person was told that it
 * is not done yet. Without it a restart only looks for it: the person may have been told that it failed. */
type Waiting = {
  act: Act; target: string | null; owner: boolean; record: SignedRecord | null; place: Place | null; wrap: Wrap | null; sent: boolean
}
type InviteCode = { invite: string; code: string; expiresAt: string; seq: number }
/** `ended`: why the last one that was kept had no effect, until dismissed or the next press */
type Kept = { waiting: Waiting | null; codes: InviteCode[]; ended: (Ended & { place: Place | null }) | null }
type Made = { type: string; fields: object; wrap?: Wrap; code?: Omit<InviteCode, 'seq'>; recovery?: NewRecovery }

const MINUTE = 60_000
const TWO_DAYS = 48 * 60 * MINUTE

export class Changes {
  private readonly team: Team
  private readonly mail: Mail
  private readonly vault: Vault
  private readonly recovery: Recovery
  private readonly ask: Connection['ask']
  private readonly clock: TeamClock
  private readonly connected: () => boolean
  private readonly random: (n: number) => Bytes
  private readonly after: (ms: number, run: () => void) => void
  private readonly blob: Blob<Kept>
  private readonly entering: Blob<unknown>
  private readonly notices: Blob<number>
  private readonly writes = new Queue()
  /** Codes shown since the start */
  private readonly codes = new Map<string, InviteCode>()
  private busy = false
  private due = false
  /** A timer of a change that ended does nothing */
  private timer = 0
  /** One that this run made or was told of */
  private ours: string | null = null
  private failures = 0
  private retryAfter = 0
  /** The period whose count was shown, for the next press only */
  private previewed: number | null = null
  private asked = 0
  private counted: number | null = null
  /** What ended, and is still to be taken out of the disk. With a `why` it is told once it is. */
  private over: { why: Ended['why'] | null } | null = null

  constructor(p: {
    team: Team; mail: Mail; vault: Vault; store: Store; recovery: Recovery; ask: Connection['ask']; clock: TeamClock
    connected(): boolean; random(n: number): Bytes; after(ms: number, run: () => void): void
  }) {
    this.team = p.team
    this.mail = p.mail
    this.vault = p.vault
    this.recovery = p.recovery
    this.ask = p.ask
    this.clock = p.clock
    this.connected = p.connected
    this.random = p.random
    this.after = p.after
    this.blob = p.store.blob('change')
    this.entering = p.store.blob('pending')
    this.notices = p.store.blob('notices')
  }

  /** What a press of that button stands on: the entry it touches, or the value it shows and the role of whoever presses */
  view(act: Act, target: string | null): string {
    const s = this.team.state()
    return s ? viewOf(act, target, s, this.team.me().person) : ''
  }

  /** `done`: the team's log holds it, or the message is gone. Else it is kept, and tried again. What throws was not taken, and is not kept. */
  async press(p: Press): Promise<{ done: boolean; invite: string | null }> {
    if (this.busy || this.waiting() || this.entering.get()) throw new Stopped('busy')
    this.busy = true
    try {
      if (this.blob.get()?.ended) await this.dismiss()
      if (p.act === 'delete-message') return { done: await this.pressDelete(p), invite: null }
      return await this.pressRecord(p)
    } finally {
      this.busy = false
      this.wake()
    }
  }

  /** What was kept, once more. Once the log is at its head on a new connection, and by itself while it stays up. */
  async run(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      await this.tidy()
      const w = this.held()
      if (!w || !this.connected() || this.apart()) return
      if (this.over) await this.end(w, this.over.why)
      else if (!w.sent && this.ours !== markOf(w)) await this.unsent(w)
      else await (w.record ? this.again(w, w.record) : this.deleteAgain(w))
    } finally {
      this.busy = false
      this.wake()
    }
  }

  /** What was done after all: the event that says so is forgotten one day, and this must not come back then */
  private async tidy(): Promise<void> {
    const { waiting = null, ended = null } = this.blob.get() ?? {}
    if (waiting && !this.held()) await this.end(waiting, null)
    else if (ended && this.took(ended)) await this.dismiss()
  }

  waiting(): { act: Act; target: string | null } | null {
    const w = this.held()
    return w && { act: w.act, target: w.target }
  }

  private held(): Waiting | null {
    const w = this.blob.get()?.waiting ?? null
    if (!w || (this.over && this.over.why === null)) return null
    return this.took(w) ? null : w
  }

  /** The log, or the event of the message, may say so before its answer, or against it. A message that only left this computer says nothing. */
  private took(w: { place: Place | null; target: string | null }): boolean {
    return w.place ? this.team.hashAt(w.place.seq) === w.place.hash : this.mail.wasDeleted(w.target as string)
  }

  stopped(): Ended | null {
    const e = this.blob.get()?.ended
    return e && !this.took(e) ? { act: e.act, target: e.target, why: e.why } : null
  }

  dismiss(): Promise<void> {
    return this.change((k) => ({ ...k, ended: null }))
  }

  /** Once its record is in the log, while the invitation is open. After a restart only one that was never shown. */
  code(invite: string): { code: string; expiresAt: string } | null {
    const s = this.team.state()
    if (!s || !openInvites(s).some((i) => i.id === invite)) return null
    const c = this.codes.get(invite) ?? this.blob.get()?.codes.find((x) => x.invite === invite)
    return c && c.expiresAt > (this.clock.now() ?? this.clock.atLeast() ?? '') ? { code: c.code, expiresAt: c.expiresAt } : null
  }

  async shown(invite: string): Promise<void> {
    const c = this.blob.get()?.codes.find((x) => x.invite === invite)
    if (!c) return
    this.codes.set(invite, c)
    await this.change((k) => ({ ...k, codes: k.codes.filter((x) => x.invite !== invite) }))
  }

  /** Invitations that an epoch cancelled, when this person made it or them. `seq`: the record that did. */
  cancelled(): { kind: 'member' | 'machine'; person: string | null; seq: number }[] {
    const [s, me, from] = [this.team.state(), this.team.me().person, this.notices.get() ?? 0]
    if (!s) return []
    return s.invites.flatMap(({ state, epoch, expiresAt, kind, person, by: maker }) => {
      const next = s.epochs[epoch]
      if (state !== 'open' || !next || epoch < from) return []
      const by = this.team.changes().find((c) => c.seq === next.seq)
      return by && (by.by === me || maker === me) && by.at < expiresAt ? [{ kind, person, seq: next.seq }] : []
    })
  }

  dismissCancelled(): Promise<void> {
    return this.writes.run(async () => this.notices.put(this.team.state()?.epochs.length ?? 0))
  }

  /** How many messages a period erases. A shorter one is taken only after this. */
  async preview(days: number): Promise<number> {
    const mine = ++this.asked
    const { count } = await this.ask({ type: 'retention-preview', days }, 'count')
    if (mine === this.asked) this.previewed = days
    return count
  }

  /** By computer, for those that the log holds */
  async lastSeen(): Promise<Record<string, string | null>> {
    const { machines } = await this.ask({ type: 'machines' }, 'machines')
    const known = new Set(this.team.state()?.machines.map((m) => m.id))
    return Object.fromEntries(machines.filter((m) => known.has(m.id)).map((m) => [m.id, m.lastSeen]))
  }

  // Pressing

  private async pressRecord(p: Press): Promise<{ done: boolean; invite: string | null }> {
    let kept: Waiting | null = null
    // Also when another record comes first and this one is made once more
    this.counted = this.previewed
    let invite: string | null = null
    try {
      await this.team.append(async (s) => {
        const me = this.team.me().person
        const owner = needsOwner(p, s, me)
        if (owner && !isOwner(s, me)) throw new Stopped('owner')
        if (viewOf(p.act, p.target, s, me) !== p.seen) throw new Stopped('changed')
        const { type, fields, wrap = null, code, recovery } = await this.make(p, s, me)
        const record = await this.signed(type, fields, s)
        // What the rules refuse never leaves
        const { hash } = await applyRecord(s, record)
        return {
          record, ...(wrap && { wrap }),
          secret: async () => {
            if (recovery) await this.recovery.keep(recovery, s.seq + 1)
            const waiting: Waiting = { act: p.act, target: p.target, owner, record, place: { seq: s.seq + 1, hash }, wrap, sent: false }
            await this.keep(waiting, code && { ...code, seq: s.seq + 1 })
            kept = waiting
            if (p.act === 'retention') this.previewed = null
            invite = code?.invite ?? null
          },
        }
      })
    } catch (e) {
      // It may be there: only the log knows
      if (kept && e instanceof ServiceError && !(e instanceof NotSent) && (e.code === 'lost' || e.code === 'internal')) {
        await this.keepSent(kept)
        return { done: false, invite }
      }
      if (kept) {
        const { place } = kept as Waiting
        // A refusal is the service's word, and the log's comes before it
        if (e instanceof ServiceError && !(e instanceof NotSent)) await this.team.catchUp().catch(() => {})
        await this.end(kept, null)
        if (place && this.team.hashAt(place.seq) === place.hash) return { done: true, invite }
      }
      throw e instanceof ServiceError && e.code === 'log_conflict' ? new Stopped('changed') : e
    }
    if (kept) await this.end(kept, null)
    return { done: true, invite }
  }

  /** The service is restored, or this computer is out of its team: nothing leaves */
  private apart(): boolean {
    return this.team.restoring() || this.team.out() !== null
  }

  private async pressDelete(p: Press): Promise<boolean> {
    const id = p.target as string
    if (p.seen !== this.view(p.act, id)) throw new Stopped('changed')
    if (!this.mail.item(id)?.mine) throw new ServiceError('forbidden')
    if (this.apart()) throw new NotSent('restoring')
    if (!this.connected()) throw new NotSent('lost')
    const w: Waiting = { act: p.act, target: id, owner: false, record: null, place: null, wrap: null, sent: false }
    await this.keep(w)
    try {
      await this.mail.remove(id)
    } catch (e) {
      // What the disk refuses comes after the answer
      if (!(e instanceof ServiceError) || e.code === 'lost' || e.code === 'internal') {
        await this.keepSent(w)
        return false
      }
      await this.end(w, null)
      // It was held when it was pressed: the service has it no more
      if (e.code !== 'not_found') throw e
    }
    await this.end(w, null)
    return true
  }

  private async make(p: Press, s: LogState, me: string | null): Promise<Made> {
    const target = p.target ?? ''
    switch (p.act) {
      case 'invite':
        return this.invitation(s, null, TWO_DAYS)
      case 'computer':
        return this.invitation(s, target, target === me ? 15 * MINUTE : TWO_DAYS)
      case 'cancel':
        return { type: 'invite-revoked', fields: { invite: target } }
      case 'owner':
        return { type: 'role', fields: { person: target, role: 'owner' } }
      case 'member':
        return this.newEpoch(s, 'role', { person: target, role: 'member' }, true)
      case 'remove': {
        const owner = s.persons.some((x) => x.id === target && x.role === 'owner')
        return this.newEpoch(s, 'remove', { persons: [target], machines: [] }, owner)
      }
      case 'turn-off':
        return this.newEpoch(s, 'remove', { persons: [], machines: [target] }, false)
      case 'recovery':
      case 'repair':
        return this.newEpoch(s, 'rekey', {}, p.act === 'recovery')
      case 'retention': {
        const { days } = p
        if (days === undefined || (days !== null && (!Number.isInteger(days) || days < RETENTION_MIN || days > RETENTION_MAX))) throw new Refused('invalid', 'retentionDays')
        const shorter = days !== null && (s.retentionDays === null || days < s.retentionDays)
        if (shorter && this.counted !== days) throw new Stopped('changed')
        return { type: 'settings', fields: { retentionDays: days } }
      }
      case 'delete-team':
        return { type: 'team-deleted', fields: {} }
      default:
        throw new Refused('invalid', 'act')
    }
  }

  private async invitation(s: LogState, person: string | null, ms: number): Promise<Made> {
    const number = s.epochs.length
    // Who enters could neither read nor send
    if (!this.team.key(number)) throw new Stopped('no_key')
    const [id, secret, nonce] = [toB64(this.random(16)), this.random(32), this.random(12)]
    const { sign, wrap: key } = await inviteKeys(secret, s.team)
    const expiresAt = new Date(Date.parse(this.now()) + ms).toISOString()
    const ct = await seal(key, nonce, packKeys(this.keys(s)), aad.invite(s.team, id, number))
    const kind = person === null ? 'member' : 'machine'
    return {
      type: 'invite', fields: { invite: id, key: sign.pub, kind, ...(person !== null && { person }), expiresAt },
      wrap: { nonce: toB64(nonce), ct: toB64(ct) },
      code: { invite: id, expiresAt, code: await writeCode({ kind: person === null ? 'invite' : 'machine', team: s.team, invite: id, secret }) },
    }
  }

  /** For the computers that stay. `recovery`: with a new recovery code, since whoever leaves may know the one in force. */
  private async newEpoch(s: LogState, type: string, fields: { persons?: string[]; machines?: string[]; person?: string; role?: string }, recovery: boolean): Promise<Made> {
    const next = recovery ? await newRecovery(this.random(20), s.team) : undefined
    const { persons = [], machines = [] } = fields
    const epoch = await makeEpoch({
      team: s.team, number: s.epochs.length + 1, key: this.random(32), keys: this.keys(s), recoveryBox: next?.pubs.box ?? s.recoveryKeys.box, random: this.random,
      machines: s.machines.filter((m) => isCurrent(m, s.seq) && !machines.includes(m.id) && !persons.includes(m.person)).map(({ id, box }) => ({ id, box })),
    })
    return { type, fields: { ...fields, epoch, ...(next && { recoveryKeys: next.pubs }) }, recovery: next }
  }

  private keys(s: LogState): (Bytes | null)[] {
    return s.epochs.map((e) => this.team.key(e.number))
  }

  private now(): string {
    const at = this.clock.now()
    if (!at) throw new NotSent('lost')
    return at
  }

  private async signed(type: string, fields: object, s: LogState): Promise<SignedRecord> {
    const { id, sign } = this.vault.secret().machine
    return signPayload('log', await signKey(fromB64(sign)), { v: 1, type, team: s.team, seq: s.seq + 1, prev: s.hash, at: this.now(), by: id, ...fields })
  }

  // Again

  private async again(w: Waiting, record: SignedRecord): Promise<void> {
    if ((await this.look(w, record, null)) !== 'open') return
    try {
      await this.team.again(record, w.wrap ?? undefined)
      await this.end(w, null)
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e
      if (this.later(e)) return
      await this.look(w, record, e.code === 'log_conflict' ? 'changed' : (e.code as ErrorCode))
    }
  }

  private async deleteAgain(w: Waiting): Promise<void> {
    try {
      await this.mail.remove(w.target as string)
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e
      if (this.later(e)) return
      // It was held when it was pressed, so an earlier try did it
      if (e.code !== 'not_found') return this.end(w, e.code as ErrorCode)
    }
    await this.end(w, null)
  }

  /** From before a restart, which came before any answer. Its bytes are not sent again. */
  private async unsent(w: Waiting): Promise<void> {
    if (!w.record) await this.end(w, 'lost')
    else if ((await this.look(w, w.record, null)) === 'open') await this.end(w, 'lost')
  }

  /** For what may still take effect */
  private later(e: ServiceError): boolean {
    this.retryAfter = (e.retryAfter ?? 0) * 1_000
    return e instanceof NotSent || ['lost', 'internal', 'restoring', 'rate_limited'].includes(e.code)
  }

  /** The log, read again. `open`: the place of the record is free, and nothing refused it. */
  private async look(w: Waiting, record: SignedRecord, refused: 'changed' | ErrorCode | null): Promise<'open' | 'ended'> {
    await this.team.catchUp()
    const s = this.team.state()
    if (!s || (!this.team.following() && !s.deleted && !this.team.gone())) return refused ? this.end(w, refused).then(() => 'ended') : 'ended'
    const { record: r, hash } = await readRecord(record)
    if (s.seq >= r.seq) {
      if (this.team.hashAt(r.seq) === hash) await this.end(w, null)
      else await this.end(w, w.owner && !isOwner(s, this.team.me().person) ? 'owner' : 'changed')
      return 'ended'
    }
    if (!refused) return 'open'
    await this.end(w, refused)
    return 'ended'
  }

  private wake(): void {
    if (this.due || !this.waiting() || !this.connected() || this.apart()) return
    this.due = true
    const mine = this.timer
    const ms = Math.max(Math.min(1_000 * 2 ** this.failures++, MINUTE), Math.min(this.retryAfter, 24 * 60 * MINUTE))
    this.after(ms, () => {
      if (mine !== this.timer) return
      this.due = false
      void this.run().catch(() => {})
    })
  }

  // The disk

  private async keep(waiting: Waiting, code?: InviteCode): Promise<void> {
    // When the disk refuses it, an earlier one that ended stays ended
    await this.change((k) => ({ waiting, codes: code ? [...k.codes, code] : k.codes, ended: null }))
    this.ours = markOf(waiting)
    this.over = null
    this.failures = this.retryAfter = 0
    this.timer++
    this.due = false
  }

  /** When the disk does not take it, this run goes on with it, and the next one only looks for it */
  private keepSent(waiting: Waiting): Promise<void> {
    return this.change((k) => ({ ...k, waiting: { ...waiting, sent: true } })).catch(() => {})
  }

  /** It ended, with no effect when there is a `why`. Until the disk takes that, this run sends it no more. */
  private async end(w: Waiting, why: Ended['why'] | null): Promise<void> {
    if (!this.over) this.failures = 0
    this.over = { why }
    this.retryAfter = 0
    this.timer++
    this.due = false
    const ended = why && { act: w.act, target: w.target, why, place: w.place }
    await this.change((k) => ({ ...k, waiting: null, ended })).then(() => { this.over = null }, (e) => {
      if (!(e instanceof StoreFailed)) throw e
    })
  }

  private change(to: (k: Kept) => Kept): Promise<void> {
    return this.writes.run(async () => {
      const s = this.team.state()
      const next = to(this.blob.get() ?? { waiting: null, codes: [], ended: null })
      // One whose place another record took opens nothing, nor one that is closed
      const open = new Set(s && openInvites(s).map((i) => i.id))
      const codes = next.codes.filter((c) => !s || s.seq < c.seq || open.has(c.invite))
      await this.blob.put(next.waiting || codes.length || next.ended ? { ...next, codes } : null)
    })
  }
}

const markOf = (w: Waiting) => w.record?.payload ?? 'message ' + w.target

function isOwner(s: LogState, person: string | null): boolean {
  return s.persons.some((p) => p.id === person && p.role === 'owner' && isCurrent(p, s.seq))
}

function needsOwner(p: Press, s: LogState, me: string | null): boolean {
  if (p.act === 'computer') return p.target !== me
  if (p.act === 'turn-off') return s.machines.find((m) => m.id === p.target)?.person !== me
  if (p.act === 'cancel') return s.invites.find((i) => i.id === p.target)?.by !== me
  return true
}

function viewOf(act: Act, target: string | null, s: LogState, me: string | null): string {
  const entry = (person: string | undefined) => {
    const p = s.persons.find((x) => x.id === person)
    return p ? [p.id, p.name, p.role, p.to, ...s.machines.filter((m) => m.person === p.id && isCurrent(m, s.seq)).map((m) => m.id)] : null
  }
  const role = isOwner(s, me)
  const shown = () => {
    switch (act) {
      case 'computer':
      case 'owner':
      case 'member':
      case 'remove':
        return entry(target ?? undefined)
      case 'turn-off':
        return entry(s.machines.find((m) => m.id === target)?.person)
      case 'cancel':
        return openInvites(s).some((i) => i.id === target)
      case 'retention':
        return [role, s.retentionDays]
      case 'recovery':
        return [role, s.recoveryKeys.sign]
      case 'repair':
        return [role, s.epochs.length]
      case 'delete-team':
        return [role, s.teamName, s.persons.filter((p) => p.to === null).length]
      case 'delete-message':
        return null
      default:
        return [role]
    }
  }
  return JSON.stringify([act, target, shown()])
}
