// What belongs to one team stops with it: whatever of it is still on its way finds every door closed, and the next team's
// key, disk and connection are out of its reach.

import { StoreFailed } from './host'

export class Ending {
  private over = false
  private readonly ends = new Set<() => void>()

  isOver(): boolean {
    return this.over
  }

  end(): void {
    this.over = true
    for (const end of this.ends) end()
    this.ends.clear()
  }

  /** The same object until the end. After it, each of its functions throws, and so does what they had given. */
  within<T extends object>(target: T, inner: readonly string[] = []): T {
    return new Proxy(target, {
      get: (t, key) => {
        const its = Reflect.get(t, key, t)
        if (typeof its !== 'function') return inner.includes(String(key)) ? this.within(its as object) : its
        return (...args: unknown[]) => {
          if (this.over) throw new StoreFailed()
          const given = its.apply(t, args)
          return inner.includes(String(key)) ? this.within(given as object) : given
        }
      },
    })
  }

  /** Its answer, or the end, whichever comes first. After the end it does not begin. */
  race<T>(work: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      if (this.over) throw new StoreFailed()
      const end = () => reject(new StoreFailed())
      this.ends.add(end)
      work().then(resolve, reject).finally(() => this.ends.delete(end))
    })
  }
}
