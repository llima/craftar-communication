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
  private readCallback: (message: string) => Promise<void>

  constructor(
    table: Table<Delivery>,
    now: () => number,
    look: (terminal: string, workspace: string) => Promise<Live>,
    read: (message: string) => Promise<void>
  ) {
    this.table = table
    this.now = now
    this.look = look
    this.readCallback = read
  }

  async make(
    d: Omit<Delivery, 'id' | 'at' | 'readAt' | 'cancelled' | 'sent' | 'reason'>
  ): Promise<Delivery> {
    // Find existing deliveries for this message
    const existing = this.table.all().filter((x) => x.message === d.message)

    // Check for reusable delivery: same terminal, session, unread, not cancelled
    for (const e of existing) {
      if (
        e.terminal === d.terminal &&
        e.session === d.session &&
        e.readAt === null &&
        e.cancelled === null &&
        e.sent !== 'failed'
      ) {
        // Reuse this delivery, renew the timestamp
        const renewed: Delivery = { ...e, at: this.now() }
        await this.table.put(e.id, renewed)
        return renewed
      }
    }

    // Cancel all earlier deliveries as 'replaced'
    for (const e of existing) {
      if (e.cancelled === null) {
        await this.table.put(e.id, { ...e, cancelled: 'replaced' })
      }
    }

    // Create new delivery with 32 hex character id
    const id = randomBytes(16).toString('hex')
    const delivery: Delivery = {
      id,
      ...d,
      sent: 'sending',
      reason: null,
      at: this.now(),
      readAt: null,
      cancelled: null,
    }

    await this.table.put(id, delivery)
    return delivery
  }

  async outcome(id: string, ok: boolean, reason: string | null): Promise<void> {
    const d = this.table.get(id)
    if (!d) return

    const updated: Delivery = {
      ...d,
      sent: ok ? 'sent' : 'failed',
      reason: ok ? null : reason,
    }
    await this.table.put(id, updated)
  }

  waiting(message: string): Delivery | null {
    const all = this.table.all()
    for (const d of all) {
      if (
        d.message === message &&
        d.cancelled === null &&
        d.readAt === null &&
        d.sent !== 'failed'
      ) {
        return d
      }
    }
    return null
  }

  async use(
    id: string,
    terminal: string | null,
    why: 'read' | 'reply'
  ): Promise<Delivery | 'refused' | 'unsure' | 'read_first'> {
    const d = this.table.get(id)
    if (!d) return 'refused'

    // Check terminal
    if (terminal === null || terminal !== d.terminal) {
      return 'refused'
    }

    // Check if cancelled
    if (d.cancelled !== null) {
      return 'refused'
    }

    // Check time limits
    if (d.readAt !== null) {
      const elapsed = this.now() - d.readAt
      if (why === 'read' && elapsed > HOURS_24) {
        return 'refused'
      }
      if (why === 'reply' && elapsed > DAYS_7) {
        return 'refused'
      }
    }

    // Reply requires read first
    if (why === 'reply' && d.readAt === null) {
      return 'read_first'
    }

    // Look up the terminal in Orca
    const live = await this.look(d.terminal, d.workspace)

    if (!live.answered) {
      // No answer from Orca - unsure, nothing cancelled
      return 'unsure'
    }

    // Terminal is not open
    if (!live.open) {
      await this.table.put(id, { ...d, cancelled: 'closed' })
      return 'refused'
    }

    // Different agent kind
    if (live.agent !== null && live.agent !== d.agent) {
      await this.table.put(id, { ...d, cancelled: 'changed' })
      return 'refused'
    }

    // Agent was recorded but now null - unsure
    if (d.agent !== null && live.agent === null) {
      return 'unsure'
    }

    // Session handling
    if (d.session === null && live.session !== null) {
      // No session recorded, one now - record it
      const updated = { ...d, session: live.session }
      await this.table.put(id, updated)
      // Continue with updated delivery
      return this.finishUse(updated, why)
    }

    if (d.session !== null && live.session !== null && d.session !== live.session) {
      // Different session
      await this.table.put(id, { ...d, cancelled: 'changed' })
      return 'refused'
    }

    if (d.session !== null && live.session === null) {
      // Session was recorded but now null - unsure
      return 'unsure'
    }

    return this.finishUse(d, why)
  }

  private async finishUse(d: Delivery, why: 'read' | 'reply'): Promise<Delivery> {
    if (why === 'read' && d.readAt === null) {
      // First reading - record time and call callback
      const updated = { ...d, readAt: this.now() }
      await this.table.put(d.id, updated)
      await this.readCallback(d.message)
      return updated
    }
    return d
  }

  async sweep(): Promise<void> {
    const all = this.table.all()
    const now = this.now()

    for (const d of all) {
      if (d.cancelled === null && d.readAt === null && now - d.at > HOURS_24) {
        await this.table.put(d.id, { ...d, cancelled: 'unread' })
      }
    }
  }

  async forget(message: string): Promise<void> {
    const all = this.table.all()
    for (const d of all) {
      if (d.message === message && d.cancelled === null) {
        await this.table.put(d.id, { ...d, cancelled: 'gone' })
      }
    }
  }

  of(message: string): Delivery | null {
    const all = this.table.all().filter((d) => d.message === message)
    if (all.length === 0) return null

    // Return the newest by `at`
    let newest = all[0]
    for (const d of all) {
      if (d.at > newest.at) {
        newest = d
      }
    }
    return newest
  }
}
