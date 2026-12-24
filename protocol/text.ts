// Text validation

import { Refused } from './refused'
import { utf8, isWhole } from './bytes'
import { TEXT_BYTES, TITLE_CHARS, NAME_CHARS } from './limits'

export function countCharacters(s: string): number {
  // Count Unicode code points, not UTF-16 code units
  let count = 0
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    // Skip low surrogates as they are part of the previous high surrogate
    if (code >= 0xdc00 && code <= 0xdfff) continue
    count++
  }
  return count
}

// Check for unpaired surrogates without using isWellFormed
function hasUnpairedSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      // High surrogate: must be followed by a low surrogate
      const next = s.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i++ // Skip the low surrogate
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      // Low surrogate without a preceding high surrogate
      return true
    }
  }
  return false
}

// Control characters U+0000-U+001F and U+007F-U+009F, except newline (U+000A) and tab (U+0009)
function hasControlChar(s: string, allowNewlineTab: boolean): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code <= 0x1f) {
      if (allowNewlineTab && (code === 0x0a || code === 0x09)) continue
      return true
    }
    if (code >= 0x7f && code <= 0x9f) return true
  }
  return false
}

export function checkName(s: unknown): string {
  if (typeof s !== 'string') throw new Refused('invalid', 'name')
  if (s.length === 0) throw new Refused('invalid', 'name')
  if (hasUnpairedSurrogate(s)) throw new Refused('invalid', 'name')
  if (hasControlChar(s, false)) throw new Refused('invalid', 'name')
  const chars = countCharacters(s)
  if (chars > NAME_CHARS) throw new Refused('invalid', 'name')
  return s
}

export function checkTitle(s: unknown): string {
  if (typeof s !== 'string') throw new Refused('invalid', 'title')
  if (s.length === 0) throw new Refused('invalid', 'title')
  if (hasUnpairedSurrogate(s)) throw new Refused('invalid', 'title')
  if (hasControlChar(s, false)) throw new Refused('invalid', 'title')
  const chars = countCharacters(s)
  if (chars > TITLE_CHARS) throw new Refused('invalid', 'title')
  return s
}

export function checkText(s: unknown): string {
  if (typeof s !== 'string') throw new Refused('invalid', 'text')
  if (s.length === 0) throw new Refused('invalid', 'text')
  if (hasUnpairedSurrogate(s)) throw new Refused('invalid', 'text')
  // Allow newline and tab, but not other control characters including CR
  if (hasControlChar(s, true)) throw new Refused('invalid', 'text')
  const bytes = utf8(s).length
  if (bytes > TEXT_BYTES) throw new Refused('too_large', 'text')
  return s
}

// Time format: YYYY-MM-DDTHH:MM:SS[.mmm]Z
const timeRegex = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?Z$/

export function checkTime(s: unknown): string {
  if (typeof s !== 'string') throw new Refused('invalid', 'time')
  const m = timeRegex.exec(s)
  if (!m) throw new Refused('invalid', 'time')

  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = Number(m[4])
  const minute = Number(m[5])
  const second = Number(m[6])

  // Validate that it is a real date
  if (month < 1 || month > 12) throw new Refused('invalid', 'time')
  if (day < 1) throw new Refused('invalid', 'time')
  if (hour > 23 || minute > 59 || second > 59) throw new Refused('invalid', 'time')

  // Check days in month
  const daysInMonth = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  // Leap year check
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  if (month === 2 && isLeap) {
    if (day > 29) throw new Refused('invalid', 'time')
  } else {
    if (day > daysInMonth[month]) throw new Refused('invalid', 'time')
  }

  return s
}

// Any other whole number is a version of its own, which this code does not know
export function checkVersion(v: unknown): void {
  if (!isWhole(v)) throw new Refused('invalid', 'v')
  if (v !== 1) throw new Refused('unknown_version', 'v')
}

export function checkFields(
  o: unknown,
  required: string[],
  optional: string[]
): Record<string, unknown> {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) {
    throw new Refused('invalid', 'fields')
  }

  const obj = o as Record<string, unknown>
  const allowed = new Set([...required, ...optional])

  // Unknown fields first. Never put the unknown key in where (it is hostile input)
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new Refused('unknown_field', 'field')
  }

  // Check for missing required fields
  for (const key of required) {
    if (!Object.hasOwn(obj, key)) throw new Refused('invalid', key)
  }

  return obj
}
