// Codes for teams, invitations and recovery

import { Refused } from './refused'
import { toB64, fromB64, concat, type Bytes } from './bytes'
import { sha256 } from './crypto'

export type Code =
  | { kind: 'team'; secret: Bytes }
  | { kind: 'owner'; secret: Bytes }
  | { kind: 'invite'; team: string; invite: string; secret: Bytes }
  | { kind: 'machine'; team: string; invite: string; secret: Bytes }

const PREFIXES: Record<string, string> = {
  team: 'ccm1-team.',
  owner: 'ccm1-owner.',
  invite: 'ccm1-invite.',
  machine: 'ccm1-machine.'
}

const PREFIX_BYTES: Record<string, number> = {
  team: 32,
  owner: 32,
  invite: 80, // 32 team + 16 invite + 32 secret
  machine: 80
}

// base32 alphabet (RFC 4648)
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const B32_TABLE = new Uint8Array(128)
for (let i = 0; i < 128; i++) B32_TABLE[i] = 255
for (let i = 0; i < 32; i++) {
  B32_TABLE[B32[i].charCodeAt(0)] = i
  B32_TABLE[B32[i].toLowerCase().charCodeAt(0)] = i
}

function toB32(b: Uint8Array): string {
  let result = ''
  let bits = 0
  let value = 0
  for (let i = 0; i < b.length; i++) {
    value = (value << 8) | b[i]
    bits += 8
    while (bits >= 5) {
      result += B32[(value >> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) {
    result += B32[(value << (5 - bits)) & 31]
  }
  return result
}

function fromB32(s: string, expectedBytes: number): Bytes {
  // Validate characters first
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 128 || B32_TABLE[c] === 255) {
      throw new Refused('code_invalid', 'recovery')
    }
  }

  // Calculate expected length in base32 chars: ceil(bytes * 8 / 5)
  const expectedChars = Math.ceil(expectedBytes * 8 / 5)
  if (s.length !== expectedChars) {
    throw new Refused('code_invalid', 'recovery')
  }

  // Check spare bits in last character
  const totalBits = s.length * 5
  const spareBits = totalBits - expectedBytes * 8
  if (spareBits > 0) {
    const lastChar = B32_TABLE[s.charCodeAt(s.length - 1)]
    const mask = (1 << spareBits) - 1
    if ((lastChar & mask) !== 0) {
      throw new Refused('code_invalid', 'recovery')
    }
  }

  // Decode
  const result = new Uint8Array(expectedBytes)
  let bits = 0
  let value = 0
  let pos = 0
  for (let i = 0; i < s.length && pos < expectedBytes; i++) {
    value = (value << 5) | B32_TABLE[s.charCodeAt(i)]
    bits += 5
    if (bits >= 8) {
      result[pos++] = (value >> (bits - 8)) & 0xff
      bits -= 8
    }
  }
  return result as Bytes
}

export async function writeCode(c: Code): Promise<string> {
  const prefix = PREFIXES[c.kind]
  let body: Uint8Array
  if (c.kind === 'team' || c.kind === 'owner') {
    if (c.secret.length !== 32) {
      throw new Refused('invalid', 'secret')
    }
    body = c.secret
  } else {
    // c.kind is 'invite' or 'machine'
    const cc = c as { kind: 'invite' | 'machine'; team: string; invite: string; secret: Bytes }
    if (cc.secret.length !== 32) {
      throw new Refused('invalid', 'secret')
    }
    const teamBytes = fromB64(cc.team, 32)
    const inviteBytes = fromB64(cc.invite, 16)
    body = concat(teamBytes, inviteBytes, cc.secret)
  }

  // Compute checksum: first 4 bytes of SHA-256(prefix + body)
  const prefixBytes = new TextEncoder().encode(prefix)
  const toHash = concat(prefixBytes, body)
  const hash = await sha256(toHash)
  const checksum = hash.slice(0, 4)

  return prefix + toB64(concat(body, checksum))
}

export async function readCode(s: unknown): Promise<Code> {
  // Must be a string
  if (typeof s !== 'string') {
    throw new Refused('code_invalid', 'code')
  }

  // Trim whitespace and line breaks
  const trimmed = s.trim()

  // Find prefix
  let kind: 'team' | 'owner' | 'invite' | 'machine' | null = null
  let prefix = ''
  for (const [k, p] of Object.entries(PREFIXES)) {
    if (trimmed.startsWith(p)) {
      kind = k as 'team' | 'owner' | 'invite' | 'machine'
      prefix = p
      break
    }
  }
  if (!kind) {
    throw new Refused('code_invalid', 'code')
  }

  const bodyPart = trimmed.slice(prefix.length)
  const expectedBodyBytes = PREFIX_BYTES[kind] + 4 // body + checksum

  // Decode base64url
  let decoded: Bytes
  try {
    decoded = fromB64(bodyPart, expectedBodyBytes)
  } catch {
    throw new Refused('code_invalid', 'code')
  }

  const body = decoded.slice(0, -4)
  const checksum = decoded.slice(-4)

  // Verify checksum
  const prefixBytes = new TextEncoder().encode(prefix)
  const toHash = concat(prefixBytes, body)
  const hash = await sha256(toHash)
  for (let i = 0; i < 4; i++) {
    if (hash[i] !== checksum[i]) {
      throw new Refused('code_invalid', 'code')
    }
  }

  if (kind === 'team' || kind === 'owner') {
    return { kind, secret: body as Bytes }
  } else {
    const team = toB64(body.slice(0, 32))
    const invite = toB64(body.slice(32, 48))
    const secret = body.slice(48) as Bytes
    return { kind, team, invite, secret }
  }
}

export async function codeHash(secret: Uint8Array): Promise<string> {
  const hash = await sha256(secret)
  return toB64(hash)
}

export function writeRecovery(first20: Uint8Array, team: string): string {
  if (first20.length !== 20) {
    throw new Refused('invalid', 'first20')
  }
  const teamBytes = fromB64(team, 32)
  const teamStart = teamBytes.slice(0, 15)
  const full = concat(first20, teamStart)
  const b32 = toB32(full)

  // Format with hyphens in groups of 4
  let result = ''
  for (let i = 0; i < b32.length; i += 4) {
    if (i > 0) result += '-'
    result += b32.slice(i, i + 4)
  }
  return result
}

export function readRecovery(s: unknown): { first20: Bytes; teamStart: Bytes } {
  // Must be a string
  if (typeof s !== 'string') {
    throw new Refused('code_invalid', 'recovery')
  }

  // Remove hyphens and spaces, but do not convert case
  let clean = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c !== '-' && c !== ' ' && c !== '\n' && c !== '\r' && c !== '\t') {
      clean += c
    }
  }

  // 35 bytes = 20 (first20) + 15 (teamStart) = 280 bits = 56 base32 chars
  const decoded = fromB32(clean, 35)
  return {
    first20: decoded.slice(0, 20) as Bytes,
    teamStart: decoded.slice(20) as Bytes
  }
}

export function matchesTeam(teamStart: Uint8Array, team: string): boolean {
  if (teamStart.length !== 15) {
    return false
  }
  const teamBytes = fromB64(team, 32)
  for (let i = 0; i < 15; i++) {
    if (teamStart[i] !== teamBytes[i]) {
      return false
    }
  }
  return true
}
