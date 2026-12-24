// Epoch creation and opening

import { Refused } from './refused'
import { isWhole, type Bytes } from './bytes'
import { type BoxKey } from './crypto'
import { type Epoch } from './log'
import { keyCheck, wrapForBox, openBox, packKeys, unpackKeys, aad, recoveryKeys, type BoxWrap } from './keys'

export type MakeEpochParams = {
  team: string | 'genesis'
  number: number
  key: Bytes
  keys: (Bytes | null)[]
  machines: { id: string; box: string }[]
  recoveryBox: string
  random: (n: number) => Bytes
}

// The first epoch is always the genesis one, whose hash is the team's id: its wraps name the word in the id's place
const placeOf = (team: string, number: number) => number === 1 ? 'genesis' : team

export async function makeEpoch(p: MakeEpochParams): Promise<Epoch> {
  // Validate before drawing random
  if (!isWhole(p.number, 1)) {
    throw new Refused('invalid', 'number')
  }
  // Only the first epoch is made before the team has its id: a wrap that names the word later opens for nobody
  if (p.team === 'genesis' && p.number !== 1) {
    throw new Refused('invalid', 'team')
  }
  if (p.keys.length !== p.number - 1) {
    throw new Refused('invalid', 'keys')
  }
  if (p.key.length !== 32) {
    throw new Refused('invalid', 'key')
  }
  for (const k of p.keys) {
    if (k !== null && k.length !== 32) {
      throw new Refused('invalid', 'key')
    }
  }

  const check = await keyCheck(p.key, p.number)
  const place = placeOf(p.team, p.number)

  const wraps: ({ machine: string } & BoxWrap)[] = []
  for (const m of p.machines) {
    const machineAad = aad.machine(place, p.number, m.id)
    const eph = p.random(32)
    const nonce = p.random(12)
    const wrap = await wrapForBox(m.box, p.key, machineAad, eph, nonce)
    wraps.push({ machine: m.id, ...wrap })
  }

  const recoveryAad = aad.recovery(place, p.number)
  const allKeys = [...p.keys, p.key]
  const keyList = packKeys(allKeys)
  const recoveryEph = p.random(32)
  const recoveryNonce = p.random(12)
  const recoveryWrap = await wrapForBox(p.recoveryBox, keyList, recoveryAad, recoveryEph, recoveryNonce)

  return { number: p.number, check, wraps, recoveryWrap }
}

export async function openEpoch(
  own: BoxKey,
  machine: string,
  team: string | 'genesis',
  e: Epoch
): Promise<Bytes | null> {
  const wrap = e.wraps.find(w => w.machine === machine)
  if (!wrap) return null

  const machineAad = aad.machine(placeOf(team, e.number), e.number, machine)
  try {
    const key = await openBox(own, wrap, machineAad)
    if (key.length !== 32) return null
    const check = await keyCheck(key, e.number)
    if (check !== e.check) return null
    return key
  } catch (err) {
    if (err instanceof Refused) return null
    throw err
  }
}

// Every key up to that epoch, null where it was not held. `checks` may be the whole log's
export async function openRecovery(
  first20: Uint8Array,
  team: string | 'genesis',
  e: Epoch,
  checks: string[]
): Promise<(Bytes | null)[]> {
  const rk = await recoveryKeys(first20)
  const upTo = checks.slice(0, e.number)
  const recoveryAad = aad.recovery(placeOf(team, e.number), e.number)
  try {
    const keyList = await openBox(rk.box, e.recoveryWrap, recoveryAad)
    return await unpackKeys(keyList, upTo)
  } catch (err) {
    if (err instanceof Refused) return upTo.map(() => null)
    throw err
  }
}
