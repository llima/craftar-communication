// The one secret in the computer's key store (Spec 69 section 7.1), and what it seals.

import type { SecretsApi } from 'orca'
import { concat, fromB64, fromUtf8, open, randomBytes, seal, toB64, utf8 } from '../protocol/index'
import { HostStore, Queue, StoreFailed } from './host'

export type Secret = {
  v: 1
  /** `null` until this computer entered a team */
  team: string | null
  /** The two private keys, as seeds */
  machine: { id: string; sign: string; box: string }
  /** How many the team had when its log was last read here: an old disk shows fewer */
  epochs: number
  /** The key of everything that the plugin stores */
  storage: string
}

/** `missing`: this computer has no key store. `locked`: there is something of ours that cannot be opened now. */
export type VaultState = 'none' | 'ready' | 'locked' | 'missing'

const NAME = 'machine'
/** The store takes 65,536, and a secret has some 300 */
const MOST = 60_000

export class Vault {
  private readonly secrets: SecretsApi
  private readonly protection: () => Promise<'os-keyring' | 'unavailable'>
  private readonly queue = new Queue()
  private readonly host = new HostStore()
  private now: VaultState = 'missing'
  private held: Secret | null = null
  /** The storage key as it was last read: a later reading that fails does not forget it */
  private name: string | null = null
  /** The store may hold something else than `held`, which is then the only good copy: `locked` until it is written */
  private unsaved = false
  /** A `create` of this run failed: what cannot be read there is its own */
  private halfMade = false

  constructor(secrets: SecretsApi, protection: () => Promise<'os-keyring' | 'unavailable'>) {
    this.secrets = secrets
    this.protection = protection
  }

  state(): VaultState {
    return this.now
  }

  /** One read. `sealed`: the storage holds something of ours, so an empty key store is not a new computer. */
  open(sealed: boolean): Promise<VaultState> {
    return this.queue.run(async () => {
      if (this.unsaved) return (this.now = (await this.saved(this.held as Secret)) ? 'ready' : 'locked')
      const no = sealed ? 'locked' : 'missing'
      this.held = null
      this.now = no
      // A write on its way could still change what is read
      if (!this.host.settled()) return no
      if ((await this.host.read(this.protection).catch(() => 'unavailable')) !== 'os-keyring') return no
      const text = await this.host.read(() => this.secrets.get(NAME)).catch(() => undefined)
      if (text === undefined) return no
      this.held = readSecret(text)
      if (this.held || !sealed) this.name = this.held?.storage ?? null
      const empty = text === null || this.halfMade
      if (this.held) this.halfMade = false
      return (this.now = this.held ? 'ready' : empty && !sealed ? 'none' : 'locked')
    })
  }

  create(s: Secret): Promise<void> {
    return this.queue.run(async () => {
      if (this.now !== 'none') throw new StoreFailed()
      const text = written(s)
      this.halfMade = true
      this.now = 'missing'
      if (!(await this.write(text))) throw new StoreFailed()
      this.halfMade = false
      this.held = readSecret(text)
      this.name = s.storage
      this.now = 'ready'
    })
  }

  /** To enter a team, or leave one: nobody is told of the change before it was read back */
  keep(change: (s: Secret) => Secret): Promise<void> {
    return this.queue.run(async () => {
      const before = this.secret()
      const next = change(structuredClone(before))
      // Everything stored is sealed with it
      if (next.storage !== before.storage) throw new StoreFailed()
      const text = written(next)
      if (await this.write(text).catch(() => false)) {
        this.held = readSecret(text)
        return
      }
      // `held` may be the only good copy now: it goes back, or stays here until it can
      this.unsaved = !(await this.write(JSON.stringify(before)).catch(() => false))
      if (this.unsaved) this.now = 'locked'
      throw new StoreFailed()
    })
  }

  /** Only when the person erases this copy, or the team's log says it was deleted, and after the storage. Also what does not open.
   * `only`: the storage key of the one to erase, when it was ever read: another one that is there now stays.
   * It stays `locked` until `open` looks again: a team made while something of the storage stays would go with it. */
  erase(only: string | null = null): Promise<void> {
    return this.queue.run(async () => {
      this.held = null
      this.unsaved = false
      this.now = 'locked'
      const there = only === null ? null : readSecret(await this.host.read(() => this.secrets.get(NAME)))
      if (there && there.storage !== only) return
      await this.host.write(() => this.secrets.delete(NAME))
      if ((await this.host.read(() => this.secrets.get(NAME))) !== null) throw new StoreFailed()
    })
  }

  /** Orca did not answer a write: nothing is written until it does, or before a restart of Orca. Nobody asks yet: its sentence
   * waits for the user (`OPEN`). */
  stuck(): boolean {
    return !this.host.settled()
  }

  secret(): Secret {
    if (this.now !== 'ready' || !this.held) throw new StoreFailed()
    return this.held
  }

  /** Also while a write is in doubt, or the key store does not answer. It names what an erase is for. */
  named(): string | null {
    return this.name
  }

  /** The entry's name is part of what is sealed: a value moved to another entry does not open */
  async seal(entry: string, plain: string): Promise<string> {
    const nonce = randomBytes(12)
    return 'v1.' + toB64(concat(nonce, await seal(fromB64(this.secret().storage), nonce, utf8(plain), entry)))
  }

  /** `null` for what does not open */
  async unseal(entry: string, sealed: string): Promise<string | null> {
    const key = fromB64(this.secret().storage)
    try {
      if (!sealed.startsWith('v1.')) return null
      const all = fromB64(sealed.slice(3))
      return fromUtf8(await open(key, all.subarray(0, 12), all.subarray(12), entry))
    } catch {
      return null
    }
  }

  /** Whether it was read back as written */
  private async write(text: string): Promise<boolean> {
    await this.host.write(() => this.secrets.set(NAME, text))
    return (await this.host.read(() => this.secrets.get(NAME))) === text
  }

  /** After a `keep` that failed. A whole secret that is there came by it, and is taken; else the one held goes back. */
  private async saved(held: Secret): Promise<boolean> {
    if (!this.host.settled()) return false
    const text = await this.host.read(() => this.secrets.get(NAME)).catch(() => undefined)
    if (text === undefined) return false
    const there = readSecret(text)
    // Nobody of this run wrote another one's
    if (there && there.storage !== held.storage) return false
    if (there) this.held = there
    else if (!(await this.write(JSON.stringify(held)).catch(() => false))) return false
    this.unsaved = false
    return true
  }
}

function written(s: Secret): string {
  const text = JSON.stringify(s)
  if (text.length > MOST || !readSecret(text)) throw new StoreFailed()
  return text
}

function readSecret(text: string | null): Secret | null {
  try {
    const s = JSON.parse(text ?? '')
    const key = (x: unknown) => fromB64(x, 32)
    if (s.v !== 1 || !(s.team === null || typeof s.team === 'string') || typeof s.machine.id !== 'string' || s.machine.id === '' || !Number.isSafeInteger(s.epochs) || s.epochs < 0) return null
    for (const k of [s.machine.sign, s.machine.box, s.storage]) key(k)
    Object.freeze(s.machine)
    return Object.freeze(s)
  } catch {
    return null
  }
}
