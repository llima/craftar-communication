// Binary and UTF-8 encoding

import { Refused } from './refused'

export type Bytes = Uint8Array<ArrayBuffer>

const b64Chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const b64Table = new Uint8Array(128)
for (let i = 0; i < 128; i++) b64Table[i] = 255
for (let i = 0; i < 64; i++) b64Table[b64Chars.charCodeAt(i)] = i

export function toB64(b: Uint8Array): string {
  let result = ''
  const len = b.length
  let i = 0
  while (i + 2 < len) {
    const n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2]
    result +=
      b64Chars[(n >> 18) & 63] +
      b64Chars[(n >> 12) & 63] +
      b64Chars[(n >> 6) & 63] +
      b64Chars[n & 63]
    i += 3
  }
  const rem = len - i
  if (rem === 1) {
    const n = b[i] << 16
    result += b64Chars[(n >> 18) & 63] + b64Chars[(n >> 12) & 63]
  } else if (rem === 2) {
    const n = (b[i] << 16) | (b[i + 1] << 8)
    result += b64Chars[(n >> 18) & 63] + b64Chars[(n >> 12) & 63] + b64Chars[(n >> 6) & 63]
  }
  return result
}

export function fromB64(s: unknown, length?: number): Bytes {
  if (typeof s !== 'string') throw new Refused('invalid', 'b64')

  const n = s.length
  // Check for padding or invalid characters early
  for (let i = 0; i < n; i++) {
    const c = s.charCodeAt(i)
    if (c >= 128 || b64Table[c] === 255) throw new Refused('invalid', 'b64')
  }

  // Calculate expected byte length
  const rem = n % 4
  if (rem === 1) throw new Refused('invalid', 'b64')
  const fullGroups = Math.floor(n / 4)
  let byteLen = fullGroups * 3
  if (rem === 2) byteLen += 1
  else if (rem === 3) byteLen += 2

  // Check for spare bits: last character must have trailing zeros
  if (rem === 2) {
    // 2 chars = 12 bits, 1 byte = 8 bits, spare = 4 bits (lower 4 of last char)
    const lastVal = b64Table[s.charCodeAt(n - 1)]
    if ((lastVal & 0x0f) !== 0) throw new Refused('invalid', 'b64')
  } else if (rem === 3) {
    // 3 chars = 18 bits, 2 bytes = 16 bits, spare = 2 bits (lower 2 of last char)
    const lastVal = b64Table[s.charCodeAt(n - 1)]
    if ((lastVal & 0x03) !== 0) throw new Refused('invalid', 'b64')
  }

  if (length !== undefined && byteLen !== length) {
    throw new Refused('invalid', 'b64')
  }

  const result = new Uint8Array(byteLen)
  let pos = 0
  let i = 0

  while (i + 3 < n) {
    const a = b64Table[s.charCodeAt(i)]
    const b = b64Table[s.charCodeAt(i + 1)]
    const c = b64Table[s.charCodeAt(i + 2)]
    const d = b64Table[s.charCodeAt(i + 3)]
    result[pos++] = (a << 2) | (b >> 4)
    result[pos++] = ((b & 15) << 4) | (c >> 2)
    result[pos++] = ((c & 3) << 6) | d
    i += 4
  }

  if (rem === 2) {
    const a = b64Table[s.charCodeAt(i)]
    const b = b64Table[s.charCodeAt(i + 1)]
    result[pos] = (a << 2) | (b >> 4)
  } else if (rem === 3) {
    const a = b64Table[s.charCodeAt(i)]
    const b = b64Table[s.charCodeAt(i + 1)]
    const c = b64Table[s.charCodeAt(i + 2)]
    result[pos++] = (a << 2) | (b >> 4)
    result[pos] = ((b & 15) << 4) | (c >> 2)
  }

  return result as Bytes
}

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function utf8(s: string): Bytes {
  return encoder.encode(s) as Bytes
}

export function fromUtf8(b: Uint8Array): string {
  try {
    return decoder.decode(b)
  } catch {
    throw new Refused('invalid', 'utf8')
  }
}

export function concat(...parts: Uint8Array[]): Bytes {
  let total = 0
  for (const p of parts) total += p.length
  const result = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    result.set(p, offset)
    offset += p.length
  }
  return result as Bytes
}

export function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i]
  }
  return diff === 0
}

export function readJson(b: Uint8Array): unknown {
  const text = fromUtf8(b)
  // A BOM at the start is not allowed
  if (text.charCodeAt(0) === 0xfeff) throw new Refused('invalid', 'json')
  let value: unknown
  try {
    value = JSON.parse(text)
    // "one written form": parsing and writing again must give the same text
    if (JSON.stringify(value) !== text) throw new Refused('invalid', 'json')
  } catch (e) {
    if (e instanceof Refused) throw e
    throw new Refused('invalid', 'json')
  }
  return value
}
