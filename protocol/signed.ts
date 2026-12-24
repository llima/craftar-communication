// Signed payloads

import { Refused } from './refused'
import { toB64, fromB64, utf8, readJson, type Bytes } from './bytes'
import { verify, type SignKey } from './crypto'

export type Signed = { payload: string; sig: string }
export type Kind = 'log' | 'message' | 'auth'

const PREFIX = 'craftar-communication/v1/'

export async function signPayload(
  kind: Kind,
  key: SignKey,
  payload: unknown
): Promise<Signed> {
  const payloadBytes = utf8(JSON.stringify(payload))
  const payloadB64 = toB64(payloadBytes)
  const data = utf8(`${PREFIX}${kind}\n`)
  const toSign = new Uint8Array(data.length + payloadBytes.length)
  toSign.set(data, 0)
  toSign.set(payloadBytes, data.length)
  const sig = await key.sign(toSign)
  return { payload: payloadB64, sig: toB64(sig) }
}

export async function verifyPayload(
  kind: Kind,
  pub: string,
  s: Signed
): Promise<void> {
  const payloadBytes = fromB64(s.payload)
  const sigBytes = fromB64(s.sig, 64)
  const prefix = utf8(`${PREFIX}${kind}\n`)
  const data = new Uint8Array(prefix.length + payloadBytes.length)
  data.set(prefix, 0)
  data.set(payloadBytes, prefix.length)
  
  const valid = await verify(pub, sigBytes, data)
  if (!valid) {
    throw new Refused('unauthenticated', 'sig')
  }
}

export function readPayload(s: unknown): { bytes: Bytes; value: Record<string, unknown> } {
  if (s === null || typeof s !== 'object') {
    throw new Refused('invalid', 'signed')
  }
  
  const obj = s as Record<string, unknown>
  if (typeof obj['payload'] !== 'string') {
    throw new Refused('invalid', 'payload')
  }
  if (typeof obj['sig'] !== 'string') {
    throw new Refused('invalid', 'sig')
  }
  
  const bytes = fromB64(obj['payload'])
  const value = readJson(bytes)
  
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Refused('invalid', 'payload')
  }
  
  return { bytes, value: value as Record<string, unknown> }
}
