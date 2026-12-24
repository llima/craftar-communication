// One computer at the service's door: what enters a team and what changes it, over a fake Orca. Nothing dials by itself.

import * as P from '../protocol/index'
import { TeamClock } from '../src/clock'
import type { Hello } from '../src/connection'
import { Entering } from '../src/entering'
import { Recovery } from '../src/recovery'
import { Restorer } from '../src/restore'
import { Store } from '../src/store'
import { Team } from '../src/team'
import { Vault } from '../src/vault'
import type { Gate } from './acme-gate'
import { mailService } from './acme-mail'
import type { Service } from './acme-plugin'
import { AT, newId, type AcmeTeam, type Machine } from './acme-team'
import { fakeSecrets, fakeStorage } from './fake-host'
import { hello } from './fake-server'

export const service = (t: AcmeTeam, page?: number): Service => {
  const s = mailService(t, page)
  for (const r of t.records) s.record(r)
  return s
}

/** An invitation as the plugin of `by` makes it, with its wrap at the service */
export async function invitation(g: Gate, by: Machine, person?: string): Promise<{ id: string; code: string }> {
  const t = g.team() as AcmeTeam
  const [id, secret, nonce] = [newId(), P.randomBytes(32), P.randomBytes(12)]
  const { sign, wrap } = await P.inviteKeys(secret, t.state.team)
  await t.keep(await t.signed('invite', by, { invite: id, key: sign.pub, kind: person ? 'machine' : 'member', ...(person && { person }), expiresAt: '2026-01-02T00:00:00.000Z' }))
  const ct = await P.seal(wrap, nonce, P.packKeys(t.keys), P.aad.invite(t.state.team, id, t.state.epochs.length))
  g.wraps.set(id, { nonce: P.toB64(nonce), ct: P.toB64(ct) })
  return { id, code: await P.writeCode({ kind: person ? 'machine' : 'invite', team: t.state.team, invite: id, secret }) }
}

export async function computer(g: Gate, o: { data?: Map<string, string>; secrets?: ReturnType<typeof fakeSecrets> } = {}) {
  const { data = new Map<string, string>(), secrets = fakeSecrets() } = o
  const disk = fakeStorage(data)
  const vault = new Vault(secrets.api, secrets.protection)
  const store = new Store(disk.api, vault, () => {})
  if ((await vault.open((await store.look()) === 'sealed')) === 'ready') await store.open()
  const time = { ms: 0 }
  const clock = new TeamClock(store.blob<string>('clock'), () => time.ms)
  let entering!: Entering
  const door = g.door({
    hello: () => {
      clock.hello(AT)
      team.hello(hello({ incarnation: g.incarnation }) as Hello)
    },
    // In the order of `Plugin.ready`
    ready: async (r) => {
      team.served()
      if (entering.byMachine() && !(await restorer.ready(r))) return
      await entering.ready(r)
    },
    line: (l) => entering.line(l),
  })
  const team = new Team({ vault, store, ask: door.ask, clock, connected: door.online })
  const restorer = new Restorer({ team, ask: door.ask })
  await team.load()
  const recovery = new Recovery({ team, store })
  const later: (() => void)[] = []
  /** Every wait that was asked for, in milliseconds */
  const waits: number[] = []
  entering = new Entering({ vault, store, team, recovery, clock, connection: door, post: g.post, random: P.randomBytes, after: (ms, run) => { waits.push(ms); later.push(run) } })
  /** Behind whatever is signed or sealed now, however busy the machine is */
  const soon = async () => {
    await new Promise((r) => setTimeout(r, 2))
    await crypto.subtle.digest('SHA-256', new Uint8Array(1))
  }
  /** Connections and waits that are over, until nothing more is due or `most` of them passed */
  const turns = async (most: number) => {
    let seen = -1
    for (let n = 0, idle = 0; n < most && idle < 25; ) {
      await soon()
      const [due, done] = [later.shift(), disk.w.writes.length + secrets.w.writes + g.posts.length]
      due?.()
      if (due || (await door.turn())) [n, idle] = [n + 1, 0]
      else if (done !== seen) [seen, idle] = [done, 0]
      else idle++
    }
    await soon()
  }
  /** One after another: two of them would serve the same connection */
  let last = Promise.resolve()
  const run = (most = 12) => (last = last.then(() => turns(most)))
  return { vault, store, team, clock, recovery, entering, door, later, waits, run, data, secrets, disk: disk.w, time, again: () => computer(g, { data, secrets }) }
}
export type Computer = Awaited<ReturnType<typeof computer>>
