// The service's time on this computer (Spec 68 section 7). It never goes back: a delivery's 24 hours count on it.

/** What a restart may lose of what was counted */
const STEP = 10 * 60_000
/** How far beyond this computer's own clock a service's time still counts for erasing: a wrong one would do so for ever */
const AHEAD = 24 * 60 * 60_000
/** The last time that has the one written form (Spec 68 section 4.1) */
const END = Date.parse('9999-12-31T23:59:59.999Z')

export class TeamClock {
  private readonly kept: { get(): string | null; put(t: string): Promise<void> }
  private readonly counter: () => number
  private readonly wall: () => number
  /** A time, and what the counter said then */
  private last: { time: number; count: number } | null = null
  /** The service's, to sign with */
  private said: { time: number; count: number } | null = null
  /** The last time given to be kept */
  private stored = 0

  /** `counter`: milliseconds that only grow, whatever the person does to the computer's clock */
  constructor(kept: { get(): string | null; put(t: string): Promise<void> }, counter: () => number, wall: () => number = Date.now) {
    this.kept = kept
    this.counter = counter
    this.wall = wall
  }

  hello(time: string): void {
    const [at, counted, count] = [Date.parse(time), this.count() ?? 0, this.counter()]
    this.last = { time: Math.max(counted, Math.min(at, this.wall() + AHEAD)), count }
    this.said = { time: Math.max(at, counted), count }
    this.keep(this.last.time)
  }

  /** To sign with: `null` until the service said its time in this run */
  now(): string | null {
    return this.said && new Date(Math.min(this.said.time + this.counter() - this.said.count, END)).toISOString()
  }

  /** To erase by the retention, connected or not: never later than the service's time, nor a day after this computer's own */
  atLeast(): string | null {
    const at = this.count()
    if (at === null) return null
    if (at - this.stored >= STEP) this.keep(at)
    return new Date(at).toISOString()
  }

  private keep(time: number): void {
    this.stored = time
    // One that is not kept is told again by the next one
    this.kept.put(new Date(time).toISOString()).catch(() => {})
  }

  private read(): string {
    try {
      return this.kept.get() ?? ''
    } catch {
      return ''
    }
  }

  private count(): number | null {
    if (!this.last) {
      const time = Date.parse(this.read())
      if (Number.isNaN(time)) return null
      this.last = { time, count: this.counter() }
    }
    return Math.min(END, this.last.time + this.counter() - this.last.count)
  }
}
