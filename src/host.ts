// One call to Orca's storage or key store: a limit on the wait, and a pause when Orca asks for one.

/** Nothing of the cause is kept: an error of the host can quote what it was given */
export class StoreFailed extends Error {
  constructor() {
    super('store_failed')
  }
}

const AT_MOST = 30_000
const PAUSES = 5

/** A call that never answers has failed: every write behind it waits for it */
export async function hostCall<T>(call: () => Promise<T>): Promise<T> {
  for (let pauses = 0; ; pauses++) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new StoreFailed()), AT_MOST)))
      // The wait alone keeps no process alive
      timer?.unref()
      return await Promise.race([call(), late])
    } catch (e) {
      const { code, retryAfterMs } = (e ?? {}) as { code?: unknown; retryAfterMs?: unknown }
      if (code !== 'rate_limited' || pauses === PAUSES) throw new StoreFailed()
      const wait = typeof retryAfterMs === 'number' && retryAfterMs >= 0 ? Math.min(retryAfterMs, AT_MOST) : 1_000
      await new Promise((r) => setTimeout(r, wait))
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
