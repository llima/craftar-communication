// The service's door over an `AcmeTeam`, with no socket: who may connect, by the protocol's own rules, and the wraps of
// invitations. In place of `Connection` for one computer: `as` and `ask`, and what it tells.

import * as P from '../protocol/index'
import { ServiceError, type Ask, type Line, type Login, type Ready } from '../src/connection'
import type { Service } from './acme-plugin'
import { AcmeTeam, AT } from './acme-team'

type On = { hello(): void; ready(r: Ready): Promise<void>; line(l: Line): Promise<void> }

/** `codes`: the operator's, each good for one use. `teams`: what the service holds; one here. */
export function gate(w: { service: Service | null; make(t: AcmeTeam): Service }) {
  const g = {
    codes: new Map<string, string | null>(), wraps: new Map<string, P.Wrap>(), posts: [] as unknown[], logins: [] as string[],
    /** It makes a team for a request with no code */
    open: true,
    /** It serves a computer that was removed as if it were not */
    blind: false,
    /** Another one after each restore */
    incarnation: 'AAAAAAAAAAAAAAAAAAAAAA',
    /** What was asked by a code's connection that may only read the log and enter */
    forbade: [] as string[],
    /** Before each question or call; it may throw */
    before: async (_: { type: string }): Promise<void> => {},
    /** After it took effect, before its answer */
    after: async (_: { type: string }): Promise<void> => {},
  }
  const team = () => w.service?.team ?? null

  const post = async (path: string, body: any): Promise<{ team: string }> => {
    g.posts.push({ path, ...body })
    await g.before({ type: path })
    const free = path === '/v1/teams' && !('code' in body)
    if (free && !g.open) throw new ServiceError('limit_reached')
    if (!free && !g.codes.has(body.code)) throw new ServiceError('code_invalid')
    if (path === '/v1/owner-codes') return { team: team()!.state.team }
    const { hash } = await P.readRecord(body.record)
    // With no code the record alone says which team it is
    const key = free ? hash : body.code
    const used = g.codes.get(key)
    if (used && used !== hash) throw new ServiceError('code_invalid')
    if (!used) {
      const t = new (AcmeTeam as any)() as AcmeTeam
      t.records = []
      await t.keep(body.record)
      g.codes.set(key, hash)
      if (free && w.service) throw new Error('there is a team here')
      w.service = w.make(t)
    }
    await g.after({ type: path })
    return { team: hash }
  }

  /** One computer's connection. It dials when `turn` is called: the tests hold the time. */
  const door = (on: On) => {
    const d = { who: null as Login | null, redial: false, open: false, stopped: false, address: true, over: false, why: null as Line['why'], repeat: false }
    const as = (who: Login | null) => {
      d.who = who
      d.open = false
      d.redial = who !== null && d.address
      // As `Connection` does while the wait of the last refusal holds
      if (who && d.repeat && d.why) void on.line({ state: 'offline', why: d.why })
    }
    const line = (): Line => ({ state: !d.who || !d.address ? 'off' : d.open ? 'ready' : 'offline', why: d.why })
    const end = async (why: Line['why'], again: boolean, wait: number | null = null) => {
      const { who } = d
      d.open = false
      d.redial = again
      d.why = why
      // The log is still served to a computer that was removed
      if (why === 'removed') d.open = true
      await on.line({ state: 'offline', why, ...(wait !== null && { until: Date.now() + wait * 1_000 }) })
      void who
    }
    const serve = (t: AcmeTeam, who: Login) => {
      if (who.team !== t.state.team) return 'not_found'
      if (who.role === 'recovery') return who.key.pub !== t.state.recoveryKeys.sign ? 'unauthenticated' : !g.codes.has(who.code!) ? 'code_invalid' : null
      if (who.role === 'invite') {
        const i = t.state.invites.find((x) => x.id === who.id)
        return !i || i.key !== who.key.pub ? 'unauthenticated' : P.openInvites(t.state).includes(i) ? null : 'invite_closed'
      }
      const m = t.state.machines.find((x) => x.id === who.id)
      return !m || m.sign !== who.key.pub ? 'unauthenticated' : m.to !== null && !g.blind ? 'removed' : null
    }
    /** One connection, to its end or until it is ready. `false`: nobody dials. */
    const turn = async (): Promise<boolean> => {
      const who = d.who
      if (!who || !d.redial) return false
      d.redial = false
      g.logins.push(who.role)
      try {
        await g.before({ type: 'auth' })
      } catch (e) {
        const why = (e as ServiceError).code
        await end(why, ['lost', 'internal', 'restoring', 'rate_limited'].includes(why), (e as ServiceError).retryAfter)
        return true
      }
      // Before it says who may enter, as the service does
      if (team()) on.hello()
      const t = team()
      const no = t ? serve(t, who) : 'not_found'
      if (no) {
        await end(no as Line['why'], false)
        return true
      }
      d.open = true
      const wrap = who.role === 'machine' ? (g.wraps.get(t!.state.machines.find((m) => m.id === who.id)!.invite ?? '') ?? null) : null
      try {
        await on.ready({ type: 'ready', seq: t!.state.seq, event: w.service!.next() - 1, wrap })
      } catch (e) {
        // After the join the service closes: what the owner throws then reaches nobody
        if (d.over && who.role !== 'machine') d.open = false
        else if (d.who === who) await end(e instanceof ServiceError && e.code === 'rate_limited' ? e.code : 'lost', true)
        return true
      }
      return true
    }
    const ask = async (f: Ask, answer: string): Promise<any> => {
      const who = d.who
      if (!who || !d.open) throw new ServiceError('lost')
      await g.before(f)
      const s = w.service as Service
      if (who.role !== 'machine' && f.type !== 'log' && f.type !== 'append') {
        g.forbade.push(f.type)
        throw new ServiceError('forbidden')
      }
      if (f.type === 'keys-stored') {
        g.wraps.delete(s.team.state.machines.find((m) => m.id === who.id)?.invite ?? '')
      } else if (f.type === 'append') {
        const { record } = await P.readRecord(f.record)
        const own = who.role === 'machine' ? record.by === who.id : who.role === 'invite' ? record.type === 'join' && record.invite === who.id : record.type === 'recover'
        if (!own) throw new ServiceError('forbidden')
        const n = s.team.records.length
        const a = await s.ask(f, 'ok')
        if (record.type === 'invite' && f.wrap) g.wraps.set(record.invite, f.wrap)
        if (record.type === 'recover') g.codes.delete(who.code!)
        if (s.team.records.length > n) s.record(f.record)
        await g.after(f)
        return a
      } else {
        const a = await s.ask(f, answer)
        await g.after(f)
        return a
      }
      await g.after(f)
      return { type: 'ok', n: 1 }
    }
    return Object.assign(d, { as, line, ask: ask as any, turn, online: () => d.open })
  }
  return Object.assign(g, { post: post as any, door, team, service: () => w.service, at: AT })
}
export type Gate = ReturnType<typeof gate>
