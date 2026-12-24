// Binary and UTF-8 encoding

import { Refused } from './refused'

export type Bytes = Uint8Array<ArrayBuffer>

export function toB64(b: Uint8Array): string {
  throw new Error('not built')
}

export function fromB64(s: unknown, length?: number): Bytes {
  throw new Error('not built')
}

export function utf8(s: string): Bytes {
  throw new Error('not built')
}

export function fromUtf8(b: Uint8Array): string {
  throw new Error('not built')
}

export function concat(...parts: Uint8Array[]): Bytes {
  throw new Error('not built')
}

export function same(a: Uint8Array, b: Uint8Array): boolean {
  throw new Error('not built')
}
