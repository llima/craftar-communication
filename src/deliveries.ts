// Delivery tracking (Spec 69 section 5.2)

import { createHash, randomBytes } from 'node:crypto'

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

/** `id`: `p:` and Orca's id of the project, or `w:` and that of the workspace where Orca gives none (Spec 69 section 4.8). Never told outside this computer. */
export type Project = { id: string; name: string }

export type Origin = {
  terminal: string | null
  agent: string | null
  session: string | null
  tab: string | null
  /** `name`: with its project. The rest is absent in what an earlier version kept. */
  workspace: { id: string; name: string; alone?: string; project?: Project } | null
}

export interface Book {
  teamName(): string | null
  people(): Person[]
  received(id: string): Promise<Received | null>
  /** The id of the project that a conversation has now */
  project(conversation: string): string | null
}

/** `put` and `remove` are seen by `get` and `all` at once; their promise says that
 * the disk has them. One that fails is undone, unless something newer was put or removed there: an undo never replaces that. */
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
  /** The workspace alone, the id of its project, and the conversation of the message. Absent in what an earlier version kept. */
  place?: string
  project?: string
  conversation?: string
  /** The mark of the title on the screen at the press: the agent reads that one or none. Never the title, which a deletion must reach. */
  title: string | null
  sent: 'sending' | 'sent' | 'failed'
  reason: string | null
  at: number
  readAt: number | null
  /** `moved`: the person chose another project for its conversation */
  cancelled: 'closed' | 'changed' | 'unread' | 'replaced' | 'moved' | null
}

type Asked = Omit<Delivery, 'id' | 'at' | 'readAt' | 'cancelled' | 'sent' | 'reason'>

export const titleMark = (title: string | null): string | null => (title === null ? null : createHash('sha256').update(title, 'utf8').digest('base64url'))

export type Live =
  | { answered: false }
  | { answered: true; open: boolean; agent: string | null; session: string | null }

/** Orca's names have no limit, and any agent can rename its tab */
export const cutName = (s: string): string => Array.from(s).slice(0, 200).join('')

const HOURS_24 = 24 * 60 * 60 * 1000
const DAYS_7 = 7 * 24 * 60 * 60 * 1000

/**
 * Several calls about one message run at a time. So each change is decided and handed to the table
 * with no `await` in between, and whatever was awaited is followed by a fresh look at the table.
 * Presses run one at a time: one that fails is undone before the next looks at what holds.
 */
export class Deliveries {
  private table: Table<Delivery>
  private now: () => number
  private look: (terminal: string, workspace: string) => Promise<Live>
  private read: (message: string) => Promise<void>
  private marking = new Map<string, Promise<void>>()
  private pressing: Promise<unknown> = Promise.resolve()

  /** `now` is the service's time, which never goes back. `read` tells the inbox, and may be told twice. */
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
   * `may`: asked in the press's own turn, with nothing awaited before its writes. When it says no, nothing is stored or cancelled.
   */
  make(d: Asked): Promise<Delivery>
  make(d: Asked, may: () => boolean): Promise<Delivery | null>
  make(d: Asked, may = () => true): Promise<Delivery | null> {
    const made = this.pressing.then(() => (may() ? this.press(d) : null))
    this.pressing = made.catch(() => {})
    return made
  }

  /** Its conversation has another project: no agent that has it can read or answer it from here on. `messages`: an older delivery names no conversation. */
  move(conversation: string, messages: string[]): Promise<void> {
    const moved = this.pressing.then(async () => {
      const its = this.table.all().filter((d) => d.cancelled === null && (d.conversation === conversation || messages.includes(d.message)))
      const failed = (await Promise.allSettled(its.map((d) => this.cancel(d, 'moved')))).find((w) => w.status === 'rejected')
      if (failed) throw (failed as PromiseRejectedResult).reason
    })
    this.pressing = moved.catch(() => {})
    return moved
  }

  /** Whether an agent may have one of these messages, and can still read or answer it. The notice of a send that failed may have arrived. */
  held(conversation: string, messages: string[]): boolean {
    const [now, open] = [this.now(), (d: Delivery) => (d.readAt === null ? now - d.at <= HOURS_24 : now - d.readAt <= DAYS_7)]
    return this.table.all().some((d) => d.cancelled === null && (d.conversation === conversation || messages.includes(d.message)) && open(d))
  }

  private async press(d: Asked): Promise<Delivery> {
    const its = this.table.all().filter((x) => x.message === d.message)
    const live = its.filter((x) => x.cancelled === null)
    const same = live.find(
      (x) =>
        x.readAt === null &&
        x.terminal === d.terminal &&
        x.workspace === d.workspace &&
        x.agent === d.agent &&
        x.session === d.session
    )
    const made: Delivery = {
      ...d,
      id: same?.id ?? randomBytes(16).toString('hex'),
      sent: 'sending',
      reason: null,
      // Later than every other press for this message, since `outcome` and `of` tell them apart by it
      at: Math.max(this.now(), ...its.map((x) => x.at + 1)),
      readAt: null,
      cancelled: null,
    }
    const writes = live.filter((x) => x !== same).map((x): Promise<unknown> => this.cancel(x, 'replaced'))
    writes.push(this.table.put(made.id, made))
    const failed = (await Promise.allSettled(writes)).find((w) => w.status === 'rejected')
    if (failed) {
      // The earlier one may still hold, and two agents never hold one message. A renewed one was undone by the table.
      if (!same) await this.table.remove(made.id)
      throw (failed as PromiseRejectedResult).reason
    }
    return made
  }

  /** What Orca answered to the press made `at`, with a reason when it still has to wait; a later press of the same delivery is not touched */
  async outcome(id: string, at: number, ok: boolean, reason: string | null): Promise<void> {
    const d = this.table.get(id)
    if (d?.at === at) await this.table.put(id, { ...d, sent: ok ? 'sent' : 'failed', reason })
  }

  /** At the worker's start: nobody will hear the answer to a send that was running, so the person may press again */
  async restart(reason: string): Promise<void> {
    await this.each(async (d) => {
      if (d.sent === 'sending') await this.table.put(d.id, { ...d, sent: 'failed', reason })
    })
  }

  /** Whether it still holds, asked right before something is stored for it */
  holds(id: string): boolean {
    return this.table.get(id)?.cancelled === null
  }

  moved(id: string): boolean {
    return this.table.get(id)?.cancelled === 'moved'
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

  /**
   * A reading whose text is ready to print. False when it was cancelled or forgotten meanwhile.
   * The inbox is told after the mark and at every reading, so a stop in between never leaves it untold.
   */
  async opened(id: string): Promise<boolean> {
    const d = this.table.get(id)
    if (!d || d.cancelled !== null) return false
    const first = d.readAt === null
    if (first) {
      const mark = this.table.put(id, { ...d, readAt: this.now(), reason: null })
      this.marking.set(id, mark)
      const done = () => void (this.marking.get(id) === mark && this.marking.delete(id))
      mark.then(done, done)
    }
    // A second reader waits for the same write: none prints before the disk has it
    await this.marking.get(id)
    if (!this.holds(id)) {
      // Nobody saw it: marked as read it would be in no list
      const now = this.table.get(id)
      if (first && now && now.cancelled !== 'replaced') await this.table.put(id, { ...now, readAt: null })
      return false
    }
    await this.read(d.message)
    // The inbox was told that it is read, so another project chosen in this moment comes after the reading
    return this.holds(id) || this.moved(id)
  }

  /**
   * The table of section 5.2 for every one that can still be used, one at a time, asking Orca once for each terminal.
   * One that was cancelled and never read is dropped 7 days after its press.
   */
  async sweep(): Promise<void> {
    const asked = new Map<string, Promise<Live>>()
    const once = (terminal: string, workspace: string) => {
      const key = JSON.stringify([terminal, workspace])
      const live = asked.get(key) ?? this.look(terminal, workspace)
      asked.set(key, live)
      return live
    }
    await this.each(async (d) => {
      if (d.cancelled !== null) {
        if (d.readAt === null && this.now() - d.at > DAYS_7) await this.table.remove(d.id)
      } else if (!(await this.expired(d)) && (d.readAt === null || this.now() - d.readAt <= DAYS_7)) {
        await this.check(d, once)
      }
    })
  }

  /** The message was deleted or expired: all of it closes at once, and what a press still in its turn adds goes too */
  async forget(message: string): Promise<void> {
    const erase = () =>
      Promise.allSettled(this.table.all().filter((d) => d.message === message).map((d) => this.table.remove(d.id)))
    const first = erase()
    await this.pressing
    await first
    // One the disk refused the first time is still there, and is tried again here
    const failed = (await erase()).find((w) => w.status === 'rejected')
    if (failed) throw (failed as PromiseRejectedResult).reason
  }

  /** Does every one as it is when its turn comes, also when one fails, and then says that one did */
  private async each(work: (d: Delivery) => Promise<void>): Promise<void> {
    const failed: unknown[] = []
    for (const { id } of this.table.all()) {
      const d = this.table.get(id)
      if (d) await work(d).catch((e) => failed.push(e))
    }
    if (failed.length > 0) throw failed[0]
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
  private async check(asked: Delivery, look = this.look): Promise<Delivery | 'refused' | 'unsure'> {
    let live: Live
    try {
      live = await look(asked.terminal, asked.workspace)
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
