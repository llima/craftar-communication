// Signed payloads

import { Refused } from './refused'
import { toB64, fromB64, utf8, concat, readJson, type Bytes } from './bytes'
import { checkFields } from './text'
import { verify, type SignKey, PREFIX } from './crypto'

export type Signed = { payload: string; sig: string }
export type Kind = 'log' | 'message' | 'auth'

export async function signPayload(
  kind: Kind,
  key: SignKey,
  payload: unknown
): Promise<Signed> {
  const payloadBytes = utf8(JSON.stringify(payload))
  const payloadB64 = toB64(payloadBytes)
  const sig = await key.sign(concat(utf8(`${PREFIX}${kind}\n`), payloadBytes))
  return { payload: payloadB64, sig: toB64(sig) }
}

export async function verifyPayload(
  kind: Kind,
  pub: string,
  s: Signed
): Promise<void> {
  const payloadBytes = fromB64(s.payload)
  const sigBytes = fromB64(s.sig, 64)
  const data = concat(utf8(`${PREFIX}${kind}\n`), payloadBytes)

  const valid = await verify(pub, sigBytes, data)
  if (!valid) {
    throw new Refused('unauthenticated', 'sig')
  }
}

export function readPayload(s: unknown, max = Infinity): { bytes: Bytes; value: Record<string, unknown> } {
  const obj = checkFields(s, ['payload', 'sig'], [])

  const bytes = fromB64(obj['payload'])
  fromB64(obj['sig'], 64)  // validate sig length
  if (bytes.length > max) throw new Refused('too_large', 'payload')

  const value = readJson(bytes)

  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Refused('invalid', 'payload')
  }

  return { bytes, value: value as Record<string, unknown> }
}
