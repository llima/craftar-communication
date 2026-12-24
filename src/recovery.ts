// The recovery codes made here and not confirmed yet (Spec 68 section 5.1). Each is sealed before its record leaves, and is
// shown once the team's log says that it is the one in force.

import { recoveryKeys, writeRecovery, type Bytes } from '../protocol/index'
import { Queue } from './host'
import type { Blob, Store } from './store'
import type { Team } from './team'

/** `sign`: what the log names it by. `seq`: the place of its record. */
type Made = { code: string; sign: string; seq: number }
export type NewRecovery = { code: string; pubs: { sign: string; box: string } }

export async function newRecovery(first20: Bytes, team: string): Promise<NewRecovery> {
  const { sign, box } = await recoveryKeys(first20)
  return { code: writeRecovery(first20, team), pubs: { sign: sign.pub, box: box.pub } }
}

export class Recovery {
  private readonly team: Team
  private readonly blob: Blob<Made[]>
  private readonly queue = new Queue()

  constructor(p: { team: Team; store: Store }) {
    this.team = p.team
    this.blob = p.store.blob('recovery')
  }

  /** Before the record that brings it leaves. Those whose place in the log another record took go. */
  keep(r: NewRecovery, seq: number): Promise<void> {
    return this.queue.run(async () => {
      const state = this.team.state()
      const here = (this.blob.get() ?? []).filter((m) => m.sign !== r.pubs.sign && (m.sign === state?.recoveryKeys.sign || m.seq > (state?.seq ?? 0)))
      await this.blob.put([...here, { code: r.code, sign: r.pubs.sign, seq }])
    })
  }

  /** The one in force, until the person says that they saved it */
  pending(): string | null {
    return this.shown()?.code ?? null
  }

  /** It came with the team, which this computer made */
  first(): boolean {
    return this.shown()?.seq === 1
  }

  private shown(): Made | undefined {
    const sign = this.team.state()?.recoveryKeys.sign
    return sign === undefined ? undefined : (this.blob.get() ?? []).find((m) => m.sign === sign)
  }

  /** `code`: the one that was on the screen. Another may be in force by now. */
  saved(code: string): Promise<void> {
    return this.queue.run(async () => {
      const left = (this.blob.get() ?? []).filter((m) => m.code !== code)
      await this.blob.put(left.length ? left : null)
    })
  }
}
