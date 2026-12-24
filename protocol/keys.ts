// Key derivation and wrapping

import { Refused } from './refused'
import { toB64, fromB64, type Bytes } from './bytes'
import { hkdf, seal, open, boxKey, type BoxKey, type SignKey, signKey, PREFIX } from './crypto'

export type Wrap = { nonce: string; ct: string }
export type BoxWrap = { eph: string; nonce: string; ct: string }

export async function keyCheck(k: Uint8Array, epoch: number): Promise<string> {
  const salt = new TextEncoder().encode(String(epoch))
  const check = await hkdf(k, salt, 'key-check')
  return toB64(check)
}

export async function messageKey(k: Uint8Array, id: string): Promise<Bytes> {
  const salt = fromB64(id)
  return hkdf(k, salt, 'message')
}

export async function inviteKeys(
  secret: Uint8Array,
  team: string
): Promise<{ sign: SignKey; wrap: Bytes }> {
  const salt = fromB64(team)
  const signSeed = await hkdf(secret, salt, 'invite-sign')
  const wrapKey = await hkdf(secret, salt, 'invite-wrap')
  const sign = await signKey(signSeed)
  return { sign, wrap: wrapKey }
}

export async function recoveryKeys(
  first20: Uint8Array
): Promise<{ sign: SignKey; box: BoxKey }> {
  const emptySalt = new Uint8Array(0)
  const signSeed = await hkdf(first20, emptySalt, 'recovery-sign')
  const boxSecret = await hkdf(first20, emptySalt, 'recovery-box')
  const sign = await signKey(signSeed)
  const box = await boxKey(boxSecret)
  return { sign, box }
}

export async function wrapForBox(
  to: string,
  plain: Uint8Array,
  aad: string,
  eph: Uint8Array,
  nonce: Uint8Array
): Promise<BoxWrap> {
  const ephKey = await boxKey(eph)
  const shared = await ephKey.agree(to)
  const salt = new Uint8Array(64)
  const ephPubRaw = fromB64(ephKey.pub)
  const toRaw = fromB64(to)
  salt.set(ephPubRaw, 0)
  salt.set(toRaw, 32)
  const wrapKey = await hkdf(shared, salt, 'box-wrap')
  const ct = await seal(wrapKey, nonce, plain, aad)
  return { eph: ephKey.pub, nonce: toB64(nonce), ct: toB64(ct) }
}

export async function openBox(own: BoxKey, w: BoxWrap, aad: string): Promise<Bytes> {
  const ephRaw = fromB64(w.eph, 32)
  const nonceRaw = fromB64(w.nonce, 12)
  const ctRaw = fromB64(w.ct)
  const shared = await own.agree(w.eph)
  const ownPubRaw = fromB64(own.pub, 32)
  const salt = new Uint8Array(64)
  salt.set(ephRaw, 0)
  salt.set(ownPubRaw, 32)
  const wrapKey = await hkdf(shared, salt, 'box-wrap')
  return open(wrapKey, nonceRaw, ctRaw, aad)
}

export const aad = {
  machine(team: string, epoch: number, machine: string): string {
    return `${PREFIX}machine-wrap\n${team}\n${epoch}\n${machine}`
  },
  recovery(team: string, epoch: number): string {
    return `${PREFIX}recovery-wrap\n${team}\n${epoch}`
  },
  invite(team: string, invite: string, epoch: number): string {
    return `${PREFIX}invite-wrap\n${team}\n${invite}\n${epoch}`
  },
  message(m: MessageHeader): string {
    return `${PREFIX}message\n${m.team}\n${m.id}\n${m.conversation}\n${m.from.person}\n${m.from.machine}\n${m.to}\n${m.epoch}`
  }
}

export type MessageHeader = {
  team: string
  id: string
  conversation: string
  from: { person: string; machine: string }
  to: string
  epoch: number
}

export function packKeys(keys: (Bytes | null)[]): Bytes {
  const result = new Uint8Array(keys.length * 32)
  for (let i = 0; i < keys.length; i++) {
    if (keys[i]) {
      result.set(keys[i]!, i * 32)
    }
    // null keys stay as zeros
  }
  return result as Bytes
}

export async function unpackKeys(
  b: Uint8Array,
  checks: string[]
): Promise<(Bytes | null)[]> {
  if (b.length !== checks.length * 32) {
    throw new Refused('invalid', 'keys')
  }
  
  const keys: (Bytes | null)[] = []
  for (let i = 0; i < checks.length; i++) {
    const k = b.slice(i * 32, (i + 1) * 32) as Bytes
    // Check if all zeros
    let allZero = true
    for (let j = 0; j < 32; j++) {
      if (k[j] !== 0) {
        allZero = false
        break
      }
    }
    if (allZero) {
      keys.push(null)
    } else {
      const check = await keyCheck(k, i + 1)
      if (check === checks[i]) {
        keys.push(k)
      } else {
        keys.push(null)
      }
    }
  }
  return keys
}

export { type SignKey, type BoxKey }
