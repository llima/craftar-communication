// Team log records and rules

import { Refused } from './refused'
import { toB64, fromB64, readJson, type Bytes } from './bytes'
import { checkName, checkTime, checkFields } from './text'
import { sha256, checkSignPub, checkBoxPub } from './crypto'
import { verifyPayload } from './signed'
import { type BoxWrap } from './keys'
import { RECORD_BYTES, SMALL_RECORD_BYTES, RETENTION_MIN, RETENTION_MAX } from './limits'

export type SignedRecord = { payload: string; sig: string; machineSig?: string }

export type Epoch = {
  number: number
  check: string
  wraps: ({ machine: string } & BoxWrap)[]
  recoveryWrap: BoxWrap
}

export type LogState = {
  team: string
  teamName: string
  seq: number
  hash: string
  retentionDays: number | null
  deleted: boolean
  recoveryKeys: { sign: string; box: string }
  epochs: { number: number; seq: number; check: string }[]
  persons: { id: string; name: string; role: 'owner' | 'member'; from: number; to: number | null }[]
  machines: { id: string; person: string; label: string; sign: string; box: string; invite: string | null; from: number; to: number | null }[]
  invites: {
    id: string; key: string; kind: 'member' | 'machine'; person: string | null; by: string
    expiresAt: string; epoch: number; state: 'open' | 'used' | 'revoked'
  }[]
  usedKeys: string[]
}

type PersonRef = { id: string; name: string }
type MachineRef = { id: string; sign: string; box: string; label: string }
type RecoveryKeys = { sign: string; box: string }

type BaseRecord = { v: 1; seq: number; at: string; by: string }

export type GenesisRecord = BaseRecord & {
  type: 'genesis'; teamName: string; person: PersonRef; machine: MachineRef
  retentionDays: 365; recoveryKeys: RecoveryKeys; epoch: Epoch
}
export type InviteRecord = BaseRecord & {
  type: 'invite'; team: string; prev: string; invite: string; key: string
  kind: 'member' | 'machine'; person?: string; expiresAt: string
}
export type InviteRevokedRecord = BaseRecord & { type: 'invite-revoked'; team: string; prev: string; invite: string }
export type JoinRecord = BaseRecord & { type: 'join'; team: string; prev: string; invite: string; machine: MachineRef; person?: PersonRef }
export type RoleRecord = BaseRecord & { type: 'role'; team: string; prev: string; person: string; role: 'owner' | 'member'; epoch?: Epoch; recoveryKeys?: RecoveryKeys }
export type RemoveRecord = BaseRecord & { type: 'remove'; team: string; prev: string; persons: string[]; machines: string[]; epoch: Epoch; recoveryKeys?: RecoveryKeys }
export type RekeyRecord = BaseRecord & { type: 'rekey'; team: string; prev: string; epoch: Epoch; recoveryKeys?: RecoveryKeys }
export type SettingsRecord = BaseRecord & { type: 'settings'; team: string; prev: string; retentionDays: number | null }
export type RecoverRecord = BaseRecord & {
  type: 'recover'; team: string; prev: string; person: string; machine: MachineRef
  machines: string[]; recoveryKeys: RecoveryKeys; epoch: Epoch
}
export type TeamDeletedRecord = BaseRecord & { type: 'team-deleted'; team: string; prev: string }

export type LogRecord = GenesisRecord | InviteRecord | InviteRevokedRecord | JoinRecord | RoleRecord | RemoveRecord | RekeyRecord | SettingsRecord | RecoverRecord | TeamDeletedRecord

const TYPES_WITHOUT_EPOCH = new Set(['invite', 'invite-revoked', 'join', 'settings', 'team-deleted'])

function checkRecoveryKeys(rk: unknown): RecoveryKeys {
  const obj = checkFields(rk, ['sign', 'box'], [])
  const sign = checkSignPub(obj['sign'])
  fromB64(obj['box'], 32)
  return { sign, box: obj['box'] as string }
}

function checkMachineRef(m: unknown): MachineRef {
  const obj = checkFields(m, ['id', 'sign', 'box', 'label'], [])
  fromB64(obj['id'], 16)
  const sign = checkSignPub(obj['sign'])
  fromB64(obj['box'], 32)
  const label = checkName(obj['label'])
  return { id: obj['id'] as string, sign, box: obj['box'] as string, label }
}

function checkPersonRef(p: unknown): PersonRef {
  const obj = checkFields(p, ['id', 'name'], [])
  fromB64(obj['id'], 16)
  const name = checkName(obj['name'])
  return { id: obj['id'] as string, name }
}

function checkBoxWrap(w: Record<string, unknown>): BoxWrap {
  fromB64(w['eph'], 32)
  fromB64(w['nonce'], 12)
  fromB64(w['ct'])
  return { eph: w['eph'] as string, nonce: w['nonce'] as string, ct: w['ct'] as string }
}

function checkEpoch(e: unknown): Epoch {
  const obj = checkFields(e, ['number', 'check', 'wraps', 'recoveryWrap'], [])
  if (typeof obj['number'] !== 'number' || !Number.isInteger(obj['number']) || obj['number'] < 1) {
    throw new Refused('invalid', 'epoch.number')
  }
  fromB64(obj['check'], 32)
  if (!Array.isArray(obj['wraps'])) throw new Refused('invalid', 'epoch.wraps')
  const wraps: ({ machine: string } & BoxWrap)[] = []
  for (const w of obj['wraps']) {
    const wObj = checkFields(w, ['machine', 'eph', 'nonce', 'ct'], [])
    fromB64(wObj['machine'], 16)
    const wrap = checkBoxWrap(wObj)
    wraps.push({ machine: wObj['machine'] as string, ...wrap })
  }
  const recoveryWrapObj = checkFields(obj['recoveryWrap'], ['eph', 'nonce', 'ct'], [])
  const recoveryWrap = checkBoxWrap(recoveryWrapObj)
  return { number: obj['number'] as number, check: obj['check'] as string, wraps, recoveryWrap }
}

function isCurrent(entity: { from: number; to: number | null }, atSeq: number): boolean {
  return entity.from <= atSeq && (entity.to === null || atSeq < entity.to)
}

function seenIds(state: LogState): Set<string> {
  const ids = new Set<string>()
  for (const p of state.persons) ids.add(p.id)
  for (const m of state.machines) ids.add(m.id)
  for (const i of state.invites) ids.add(i.id)
  return ids
}

function checkNewId(id: string, seen: Set<string>, newIds: Set<string>): void {
  if (seen.has(id) || newIds.has(id)) throw new Refused('invalid', 'id')
  newIds.add(id)
}

function checkNewKey(key: string, usedKeys: string[], newKeys: Set<string>): void {
  if (usedKeys.includes(key) || newKeys.has(key)) throw new Refused('invalid', 'key')
  newKeys.add(key)
}

function checkEpochRules(state: LogState, epoch: Epoch, remainingMachines: { id: string }[], newMachineId?: string): void {
  const currentEpoch = state.epochs[state.epochs.length - 1].number
  if (epoch.number !== currentEpoch + 1) throw new Refused('invalid', 'epoch.number')
  const wrapIds = new Set<string>()
  for (const w of epoch.wraps) {
    if (wrapIds.has(w.machine)) throw new Refused('invalid', 'wraps')
    wrapIds.add(w.machine)
  }
  for (const m of remainingMachines) {
    if (!wrapIds.has(m.id)) throw new Refused('invalid', 'wraps')
  }
  if (newMachineId && !wrapIds.has(newMachineId)) throw new Refused('invalid', 'wraps')
  for (const w of epoch.wraps) {
    const found = remainingMachines.some(m => m.id === w.machine) || (newMachineId && w.machine === newMachineId)
    if (!found) throw new Refused('invalid', 'wraps')
  }
}

export async function readRecord(r: unknown): Promise<{ record: LogRecord; hash: string; bytes: Bytes }> {
  if (r === null || typeof r !== 'object' || Array.isArray(r)) throw new Refused('invalid', 'record')
  const outer = r as Record<string, unknown>
  
  if (!Object.hasOwn(outer, 'payload') || !Object.hasOwn(outer, 'sig')) throw new Refused('invalid', 'record')
  fromB64(outer['sig'], 64)
  const bytes = fromB64(outer['payload'])
  
  if (bytes.length > RECORD_BYTES) throw new Refused('too_large', 'payload')
  
  if (bytes.length > SMALL_RECORD_BYTES) {
    let parsed: unknown
    try { parsed = JSON.parse(new TextDecoder().decode(bytes)) } catch { throw new Refused('invalid', 'payload') }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Refused('invalid', 'payload')
    const type = (parsed as Record<string, unknown>)['type']
    if (typeof type === 'string' && TYPES_WITHOUT_EPOCH.has(type)) throw new Refused('too_large', 'payload')
  }
  
  const value = readJson(bytes)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Refused('invalid', 'payload')
  const val = value as Record<string, unknown>
  
  const v = val['v']
  if (v !== 1) {
    if (typeof v === 'number' && v > 1) throw new Refused('unknown_version', 'v')
    throw new Refused('invalid', 'v')
  }
  
  const type = val['type']
  if (typeof type !== 'string') throw new Refused('invalid', 'type')
  const KNOWN = ['genesis', 'invite', 'invite-revoked', 'join', 'role', 'remove', 'rekey', 'settings', 'recover', 'team-deleted']
  if (!KNOWN.includes(type)) throw new Refused('unknown_type', 'type')
  
  const hasMachineSig = Object.hasOwn(outer, 'machineSig')
  const needsMachineSig = type === 'join' || type === 'recover'
  if (hasMachineSig && !needsMachineSig) throw new Refused('unknown_field', 'machineSig')
  for (const key of Object.keys(outer)) {
    if (key !== 'payload' && key !== 'sig' && key !== 'machineSig') throw new Refused('unknown_field', key)
  }
  if (hasMachineSig) fromB64(outer['machineSig'], 64)
  
  const hash = toB64(await sha256(bytes))
  const record = parseRecord(val, type, outer['machineSig'])
  return { record, hash, bytes }
}

function parseRecord(val: Record<string, unknown>, type: string, machineSig: unknown): LogRecord {
  const base = { v: 1 as const, seq: val['seq'] as number, at: val['at'] as string, by: val['by'] as string }
  if (typeof base.seq !== 'number' || !Number.isInteger(base.seq) || base.seq < 1) throw new Refused('invalid', 'seq')
  checkTime(base.at)
  fromB64(base.by, 16)
  
  switch (type) {
    case 'genesis': {
      const obj = checkFields(val, ['v', 'type', 'seq', 'at', 'by', 'teamName', 'person', 'machine', 'retentionDays', 'recoveryKeys', 'epoch'], [])
      if (obj['retentionDays'] !== 365) throw new Refused('invalid', 'retentionDays')
      return { ...base, type: 'genesis', teamName: checkName(obj['teamName']), person: checkPersonRef(obj['person']), machine: checkMachineRef(obj['machine']), retentionDays: 365, recoveryKeys: checkRecoveryKeys(obj['recoveryKeys']), epoch: checkEpoch(obj['epoch']) }
    }
    case 'invite': {
      const kind = val['kind']
      if (kind !== 'member' && kind !== 'machine') throw new Refused('invalid', 'kind')
      if (kind === 'member' && Object.hasOwn(val, 'person')) throw new Refused('invalid', 'person')
      const optional = kind === 'machine' ? ['person'] : []
      const obj = checkFields(val, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'invite', 'key', 'kind', 'expiresAt'], optional)
      fromB64(obj['team'], 32); fromB64(obj['prev'], 32); fromB64(obj['invite'], 16)
      checkSignPub(obj['key']); checkTime(obj['expiresAt'])
      const rec: InviteRecord = { ...base, type: 'invite', team: obj['team'] as string, prev: obj['prev'] as string, invite: obj['invite'] as string, key: obj['key'] as string, kind, expiresAt: obj['expiresAt'] as string }
      if (kind === 'machine') { fromB64(obj['person'], 16); rec.person = obj['person'] as string }
      return rec
    }
    case 'invite-revoked': {
      const obj = checkFields(val, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'invite'], [])
      fromB64(obj['team'], 32); fromB64(obj['prev'], 32); fromB64(obj['invite'], 16)
      return { ...base, type: 'invite-revoked', team: obj['team'] as string, prev: obj['prev'] as string, invite: obj['invite'] as string }
    }
    case 'join': {
      if (!machineSig) throw new Refused('invalid', 'machineSig')
      fromB64(machineSig as string, 64)
      const hasPerson = Object.hasOwn(val, 'person')
      const obj = checkFields(val, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'invite', 'machine'], hasPerson ? ['person'] : [])
      fromB64(obj['team'], 32); fromB64(obj['prev'], 32); fromB64(obj['invite'], 16)
      const machine = checkMachineRef(obj['machine'])
      const rec: JoinRecord = { ...base, type: 'join', team: obj['team'] as string, prev: obj['prev'] as string, invite: obj['invite'] as string, machine }
      if (hasPerson) rec.person = checkPersonRef(obj['person'])
      return rec
    }
    case 'role': {
      const hasEpoch = Object.hasOwn(val, 'epoch')
      const hasRecovery = Object.hasOwn(val, 'recoveryKeys')
      if (hasEpoch !== hasRecovery) throw new Refused('invalid', hasEpoch ? 'recoveryKeys' : 'epoch')
      const opt = hasEpoch ? ['epoch', 'recoveryKeys'] : []
      const obj = checkFields(val, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'person', 'role'], opt)
      fromB64(obj['team'], 32); fromB64(obj['prev'], 32); fromB64(obj['person'], 16)
      if (obj['role'] !== 'owner' && obj['role'] !== 'member') throw new Refused('invalid', 'role')
      const rec: RoleRecord = { ...base, type: 'role', team: obj['team'] as string, prev: obj['prev'] as string, person: obj['person'] as string, role: obj['role'] as 'owner' | 'member' }
      if (hasEpoch) { rec.epoch = checkEpoch(obj['epoch']); rec.recoveryKeys = checkRecoveryKeys(obj['recoveryKeys']) }
      return rec
    }
    case 'remove': {
      const hasRecovery = Object.hasOwn(val, 'recoveryKeys')
      const obj = checkFields(val, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'persons', 'machines', 'epoch'], hasRecovery ? ['recoveryKeys'] : [])
      fromB64(obj['team'], 32); fromB64(obj['prev'], 32)
      if (!Array.isArray(obj['persons'])) throw new Refused('invalid', 'persons')
      if (!Array.isArray(obj['machines'])) throw new Refused('invalid', 'machines')
      for (const p of obj['persons']) fromB64(p, 16)
      for (const m of obj['machines']) fromB64(m, 16)
      const rec: RemoveRecord = { ...base, type: 'remove', team: obj['team'] as string, prev: obj['prev'] as string, persons: obj['persons'] as string[], machines: obj['machines'] as string[], epoch: checkEpoch(obj['epoch']) }
      if (hasRecovery) rec.recoveryKeys = checkRecoveryKeys(obj['recoveryKeys'])
      return rec
    }
    case 'rekey': {
      const hasRecovery = Object.hasOwn(val, 'recoveryKeys')
      const obj = checkFields(val, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'epoch'], hasRecovery ? ['recoveryKeys'] : [])
      fromB64(obj['team'], 32); fromB64(obj['prev'], 32)
      const rec: RekeyRecord = { ...base, type: 'rekey', team: obj['team'] as string, prev: obj['prev'] as string, epoch: checkEpoch(obj['epoch']) }
      if (hasRecovery) rec.recoveryKeys = checkRecoveryKeys(obj['recoveryKeys'])
      return rec
    }
    case 'settings': {
      const obj = checkFields(val, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'retentionDays'], [])
      fromB64(obj['team'], 32); fromB64(obj['prev'], 32)
      const rd = obj['retentionDays']
      if (rd !== null && (typeof rd !== 'number' || !Number.isInteger(rd) || rd < RETENTION_MIN || rd > RETENTION_MAX)) throw new Refused('invalid', 'retentionDays')
      return { ...base, type: 'settings', team: obj['team'] as string, prev: obj['prev'] as string, retentionDays: rd as number | null }
    }
    case 'recover': {
      if (!machineSig) throw new Refused('invalid', 'machineSig')
      fromB64(machineSig as string, 64)
      const obj = checkFields(val, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'person', 'machine', 'machines', 'recoveryKeys', 'epoch'], [])
      fromB64(obj['team'], 32); fromB64(obj['prev'], 32); fromB64(obj['person'], 16)
      if (!Array.isArray(obj['machines'])) throw new Refused('invalid', 'machines')
      for (const m of obj['machines']) fromB64(m, 16)
      return { ...base, type: 'recover', team: obj['team'] as string, prev: obj['prev'] as string, person: obj['person'] as string, machine: checkMachineRef(obj['machine']), machines: obj['machines'] as string[], recoveryKeys: checkRecoveryKeys(obj['recoveryKeys']), epoch: checkEpoch(obj['epoch']) }
    }
    case 'team-deleted': {
      const obj = checkFields(val, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by'], [])
      fromB64(obj['team'], 32); fromB64(obj['prev'], 32)
      return { ...base, type: 'team-deleted', team: obj['team'] as string, prev: obj['prev'] as string }
    }
    default: throw new Refused('unknown_type', 'type')
  }
}

export async function applyRecord(state: LogState | null, r: unknown): Promise<{ state: LogState; record: LogRecord; hash: string }> {
  const { record, hash, bytes } = await readRecord(r)
  const outer = r as Record<string, unknown>
  
  if (state?.deleted) throw new Refused('team_deleted', 'state')
  
  if (state === null) {
    if (record.type !== 'genesis') throw new Refused('log_conflict', 'state')
    if (record.seq !== 1) throw new Refused('log_conflict', 'seq')
  } else {
    if (record.type === 'genesis') throw new Refused('log_conflict', 'type')
    if (record.seq !== state.seq + 1) throw new Refused('log_conflict', 'seq')
    const rec = record as { prev: string; team: string }
    if (rec.prev !== state.hash) throw new Refused('log_conflict', 'prev')
    if (rec.team !== state.team) throw new Refused('invalid', 'team')
  }
  
  switch (record.type) {
    case 'genesis': return applyGenesis(record, hash, bytes, outer)
    case 'invite': return applyInvite(state!, record, hash, bytes, outer)
    case 'invite-revoked': return applyInviteRevoked(state!, record, hash, bytes, outer)
    case 'join': return applyJoin(state!, record, hash, bytes, outer)
    case 'role': return applyRole(state!, record, hash, bytes, outer)
    case 'remove': return applyRemove(state!, record, hash, bytes, outer)
    case 'rekey': return applyRekey(state!, record, hash, bytes, outer)
    case 'settings': return applySettings(state!, record, hash, bytes, outer)
    case 'recover': return applyRecover(state!, record, hash, bytes, outer)
    case 'team-deleted': return applyTeamDeleted(state!, record, hash, bytes, outer)
  }
}

async function applyGenesis(record: GenesisRecord, hash: string, bytes: Bytes, outer: Record<string, unknown>): Promise<{ state: LogState; record: GenesisRecord; hash: string }> {
  const { person, machine, recoveryKeys, epoch } = record
  
  if (record.by !== machine.id) throw new Refused('invalid', 'by')
  await verifyPayload('log', machine.sign, { payload: outer['payload'] as string, sig: outer['sig'] as string })
  
  if (epoch.number !== 1) throw new Refused('invalid', 'epoch.number')
  if (epoch.wraps.length !== 1 || epoch.wraps[0].machine !== machine.id) throw new Refused('invalid', 'epoch.wraps')
  
  const newIds = new Set<string>()
  const newKeys = new Set<string>()
  checkNewId(person.id, new Set(), newIds)
  checkNewId(machine.id, new Set(), newIds)
  checkNewKey(machine.sign, [], newKeys)
  checkNewKey(machine.box, [], newKeys)
  await checkBoxPub(machine.box)
  checkNewKey(recoveryKeys.sign, [], newKeys)
  checkNewKey(recoveryKeys.box, [], newKeys)
  await checkBoxPub(recoveryKeys.box)
  
  const st: LogState = {
    team: hash, teamName: record.teamName, seq: 1, hash, retentionDays: 365, deleted: false,
    recoveryKeys, epochs: [{ number: 1, seq: 1, check: epoch.check }],
    persons: [{ id: person.id, name: person.name, role: 'owner', from: 1, to: null }],
    machines: [{ id: machine.id, person: person.id, label: machine.label, sign: machine.sign, box: machine.box, invite: null, from: 1, to: null }],
    invites: [], usedKeys: [machine.sign, machine.box, recoveryKeys.sign, recoveryKeys.box]
  }
  return { state: st, record, hash }
}

async function applyInvite(state: LogState, record: InviteRecord, hash: string, bytes: Bytes, outer: Record<string, unknown>): Promise<{ state: LogState; record: InviteRecord; hash: string }> {
  const seq = record.seq
  const signerMachine = state.machines.find(m => m.id === record.by && isCurrent(m, seq - 1))
  if (!signerMachine) throw new Refused('unauthenticated', 'by')
  await verifyPayload('log', signerMachine.sign, { payload: outer['payload'] as string, sig: outer['sig'] as string })
  
  const signerPerson = state.persons.find(p => p.id === signerMachine.person && isCurrent(p, seq - 1))!
  if (record.kind === 'member') {
    if (signerPerson.role !== 'owner') throw new Refused('forbidden', 'kind')
  } else {
    const targetPerson = state.persons.find(p => p.id === record.person && isCurrent(p, seq - 1))
    if (!targetPerson) throw new Refused('invalid', 'person')
    if (signerPerson.id !== record.person) {
      if (signerPerson.role !== 'owner') throw new Refused('forbidden', 'by')
      const hasM = state.machines.some(m => m.person === record.person && isCurrent(m, seq - 1))
      if (hasM) throw new Refused('forbidden', 'person')
    }
  }
  
  const seen = seenIds(state)
  const newIds = new Set<string>()
  checkNewId(record.invite, seen, newIds)
  const newKeys = new Set<string>()
  checkNewKey(record.key, state.usedKeys, newKeys)
  
  const newState: LogState = {
    ...state, seq, hash, epochs: [...state.epochs], persons: [...state.persons],
    machines: [...state.machines], invites: [...state.invites], usedKeys: [...state.usedKeys, record.key]
  }
  const currentEpoch = newState.epochs[newState.epochs.length - 1].number
  newState.invites.push({ id: record.invite, key: record.key, kind: record.kind, person: record.person ?? null, by: signerPerson.id, expiresAt: record.expiresAt, epoch: currentEpoch, state: 'open' })
  return { state: newState, record, hash }
}

async function applyInviteRevoked(state: LogState, record: InviteRevokedRecord, hash: string, bytes: Bytes, outer: Record<string, unknown>): Promise<{ state: LogState; record: InviteRevokedRecord; hash: string }> {
  const seq = record.seq
  const signerMachine = state.machines.find(m => m.id === record.by && isCurrent(m, seq - 1))
  if (!signerMachine) throw new Refused('unauthenticated', 'by')
  await verifyPayload('log', signerMachine.sign, { payload: outer['payload'] as string, sig: outer['sig'] as string })
  
  const invite = state.invites.find(i => i.id === record.invite)
  if (!invite) throw new Refused('invite_closed', 'invite')
  const currentEpoch = state.epochs[state.epochs.length - 1].number
  if (invite.state !== 'open' || invite.epoch !== currentEpoch) throw new Refused('invite_closed', 'invite')
  
  const signerPerson = state.persons.find(p => p.id === signerMachine.person && isCurrent(p, seq - 1))!
  if (signerPerson.role !== 'owner' && signerPerson.id !== invite.by) throw new Refused('forbidden', 'by')
  
  const newState: LogState = { ...state, seq, hash, epochs: [...state.epochs], persons: [...state.persons], machines: [...state.machines], invites: state.invites.map(i => i.id === record.invite ? { ...i, state: 'revoked' as const } : { ...i }), usedKeys: [...state.usedKeys] }
  return { state: newState, record, hash }
}

async function applyJoin(state: LogState, record: JoinRecord, hash: string, bytes: Bytes, outer: Record<string, unknown>): Promise<{ state: LogState; record: JoinRecord; hash: string }> {
  const seq = record.seq
  const invite = state.invites.find(i => i.id === record.invite)
  if (!invite) throw new Refused('invite_closed', 'invite')
  if (invite.state !== 'open') throw new Refused('invite_closed', 'invite')
  const currentEpoch = state.epochs[state.epochs.length - 1].number
  if (invite.epoch !== currentEpoch) throw new Refused('invite_closed', 'epoch')
  
  await verifyPayload('log', invite.key, { payload: outer['payload'] as string, sig: outer['sig'] as string })
  await verifyPayload('log', record.machine.sign, { payload: outer['payload'] as string, sig: outer['machineSig'] as string })
  
  if (invite.kind === 'member' && !record.person) throw new Refused('invalid', 'person')
  if (invite.kind === 'machine' && record.person) throw new Refused('invalid', 'person')
  if (record.by !== record.machine.id) throw new Refused('invalid', 'by')
  
  const seen = seenIds(state)
  const newIds = new Set<string>()
  checkNewId(record.machine.id, seen, newIds)
  if (record.person) {
    checkNewId(record.person.id, seen, newIds)
  }
  
  const newKeys = new Set<string>()
  checkNewKey(record.machine.sign, state.usedKeys, newKeys)
  checkNewKey(record.machine.box, state.usedKeys, newKeys)
  await checkBoxPub(record.machine.box)
  
  const personId = record.person ? record.person.id : invite.person!
  const newState: LogState = {
    ...state, seq, hash, epochs: [...state.epochs], persons: [...state.persons],
    machines: [...state.machines], invites: state.invites.map(i => i.id === record.invite ? { ...i, state: 'used' as const } : { ...i }),
    usedKeys: [...state.usedKeys, record.machine.sign, record.machine.box]
  }
  if (record.person) newState.persons.push({ id: record.person.id, name: record.person.name, role: 'member', from: seq, to: null })
  newState.machines.push({ id: record.machine.id, person: personId, label: record.machine.label, sign: record.machine.sign, box: record.machine.box, invite: record.invite, from: seq, to: null })
  return { state: newState, record, hash }
}

async function applyRole(state: LogState, record: RoleRecord, hash: string, bytes: Bytes, outer: Record<string, unknown>): Promise<{ state: LogState; record: RoleRecord; hash: string }> {
  const seq = record.seq
  const signerMachine = state.machines.find(m => m.id === record.by && isCurrent(m, seq - 1))
  if (!signerMachine) throw new Refused('unauthenticated', 'by')
  await verifyPayload('log', signerMachine.sign, { payload: outer['payload'] as string, sig: outer['sig'] as string })
  
  const signerPerson = state.persons.find(p => p.id === signerMachine.person && isCurrent(p, seq - 1))!
  if (signerPerson.role !== 'owner') throw new Refused('forbidden', 'role')
  if (signerPerson.id === record.person) throw new Refused('forbidden', 'self')
  
  const targetPerson = state.persons.find(p => p.id === record.person && isCurrent(p, seq - 1))
  if (!targetPerson) throw new Refused('invalid', 'person')
  if (targetPerson.role === record.role) throw new Refused('invalid', 'role')
  
  const demoting = targetPerson.role === 'owner' && record.role === 'member'
  if (demoting && !record.epoch) throw new Refused('invalid', 'epoch')
  if (!demoting && record.epoch) throw new Refused('invalid', 'epoch')
  
  const newState: LogState = { ...state, seq, hash, epochs: [...state.epochs], persons: state.persons.map(p => p.id === record.person && isCurrent(p, seq - 1) ? { ...p, role: record.role } : { ...p }), machines: [...state.machines], invites: [...state.invites], usedKeys: [...state.usedKeys] }
  
  if (record.epoch && record.recoveryKeys) {
    const remaining = newState.machines.filter(m => isCurrent(m, seq - 1))
    checkEpochRules(state, record.epoch, remaining)
    const newKeys = new Set<string>()
    checkNewKey(record.recoveryKeys.sign, state.usedKeys, newKeys)
    checkNewKey(record.recoveryKeys.box, state.usedKeys, newKeys)
    await checkBoxPub(record.recoveryKeys.box)
    newState.recoveryKeys = record.recoveryKeys
    newState.usedKeys.push(record.recoveryKeys.sign, record.recoveryKeys.box)
    newState.epochs.push({ number: record.epoch.number, seq, check: record.epoch.check })
  }
  return { state: newState, record, hash }
}

async function applyRemove(state: LogState, record: RemoveRecord, hash: string, bytes: Bytes, outer: Record<string, unknown>): Promise<{ state: LogState; record: RemoveRecord; hash: string }> {
  const seq = record.seq
  const signerMachine = state.machines.find(m => m.id === record.by && isCurrent(m, seq - 1))
  if (!signerMachine) throw new Refused('unauthenticated', 'by')
  await verifyPayload('log', signerMachine.sign, { payload: outer['payload'] as string, sig: outer['sig'] as string })
  
  const signerPerson = state.persons.find(p => p.id === signerMachine.person && isCurrent(p, seq - 1))!
  
  if (record.persons.length === 0 && record.machines.length === 0) throw new Refused('invalid', 'empty')
  if (new Set(record.persons).size !== record.persons.length) throw new Refused('invalid', 'persons')
  if (new Set(record.machines).size !== record.machines.length) throw new Refused('invalid', 'machines')
  
  for (const pid of record.persons) {
    if (pid === signerPerson.id) throw new Refused('forbidden', 'self')
    if (signerPerson.role !== 'owner') throw new Refused('forbidden', 'persons')
    const person = state.persons.find(p => p.id === pid && isCurrent(p, seq - 1))
    if (!person) throw new Refused('invalid', 'persons')
  }
  
  for (const mid of record.machines) {
    if (mid === record.by) throw new Refused('forbidden', 'self')
    const machine = state.machines.find(m => m.id === mid && isCurrent(m, seq - 1))
    if (!machine) throw new Refused('invalid', 'machines')
    if (machine.person !== signerPerson.id && signerPerson.role !== 'owner') throw new Refused('forbidden', 'machines')
    if (record.persons.includes(machine.person)) throw new Refused('invalid', 'machines')
  }
  
  const removingOwner = record.persons.some(pid => { const p = state.persons.find(x => x.id === pid && isCurrent(x, seq - 1)); return p && p.role === 'owner' })
  if (removingOwner !== !!record.recoveryKeys) throw new Refused('invalid', 'recoveryKeys')
  
  const newState: LogState = { ...state, seq, hash, epochs: [...state.epochs], persons: state.persons.map(p => record.persons.includes(p.id) && isCurrent(p, seq - 1) ? { ...p, to: seq } : { ...p }), machines: state.machines.map(m => { if (record.machines.includes(m.id) && isCurrent(m, seq - 1)) return { ...m, to: seq }; if (record.persons.includes(m.person) && isCurrent(m, seq - 1)) return { ...m, to: seq }; return { ...m } }), invites: [...state.invites], usedKeys: [...state.usedKeys] }
  
  const remaining = newState.machines.filter(m => isCurrent(m, seq))
  checkEpochRules(state, record.epoch, remaining)
  newState.epochs.push({ number: record.epoch.number, seq, check: record.epoch.check })
  
  if (record.recoveryKeys) {
    const newKeys = new Set<string>()
    checkNewKey(record.recoveryKeys.sign, state.usedKeys, newKeys)
    checkNewKey(record.recoveryKeys.box, state.usedKeys, newKeys)
    await checkBoxPub(record.recoveryKeys.box)
    newState.recoveryKeys = record.recoveryKeys
    newState.usedKeys.push(record.recoveryKeys.sign, record.recoveryKeys.box)
  }
  return { state: newState, record, hash }
}

async function applyRekey(state: LogState, record: RekeyRecord, hash: string, bytes: Bytes, outer: Record<string, unknown>): Promise<{ state: LogState; record: RekeyRecord; hash: string }> {
  const seq = record.seq
  const signerMachine = state.machines.find(m => m.id === record.by && isCurrent(m, seq - 1))
  if (!signerMachine) throw new Refused('unauthenticated', 'by')
  await verifyPayload('log', signerMachine.sign, { payload: outer['payload'] as string, sig: outer['sig'] as string })
  
  const signerPerson = state.persons.find(p => p.id === signerMachine.person && isCurrent(p, seq - 1))!
  if (signerPerson.role !== 'owner') throw new Refused('forbidden', 'role')
  
  const remaining = state.machines.filter(m => isCurrent(m, seq - 1))
  checkEpochRules(state, record.epoch, remaining)
  
  const newState: LogState = { ...state, seq, hash, epochs: [...state.epochs, { number: record.epoch.number, seq, check: record.epoch.check }], persons: [...state.persons], machines: [...state.machines], invites: [...state.invites], usedKeys: [...state.usedKeys] }
  
  if (record.recoveryKeys) {
    const newKeys = new Set<string>()
    checkNewKey(record.recoveryKeys.sign, state.usedKeys, newKeys)
    checkNewKey(record.recoveryKeys.box, state.usedKeys, newKeys)
    await checkBoxPub(record.recoveryKeys.box)
    newState.recoveryKeys = record.recoveryKeys
    newState.usedKeys.push(record.recoveryKeys.sign, record.recoveryKeys.box)
  }
  return { state: newState, record, hash }
}

async function applySettings(state: LogState, record: SettingsRecord, hash: string, bytes: Bytes, outer: Record<string, unknown>): Promise<{ state: LogState; record: SettingsRecord; hash: string }> {
  const seq = record.seq
  const signerMachine = state.machines.find(m => m.id === record.by && isCurrent(m, seq - 1))
  if (!signerMachine) throw new Refused('unauthenticated', 'by')
  await verifyPayload('log', signerMachine.sign, { payload: outer['payload'] as string, sig: outer['sig'] as string })
  
  const signerPerson = state.persons.find(p => p.id === signerMachine.person && isCurrent(p, seq - 1))!
  if (signerPerson.role !== 'owner') throw new Refused('forbidden', 'role')
  
  const newState: LogState = { ...state, seq, hash, retentionDays: record.retentionDays, epochs: [...state.epochs], persons: [...state.persons], machines: [...state.machines], invites: [...state.invites], usedKeys: [...state.usedKeys] }
  return { state: newState, record, hash }
}

async function applyRecover(state: LogState, record: RecoverRecord, hash: string, bytes: Bytes, outer: Record<string, unknown>): Promise<{ state: LogState; record: RecoverRecord; hash: string }> {
  const seq = record.seq
  if (record.by !== record.machine.id) throw new Refused('invalid', 'by')
  
  await verifyPayload('log', state.recoveryKeys.sign, { payload: outer['payload'] as string, sig: outer['sig'] as string })
  await verifyPayload('log', record.machine.sign, { payload: outer['payload'] as string, sig: outer['machineSig'] as string })
  
  const person = state.persons.find(p => p.id === record.person && isCurrent(p, seq - 1))
  if (!person) throw new Refused('invalid', 'person')
  if (person.role !== 'owner') throw new Refused('forbidden', 'person')
  
  const existing = state.machines.filter(m => m.person === record.person && isCurrent(m, seq - 1))
  if (new Set(record.machines).size !== record.machines.length) throw new Refused('invalid', 'machines')
  for (const mid of record.machines) {
    if (!existing.some(m => m.id === mid)) throw new Refused('invalid', 'machines')
  }
  for (const em of existing) {
    if (!record.machines.includes(em.id)) throw new Refused('invalid', 'machines')
  }
  
  const seen = seenIds(state)
  const newIds = new Set<string>()
  checkNewId(record.machine.id, seen, newIds)
  const newKeys = new Set<string>()
  checkNewKey(record.machine.sign, state.usedKeys, newKeys)
  checkNewKey(record.machine.box, state.usedKeys, newKeys)
  await checkBoxPub(record.machine.box)
  checkNewKey(record.recoveryKeys.sign, state.usedKeys, newKeys)
  checkNewKey(record.recoveryKeys.box, state.usedKeys, newKeys)
  await checkBoxPub(record.recoveryKeys.box)
  
  const newState: LogState = { ...state, seq, hash, recoveryKeys: record.recoveryKeys, epochs: [...state.epochs], persons: [...state.persons], machines: state.machines.map(m => record.machines.includes(m.id) && isCurrent(m, seq - 1) ? { ...m, to: seq } : { ...m }), invites: [...state.invites], usedKeys: [...state.usedKeys, record.machine.sign, record.machine.box, record.recoveryKeys.sign, record.recoveryKeys.box] }
  newState.machines.push({ id: record.machine.id, person: record.person, label: record.machine.label, sign: record.machine.sign, box: record.machine.box, invite: null, from: seq, to: null })
  
  const remaining = newState.machines.filter(m => isCurrent(m, seq))
  checkEpochRules(state, record.epoch, remaining, record.machine.id)
  newState.epochs.push({ number: record.epoch.number, seq, check: record.epoch.check })
  return { state: newState, record, hash }
}

async function applyTeamDeleted(state: LogState, record: TeamDeletedRecord, hash: string, bytes: Bytes, outer: Record<string, unknown>): Promise<{ state: LogState; record: TeamDeletedRecord; hash: string }> {
  const seq = record.seq
  const signerMachine = state.machines.find(m => m.id === record.by && isCurrent(m, seq - 1))
  if (!signerMachine) throw new Refused('unauthenticated', 'by')
  await verifyPayload('log', signerMachine.sign, { payload: outer['payload'] as string, sig: outer['sig'] as string })
  
  const signerPerson = state.persons.find(p => p.id === signerMachine.person && isCurrent(p, seq - 1))!
  if (signerPerson.role !== 'owner') throw new Refused('forbidden', 'role')
  
  const newState: LogState = { ...state, seq, hash, deleted: true, epochs: [...state.epochs], persons: [...state.persons], machines: [...state.machines], invites: [...state.invites], usedKeys: [...state.usedKeys] }
  return { state: newState, record, hash }
}

export function openInvites(s: LogState): LogState['invites'] {
  const currentEpoch = s.epochs[s.epochs.length - 1]?.number ?? 0
  return s.invites.filter(inv => inv.state === 'open' && inv.epoch === currentEpoch)
}
