// The service's time on this computer (Spec 68 section 7). It never goes back: a delivery's 24 hours count on it.

export class TeamClock {
  private readonly kept: { get(): string | null; put(t: string): Promise<void> }
  private readonly counter: () => number
  /** A time, and what the counter said then */
  private last: { time: number; count: number } | null = null
  private heard = false

  /** `counter`: milliseconds that only grow, whatever the person does to the computer's clock */
  constructor(kept: { get(): string | null; put(t: string): Promise<void> }, counter: () => number) {
    this.kept = kept
    this.counter = counter
  }

  hello(time: string): void {
    this.last = { time: Math.max(Date.parse(time), this.count() ?? 0), count: this.counter() }
    this.heard = true
    // One that is not kept is told again by the next hello
    this.kept.put(new Date(this.last.time).toISOString()).catch(() => {})
  }

  /** To sign with: `null` until the service said its time in this run */
  now(): string | null {
    return this.heard ? this.atLeast() : null
  }

  /** To erase by the retention, connected or not: never later than the service's time */
  atLeast(): string | null {
    const at = this.count()
    return at === null ? null : new Date(at).toISOString()
  }

  private count(): number | null {
    if (!this.last) {
      const time = Date.parse(this.kept.get() ?? '')
      if (Number.isNaN(time)) return null
      this.last = { time, count: this.counter() }
    }
    return this.last.time + Math.floor(this.counter() - this.last.count)
  }
}
