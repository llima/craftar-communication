// Draft management (Spec 69 section 6.2)

import { fromUtf8, toB64 } from '../protocol/bytes'
import { checkText, checkTitle } from '../protocol/text'
import { Refused } from '../protocol/refused'
import type { Origin, Table } from './deliveries'
import type { Say } from './commands'

export type Draft = {
  id: string
  to: string
  conversation: string | null
  inReplyTo: string | null
  title: string | null
  text: string
  origin: Origin
  at: number
  /** When the service received the message that it answers: it ends with that one, whatever else is still known of it. Absent in what an earlier version kept. */
  received?: string
}

const MAX_DRAFTS = 20

export class Drafts {
  private table: Table<Draft>
  private now: () => number
  /** What was sent keeps a copy of a text a little longer than its draft: it goes first, or a discarded text could still leave */
  before: (d: Draft) => Promise<void> = async () => {}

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
    const id = toB64(crypto.getRandomValues(new Uint8Array(16)))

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
    const d = this.table.get(id)
    if (d) await this.before(d)
    await this.table.remove(id)
  }
}

/** Runs one of the protocol's checks; `null` when it passes, or what to say */
function refusal(check: () => unknown, otherwise: Say): Say | null {
  try {
    check()
    return null
  } catch (e) {
    if (!(e instanceof Refused)) throw e
    return e.reason === 'too_large' ? 'too_long' : otherwise
  }
}

/** The bytes an agent wrote: UTF-8, CRLF as LF, one final newline dropped. Titled: title, an empty line, the text. */
export function readInput(
  input: Uint8Array,
  titled: boolean
): { title: string | null; text: string } | { refuse: Say } {
  let whole = ''
  const unread = refusal(() => (whole = fromUtf8(input)), 'bad_text')
  if (unread) return { refuse: unread }
  whole = whole.replace(/\r\n/g, '\n').replace(/\n$/, '')

  let title: string | null = null
  let text = whole
  if (titled) {
    const [first, second, ...rest] = whole.split('\n')
    const badTitle = refusal(() => checkTitle(first), 'bad_title')
    if (badTitle) return { refuse: badTitle }
    if (second !== undefined && second !== '') return { refuse: 'no_blank' }
    title = first
    text = rest.join('\n')
  }
  const badText = refusal(() => checkText(text), 'bad_text')
  return badText ? { refuse: badText } : { title, text }
}
