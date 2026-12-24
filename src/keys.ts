// The team's keys, one for each epoch (Spec 69 section 7.1). They are sealed on the disk with the storage key, which is in the
// computer's key store: that one keeps a secret of one size, however many epochs a team has.
//
// A key is here only once the disk gave it back as it was written, and until then the earlier ones stay as they were.

import { fromB64, type Bytes } from '../protocol/index'
import { Queue } from './host'
import type { Blob, Store } from './store'
import type { Vault } from './vault'

/** The first epoch's first; `null` for one that this computer does not have */
type List = (string | null)[]

export class Keys {
  private readonly vault: Vault
  private readonly blob: Blob<List>
  private readonly queue = new Queue()
  /** As the disk has them */
  private held: List = []

  constructor(p: { vault: Vault; store: Store }) {
    this.vault = p.vault
    this.blob = p.store.blob('keys')
    this.load()
  }

  /** Again after the store opened, or was erased */
  load(): void {
    this.held = this.blob.get() ?? []
  }

  all(): List {
    return [...this.held]
  }

  /** It throws while the key store does not answer */
  get(epoch: number): Bytes | null {
    this.vault.secret()
    const key = this.held[epoch - 1]
    return key ? fromB64(key) : null
  }

  /** `wrong`: those that are to go, where nothing else came in their place */
  add(found: List, wrong: List = []): Promise<void> {
    return this.queue.run(() =>
      this.put(Array.from({ length: Math.max(found.length, this.held.length) }, (_, i) => {
        const mine = this.held[i] ?? null
        return found[i] ?? (mine === wrong[i] ? null : mine)
      })),
    )
  }

  /** Those of another team, or of none */
  replace(keys: List): Promise<void> {
    return this.queue.run(() => this.put(keys))
  }

  private async put(next: List): Promise<void> {
    if (next.length === this.held.length && next.every((k, i) => k === this.held[i])) return
    await this.blob.put(next.length ? next : null)
    this.held = next
  }
}
