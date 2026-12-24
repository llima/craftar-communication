// Epoch creation and opening

import { type Bytes } from './bytes'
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

export async function makeEpoch(p: MakeEpochParams): Promise<Epoch> {
  // Calculate check for the new key
  const check = await keyCheck(p.key, p.number)
  
  // Build wraps for each machine
  const wraps: ({ machine: string } & BoxWrap)[] = []
  for (const m of p.machines) {
    const machineAad = aad.machine(p.team, p.number, m.id)
    const eph = p.random(32)
    const nonce = p.random(12)
    const wrap = await wrapForBox(m.box, p.key, machineAad, eph, nonce)
    wraps.push({ machine: m.id, ...wrap })
  }
  
  // Build recovery wrap - all keys packed together
  const recoveryAad = aad.recovery(p.team, p.number)
  const keyList = packKeys(p.keys)
  const recoveryEph = p.random(32)
  const recoveryNonce = p.random(12)
  const recoveryWrap = await wrapForBox(p.recoveryBox, keyList, recoveryAad, recoveryEph, recoveryNonce)
  
  return {
    number: p.number,
    check,
    wraps,
    recoveryWrap
  }
}

export async function openEpoch(
  own: BoxKey,
  machine: string,
  team: string | 'genesis',
  e: Epoch
): Promise<Bytes | null> {
  // Find the wrap for this machine
  const wrap = e.wraps.find(w => w.machine === machine)
  if (!wrap) {
    return null
  }
  
  // Build AAD and try to open
  const machineAad = aad.machine(team, e.number, machine)
  try {
    const key = await openBox(own, wrap, machineAad)
    return key
  } catch {
    return null
  }
}

export async function openRecovery(
  first20: Uint8Array,
  team: string | 'genesis',
  e: Epoch,
  checks: string[]
): Promise<(Bytes | null)[]> {
  // Derive recovery keys from the first 20 bytes
  const rk = await recoveryKeys(first20)
  
  // Build AAD and try to open
  const recoveryAad = aad.recovery(team, e.number)
  try {
    const keyList = await openBox(rk.box, e.recoveryWrap, recoveryAad)
    return unpackKeys(keyList, checks)
  } catch {
    // If opening fails, return all nulls
    return checks.map(() => null)
  }
}
