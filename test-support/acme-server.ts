// The service on loopback, over real sockets, with the rules of `acme-gate`: who may connect, and what each question gets.

import * as P from '../protocol/index'
import { ServiceError, type Ask, type Line, type Login } from '../src/connection'
import type { Gate } from './acme-gate'
import type { mailService } from './acme-mail'
import { AT } from './acme-team'
import { fakeServer, hello, type Peer } from './fake-server'

type Seen = { role: string; type: Ask['type'] }

export async function acmeServer(g: Gate) {
  const w = {
    /** Each question, in order, of all connections */
    frames: [] as Seen[],
    logins: 0,
    incarnation: P.toB64(P.randomBytes(16)),
    /** What a connection is told in place of its `ready`, unsigned as such words are */
    says: null as string | null,
    /** Before anything else of a connection; `true` when it served it whole */
    instead: async (_: Peer): Promise<boolean> => false,
  }
  const peers = new Set<Peer>()
  const live = new Map<Peer, { sent: number }>()
  const mail = () => g.service() as ReturnType<typeof mailService>
  /** To each computer that is connected, what it was not told yet */
  const flush = () => {
    for (const [p, at] of live) {
      for (const e of mail().events ?? []) if (e.event > at.sent) p.send({ type: 'event', ...e })
      at.sent = mail().next() - 1
    }
  }

  const serve = async (p: Peer) => {
    peers.add(p)
    void p.closed.then(() => peers.delete(p))
    if (await w.instead(p)) return
    p.send(hello({ time: AT, incarnation: w.incarnation }))
    const signed = await p.next()
    w.logins++
    const refuse = (code: string) => {
      p.send({ type: 'error', code })
      p.close(1008)
    }
    const t = g.team()
    if (w.says && w.says !== 'removed' && w.says !== 'team_deleted') return refuse(w.says)
    if (!t) return refuse('not_found')
    let who: Login
    let serves: P.Serve = 'open'
    try {
      const { auth, serve: how } = await P.checkAuth(t.state, { payload: signed.payload, sig: signed.sig })
      serves = how
      const pub = auth.role === 'machine' ? t.state.machines.find((m) => m.id === auth.id)!.sign : auth.role === 'invite' ? t.state.invites.find((i) => i.id === auth.id)!.key : t.state.recoveryKeys.sign
      who = { team: auth.team, role: auth.role, id: auth.id, code: auth.code, key: { pub } as P.SignKey }
    } catch (e) {
      return refuse(e instanceof P.Refused ? e.reason : 'internal')
    }
    let over = false
    const d = g.door({
      hello: () => {},
      ready: async (r) => {
        const word = w.says ?? (serves === 'open' || g.blind ? null : serves)
        if (word) return p.send({ type: 'error', code: word })
        p.send(r)
        if (who.role === 'machine') live.set(p, { sent: r.event })
      },
      line: async ({ why }: Line) => {
        p.send({ type: 'error', code: why })
        // The log is still served to a computer that was removed
        if (why !== 'removed' && why !== 'team_deleted') over = true
      },
    })
    void p.closed.then(() => live.delete(p))
    d.as(who)
    await d.turn()
    if (over) return p.close(1008)
    for (;;) {
      const { n, ...f } = await p.next()
      w.frames.push({ role: who.role, type: f.type })
      try {
        p.send({ ...(await d.ask(f, '')), n })
      } catch (e) {
        p.send({ type: 'error', n, code: e instanceof ServiceError ? e.code : 'internal' })
        continue
      }
      flush()
      if (f.type === 'append' && who.role !== 'machine') return p.close(1000)
    }
  }
  const server = await fakeServer([serve], (req, body, res) => {
    const answer = (status: number, what: object) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(what))
    g.post(req.url, JSON.parse(body)).then((a: object) => answer(200, a), (e: unknown) => answer(400, { type: 'error', code: e instanceof ServiceError ? e.code : 'internal' }))
  })
  return Object.assign(w, {
    server, url: server.url, flush, live,
    drop: () => { for (const p of [...peers]) p.drop() },
    count: (type: Ask['type']) => w.frames.filter((f) => f.type === type).length,
  })
}
export type Server = Awaited<ReturnType<typeof acmeServer>>
