// Draft management (Spec 69 section 5.3)

import { toB64 } from '../protocol/bytes'
import { checkText, checkTitle } from '../protocol/text'
import { TEXT_BYTES } from '../protocol/limits'
import { Refused } from '../protocol/refused'
import type { Origin } from './deliveries'
import type { Say } from './commands'

export type { Origin }

export interface Table<T> {
  get(id: string): T | null
  all(): T[]
  put(id: string, value: T): Promise<void>
  remove(id: string): Promise<void>
}

export type Draft = {
  id: string
  to: string
  conversation: string | null
  inReplyTo: string | null
  title: string | null
  text: string
  origin: Origin
  at: number
}

const MAX_DRAFTS = 20

export class Drafts {
  private table: Table<Draft>
  private now: () => number

  constructor(table: Table<Draft>, now: () => number) {
    this.table = table
    this.now = now
  }

  async add(d: Omit<Draft, 'id' | 'at'>): Promise<Draft | 'full'> {
    // Check if full
    if (this.table.all().length >= MAX_DRAFTS) {
      return 'full'
    }

    // Generate id: 16 random bytes as base64url
    const idBytes = new Uint8Array(16)
    crypto.getRandomValues(idBytes)
    const id = toB64(idBytes)

    const draft: Draft = {
      id,
      ...d,
      at: this.now(),
    }

    await this.table.put(id, draft)
    return draft
  }

  async back(d: Draft): Promise<void> {
    // A draft that returns from sending is never refused
    await this.table.put(d.id, d)
  }

  get(id: string): Draft | null {
    return this.table.get(id)
  }

  all(): Draft[] {
    return this.table.all()
  }

  async discard(id: string): Promise<void> {
    await this.table.remove(id)
  }
}

/**
 * Parses input bytes for a message.
 * - Converts from UTF-8
 * - Converts CRLF to LF
 * - Drops one final newline
 * - For titled input: first line is title, second must be empty, rest is text
 * - For untitled input: entire content is text
 */
export function readInput(
  input: Uint8Array,
  titled: boolean
): { title: string | null; text: string } | { refuse: Say } {
  // Decode UTF-8
  let text: string
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    text = decoder.decode(input)
  } catch {
    return { refuse: 'bad_text' }
  }

  // Check for text too long (before any processing)
  if (input.length > TEXT_BYTES) {
    return { refuse: 'too_long' }
  }

  // Convert CRLF to LF
  text = text.replace(/\r\n/g, '\n')

  // Drop one final newline
  if (text.endsWith('\n')) {
    text = text.slice(0, -1)
  }

  if (!titled) {
    // Validate text
    try {
      checkText(text)
    } catch (e) {
      if (e instanceof Refused) {
        if (e.reason === 'too_large') return { refuse: 'too_long' }
        return { refuse: 'bad_text' }
      }
      throw e
    }
    return { title: null, text }
  }

  // Titled: first line is title, second must be empty
  const lines = text.split('\n')
  const title = lines[0]
  const secondLine = lines[1]
  const messageText = lines.slice(2).join('\n')

  // Validate title
  try {
    checkTitle(title)
  } catch (e) {
    if (e instanceof Refused) {
      return { refuse: 'bad_title' }
    }
    throw e
  }

  // Second line must be empty
  if (secondLine === undefined || secondLine !== '') {
    return { refuse: 'no_blank' }
  }

  // Validate message text
  try {
    checkText(messageText)
  } catch (e) {
    if (e instanceof Refused) {
      if (e.reason === 'too_large') return { refuse: 'too_long' }
      return { refuse: 'bad_text' }
    }
    throw e
  }

  return { title, text: messageText }
}
