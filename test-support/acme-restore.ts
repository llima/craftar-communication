// The service after its operator put an earlier database back (Spec 68 section 8.4): closed until it is confirmed, with the
// records that each computer offers kept apart.

import * as P from '../protocol/index'
import { ServiceError, type Ask } from '../src/connection'
import type { Service } from './acme-plugin'
import { newId } from './acme-team'

/** `seq`: the last record that is still there. `event`: the last event, all of them when it is not given. */
export async function restore(s: Service, seq: number, event = s.next() - 1) {
  const [before, events] = [s.team.fork(), s.events]
  await s.team.back(seq)
  s.events = s.events.filter((e) => e.event <= event)
  s.more = event - s.events.length
  let state = s.team.state
  const w = {
    before, events, incarnation: newId(), offered: [] as number[],
    offer: [] as P.SignedRecord[],
    /** What each offered record is answered in place of `ok`, while it gives something */
    refuse: (_: number): string | null => null,
    /** Opens the team with this many of the records that were offered */
    async confirm(n = 0) {
      s.closed = null
      for (const r of w.offer.slice(0, n)) s.record(await s.team.keep(r))
      s.team.keys = before.keys.slice(0, s.team.state.epochs.length)
    },
  }
  s.closed = async (f: Ask) => {
    if (f.type === 'log') return null
    if (f.type !== 'append' || !f.lost) throw new ServiceError('restoring')
    const { record, hash } = await P.readRecord(f.record)
    w.offered.push(record.seq)
    const no = w.refuse(record.seq)
    if (no) throw new ServiceError(no as 'invalid')
    if ((await Promise.all(w.offer.map(async (r) => (await P.readRecord(r)).hash))).includes(hash)) return { type: 'ok', n: 1, seq: record.seq }
    try {
      state = (await P.applyRecord(state, f.record)).state
    } catch {
      throw new ServiceError('log_conflict')
    }
    w.offer.push(f.record)
    return { type: 'ok', n: 1, seq: record.seq }
  }
  return w
}
