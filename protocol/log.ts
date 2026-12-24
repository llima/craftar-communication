// Team log records and rules

import { Refused, type Reason } from './refused'
import { toB64, fromB64, concat, same, readJson, type Bytes } from './bytes'
import { checkName, checkTime, checkFields } from './text'
import { sha256, verify, checkSignPub, checkBoxPub } from './crypto'
import { verifyPayload, readPayload, type Signed } from './signed'
import { type BoxWrap } from './keys'
import { RECORD_BYTES, SMALL_RECORD_BYTES, RETENTION_MIN, RETENTION_MAX } from './limits'

export type SignedRecord = Signed & { machineSig?: string }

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
  usedIds: string[]
}

type PersonRef = { id: string; name: string }
type MachineRef = { id: string; sign: string; box: string; label: string }
type RecoveryKeys = { sign: string; box: string }

type BaseRecord = {
  v: 1
  seq: number
  at: string
  by: string
}

export type GenesisRecord = BaseRecord & {
  type: 'genesis'
  teamName: string
  person: PersonRef
  machine: MachineRef
  retentionDays: 365
  recoveryKeys: RecoveryKeys
  epoch: Epoch
}

export type InviteRecord = BaseRecord & {
  type: 'invite'
  team: string
  prev: string
  invite: string
  key: string
  kind: 'member' | 'machine'
  person?: string
  expiresAt: string
}

export type InviteRevokedRecord = BaseRecord & {
  type: 'invite-revoked'
  team: string
  prev: string
  invite: string
}

export type JoinRecord = BaseRecord & {
  type: 'join'
  team: string
  prev: string
  invite: string
  machine: MachineRef
  person?: PersonRef
}

export type RoleRecord = BaseRecord & {
  type: 'role'
  team: string
  prev: string
  person: string
  role: 'owner' | 'member'
  epoch?: Epoch
  recoveryKeys?: RecoveryKeys
}

export type RemoveRecord = BaseRecord & {
  type: 'remove'
  team: string
  prev: string
  persons: string[]
  machines: string[]
  epoch: Epoch
  recoveryKeys?: RecoveryKeys
}

export type RekeyRecord = BaseRecord & {
  type: 'rekey'
  team: string
  prev: string
  epoch: Epoch
  recoveryKeys?: RecoveryKeys
}

export type SettingsRecord = BaseRecord & {
  type: 'settings'
  team: string
  prev: string
  retentionDays: number | null
}

export type RecoverRecord = BaseRecord & {
  type: 'recover'
  team: string
  prev: string
  person: string
  machine: MachineRef
  machines: string[]
  recoveryKeys: RecoveryKeys
  epoch: Epoch
}

export type TeamDeletedRecord = BaseRecord & {
  type: 'team-deleted'
  team: string
  prev: string
}

export type LogRecord =
  | GenesisRecord
  | InviteRecord
  | InviteRevokedRecord
  | JoinRecord
  | RoleRecord
  | RemoveRecord
  | RekeyRecord
  | SettingsRecord
  | RecoverRecord
  | TeamDeletedRecord

const TYPES_WITH_EPOCH = new Set(['genesis', 'role', 'remove', 'rekey', 'recover'])

function hasEpochField(type: string): boolean {
  return TYPES_WITH_EPOCH.has(type)
}

function checkRecoveryKeys(rk: unknown): RecoveryKeys {
  const obj = checkFields(rk, ['sign', 'box'], [])
  const sign = checkSignPub(obj['sign'])
  // box is checked async, so we just validate base64 here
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
  if (!Array.isArray(obj['wraps'])) {
    throw new Refused('invalid', 'epoch.wraps')
  }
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

function refuse(reason: Reason, where: string): never {
  throw new Refused(reason, where)
}

export function readRecord(_r: unknown): { record: LogRecord; hash: string; bytes: Bytes } {
  throw new Refused('invalid', 'readRecord not implemented')
}

function parseRecordByType(value: Record<string, unknown>, type: string, machineSig: unknown): LogRecord {
  const base = {
    v: 1 as const,
    seq: value['seq'] as number,
    at: value['at'] as string,
    by: value['by'] as string
  }
  
  switch (type) {
    case 'genesis': {
      const obj = checkFields(value, ['v', 'type', 'seq', 'at', 'by', 'teamName', 'person', 'machine', 'retentionDays', 'recoveryKeys', 'epoch'], [])
      const teamName = checkName(obj['teamName'])
      const person = checkPersonRef(obj['person'])
      const machine = checkMachineRef(obj['machine'])
      if (obj['retentionDays'] !== 365) {
        throw new Refused('invalid', 'retentionDays')
      }
      const recoveryKeys = checkRecoveryKeys(obj['recoveryKeys'])
      const epoch = checkEpoch(obj['epoch'])
      return { ...base, type: 'genesis', teamName, person, machine, retentionDays: 365, recoveryKeys, epoch }
    }
    case 'invite': {
      const optionalPerson = value['kind'] === 'machine' ? ['person'] : []
      const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'invite', 'key', 'kind', 'expiresAt'], optionalPerson)
      fromB64(obj['team'], 32)
      fromB64(obj['prev'], 32)
      fromB64(obj['invite'], 16)
      checkSignPub(obj['key'])
      if (obj['kind'] !== 'member' && obj['kind'] !== 'machine') {
        throw new Refused('invalid', 'kind')
      }
      checkTime(obj['expiresAt'])
      const result: InviteRecord = {
        ...base,
        type: 'invite',
        team: obj['team'] as string,
        prev: obj['prev'] as string,
        invite: obj['invite'] as string,
        key: obj['key'] as string,
        kind: obj['kind'] as 'member' | 'machine',
        expiresAt: obj['expiresAt'] as string
      }
      if (obj['kind'] === 'machine') {
        fromB64(obj['person'], 16)
        result.person = obj['person'] as string
      }
      return result
    }
    case 'invite-revoked': {
      const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'invite'], [])
      fromB64(obj['team'], 32)
      fromB64(obj['prev'], 32)
      fromB64(obj['invite'], 16)
      return { ...base, type: 'invite-revoked', team: obj['team'] as string, prev: obj['prev'] as string, invite: obj['invite'] as string }
    }
    case 'join': {
      // person is required for member invite, absent for machine invite
      // We'll validate this when we have the invite info
      const hasPerson = 'person' in value
      const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'invite', 'machine'], hasPerson ? ['person'] : [])
      fromB64(obj['team'], 32)
      fromB64(obj['prev'], 32)
      fromB64(obj['invite'], 16)
      const machine = checkMachineRef(obj['machine'])
      
      if (!machineSig) {
        throw new Refused('invalid', 'machineSig')
      }
      fromB64(machineSig as string, 64)
      
      const result: JoinRecord = {
        ...base,
        type: 'join',
        team: obj['team'] as string,
        prev: obj['prev'] as string,
        invite: obj['invite'] as string,
        machine
      }
      if (hasPerson) {
        result.person = checkPersonRef(obj['person'])
      }
      return result
    }
    case 'role': {
      const hasEpoch = 'epoch' in value
      const optionalFields = hasEpoch ? ['epoch', 'recoveryKeys'] : []
      const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'person', 'role'], optionalFields)
      fromB64(obj['team'], 32)
      fromB64(obj['prev'], 32)
      fromB64(obj['person'], 16)
      if (obj['role'] !== 'owner' && obj['role'] !== 'member') {
        throw new Refused('invalid', 'role')
      }
      const result: RoleRecord = {
        ...base,
        type: 'role',
        team: obj['team'] as string,
        prev: obj['prev'] as string,
        person: obj['person'] as string,
        role: obj['role'] as 'owner' | 'member'
      }
      if (hasEpoch) {
        result.epoch = checkEpoch(obj['epoch'])
        if (!obj['recoveryKeys']) {
          throw new Refused('invalid', 'recoveryKeys')
        }
        result.recoveryKeys = checkRecoveryKeys(obj['recoveryKeys'])
      }
      return result
    }
    case 'remove': {
      const hasRecoveryKeys = 'recoveryKeys' in value
      const optionalFields = hasRecoveryKeys ? ['recoveryKeys'] : []
      const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'persons', 'machines', 'epoch'], optionalFields)
      fromB64(obj['team'], 32)
      fromB64(obj['prev'], 32)
      if (!Array.isArray(obj['persons'])) throw new Refused('invalid', 'persons')
      if (!Array.isArray(obj['machines'])) throw new Refused('invalid', 'machines')
      for (const p of obj['persons']) fromB64(p, 16)
      for (const m of obj['machines']) fromB64(m, 16)
      const epoch = checkEpoch(obj['epoch'])
      const result: RemoveRecord = {
        ...base,
        type: 'remove',
        team: obj['team'] as string,
        prev: obj['prev'] as string,
        persons: obj['persons'] as string[],
        machines: obj['machines'] as string[],
        epoch
      }
      if (hasRecoveryKeys) {
        result.recoveryKeys = checkRecoveryKeys(obj['recoveryKeys'])
      }
      return result
    }
    case 'rekey': {
      const hasRecoveryKeys = 'recoveryKeys' in value
      const optionalFields = hasRecoveryKeys ? ['recoveryKeys'] : []
      const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'epoch'], optionalFields)
      fromB64(obj['team'], 32)
      fromB64(obj['prev'], 32)
      const epoch = checkEpoch(obj['epoch'])
      const result: RekeyRecord = {
        ...base,
        type: 'rekey',
        team: obj['team'] as string,
        prev: obj['prev'] as string,
        epoch
      }
      if (hasRecoveryKeys) {
        result.recoveryKeys = checkRecoveryKeys(obj['recoveryKeys'])
      }
      return result
    }
    case 'settings': {
      const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'retentionDays'], [])
      fromB64(obj['team'], 32)
      fromB64(obj['prev'], 32)
      const rd = obj['retentionDays']
      if (rd !== null) {
        if (typeof rd !== 'number' || !Number.isInteger(rd) || rd < RETENTION_MIN || rd > RETENTION_MAX) {
          throw new Refused('invalid', 'retentionDays')
        }
      }
      return {
        ...base,
        type: 'settings',
        team: obj['team'] as string,
        prev: obj['prev'] as string,
        retentionDays: rd as number | null
      }
    }
    case 'recover': {
      const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'person', 'machine', 'machines', 'recoveryKeys', 'epoch'], [])
      fromB64(obj['team'], 32)
      fromB64(obj['prev'], 32)
      fromB64(obj['person'], 16)
      const machine = checkMachineRef(obj['machine'])
      if (!Array.isArray(obj['machines'])) throw new Refused('invalid', 'machines')
      for (const m of obj['machines']) fromB64(m, 16)
      const recoveryKeys = checkRecoveryKeys(obj['recoveryKeys'])
      const epoch = checkEpoch(obj['epoch'])
      
      if (!machineSig) {
        throw new Refused('invalid', 'machineSig')
      }
      fromB64(machineSig as string, 64)
      
      return {
        ...base,
        type: 'recover',
        team: obj['team'] as string,
        prev: obj['prev'] as string,
        person: obj['person'] as string,
        machine,
        machines: obj['machines'] as string[],
        recoveryKeys,
        epoch
      }
    }
    case 'team-deleted': {
      const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by'], [])
      fromB64(obj['team'], 32)
      fromB64(obj['prev'], 32)
      return { ...base, type: 'team-deleted', team: obj['team'] as string, prev: obj['prev'] as string }
    }
    default:
      throw new Refused('unknown_type', 'type')
  }
}

function isCurrent(entity: { from: number; to: number | null }, atSeq: number): boolean {
  return entity.from <= atSeq && (entity.to === null || atSeq < entity.to)
}

function findMachine(state: LogState, id: string, atSeq: number): LogState['machines'][0] | undefined {
  return state.machines.find(m => m.id === id && isCurrent(m, atSeq))
}

function findPerson(state: LogState, id: string, atSeq: number): LogState['persons'][0] | undefined {
  return state.persons.find(p => p.id === id && isCurrent(p, atSeq))
}

function isOwner(state: LogState, personId: string, atSeq: number): boolean {
  const person = findPerson(state, personId, atSeq)
  return person !== undefined && person.role === 'owner'
}

function cloneState(state: LogState): LogState {
  return {
    team: state.team,
    teamName: state.teamName,
    seq: state.seq,
    hash: state.hash,
    retentionDays: state.retentionDays,
    deleted: state.deleted,
    recoveryKeys: { ...state.recoveryKeys },
    epochs: state.epochs.map(e => ({ ...e })),
    persons: state.persons.map(p => ({ ...p })),
    machines: state.machines.map(m => ({ ...m })),
    invites: state.invites.map(i => ({ ...i })),
    usedKeys: [...state.usedKeys],
    usedIds: [...state.usedIds]
  }
}

export async function applyRecord(
  state: LogState | null,
  r: unknown
): Promise<{ state: LogState; record: LogRecord; hash: string }> {
  // Parse and validate shape
  const outer = r as Record<string, unknown>
  if (outer === null || typeof outer !== 'object' || Array.isArray(outer)) {
    throw new Refused('invalid', 'record')
  }
  
  // Check for unknown fields (only payload, sig, machineSig allowed)
  const knownFields = ['payload', 'sig', 'machineSig']
  for (const key of Object.keys(outer)) {
    if (!knownFields.includes(key)) {
      throw new Refused('unknown_field', key)
    }
  }
  
  const { bytes, value } = readPayload(r)
  
  // Check type first to know size limit
  const type = value['type']
  if (typeof type !== 'string') {
    throw new Refused('invalid', 'type')
  }
  
  // Check for unknown type early
  const KNOWN_TYPES = ['genesis', 'invite', 'invite-revoked', 'join', 'role', 'remove', 'rekey', 'settings', 'recover', 'team-deleted']
  if (!KNOWN_TYPES.includes(type)) {
    throw new Refused('unknown_type', 'type')
  }
  
  // Check size limit based on type
  const sizeLimit = hasEpochField(type) ? RECORD_BYTES : SMALL_RECORD_BYTES
  if (bytes.length > sizeLimit) {
    throw new Refused('too_large', 'payload')
  }
  
  // Check v
  if (value['v'] !== 1) {
    if (typeof value['v'] === 'number' && value['v'] > 1) {
      throw new Refused('unknown_version', 'v')
    }
    throw new Refused('invalid', 'v')
  }
  
  // Check team_deleted
  if (state?.deleted) {
    throw new Refused('team_deleted', 'state')
  }
  
  // Check seq and prev
  const seq = value['seq']
  if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1) {
    throw new Refused('invalid', 'seq')
  }
  
  if (state === null) {
    // Must be genesis with seq 1
    if (type !== 'genesis') {
      throw new Refused('log_conflict', 'state')
    }
    if (seq !== 1) {
      throw new Refused('log_conflict', 'seq')
    }
  } else {
    // Not genesis
    if (type === 'genesis') {
      throw new Refused('log_conflict', 'type')
    }
    if (seq !== state.seq + 1) {
      throw new Refused('log_conflict', 'seq')
    }
    
    // Check prev
    const prev = value['prev']
    if (typeof prev !== 'string' || prev !== state.hash) {
      throw new Refused('log_conflict', 'prev')
    }
    
    // Check team
    const team = value['team']
    if (typeof team !== 'string' || team !== state.team) {
      throw new Refused('invalid', 'team')
    }
  }
  
  // Compute hash
  const hash = toB64(await sha256(bytes))
  
  // Now parse the full record
  const machineSig = outer['machineSig']
  
  // Validate that machineSig is only present for join and recover
  if (machineSig !== undefined && type !== 'join' && type !== 'recover') {
    throw new Refused('unknown_field', 'machineSig')
  }
  
  // Parse and apply based on type
  switch (type) {
    case 'genesis':
      return applyGenesis(value, bytes, hash, outer)
    case 'invite':
      return applyInvite(state!, value, bytes, hash, outer)
    case 'invite-revoked':
      return applyInviteRevoked(state!, value, bytes, hash, outer)
    case 'join':
      return applyJoin(state!, value, bytes, hash, outer)
    case 'role':
      return applyRole(state!, value, bytes, hash, outer)
    case 'remove':
      return applyRemove(state!, value, bytes, hash, outer)
    case 'rekey':
      return applyRekey(state!, value, bytes, hash, outer)
    case 'settings':
      return applySettings(state!, value, bytes, hash, outer)
    case 'recover':
      return applyRecover(state!, value, bytes, hash, outer)
    case 'team-deleted':
      return applyTeamDeleted(state!, value, bytes, hash, outer)
    default:
      throw new Refused('unknown_type', 'type')
  }
}

async function verifySignature(pub: string, bytes: Bytes, outer: Record<string, unknown>): Promise<void> {
  const sig = outer['sig']
  if (typeof sig !== 'string') {
    throw new Refused('unauthenticated', 'sig')
  }
  fromB64(sig, 64)
  await verifyPayload('log', pub, { payload: outer['payload'] as string, sig })
}

async function applyGenesis(
  value: Record<string, unknown>,
  bytes: Bytes,
  hash: string,
  outer: Record<string, unknown>
): Promise<{ state: LogState; record: GenesisRecord; hash: string }> {
  // Parse fields
  const obj = checkFields(value, ['v', 'type', 'seq', 'at', 'by', 'teamName', 'person', 'machine', 'retentionDays', 'recoveryKeys', 'epoch'], [])
  
  checkTime(obj['at'])
  const teamName = checkName(obj['teamName'])
  const person = checkPersonRef(obj['person'])
  const machine = checkMachineRef(obj['machine'])
  
  if (obj['retentionDays'] !== 365) {
    throw new Refused('invalid', 'retentionDays')
  }
  
  const recoveryKeys = checkRecoveryKeys(obj['recoveryKeys'])
  await checkBoxPub(recoveryKeys.box)
  await checkBoxPub(machine.box)
  
  const epoch = checkEpoch(obj['epoch'])
  
  // by must be the machine id
  if (obj['by'] !== machine.id) {
    throw new Refused('invalid', 'by')
  }
  
  // Verify signature by the new machine
  await verifySignature(machine.sign, bytes, outer)
  
  // Check epoch number is 1
  if (epoch.number !== 1) {
    throw new Refused('invalid', 'epoch.number')
  }
  
  // Check epoch wraps has exactly this machine
  if (epoch.wraps.length !== 1 || epoch.wraps[0].machine !== machine.id) {
    throw new Refused('invalid', 'epoch.wraps')
  }
  
  // Check IDs are unique
  if (person.id === machine.id) {
    throw new Refused('invalid', 'id')
  }
  
  // Check keys are unique
  const keysInRecord = [machine.sign, machine.box, recoveryKeys.sign, recoveryKeys.box]
  const keySet = new Set(keysInRecord)
  if (keySet.size !== keysInRecord.length) {
    throw new Refused('invalid', 'key')
  }
  
  // Build initial state
  const record: GenesisRecord = {
    v: 1,
    type: 'genesis',
    seq: 1,
    at: obj['at'] as string,
    by: machine.id,
    teamName,
    person,
    machine,
    retentionDays: 365,
    recoveryKeys,
    epoch
  }
  
  const state: LogState = {
    team: hash,
    teamName,
    seq: 1,
    hash,
    retentionDays: 365,
    deleted: false,
    recoveryKeys,
    epochs: [{ number: 1, seq: 1, check: epoch.check }],
    persons: [{ id: person.id, name: person.name, role: 'owner', from: 1, to: null }],
    machines: [{ id: machine.id, person: person.id, label: machine.label, sign: machine.sign, box: machine.box, invite: null, from: 1, to: null }],
    invites: [],
    usedKeys: keysInRecord,
    usedIds: [person.id, machine.id]
  }
  
  return { state, record, hash }
}

async function applyInvite(
  state: LogState,
  value: Record<string, unknown>,
  bytes: Bytes,
  hash: string,
  outer: Record<string, unknown>
): Promise<{ state: LogState; record: InviteRecord; hash: string }> {
  const kind = value['kind']
  if (kind !== 'member' && kind !== 'machine') {
    throw new Refused('invalid', 'kind')
  }
  
  const optionalPerson = kind === 'machine' ? ['person'] : []
  const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'invite', 'key', 'kind', 'expiresAt'], optionalPerson)
  
  checkTime(obj['at'])
  checkTime(obj['expiresAt'])
  fromB64(obj['invite'], 16)
  const key = checkSignPub(obj['key'])
  
  const seq = obj['seq'] as number
  const by = obj['by'] as string
  
  // Find the signer's machine
  const signerMachine = findMachine(state, by, seq - 1)
  if (!signerMachine) {
    throw new Refused('unauthenticated', 'by')
  }
  
  // Verify signature
  await verifySignature(signerMachine.sign, bytes, outer)
  
  // Check rights
  const signerPerson = findPerson(state, signerMachine.person, seq - 1)!
  
  if (kind === 'member') {
    // Only an owner can invite a member
    if (signerPerson.role !== 'owner') {
      throw new Refused('forbidden', 'kind')
    }
  } else {
    // machine invite
    const targetPersonId = obj['person'] as string
    fromB64(targetPersonId, 16)
    
    const targetPerson = findPerson(state, targetPersonId, seq - 1)
    if (!targetPerson) {
      throw new Refused('invalid', 'person')
    }
    
    // The person's own machine can invite, or an owner for a person with no machine
    if (signerPerson.id === targetPersonId) {
      // OK - person inviting their own machine
    } else if (signerPerson.role === 'owner') {
      // Owner - check that target has no machine
      const targetHasMachine = state.machines.some(m => m.person === targetPersonId && isCurrent(m, seq - 1))
      if (targetHasMachine) {
        throw new Refused('forbidden', 'person')
      }
    } else {
      throw new Refused('forbidden', 'by')
    }
  }
  
  // Check IDs and keys not seen before
  const inviteId = obj['invite'] as string
  if (state.usedIds.includes(inviteId)) {
    throw new Refused('invalid', 'invite')
  }
  if (state.usedKeys.includes(key)) {
    throw new Refused('invalid', 'key')
  }
  
  // Build record
  const record: InviteRecord = {
    v: 1,
    type: 'invite',
    team: state.team,
    seq,
    prev: obj['prev'] as string,
    at: obj['at'] as string,
    by,
    invite: inviteId,
    key,
    kind,
    expiresAt: obj['expiresAt'] as string
  }
  if (kind === 'machine') {
    record.person = obj['person'] as string
  }
  
  // Update state
  const newState = cloneState(state)
  newState.seq = seq
  newState.hash = hash
  newState.usedIds.push(inviteId)
  newState.usedKeys.push(key)
  
  const currentEpoch = newState.epochs[newState.epochs.length - 1].number
  newState.invites.push({
    id: inviteId,
    key,
    kind,
    person: kind === 'machine' ? obj['person'] as string : null,
    by: signerPerson.id,
    expiresAt: obj['expiresAt'] as string,
    epoch: currentEpoch,
    state: 'open'
  })
  
  return { state: newState, record, hash }
}

async function applyInviteRevoked(
  state: LogState,
  value: Record<string, unknown>,
  bytes: Bytes,
  hash: string,
  outer: Record<string, unknown>
): Promise<{ state: LogState; record: InviteRevokedRecord; hash: string }> {
  const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'invite'], [])
  
  checkTime(obj['at'])
  fromB64(obj['invite'], 16)
  
  const seq = obj['seq'] as number
  const by = obj['by'] as string
  const inviteId = obj['invite'] as string
  
  // Find the signer's machine
  const signerMachine = findMachine(state, by, seq - 1)
  if (!signerMachine) {
    throw new Refused('unauthenticated', 'by')
  }
  
  // Verify signature
  await verifySignature(signerMachine.sign, bytes, outer)
  
  // Find the invitation
  const invite = state.invites.find(i => i.id === inviteId)
  if (!invite) {
    throw new Refused('invite_closed', 'invite')
  }
  
  // Check invitation is open and of current epoch
  const currentEpoch = state.epochs[state.epochs.length - 1].number
  if (invite.state !== 'open' || invite.epoch !== currentEpoch) {
    throw new Refused('invite_closed', 'invite')
  }
  
  // Check rights: owner or the person who issued it
  const signerPerson = findPerson(state, signerMachine.person, seq - 1)!
  if (signerPerson.role !== 'owner' && signerPerson.id !== invite.by) {
    throw new Refused('forbidden', 'by')
  }
  
  // Build record
  const record: InviteRevokedRecord = {
    v: 1,
    type: 'invite-revoked',
    team: state.team,
    seq,
    prev: obj['prev'] as string,
    at: obj['at'] as string,
    by,
    invite: inviteId
  }
  
  // Update state
  const newState = cloneState(state)
  newState.seq = seq
  newState.hash = hash
  
  const inviteInState = newState.invites.find(i => i.id === inviteId)!
  inviteInState.state = 'revoked'
  
  return { state: newState, record, hash }
}

async function applyJoin(
  state: LogState,
  value: Record<string, unknown>,
  bytes: Bytes,
  hash: string,
  outer: Record<string, unknown>
): Promise<{ state: LogState; record: JoinRecord; hash: string }> {
  const inviteId = value['invite']
  if (typeof inviteId !== 'string') {
    throw new Refused('invalid', 'invite')
  }
  fromB64(inviteId, 16)
  
  // Find the invitation
  const invite = state.invites.find(i => i.id === inviteId)
  if (!invite) {
    throw new Refused('invite_closed', 'invite')
  }
  
  // Check invitation is open and of current epoch
  const currentEpoch = state.epochs[state.epochs.length - 1].number
  if (invite.state !== 'open') {
    throw new Refused('invite_closed', 'invite')
  }
  if (invite.epoch !== currentEpoch) {
    throw new Refused('invite_closed', 'epoch')
  }
  
  // Verify signature by invitation key
  await verifySignature(invite.key, bytes, outer)
  
  // Parse machine
  const machine = checkMachineRef(value['machine'])
  await checkBoxPub(machine.box)
  
  // Verify machineSig
  const machineSig = outer['machineSig']
  if (typeof machineSig !== 'string') {
    throw new Refused('invalid', 'machineSig')
  }
  fromB64(machineSig, 64)
  await verifyPayload('log', machine.sign, { payload: outer['payload'] as string, sig: machineSig })
  
  // Check person field presence
  const hasPerson = 'person' in value
  if (invite.kind === 'member' && !hasPerson) {
    throw new Refused('invalid', 'person')
  }
  if (invite.kind === 'machine' && hasPerson) {
    throw new Refused('invalid', 'person')
  }
  
  const seq = value['seq'] as number
  checkTime(value['at'])
  
  // Check IDs and keys not seen before
  if (state.usedIds.includes(machine.id)) {
    throw new Refused('invalid', 'machine.id')
  }
  if (state.usedKeys.includes(machine.sign) || state.usedKeys.includes(machine.box)) {
    throw new Refused('invalid', 'machine.key')
  }
  if (machine.sign === machine.box) {
    throw new Refused('invalid', 'key')
  }
  
  let personId: string
  let personName: string | undefined
  
  if (invite.kind === 'member') {
    const person = checkPersonRef(value['person'])
    personId = person.id
    personName = person.name
    
    if (state.usedIds.includes(personId)) {
      throw new Refused('invalid', 'person.id')
    }
    if (personId === machine.id) {
      throw new Refused('invalid', 'id')
    }
  } else {
    personId = invite.person!
  }
  
  // by must be the new machine id
  if (value['by'] !== machine.id) {
    throw new Refused('invalid', 'by')
  }
  
  // Build record
  const record: JoinRecord = {
    v: 1,
    type: 'join',
    team: state.team,
    seq,
    prev: value['prev'] as string,
    at: value['at'] as string,
    by: machine.id,
    invite: inviteId,
    machine
  }
  if (invite.kind === 'member') {
    record.person = { id: personId, name: personName! }
  }
  
  // Update state
  const newState = cloneState(state)
  newState.seq = seq
  newState.hash = hash
  
  if (invite.kind === 'member') {
    newState.usedIds.push(personId)
    newState.persons.push({ id: personId, name: personName!, role: 'member', from: seq, to: null })
  }
  
  newState.usedIds.push(machine.id)
  newState.usedKeys.push(machine.sign, machine.box)
  newState.machines.push({
    id: machine.id,
    person: personId,
    label: machine.label,
    sign: machine.sign,
    box: machine.box,
    invite: inviteId,
    from: seq,
    to: null
  })
  
  // Mark invitation as used
  const inviteInState = newState.invites.find(i => i.id === inviteId)!
  inviteInState.state = 'used'
  
  return { state: newState, record, hash }
}

async function applyRole(
  state: LogState,
  value: Record<string, unknown>,
  bytes: Bytes,
  hash: string,
  outer: Record<string, unknown>
): Promise<{ state: LogState; record: RoleRecord; hash: string }> {
  const hasEpoch = 'epoch' in value
  const optionalFields = hasEpoch ? ['epoch', 'recoveryKeys'] : []
  const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'person', 'role'], optionalFields)
  
  checkTime(obj['at'])
  fromB64(obj['person'], 16)
  
  const newRole = obj['role']
  if (newRole !== 'owner' && newRole !== 'member') {
    throw new Refused('invalid', 'role')
  }
  
  const seq = obj['seq'] as number
  const by = obj['by'] as string
  const targetPersonId = obj['person'] as string
  
  // Find the signer's machine
  const signerMachine = findMachine(state, by, seq - 1)
  if (!signerMachine) {
    throw new Refused('unauthenticated', 'by')
  }
  
  // Verify signature
  await verifySignature(signerMachine.sign, bytes, outer)
  
  // Check rights - only an owner can change roles
  const signerPerson = findPerson(state, signerMachine.person, seq - 1)!
  if (signerPerson.role !== 'owner') {
    throw new Refused('forbidden', 'role')
  }
  
  // Cannot change own role
  if (signerPerson.id === targetPersonId) {
    throw new Refused('forbidden', 'self')
  }
  
  // Find target person
  const targetPerson = findPerson(state, targetPersonId, seq - 1)
  if (!targetPerson) {
    throw new Refused('invalid', 'person')
  }
  
  // Check the role actually changes
  if (targetPerson.role === newRole) {
    throw new Refused('invalid', 'role')
  }
  
  // If demoting owner to member, need epoch and recoveryKeys
  if (targetPerson.role === 'owner' && newRole === 'member') {
    if (!hasEpoch) {
      throw new Refused('invalid', 'epoch')
    }
    if (!obj['recoveryKeys']) {
      throw new Refused('invalid', 'recoveryKeys')
    }
  } else {
    // Promoting member to owner - no epoch or recoveryKeys
    if (hasEpoch) {
      throw new Refused('invalid', 'epoch')
    }
  }
  
  // Build record
  const record: RoleRecord = {
    v: 1,
    type: 'role',
    team: state.team,
    seq,
    prev: obj['prev'] as string,
    at: obj['at'] as string,
    by,
    person: targetPersonId,
    role: newRole
  }
  
  // Update state
  const newState = cloneState(state)
  newState.seq = seq
  newState.hash = hash
  
  // Update the person's role
  const personInState = newState.persons.find(p => p.id === targetPersonId && isCurrent(p, seq - 1))!
  personInState.role = newRole
  
  if (hasEpoch) {
    const epoch = checkEpoch(obj['epoch'])
    const recoveryKeys = checkRecoveryKeys(obj['recoveryKeys'])
    await checkBoxPub(recoveryKeys.box)
    
    record.epoch = epoch
    record.recoveryKeys = recoveryKeys
    
    // Check keys not seen before
    if (newState.usedKeys.includes(recoveryKeys.sign) || newState.usedKeys.includes(recoveryKeys.box)) {
      throw new Refused('invalid', 'recoveryKeys')
    }
    
    // Validate epoch
    await validateNewEpoch(newState, epoch, seq)
    
    newState.recoveryKeys = recoveryKeys
    newState.usedKeys.push(recoveryKeys.sign, recoveryKeys.box)
    newState.epochs.push({ number: epoch.number, seq, check: epoch.check })
    
    // Close all open invitations
    for (const inv of newState.invites) {
      if (inv.state === 'open') {
        inv.state = 'revoked'
      }
    }
  }
  
  return { state: newState, record, hash }
}

async function validateNewEpoch(state: LogState, epoch: Epoch, seq: number): Promise<void> {
  const currentEpochNumber = state.epochs[state.epochs.length - 1].number
  
  // Check epoch number
  if (epoch.number !== currentEpochNumber + 1) {
    throw new Refused('invalid', 'epoch.number')
  }
  
  // Check wraps has exactly the remaining machines
  const remainingMachines = state.machines.filter(m => isCurrent(m, seq - 1))
  const wrapMachineIds = new Set(epoch.wraps.map(w => w.machine))
  
  if (wrapMachineIds.size !== epoch.wraps.length) {
    throw new Refused('invalid', 'wraps.duplicate')
  }
  
  for (const m of remainingMachines) {
    if (!wrapMachineIds.has(m.id)) {
      throw new Refused('invalid', 'wraps.missing')
    }
  }
  
  for (const wm of epoch.wraps) {
    const machine = remainingMachines.find(m => m.id === wm.machine)
    if (!machine) {
      throw new Refused('invalid', 'wraps.unknown')
    }
  }
}

async function applyRemove(
  state: LogState,
  value: Record<string, unknown>,
  bytes: Bytes,
  hash: string,
  outer: Record<string, unknown>
): Promise<{ state: LogState; record: RemoveRecord; hash: string }> {
  const hasRecoveryKeys = 'recoveryKeys' in value
  const optionalFields = hasRecoveryKeys ? ['recoveryKeys'] : []
  const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'persons', 'machines', 'epoch'], optionalFields)
  
  checkTime(obj['at'])
  
  if (!Array.isArray(obj['persons'])) throw new Refused('invalid', 'persons')
  if (!Array.isArray(obj['machines'])) throw new Refused('invalid', 'machines')
  
  const personsToRemove = obj['persons'] as string[]
  const machinesToRemove = obj['machines'] as string[]
  
  for (const p of personsToRemove) fromB64(p, 16)
  for (const m of machinesToRemove) fromB64(m, 16)
  
  // Check not both empty
  if (personsToRemove.length === 0 && machinesToRemove.length === 0) {
    throw new Refused('invalid', 'empty')
  }
  
  // Check no duplicates
  if (new Set(personsToRemove).size !== personsToRemove.length) {
    throw new Refused('invalid', 'persons.duplicate')
  }
  if (new Set(machinesToRemove).size !== machinesToRemove.length) {
    throw new Refused('invalid', 'machines.duplicate')
  }
  
  const seq = obj['seq'] as number
  const by = obj['by'] as string
  
  // Find the signer's machine
  const signerMachine = findMachine(state, by, seq - 1)
  if (!signerMachine) {
    throw new Refused('unauthenticated', 'by')
  }
  
  // Verify signature
  await verifySignature(signerMachine.sign, bytes, outer)
  
  const signerPerson = findPerson(state, signerMachine.person, seq - 1)!
  
  // Check rights for removing others
  for (const pid of personsToRemove) {
    if (pid === signerPerson.id) {
      throw new Refused('forbidden', 'self')
    }
    const person = findPerson(state, pid, seq - 1)
    if (!person) {
      throw new Refused('invalid', 'persons.unknown')
    }
    if (signerPerson.role !== 'owner') {
      throw new Refused('forbidden', 'persons')
    }
  }
  
  // Check machines to remove
  for (const mid of machinesToRemove) {
    if (mid === by) {
      throw new Refused('forbidden', 'self')
    }
    const machine = findMachine(state, mid, seq - 1)
    if (!machine) {
      throw new Refused('invalid', 'machines.unknown')
    }
    // A person can remove their own machines, an owner can remove anyone's
    if (machine.person !== signerPerson.id && signerPerson.role !== 'owner') {
      throw new Refused('forbidden', 'machines')
    }
    // Check machine is not listed beside its removed person
    if (personsToRemove.includes(machine.person)) {
      throw new Refused('invalid', 'machines.person')
    }
  }
  
  // Check recoveryKeys requirement
  const removingOwner = personsToRemove.some(pid => {
    const person = findPerson(state, pid, seq - 1)!
    return person.role === 'owner'
  })
  if (removingOwner !== hasRecoveryKeys) {
    throw new Refused('invalid', 'recoveryKeys')
  }
  
  // Build record
  const epoch = checkEpoch(obj['epoch'])
  
  const record: RemoveRecord = {
    v: 1,
    type: 'remove',
    team: state.team,
    seq,
    prev: obj['prev'] as string,
    at: obj['at'] as string,
    by,
    persons: personsToRemove,
    machines: machinesToRemove,
    epoch
  }
  
  // Update state
  const newState = cloneState(state)
  newState.seq = seq
  newState.hash = hash
  
  // Mark persons and their machines as removed
  for (const pid of personsToRemove) {
    const person = newState.persons.find(p => p.id === pid && isCurrent(p, seq - 1))!
    person.to = seq
    for (const m of newState.machines) {
      if (m.person === pid && isCurrent(m, seq - 1)) {
        m.to = seq
      }
    }
  }
  
  // Mark specific machines as removed
  for (const mid of machinesToRemove) {
    const machine = newState.machines.find(m => m.id === mid && isCurrent(m, seq - 1))!
    machine.to = seq
  }
  
  // Validate epoch - wraps must be for remaining machines
  const remainingMachines = newState.machines.filter(m => isCurrent(m, seq))
  const wrapMachineIds = new Set(epoch.wraps.map(w => w.machine))
  
  if (wrapMachineIds.size !== epoch.wraps.length) {
    throw new Refused('invalid', 'wraps.duplicate')
  }
  
  for (const m of remainingMachines) {
    if (!wrapMachineIds.has(m.id)) {
      throw new Refused('invalid', 'wraps.missing')
    }
  }
  
  for (const wm of epoch.wraps) {
    if (!remainingMachines.some(m => m.id === wm.machine)) {
      throw new Refused('invalid', 'wraps.unknown')
    }
  }
  
  // Check epoch number
  const currentEpochNumber = newState.epochs[newState.epochs.length - 1].number
  if (epoch.number !== currentEpochNumber + 1) {
    throw new Refused('invalid', 'epoch.number')
  }
  
  newState.epochs.push({ number: epoch.number, seq, check: epoch.check })
  
  if (hasRecoveryKeys) {
    const recoveryKeys = checkRecoveryKeys(obj['recoveryKeys'])
    await checkBoxPub(recoveryKeys.box)
    record.recoveryKeys = recoveryKeys
    
    if (newState.usedKeys.includes(recoveryKeys.sign) || newState.usedKeys.includes(recoveryKeys.box)) {
      throw new Refused('invalid', 'recoveryKeys')
    }
    
    newState.recoveryKeys = recoveryKeys
    newState.usedKeys.push(recoveryKeys.sign, recoveryKeys.box)
  }
  
  // Close all open invitations
  for (const inv of newState.invites) {
    if (inv.state === 'open') {
      inv.state = 'revoked'
    }
  }
  
  return { state: newState, record, hash }
}

async function applyRekey(
  state: LogState,
  value: Record<string, unknown>,
  bytes: Bytes,
  hash: string,
  outer: Record<string, unknown>
): Promise<{ state: LogState; record: RekeyRecord; hash: string }> {
  const hasRecoveryKeys = 'recoveryKeys' in value
  const optionalFields = hasRecoveryKeys ? ['recoveryKeys'] : []
  const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'epoch'], optionalFields)
  
  checkTime(obj['at'])
  
  const seq = obj['seq'] as number
  const by = obj['by'] as string
  
  // Find the signer's machine
  const signerMachine = findMachine(state, by, seq - 1)
  if (!signerMachine) {
    throw new Refused('unauthenticated', 'by')
  }
  
  // Verify signature
  await verifySignature(signerMachine.sign, bytes, outer)
  
  // Check rights - only an owner
  const signerPerson = findPerson(state, signerMachine.person, seq - 1)!
  if (signerPerson.role !== 'owner') {
    throw new Refused('forbidden', 'role')
  }
  
  const epoch = checkEpoch(obj['epoch'])
  
  // Build record
  const record: RekeyRecord = {
    v: 1,
    type: 'rekey',
    team: state.team,
    seq,
    prev: obj['prev'] as string,
    at: obj['at'] as string,
    by,
    epoch
  }
  
  // Update state
  const newState = cloneState(state)
  newState.seq = seq
  newState.hash = hash
  
  // Validate epoch
  await validateNewEpoch(newState, epoch, seq)
  
  newState.epochs.push({ number: epoch.number, seq, check: epoch.check })
  
  if (hasRecoveryKeys) {
    const recoveryKeys = checkRecoveryKeys(obj['recoveryKeys'])
    await checkBoxPub(recoveryKeys.box)
    record.recoveryKeys = recoveryKeys
    
    if (newState.usedKeys.includes(recoveryKeys.sign) || newState.usedKeys.includes(recoveryKeys.box)) {
      throw new Refused('invalid', 'recoveryKeys')
    }
    
    newState.recoveryKeys = recoveryKeys
    newState.usedKeys.push(recoveryKeys.sign, recoveryKeys.box)
  }
  
  // Close all open invitations
  for (const inv of newState.invites) {
    if (inv.state === 'open') {
      inv.state = 'revoked'
    }
  }
  
  return { state: newState, record, hash }
}

async function applySettings(
  state: LogState,
  value: Record<string, unknown>,
  bytes: Bytes,
  hash: string,
  outer: Record<string, unknown>
): Promise<{ state: LogState; record: SettingsRecord; hash: string }> {
  const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'retentionDays'], [])
  
  checkTime(obj['at'])
  
  const rd = obj['retentionDays']
  if (rd !== null) {
    if (typeof rd !== 'number' || !Number.isInteger(rd) || rd < RETENTION_MIN || rd > RETENTION_MAX) {
      throw new Refused('invalid', 'retentionDays')
    }
  }
  
  const seq = obj['seq'] as number
  const by = obj['by'] as string
  
  // Find the signer's machine
  const signerMachine = findMachine(state, by, seq - 1)
  if (!signerMachine) {
    throw new Refused('unauthenticated', 'by')
  }
  
  // Verify signature
  await verifySignature(signerMachine.sign, bytes, outer)
  
  // Check rights - only an owner
  const signerPerson = findPerson(state, signerMachine.person, seq - 1)!
  if (signerPerson.role !== 'owner') {
    throw new Refused('forbidden', 'role')
  }
  
  // Build record
  const record: SettingsRecord = {
    v: 1,
    type: 'settings',
    team: state.team,
    seq,
    prev: obj['prev'] as string,
    at: obj['at'] as string,
    by,
    retentionDays: rd as number | null
  }
  
  // Update state
  const newState = cloneState(state)
  newState.seq = seq
  newState.hash = hash
  newState.retentionDays = rd as number | null
  
  return { state: newState, record, hash }
}

async function applyRecover(
  state: LogState,
  value: Record<string, unknown>,
  bytes: Bytes,
  hash: string,
  outer: Record<string, unknown>
): Promise<{ state: LogState; record: RecoverRecord; hash: string }> {
  const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by', 'person', 'machine', 'machines', 'recoveryKeys', 'epoch'], [])
  
  checkTime(obj['at'])
  fromB64(obj['person'], 16)
  
  const personId = obj['person'] as string
  const machine = checkMachineRef(obj['machine'])
  await checkBoxPub(machine.box)
  
  if (!Array.isArray(obj['machines'])) throw new Refused('invalid', 'machines')
  for (const m of obj['machines']) fromB64(m, 16)
  
  const machinesToRemove = obj['machines'] as string[]
  const recoveryKeys = checkRecoveryKeys(obj['recoveryKeys'])
  await checkBoxPub(recoveryKeys.box)
  const epoch = checkEpoch(obj['epoch'])
  
  const seq = obj['seq'] as number
  const by = obj['by'] as string
  
  // by must be the new machine
  if (by !== machine.id) {
    throw new Refused('invalid', 'by')
  }
  
  // Verify signature by recovery key
  await verifySignature(state.recoveryKeys.sign, bytes, outer)
  
  // Verify machineSig
  const machineSig = outer['machineSig']
  if (typeof machineSig !== 'string') {
    throw new Refused('invalid', 'machineSig')
  }
  fromB64(machineSig, 64)
  await verifyPayload('log', machine.sign, { payload: outer['payload'] as string, sig: machineSig })
  
  // Find the person
  const person = findPerson(state, personId, seq - 1)
  if (!person) {
    throw new Refused('invalid', 'person')
  }
  if (person.role !== 'owner') {
    throw new Refused('forbidden', 'person')
  }
  
  // Check machines list contains all existing machines of this person
  const existingMachines = state.machines.filter(m => m.person === personId && isCurrent(m, seq - 1))
  for (const em of existingMachines) {
    if (!machinesToRemove.includes(em.id)) {
      throw new Refused('invalid', 'machines.missing')
    }
  }
  for (const mid of machinesToRemove) {
    if (!existingMachines.some(m => m.id === mid)) {
      throw new Refused('invalid', 'machines.unknown')
    }
  }
  
  // Check new IDs and keys not seen
  if (state.usedIds.includes(machine.id)) {
    throw new Refused('invalid', 'machine.id')
  }
  if (state.usedKeys.includes(machine.sign) || state.usedKeys.includes(machine.box)) {
    throw new Refused('invalid', 'machine.key')
  }
  if (machine.sign === machine.box) {
    throw new Refused('invalid', 'key')
  }
  if (state.usedKeys.includes(recoveryKeys.sign) || state.usedKeys.includes(recoveryKeys.box)) {
    throw new Refused('invalid', 'recoveryKeys')
  }
  
  // Build record
  const record: RecoverRecord = {
    v: 1,
    type: 'recover',
    team: state.team,
    seq,
    prev: obj['prev'] as string,
    at: obj['at'] as string,
    by: machine.id,
    person: personId,
    machine,
    machines: machinesToRemove,
    recoveryKeys,
    epoch
  }
  
  // Update state
  const newState = cloneState(state)
  newState.seq = seq
  newState.hash = hash
  
  // Remove old machines
  for (const mid of machinesToRemove) {
    const m = newState.machines.find(m => m.id === mid && isCurrent(m, seq - 1))!
    m.to = seq
  }
  
  // Add new machine
  newState.usedIds.push(machine.id)
  newState.usedKeys.push(machine.sign, machine.box, recoveryKeys.sign, recoveryKeys.box)
  newState.machines.push({
    id: machine.id,
    person: personId,
    label: machine.label,
    sign: machine.sign,
    box: machine.box,
    invite: null,
    from: seq,
    to: null
  })
  
  // Update recovery keys
  newState.recoveryKeys = recoveryKeys
  
  // Validate and add epoch
  const currentEpochNumber = newState.epochs[newState.epochs.length - 1].number
  if (epoch.number !== currentEpochNumber + 1) {
    throw new Refused('invalid', 'epoch.number')
  }
  
  // Check wraps include the new machine
  const remainingMachines = newState.machines.filter(m => isCurrent(m, seq))
  const wrapMachineIds = new Set(epoch.wraps.map(w => w.machine))
  
  if (wrapMachineIds.size !== epoch.wraps.length) {
    throw new Refused('invalid', 'wraps.duplicate')
  }
  
  for (const m of remainingMachines) {
    if (!wrapMachineIds.has(m.id)) {
      throw new Refused('invalid', 'wraps.missing')
    }
  }
  
  for (const wm of epoch.wraps) {
    if (!remainingMachines.some(m => m.id === wm.machine)) {
      throw new Refused('invalid', 'wraps.unknown')
    }
  }
  
  newState.epochs.push({ number: epoch.number, seq, check: epoch.check })
  
  // Close all open invitations
  for (const inv of newState.invites) {
    if (inv.state === 'open') {
      inv.state = 'revoked'
    }
  }
  
  return { state: newState, record, hash }
}

async function applyTeamDeleted(
  state: LogState,
  value: Record<string, unknown>,
  bytes: Bytes,
  hash: string,
  outer: Record<string, unknown>
): Promise<{ state: LogState; record: TeamDeletedRecord; hash: string }> {
  const obj = checkFields(value, ['v', 'type', 'team', 'seq', 'prev', 'at', 'by'], [])
  
  checkTime(obj['at'])
  
  const seq = obj['seq'] as number
  const by = obj['by'] as string
  
  // Find the signer's machine
  const signerMachine = findMachine(state, by, seq - 1)
  if (!signerMachine) {
    throw new Refused('unauthenticated', 'by')
  }
  
  // Verify signature
  await verifySignature(signerMachine.sign, bytes, outer)
  
  // Check rights - only an owner
  const signerPerson = findPerson(state, signerMachine.person, seq - 1)!
  if (signerPerson.role !== 'owner') {
    throw new Refused('forbidden', 'role')
  }
  
  // Build record
  const record: TeamDeletedRecord = {
    v: 1,
    type: 'team-deleted',
    team: state.team,
    seq,
    prev: obj['prev'] as string,
    at: obj['at'] as string,
    by
  }
  
  // Update state
  const newState = cloneState(state)
  newState.seq = seq
  newState.hash = hash
  newState.deleted = true
  
  return { state: newState, record, hash }
}

export function openInvites(s: LogState): LogState['invites'] {
  const currentEpoch = s.epochs[s.epochs.length - 1]?.number ?? 0
  return s.invites.filter(inv => inv.state === 'open' && inv.epoch === currentEpoch)
}
