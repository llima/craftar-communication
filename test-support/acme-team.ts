// A team with real keys: its records are made and signed as the protocol says, and kept as the service would.

import * as P from '../protocol/index'
import { ServiceError, type Ask } from '../src/connection'
import { Queue } from '../src/host'

export const AT = '2026-01-01T00:00:00.000Z'
export const newId = () => P.toB64(P.randomBytes(16))
const seed = () => P.toB64(P.randomBytes(32))

export type Machine = { id: string; person: string; sign: string; box: string; pub: { sign: string; box: string } }
export async function newMachine(person = newId()): Promise<Machine> {
  const [sign, box] = [seed(), seed()]
  return { id: newId(), person, sign, box, pub: { sign: (await P.signKey(P.fromB64(sign))).pub, box: (await P.boxKey(P.fromB64(box))).pub } }
}

type Made = P.SignedRecord
/** `spoil` changes a payload before it is signed */
export class AcmeTeam {
  records: Made[] = []
  state!: P.LogState
  keys: P.Bytes[] = []
  recovery!: { first20: P.Bytes; sign: P.SignKey; pubs: { sign: string; box: string } }

  static async create(owner: Machine, name = 'Ana'): Promise<AcmeTeam> {
    const t = new AcmeTeam()
    await t.newRecovery()
    const key = P.randomBytes(32)
    const epoch = await P.makeEpoch({ team: 'genesis', number: 1, key, keys: [], machines: [{ id: owner.id, box: owner.pub.box }], recoveryBox: t.recovery.pubs.box, random: P.randomBytes })
    await t.keep(await P.signPayload('log', await P.signKey(P.fromB64(owner.sign)), {
      v: 1, type: 'genesis', seq: 1, at: AT, by: owner.id, teamName: 'acme', person: { id: owner.person, name },
      machine: ref(owner), retentionDays: 365, recoveryKeys: t.recovery.pubs, epoch,
    }))
    t.keys = [key]
    return t
  }

  async newRecovery(): Promise<void> {
    const first20 = P.randomBytes(20)
    const k = await P.recoveryKeys(first20)
    this.recovery = { first20, sign: k.sign, pubs: { sign: k.sign.pub, box: k.box.pub } }
  }

  /** Another copy that goes its own way */
  fork(): AcmeTeam {
    return Object.assign(new AcmeTeam(), this, { records: [...this.records], keys: [...this.keys] })
  }

  async keep(r: Made): Promise<Made> {
    this.state = (await P.applyRecord(this.state ?? null, r)).state
    this.records.push(r)
    return r
  }

  /** As it was after that record */
  async back(seq: number): Promise<void> {
    const records = this.records.slice(0, seq)
    ;[this.records, this.state] = [[], null as never]
    for (const r of records) await this.keep(r)
    this.keys = this.keys.slice(0, this.state.epochs.length)
  }

  payload(type: string, by: string, more: object): object {
    return { v: 1, type, team: this.state.team, seq: this.state.seq + 1, prev: this.state.hash, at: AT, by, ...more }
  }

  async signed(type: string, by: Machine, more: object): Promise<Made> {
    return P.signPayload('log', await P.signKey(P.fromB64(by.sign)), this.payload(type, by.id, more))
  }

  /** The epoch after one that leaves these machines out; `bad`: the wrap of this one holds another key */
  async epoch(out: string[] = [], bad?: string): Promise<{ epoch: P.Epoch; key: P.Bytes }> {
    const key = P.randomBytes(32)
    const machines = this.state.machines.filter((m) => m.to === null && !out.includes(m.id) && !out.includes(m.person))
    const make = (k: P.Bytes) => P.makeEpoch({ team: this.state.team, number: this.state.epochs.length + 1, key: k, keys: this.keys, machines, recoveryBox: this.recovery.pubs.box, random: P.randomBytes })
    const epoch = await make(key)
    if (bad) {
      const other = await make(P.randomBytes(32))
      epoch.wraps = epoch.wraps.map((w) => (w.machine === bad ? (other.wraps.find((x) => x.machine === bad) as typeof w) : w))
    }
    return { epoch, key }
  }

  async invite(by: Machine, person?: string): Promise<{ id: string; seed: string }> {
    const it = { id: newId(), seed: seed() }
    const key = (await P.signKey(P.fromB64(it.seed))).pub
    await this.keep(await this.signed('invite', by, { invite: it.id, key, kind: person ? 'machine' : 'member', ...(person && { person }), expiresAt: '2026-01-02T00:00:00.000Z' }))
    return it
  }

  async join(by: Machine, name: string, m: Machine): Promise<Machine> {
    const same = this.state.persons.some((p) => p.id === m.person)
    const invite = await this.invite(by, same ? m.person : undefined)
    const payload = this.payload('join', m.id, { invite: invite.id, machine: ref(m), ...(!same && { person: { id: m.person, name } }) })
    const a = await P.signPayload('log', await P.signKey(P.fromB64(invite.seed)), payload)
    const b = await P.signPayload('log', await P.signKey(P.fromB64(m.sign)), payload)
    await this.keep({ ...a, machineSig: b.sig })
    return m
  }

  async remove(by: Machine, what: { persons?: string[]; machines?: string[] }, bad?: string): Promise<Made> {
    const { persons = [], machines = [] } = what
    const owner = this.state.persons.some((p) => persons.includes(p.id) && p.role === 'owner')
    if (owner) await this.newRecovery()
    const { epoch, key } = await this.epoch([...persons, ...machines], bad)
    const r = await this.keep(await this.signed('remove', by, { persons, machines, epoch, ...(owner && { recoveryKeys: this.recovery.pubs }) }))
    this.keys.push(key)
    return r
  }

  async rekey(by: Machine, bad?: string): Promise<Made> {
    const { epoch, key } = await this.epoch([], bad)
    const r = await this.keep(await this.signed('rekey', by, { epoch }))
    this.keys.push(key)
    return r
  }

  async add(type: 'settings' | 'role' | 'team-deleted', by: Machine, more: object = {}): Promise<Made> {
    return this.keep(await this.signed(type, by, more))
  }
}
const ref = (m: Machine) => ({ id: m.id, ...m.pub, label: 'Computer 1' })

/** The service's `log` and `append` over a team, `page` records at a time. `instead` answers first, when it gives something. */
export function service(team: AcmeTeam, page = 50) {
  const w = { team, asked: [] as Ask[], appended: 0, instead: async (_: Ask): Promise<object | null> => null }
  // One at a time, as the service answers
  const queue = new Queue()
  const ask = (f: Ask): Promise<any> => queue.run(() => answer(f))
  const answer = async (f: Ask): Promise<any> => {
    w.asked.push(f)
    const other = await w.instead(f)
    if (other) return other
    if (f.type === 'log') {
      const all = w.team.records.slice(f.after)
      return { type: 'records', n: 1, records: all.slice(0, page), more: all.length > page }
    }
    if (f.type !== 'append') throw new Error('not here')
    const at = w.team.records.findIndex((r) => r.payload === f.record.payload)
    if (at >= 0) return { type: 'ok', n: 1, seq: at + 1 }
    try {
      await w.team.keep(f.record)
    } catch (e) {
      throw new ServiceError(e instanceof P.Refused ? (e.reason as 'log_conflict') : 'invalid')
    }
    w.appended++
    return { type: 'ok', n: 1, seq: w.team.records.length }
  }
  return Object.assign(w, { ask: ask as any })
}
