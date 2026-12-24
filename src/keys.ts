// The team's keys, one for each epoch (Spec 69 section 7.1). They are sealed on the disk with the storage key, which is in the
// computer's key store: that one keeps a secret of one size, however many epochs a team has.
//
// A new key is here only once the disk gave it back as it was written, and until then the earlier ones stay as they were. A key
// opens nothing before it was tested against its epoch in the team's log: the disk may be an old one, or have another team's.

import { fromB64, keyCheck, type Bytes } from '../protocol/index'
import { Queue } from './host'
import type { Store, Whole } from './store'
import type { Vault } from './vault'

/** The first epoch's first; `null` for one that this computer does not have */
type List = (string | null)[]

export class Keys {
  private readonly vault: Vault
  private readonly blob: Whole<List>
  /** What the team's log says of each epoch */
  private readonly checks: () => string[]
  private readonly queue = new Queue()
  /** As the disk has them */
  private held: List = []
  /** Other lists that the disk still has whole, the newest first */
  private others: List[] = []
  /** The check that each one passed */
  private passed: string[] = []

  constructor(p: { vault: Vault; store: Store; checks(): string[] }) {
    this.vault = p.vault
    this.checks = p.checks
    this.blob = p.store.keys
    this.load()
  }

  /** Again after the store opened, or was erased. None opens anything until `add` tested it. */
  load(): void {
    this.held = this.blob.get() ?? []
    this.others = this.blob.others().map(listOf)
    this.passed = []
  }

  /** As the disk has them, tested or not */
  all(): List {
    return [...this.held]
  }

  /** It throws while the key store does not answer */
  get(epoch: number): Bytes | null {
    this.vault.secret()
    const key = this.held[epoch - 1]
    return key && this.passed[epoch - 1] ? fromB64(key) : null
  }

  /** Each epoch of the log keeps the first that passes: one of `found`, or one that the disk has. Those that the log here does not have yet wait for it. */
  add(found: List, checks?: string[]): Promise<void> {
    return this.queue.run(async () => {
      const known = checks ?? this.checks()
      const lists = [found, this.held, ...this.others]
      const next: List = []
      const passed: string[] = []
      for (let i = 0; i < Math.max(known.length, ...lists.map((l) => l.length)); i++) {
        const here = [...new Set(lists.map((l) => l[i] ?? null).filter((k) => k !== null))]
        // Also before the log here has its epoch: whoever added it knew the check
        if (this.passed[i] && (i >= known.length || this.passed[i] === known[i])) [next[i], passed[i]] = [this.held[i], this.passed[i]]
        else if (i >= known.length) next[i] = here[0] ?? null
        else {
          next[i] = null
          for (const k of here) {
            if ((await keyCheck(fromB64(k), i + 1)) !== known[i]) continue
            ;[next[i], passed[i]] = [k, known[i]]
            break
          }
        }
      }
      while (next.at(-1) === null) next.pop()
      await this.put(next)
      this.passed = passed
      if (this.others.some((l) => l.length > known.length)) return
      this.others = []
      this.blob.forget()
    })
  }

  /** Those of another team, or of none */
  replace(keys: List): Promise<void> {
    return this.queue.run(async () => {
      await this.put(keys)
      this.passed = []
      this.others = []
      this.blob.forget()
    })
  }

  private async put(next: List): Promise<void> {
    if (next.length === this.held.length && next.every((k, i) => k === this.held[i])) return
    await this.blob.put(next.length ? next : null)
    this.held = next
  }
}

/** Of the parts that are there, from the first one on: the last key may be cut */
function listOf(text: string): List {
  return [...text.matchAll(/"([\w-]{43})"|null/g)].map((m) => m[1] ?? null)
}
