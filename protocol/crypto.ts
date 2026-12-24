// Cryptographic primitives over WebCrypto
// The only file that touches crypto.subtle

import { Refused } from './refused'
import type { Bytes } from './bytes'

// Narrow interface for the crypto.subtle calls we use
interface Subtle {
  getRandomValues(array: Uint8Array): Uint8Array
  digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>
  importKey(
    format: string,
    keyData: Uint8Array,
    algorithm: { name: string; hash?: string } | string,
    extractable: boolean,
    keyUsages: string[]
  ): Promise<CryptoKey>
  exportKey(format: string, key: CryptoKey): Promise<JsonWebKey>
  deriveBits(
    algorithm: { name: string; hash: string; salt: Uint8Array; info: Uint8Array; public?: CryptoKey },
    baseKey: CryptoKey,
    length: number
  ): Promise<ArrayBuffer>
  encrypt(
    algorithm: { name: string; iv: Uint8Array; additionalData?: Uint8Array; tagLength?: number },
    key: CryptoKey,
    data: Uint8Array
  ): Promise<ArrayBuffer>
  decrypt(
    algorithm: { name: string; iv: Uint8Array; additionalData?: Uint8Array; tagLength?: number },
    key: CryptoKey,
    data: Uint8Array
  ): Promise<ArrayBuffer>
  sign(algorithm: string, key: CryptoKey, data: Uint8Array): Promise<ArrayBuffer>
  verify(algorithm: string, key: CryptoKey, signature: Uint8Array, data: Uint8Array): Promise<boolean>
}

interface JsonWebKey {
  x?: string
}

interface CryptoKey {}

interface CryptoInterface {
  subtle: Subtle
  getRandomValues(array: Uint8Array): Uint8Array
}

const c = crypto as unknown as CryptoInterface

const PREFIX = 'craftar-communication/v1/'

// PKCS#8 prefixes for importing raw seeds
const ED25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20
])
const X25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20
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
      info: new TextEncoder().encode(fullInfo)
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
      additionalData: new TextEncoder().encode(aad),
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
        additionalData: new TextEncoder().encode(aad),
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

export type SignKey = { pub: string; sign(data: Uint8Array): Promise<Bytes> }
export type BoxKey = { pub: string; agree(pub: string): Promise<Bytes> }

function concat(...parts: Uint8Array[]): Uint8Array {
  let total = 0
  for (const p of parts) total += p.length
  const result = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    result.set(p, offset)
    offset += p.length
  }
  return result
}

function toB64Url(b: Uint8Array): string {
  let result = ''
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  const len = b.length
  let i = 0
  while (i + 2 < len) {
    const n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2]
    result += chars[(n >> 18) & 63] + chars[(n >> 12) & 63] + chars[(n >> 6) & 63] + chars[n & 63]
    i += 3
  }
  const rem = len - i
  if (rem === 1) {
    const n = b[i] << 16
    result += chars[(n >> 18) & 63] + chars[(n >> 12) & 63]
  } else if (rem === 2) {
    const n = (b[i] << 16) | (b[i + 1] << 8)
    result += chars[(n >> 18) & 63] + chars[(n >> 12) & 63] + chars[(n >> 6) & 63]
  }
  return result
}

function fromB64Url(s: string): Uint8Array {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  const table = new Uint8Array(128)
  for (let i = 0; i < 64; i++) table[chars.charCodeAt(i)] = i

  const n = s.length
  const rem = n % 4
  const fullGroups = Math.floor(n / 4)
  let byteLen = fullGroups * 3
  if (rem === 2) byteLen += 1
  else if (rem === 3) byteLen += 2

  const result = new Uint8Array(byteLen)
  let pos = 0
  let i = 0
  while (i + 3 < n) {
    const a = table[s.charCodeAt(i)]
    const b = table[s.charCodeAt(i + 1)]
    const cc = table[s.charCodeAt(i + 2)]
    const d = table[s.charCodeAt(i + 3)]
    result[pos++] = (a << 2) | (b >> 4)
    result[pos++] = ((b & 15) << 4) | (cc >> 2)
    result[pos++] = ((cc & 3) << 6) | d
    i += 4
  }
  if (rem === 2) {
    const a = table[s.charCodeAt(i)]
    const b = table[s.charCodeAt(i + 1)]
    result[pos] = (a << 2) | (b >> 4)
  } else if (rem === 3) {
    const a = table[s.charCodeAt(i)]
    const b = table[s.charCodeAt(i + 1)]
    const cc = table[s.charCodeAt(i + 2)]
    result[pos++] = (a << 2) | (b >> 4)
    result[pos] = ((b & 15) << 4) | (cc >> 2)
  }
  return result
}

export async function signKey(seed: Uint8Array): Promise<SignKey> {
  const pkcs8 = concat(ED25519_PKCS8_PREFIX, seed)
  const privateKey = await c.subtle.importKey('pkcs8', pkcs8, 'Ed25519', true, ['sign'])
  const jwk = await c.subtle.exportKey('jwk', privateKey) as JsonWebKey
  const pub = jwk.x!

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
  const privateKey = await c.subtle.importKey('pkcs8', pkcs8, { name: 'X25519' }, true, ['deriveBits'])
  const jwk = await c.subtle.exportKey('jwk', privateKey) as JsonWebKey
  const pub = jwk.x!

  return {
    pub,
    async agree(theirPub: string): Promise<Bytes> {
      const theirPubRaw = fromB64Url(theirPub)
      const spkiPrefix = new Uint8Array([
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00
      ])
      const spki = concat(spkiPrefix, theirPubRaw)
      const theirPublicKey = await c.subtle.importKey('spki', spki, { name: 'X25519' }, false, [])
      try {
        const bits = await c.subtle.deriveBits(
          { name: 'X25519', public: theirPublicKey } as { name: string; hash: string; salt: Uint8Array; info: Uint8Array; public?: CryptoKey },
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
    const pubRaw = fromB64Url(pub)
    const spkiPrefix = new Uint8Array([
      0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00
    ])
    const spki = concat(spkiPrefix, pubRaw)
    const publicKey = await c.subtle.importKey('spki', spki, 'Ed25519', false, ['verify'])
    return await c.subtle.verify('Ed25519', publicKey, sig, data)
  } catch {
    return false
  }
}

// Ed25519 small order detection
// p = 2^255 - 19
const P = BigInt('57896044618658097711785492504343953926634992332820282019728792003956564819949')
// d = -121665/121666 mod p
const D = BigInt('37095705934669439343138083508754565189542113879843219016388785533085940283555')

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

// The five small order y values
const SMALL_ORDER_Y = [
  BigInt(0),
  BigInt(1),
  P - BigInt(1),
  BigInt('2707385501144840649318225287225658788936804267575313519463743609750303402022'),
  BigInt('55188659117513257062467267217118295137698188065244968500265048394206261417927')
]

export function checkSignPub(s: unknown): string {
  if (typeof s !== 'string') throw new Refused('invalid', 'sign')
  
  let pubRaw: Uint8Array
  try {
    pubRaw = fromB64Url(s)
  } catch {
    throw new Refused('invalid', 'sign')
  }
  
  if (pubRaw.length !== 32) throw new Refused('invalid', 'sign')

  // Extract y (clear the top bit which is the sign of x)
  const yBytes = new Uint8Array(pubRaw)
  yBytes[31] = yBytes[31] & 0x7f
  const y = bytesToBigInt(yBytes)

  // Check canonical: y >= p is not canonical
  if (y >= P) throw new Refused('invalid', 'sign')

  // Check small order: the five known small order y values
  for (const smallY of SMALL_ORDER_Y) {
    if (y === smallY) throw new Refused('invalid', 'sign')
  }

  // Check on curve: (y^2 - 1) * (d*y^2 + 1)^((p-1)/2) must be 1 mod p
  // This checks if there exists an x such that (x, y) is on the curve
  const y2 = (y * y) % P
  const numerator = (y2 - BigInt(1) + P) % P
  const denominator = (D * y2 + BigInt(1)) % P
  const exp = (P - BigInt(1)) / BigInt(2)
  const legendreNum = modPow(numerator, exp, P)
  const legendreDen = modPow(denominator, exp, P)
  // For the point to exist: numerator/denominator must be a quadratic residue
  // which means numerator * denominator^(-1) has Legendre symbol 1
  // Equivalently: (numerator * denominator)^((p-1)/2) = denominator^(p-1) = 1 (since denominator != 0)
  // But we need: numerator^((p-1)/2) * (denominator^(-1))^((p-1)/2) = 1
  // i.e., legendreNum = legendreDen (both 1 or both p-1)
  // Actually: for a point to be on curve, we need y^2 - 1 = d*y^2 * x^2 for some x
  // i.e., (y^2 - 1) / (d*y^2) must be a square
  // But d*y^2 might be 0 if y=0, but y=0 is small order
  // For y != 0: (y^2 - 1) * inverse(d*y^2) must have Legendre symbol 1 or 0
  // Let me reconsider: curve is -x^2 + y^2 = 1 + d*x^2*y^2
  // So y^2 - 1 = x^2 * (d*y^2 + 1)
  // For y not 0 or making d*y^2 + 1 = 0: x^2 = (y^2 - 1) / (d*y^2 + 1)
  // This must be a quadratic residue (or 0)
  
  // If denominator is 0, then d*y^2 = -1 mod p, so y^2 = -1/d = -121666/(-121665) mod p
  // This gives specific y values that are edge cases
  if (denominator === BigInt(0)) {
    // d*y^2 + 1 = 0 means no valid x exists (infinite slope)
    throw new Refused('invalid', 'sign')
  }

  // Check if (y^2 - 1) / (d*y^2 + 1) is a quadratic residue
  // Using Legendre symbol: a^((p-1)/2) = 1 if a is QR, = -1 if NQR, = 0 if a = 0
  const ratio = (numerator * modPow(denominator, P - BigInt(2), P)) % P
  if (ratio === BigInt(0)) {
    // x = 0, valid point (0, 1) or (0, -1)
    // But y = 1 or y = p-1 are small order, already checked
    return s
  }
  const legendre = modPow(ratio, exp, P)
  if (legendre !== BigInt(1)) {
    throw new Refused('invalid', 'sign')
  }

  return s
}

// A fixed secret for testing X25519 public keys (all 1s)
const TEST_SECRET = new Uint8Array(32).fill(1)

export async function checkBoxPub(s: unknown): Promise<string> {
  if (typeof s !== 'string') throw new Refused('invalid', 'box')
  
  let pubRaw: Uint8Array
  try {
    pubRaw = fromB64Url(s)
  } catch {
    throw new Refused('invalid', 'box')
  }
  
  if (pubRaw.length !== 32) throw new Refused('invalid', 'box')

  // Try to compute a shared secret with a test key
  // If the result would be all zeros, deriveBits throws
  const testKey = await boxKey(TEST_SECRET)
  await testKey.agree(s)
  
  return s
}
