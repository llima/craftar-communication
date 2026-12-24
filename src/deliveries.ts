// Delivery tracking (Spec 69 section 5.3)

import { randomBytes } from 'node:crypto'

export type Person = {
  id: string
  name: string
  role: 'owner' | 'member'
  me: boolean
  current: boolean
}

export type Received = {
  id: string
  conversation: string
  from: string
  title: string | null
  text: string
  at: string
}

export type Origin = {
  terminal: string | null
  agent: string | null
  session: string | null
  tab: string | null
  workspace: { id: string; name: string } | null
}

export interface Book {
  teamName(): string | null
  people(): Person[]
  received(id: string): Promise<Received | null>
}

/** `put` and `remove` are seen by `get` and `all` at once; their promise says that the disk has them, and one that fails is undone */
export interface Table<T> {
  get(id: string): T | null
  all(): T[]
  put(id: string, value: T): Promise<void>
  remove(id: string): Promise<void>
}

export type Delivery = {
  id: string
  message: string
  terminal: string
  agent: string
  session: string | null
  workspace: string
  tab: string
  where: string
  sent: 'sending' | 'sent' | 'failed'
  reason: string | null
  at: number
  readAt: number | null
  cancelled: 'closed' | 'changed' | 'unread' | 'replaced' | 'gone' | null
}

export type Live =
  | { answered: false }
  | { answered: true; open: boolean; agent: string | null; session: string | null }

const HOURS_24 = 24 * 60 * 60 * 1000
const DAYS_7 = 7 * 24 * 60 * 60 * 1000

export class Deliveries {
  private table: Table<Delivery>
  private now: () => number
  private look: (terminal: string, workspace: string) => Promise<Live>
  private read: (message: string) => Promise<void>

  constructor(
    table: Table<Delivery>,
    now: () => number,
    look: (terminal: string, workspace: string) => Promise<Live>,
    read: (message: string) => Promise<void>
  ) {
    this.table = table
    this.now = now
    this.look = look
    this.read = read
  }

  /**
   * One press of Hand over. Pressed again for the same agent before it read, a failed send included,
   * it keeps its id: the notice that did arrive then still works. Any other earlier one is cancelled.
   */
  async make(
    d: Omit<Delivery, 'id' | 'at' | 'readAt' | 'cancelled' | 'sent' | 'reason'>
  ): Promise<Delivery> {
    const live = this.table.all().filter((x) => x.message === d.message && x.cancelled === null)
    const same = live.find(
      (x) =>
        x.readAt === null &&
        x.terminal === d.terminal &&
        x.workspace === d.workspace &&
        x.agent === d.agent &&
        x.session === d.session
    )
    for (const x of live) if (x !== same) await this.cancel(x, 'replaced')

    const made: Delivery = {
      ...d,
      id: same?.id ?? randomBytes(16).toString('hex'),
      sent: 'sending',
      reason: null,
      at: this.now(),
      readAt: null,
      cancelled: null,
    }
    await this.table.put(made.id, made)
    return made
  }

  async outcome(id: string, ok: boolean, reason: string | null): Promise<void> {
    const d = this.table.get(id)
    if (d) await this.table.put(id, { ...d, sent: ok ? 'sent' : 'failed', reason: ok ? null : reason })
  }

  waiting(message: string): Delivery | null {
    const found = this.table
      .all()
      .find((d) => d.message === message && d.cancelled === null && d.readAt === null && d.sent !== 'failed')
    return found ?? null
  }

  /** Whether this terminal may read or answer now. It marks nothing as read: `opened` does. */
  async use(
    id: string,
    terminal: string | null,
    why: 'read' | 'reply'
  ): Promise<Delivery | 'refused' | 'unsure' | 'read_first'> {
    const d = this.table.get(id)
    if (!d || d.cancelled !== null || terminal === null || terminal !== d.terminal) return 'refused'
    if (await this.expired(d)) return 'refused'
    if (d.readAt === null) {
      if (why === 'reply') return 'read_first'
    } else if (this.now() - d.readAt > (why === 'read' ? HOURS_24 : DAYS_7)) {
      return 'refused'
    }
    return this.check(d)
  }

  /** The first reading, once its text is ready to print. False when it was cancelled meanwhile. */
  async opened(id: string): Promise<boolean> {
    const d = this.table.get(id)
    if (!d || d.cancelled !== null) return false
    if (d.readAt !== null) return true
    await this.table.put(id, { ...d, readAt: this.now() })
    try {
      await this.read(d.message)
    } catch (e) {
      // Not kept as read, so the next reading tells the inbox again
      const now = this.table.get(id)
      if (now) await this.table.put(id, { ...now, readAt: null })
      throw e
    }
    return true
  }

  async sweep(): Promise<void> {
    for (const { id } of this.table.all()) {
      const d = this.table.get(id)
      if (!d || d.cancelled !== null || (await this.expired(d))) continue
      if (d.readAt !== null && this.now() - d.readAt > DAYS_7) continue
      await this.check(d)
    }
  }

  async forget(message: string): Promise<void> {
    for (const d of this.table.all()) {
      if (d.message === message && d.cancelled === null) await this.cancel(d, 'gone')
    }
  }

  of(message: string): Delivery | null {
    let newest: Delivery | null = null
    for (const d of this.table.all()) {
      if (d.message !== message) continue
      if (newest === null || d.at > newest.at || (d.at === newest.at && newest.cancelled !== null)) newest = d
    }
    return newest
  }

  private async cancel(d: Delivery, why: NonNullable<Delivery['cancelled']>): Promise<'refused'> {
    await this.table.put(d.id, { ...d, cancelled: why })
    return 'refused'
  }

  private async expired(d: Delivery): Promise<boolean> {
    if (d.readAt !== null || this.now() - d.at <= HOURS_24) return false
    await this.cancel(d, 'unread')
    return true
  }

  /** The table of Spec 69 section 5.2: what Orca says now of the terminal and the agent in it */
  private async check(asked: Delivery): Promise<Delivery | 'refused' | 'unsure'> {
    let live: Live
    try {
      live = await this.look(asked.terminal, asked.workspace)
    } catch {
      return 'unsure'
    }
    // Read again: it may have been cancelled while Orca answered
    const d = this.table.get(asked.id)
    if (!d || d.cancelled !== null) return 'refused'
    if (!live.answered) return 'unsure'
    if (!live.open) return this.cancel(d, 'closed')
    if (live.agent === null) return 'unsure'
    if (live.agent !== d.agent) return this.cancel(d, 'changed')
    if (live.session === d.session) return d
    if (live.session === null) return 'unsure'
    if (d.session !== null) return this.cancel(d, 'changed')
    await this.table.put(d.id, { ...d, session: live.session })
    const kept = this.table.get(d.id)
    return kept && kept.cancelled === null ? kept : 'refused'
  }
}
