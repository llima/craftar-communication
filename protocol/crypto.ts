// Cryptographic primitives over WebCrypto
// The only file that touches crypto.subtle

import { Refused } from './refused'
import { concat, toB64, fromB64, utf8, type Bytes } from './bytes'

export const PREFIX = 'craftar-communication/v1/'

// p = 2^255 - 19
const P = (BigInt(1) << BigInt(255)) - BigInt(19)

// d = -121665/121666 mod p
const D = BigInt('0x52036cee2b6ffe738cc740797779e89800700a4d4141d8ab75eb4dca135978a3')

// The five small order y values
const SMALL_ORDER_Y = [
  BigInt(0),
  BigInt(1),
  P - BigInt(1),
  BigInt('0x05fc536d880238b13933c6d305acdf' + 'd5f098eff289f4c345b027b2c28f95e826'),
  BigInt('0x7a03ac9277fdc74ec6cc392cfa53202a' + '0f67100d760b3cba4fd84d3d706a17c7')
]

// Narrow interface for crypto.subtle
interface NarrowSubtle {
  digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>
  importKey(
    format: string,
    keyData: Uint8Array,
    algorithm: { name: string; hash?: string } | string,
    extractable: boolean,
    keyUsages: string[]
  ): Promise<NarrowKey>
  exportKey(format: string, key: NarrowKey): Promise<{ x?: string }>
  deriveBits(
    algorithm: { name: string; hash?: string; salt?: Uint8Array; info?: Uint8Array; public?: NarrowKey },
    baseKey: NarrowKey,
    length: number
  ): Promise<ArrayBuffer>
  encrypt(
    algorithm: { name: string; iv: Uint8Array; additionalData?: Uint8Array; tagLength?: number },
    key: NarrowKey,
    data: Uint8Array
  ): Promise<ArrayBuffer>
  decrypt(
    algorithm: { name: string; iv: Uint8Array; additionalData?: Uint8Array; tagLength?: number },
    key: NarrowKey,
    data: Uint8Array
  ): Promise<ArrayBuffer>
  sign(algorithm: string, key: NarrowKey, data: Uint8Array): Promise<ArrayBuffer>
  verify(algorithm: string, key: NarrowKey, signature: Uint8Array, data: Uint8Array): Promise<boolean>
}

interface NarrowKey {}

interface NarrowCrypto {
  subtle: NarrowSubtle
  getRandomValues(array: Uint8Array): Uint8Array
}

const c = crypto as unknown as NarrowCrypto

// PKCS#8 prefixes for importing raw seeds
const ED25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20
])
const X25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20
])

const ED25519_SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00
])
const X25519_SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00
])

export function randomBytes(n: number): Bytes {
  const buf = new Uint8Array(n)
  c.getRandomValues(buf)
  return buf as Bytes
}

export async function sha256(b: Uint8Array): Promise<Bytes> {
  const hash = await c.subtle.digest('SHA-256', b)
  return new Uint8Array(hash) as Bytes
}

export async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: string): Promise<Bytes> {
  const fullInfo = PREFIX + info
  const key = await c.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  const bits = await c.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: salt.length ? salt : new Uint8Array(32),
      info: utf8(fullInfo)
    },
    key,
    256
  )
  return new Uint8Array(bits) as Bytes
}

export async function seal(
  key: Uint8Array,
  nonce: Uint8Array,
  plain: Uint8Array,
  aad: string
): Promise<Bytes> {
  const aesKey = await c.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt'])
  const ct = await c.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: nonce,
      additionalData: utf8(aad),
      tagLength: 128
    },
    aesKey,
    plain
  )
  return new Uint8Array(ct) as Bytes
}

export async function open(
  key: Uint8Array,
  nonce: Uint8Array,
  ct: Uint8Array,
  aad: string
): Promise<Bytes> {
  try {
    const aesKey = await c.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt'])
    const plain = await c.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: nonce,
        additionalData: utf8(aad),
        tagLength: 128
      },
      aesKey,
      ct
    )
    return new Uint8Array(plain) as Bytes
  } catch {
    throw new Refused('invalid', 'ct')
  }
}

// The algorithm ignores the top bit and reduces a larger number, so only this form is taken: one key, one spelling
export function readBoxPub(s: unknown): Bytes {
  const raw = fromB64(s, 32)
  // p in these bytes is ed, then thirty ff, then 7f; and this runs for every wrap of a record nobody has verified yet
  const fromP = raw[0] >= 0xed && raw[31] === 0x7f && raw.subarray(1, 31).every(b => b === 0xff)
  if (raw[31] > 0x7f || fromP) throw new Refused('invalid', 'box')
  return raw
}

export type SignKey = { pub: string; sign(data: Uint8Array): Promise<Bytes> }
export type BoxKey = { pub: string; agree(pub: string): Promise<Bytes> }

export async function signKey(seed: Uint8Array): Promise<SignKey> {
  const pkcs8 = concat(ED25519_PKCS8_PREFIX, seed)
  // Import extractable to read the public key
  const extractable = await c.subtle.importKey('pkcs8', pkcs8, 'Ed25519', true, ['sign'])
  const jwk = await c.subtle.exportKey('jwk', extractable)
  const pub = jwk.x!
  // Import again NOT extractable for signing
  const privateKey = await c.subtle.importKey('pkcs8', pkcs8, 'Ed25519', false, ['sign'])

  return {
    pub,
    async sign(data: Uint8Array): Promise<Bytes> {
      const sig = await c.subtle.sign('Ed25519', privateKey, data)
      return new Uint8Array(sig) as Bytes
    }
  }
}

export async function boxKey(secret: Uint8Array): Promise<BoxKey> {
  const pkcs8 = concat(X25519_PKCS8_PREFIX, secret)
  // Import extractable to read the public key
  const extractable = await c.subtle.importKey('pkcs8', pkcs8, { name: 'X25519' }, true, ['deriveBits'])
  const jwk = await c.subtle.exportKey('jwk', extractable)
  const pub = jwk.x!
  // Import again NOT extractable for derivation
  const privateKey = await c.subtle.importKey('pkcs8', pkcs8, { name: 'X25519' }, false, ['deriveBits'])

  return {
    pub,
    async agree(theirPub: string): Promise<Bytes> {
      const spki = concat(X25519_SPKI_PREFIX, readBoxPub(theirPub))
      let theirPublicKey: NarrowKey
      try {
        theirPublicKey = await c.subtle.importKey('spki', spki, { name: 'X25519' }, false, [])
      } catch {
        throw new Refused('invalid', 'box')
      }
      try {
        const bits = await c.subtle.deriveBits(
          { name: 'X25519', public: theirPublicKey },
          privateKey,
          256
        )
        return new Uint8Array(bits) as Bytes
      } catch {
        // All zero shared secret makes deriveBits throw
        throw new Refused('invalid', 'box')
      }
    }
  }
}

export async function verify(
  pub: string,
  sig: Uint8Array,
  data: Uint8Array
): Promise<boolean> {
  try {
    const pubRaw = fromB64(pub, 32)
    const spki = concat(ED25519_SPKI_PREFIX, pubRaw)
    const publicKey = await c.subtle.importKey('spki', spki, 'Ed25519', false, ['verify'])
    return await c.subtle.verify('Ed25519', publicKey, sig, data)
  } catch {
    return false
  }
}

function bytesToBigInt(b: Uint8Array): bigint {
  let result = BigInt(0)
  for (let i = b.length - 1; i >= 0; i--) {
    result = (result << BigInt(8)) | BigInt(b[i])
  }
  return result
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = BigInt(1)
  base = base % mod
  while (exp > BigInt(0)) {
    if (exp % BigInt(2) === BigInt(1)) {
      result = (result * base) % mod
    }
    exp = exp / BigInt(2)
    base = (base * base) % mod
  }
  return result
}

// y >= p; the five small order y; then ((y*y - 1) * (d*y*y + 1)) ^ ((p-1)/2) mod p must be 1
export function checkSignPub(s: unknown): string {
  const pubRaw = fromB64(s, 32)

  // Extract y (clear the top bit which is the sign of x)
  const yBytes = new Uint8Array(pubRaw)
  yBytes[31] = yBytes[31] & 0x7f
  const y = bytesToBigInt(yBytes)

  // y >= p is not canonical
  if (y >= P) throw new Refused('invalid', 'sign')

  // The five small order y values
  for (const smallY of SMALL_ORDER_Y) {
    if (y === smallY) throw new Refused('invalid', 'sign')
  }

  // On curve: ((y*y - 1) * (d*y*y + 1)) ^ ((p-1)/2) mod p must be 1
  const y2 = (y * y) % P
  const left = (y2 - BigInt(1) + P) % P
  const right = (D * y2 % P + BigInt(1)) % P
  const exp = (P - BigInt(1)) / BigInt(2)

  // Neither side is ever zero here: y = 1 and y = p - 1 are refused above, and -1/d is not a square
  if (modPow(left * right % P, exp, P) !== BigInt(1)) {
    throw new Refused('invalid', 'sign')
  }

  return s as string
}

// A fixed secret for testing X25519 public keys
const TEST_SECRET = new Uint8Array(32).fill(1)

export async function checkBoxPub(s: unknown): Promise<string> {
  const pub = toB64(readBoxPub(s))

  // Try to compute a shared secret with a test key
  // If the result would be all zeros, deriveBits throws
  const testKey = await boxKey(TEST_SECRET)
  await testKey.agree(pub)

  return pub
}
