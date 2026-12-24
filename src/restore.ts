// After the service's database went back to an earlier moment (Spec 68 section 8.4, Spec 69 section 5.6). While the team is
// closed, what this computer knows and the service lost is offered, unchanged. Once it is open its log is compared with the
// one that is here: this computer goes on when that one begins with its own, and is out when it does not.

import type { Connection } from './connection'
import { ServiceError } from './connection'
import type { Team } from './team'

type Asks = { team: Team; ask: Connection['ask'] }

export class Restorer {
  private readonly team: Team
  private readonly ask: Asks['ask']
  /** What is here and not there could not be handed over, on this connection */
  private stop = false

  constructor(p: Asks) {
    this.team = p.team
    this.ask = p.ask
  }

  stopped(): boolean {
    return this.stop && this.team.restoring()
  }

  /** Before anything else of a connection. `false`: nothing more is read or sent on it. */
  async ready(r: { seq: number; event: number }): Promise<boolean> {
    this.stop = false
    if (!this.compares()) {
      // A log that ends before the one here is a restore too, when the service says that it is closed
      if (r.seq >= (this.team.state()?.seq ?? 0) || (await this.isOpen(r.event))) return true
      this.team.shuts()
    }
    // Each confirmation closes every connection: one that opened stays so to the end of this one
    for (let conflicts = 0; ; ) {
      if (await this.isOpen(r.event)) return this.goesOn(r.seq, r)
      const how = await this.offer(r.seq)
      if (how === 'forbidden') {
        // The operator refuses it, or the team was opened a moment ago
        if (await this.isOpen(r.event)) return this.goesOn(r.seq, r)
      } else if (how === 'log_conflict' && ++conflicts < 2) continue
      this.stop = how !== null
      return false
    }
  }

  /** What is asked once the team is open. One that is closed says so to whatever is asked first, also under the name it had. */
  async open(r: { seq: number; event: number }, work: () => Promise<void>): Promise<boolean> {
    try {
      await work()
      return true
    } catch (e) {
      if (!(e instanceof ServiceError) || e.code !== 'restoring') throw e
      this.team.shuts()
      if (await this.ready(r)) throw new ServiceError('lost')
      return false
    }
  }

  /** The service says that this computer, or the team, is out. It serves the log, and the same one whatever the operator confirms. */
  async refused(): Promise<void> {
    if (this.compares()) await this.goesOn(Infinity)
  }

  /** One that was left out looks at each connection whether the log that is here came back */
  private compares(): boolean {
    return this.team.restoring() || this.team.out() !== null
  }

  private async isOpen(event: number): Promise<boolean> {
    try {
      await this.ask({ type: 'sync', after: event }, 'events')
      return true
    } catch (e) {
      if (!(e instanceof ServiceError) || e.code !== 'restoring') throw e
      return false
    }
  }

  private async goesOn(head: number, opened?: { seq: number; event: number }): Promise<boolean> {
    const { common, whole } = await this.team.compare(head)
    await (whole ? this.team.adopt(opened) : this.team.leaveOut(common))
    return whole
  }

  /** `null`: there is nothing to hand over, or all of it was */
  private async offer(head: number): Promise<'log_conflict' | 'forbidden' | 'stopped' | null> {
    const { common, whole, differs } = await this.team.compare(head)
    if (whole || differs) return null
    const records = this.team.after(common)
    if (records === null) return 'stopped'
    for (const record of records) {
      try {
        await this.ask({ type: 'append', record, lost: true }, 'ok')
      } catch (e) {
        if (!(e instanceof ServiceError) || ['lost', 'internal', 'rate_limited'].includes(e.code)) throw e
        // Closed to offers too, for now
        if (e.code === 'restoring') return null
        return e.code === 'log_conflict' || e.code === 'forbidden' ? e.code : 'stopped'
      }
    }
    return null
  }
}
