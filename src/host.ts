// Orca's storage and key store, as they may fail: a call may have no answer, and one that failed may have taken effect,
// or take effect later.

/** Nothing of the cause is kept: an error of the host can quote what it was given */
export class StoreFailed extends Error {
  constructor() {
    super('store_failed')
  }
}

const AT_MOST = 30_000
let atMost = AT_MOST
export function setWaitForTests(ms: number | null): void {
  atMost = ms ?? AT_MOST
}
const PAUSES = 5

/** One of the two stores. After a write that has no answer nothing more is written, or the late one could undo it. */
export class HostStore {
  private pending: Promise<void> | 'for ever' | null = null

  /** Whether every write so far took effect or never will */
  settled(): boolean {
    return this.pending === null
  }

  /** Orca gave up on a write, and will not say how it ended: nothing is written again before a restart */
  stuck(): boolean {
    return this.pending === 'for ever'
  }

  read<T>(call: () => Promise<T>): Promise<T> {
    return answered(call, () => {})
  }

  async write(call: () => Promise<void>): Promise<void> {
    if (this.pending) throw new StoreFailed()
    // `null`: Orca gave up waiting for its own store, and says nothing when that one ends
    const left = (going: Promise<void> | null) => {
      if (!going) return void (this.pending = 'for ever')
      const done: Promise<void> = going.then(
        () => this.end(done, null),
        (e) => this.end(done, gaveUp(e) ? 'for ever' : null)
      )
      this.pending = done
    }
    await answered(call, left)
  }

  private end(its: Promise<void>, then: 'for ever' | null): void {
    if (this.pending === its) this.pending = then
  }
}

const codeOf = (e: unknown) => (e as { code?: unknown } | null)?.code
const gaveUp = (e: unknown) => codeOf(e) === 'timeout' || codeOf(e) === 'cancelled'

async function answered<T>(call: () => Promise<T>, left: (going: Promise<T> | null) => void): Promise<T> {
  for (let pauses = 0; ; pauses++) {
    let timer: ReturnType<typeof setTimeout> | undefined
    let late = false
    let going: Promise<T> | null = null
    try {
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(((late = true), new StoreFailed())), atMost)
        // The wait alone keeps no process alive. The short one of a test may be all that it waits for.
        if (atMost === AT_MOST) timer.unref()
      })
      going = call()
      return await Promise.race([going, limit])
    } catch (e) {
      if (late) left(going)
      else if (gaveUp(e)) left(null)
      if (codeOf(e) !== 'rate_limited' || pauses === PAUSES) throw new StoreFailed()
      const wait = (e as { retryAfterMs?: unknown }).retryAfterMs
      await new Promise((r) => setTimeout(r, typeof wait === 'number' && wait >= 0 ? Math.min(wait, AT_MOST) : 1_000))
    } finally {
      clearTimeout(timer)
    }
  }
}

/** Runs one at a time, in the order asked. One that fails stops none of the others. */
export class Queue {
  private last: Promise<unknown> = Promise.resolve()

  run<T>(job: () => Promise<T>): Promise<T> {
    const done = this.last.then(job)
    this.last = done.catch(() => {})
    return done
  }
}
