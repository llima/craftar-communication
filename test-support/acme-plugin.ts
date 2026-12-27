// The plugin of one computer without its worker: everything that receives and sends, over a fake Orca and a fake service.

import * as P from '../protocol/index'
import { Changes } from '../src/changes'
import { TeamClock } from '../src/clock'
import type { Hello } from '../src/connection'
import { Deliveries, type Delivery } from '../src/deliveries'
import { Drafts, type Draft } from '../src/drafts'
import { Mail, type Item } from '../src/mail'
import { Outbox } from '../src/outbox'
import { Recovery } from '../src/recovery'
import { Restorer } from '../src/restore'
import { Store } from '../src/store'
import { Talks } from '../src/talks'
import { Team } from '../src/team'
import { Vault } from '../src/vault'
import { mailService } from './acme-mail'
import { AcmeTeam, AT, newId, newMachine, type Machine } from './acme-team'
import { fakeSecrets, fakeStorage } from './fake-host'
import { hello as helloFrame } from './fake-server'

export const DAY = 24 * 60 * 60_000
export const INCARNATION = P.toB64(P.randomBytes(16))
export const later = (days: number) => new Date(Date.parse(AT) + days * DAY).toISOString()
export const soon = (ms = 10) => new Promise((r) => setTimeout(r, ms))
export type Service = ReturnType<typeof mailService>

export async function plugin(m: Machine, s: Service, o: { data?: Map<string, string>; secrets?: ReturnType<typeof fakeSecrets>; open?: typeof P.openMessage; time?: { ms: number; connected?: boolean } } = {}) {
  const { data = new Map<string, string>(), secrets = fakeSecrets(), time = { ms: 0 } } = o
  const disk = fakeStorage(data)
  const vault = new Vault(secrets.api, secrets.protection)
  const said: string[] = []
  const connected = () => time.connected !== false
  const store = new Store(disk.api, vault, (e) => said.push(e))
  if ((await vault.open((await store.look()) === 'sealed')) === 'none')
    await vault.create({ v: 1, epochs: 0, team: s.team.state.team, machine: { id: m.id, sign: m.sign, box: m.box }, storage: P.toB64(P.randomBytes(32)) })
  await store.open()
  const clock = new TeamClock(store.blob<string>('clock'), () => time.ms)
  const team = new Team({ vault, store, ask: s.ask, clock, connected })
  await team.load()
  const now = () => Date.parse(clock.atLeast() ?? AT)
  let mail!: Mail
  const deliveries = new Deliveries(store.table<Delivery>('deliveries'), now, async () => ({ answered: true, open: true, agent: 'claude', session: 's' }), (id) => mail.handed(id))
  const drafts = new Drafts(store.table<Draft>('drafts'), now)
  const talks = new Talks(store)
  const news: Item[] = []
  mail = new Mail({ team, store, deliveries, drafts, talks, ask: s.ask, clock, after: (ms, run) => { waits.push(ms); timers.push(run) }, arrived: (i) => news.push(i), notDelivered: (id) => outbox.notDelivered(id), forget: (id): Promise<void> => outbox.forget(id), answers: () => outbox.answers(), open: o.open })
  const timers: (() => void)[] = []
  /** Of the timers of the mail */
  const waits: number[] = []
  const outbox: Outbox = new Outbox({ team, mail, vault, store, drafts, talks, ask: s.ask, clock, connected, after: (_, run) => void timers.push(run) })
  const recovery = new Recovery({ team, store })
  const restorer = new Restorer({ team, ask: s.ask })
  const changes = new Changes({ team, mail, vault, store, recovery, ask: s.ask, clock, connected, random: P.randomBytes, after: (_, run) => void timers.push(run) })
  const hello = (incarnation = INCARNATION) => {
    const h = helloFrame({ incarnation, time: AT }) as Hello
    clock.hello(h.time)
    team.hello(h)
  }
  hello()
  /** Another connection, to the service that this names */
  const connect = async (incarnation = INCARNATION) => {
    hello(incarnation)
    team.served()
    return (await restorer.ready(s.ready())) && restorer.open(s.ready(), () => mail.resume(s.ready()))
  }
  const again = (over: typeof o = {}) => plugin(m, s, { data, secrets, time, ...over })
  const hand = (message: string, terminal = 't1') => deliveries.make({ message, terminal, agent: 'claude', session: 's', workspace: 'w', tab: 'COORDINATOR', where: 'acme', title: null })
  const reply = (inReplyTo: string) => drafts.add({ to: newId(), conversation: newId(), inReplyTo, title: null, text: 'x', origin: { terminal: null, agent: null, session: null, tab: null, workspace: null } })
  return { restorer, connect, mail, changes, recovery, outbox, team, store, vault, deliveries, drafts, talks, clock, time, timers, waits, news, said, data, disk: disk.w, secrets, hello, again, hand, reply, resume: () => mail.resume(s.ready()) }
}
export type Plugin = Awaited<ReturnType<typeof plugin>>

/** Ana owns the team; Ben and Cat are in it. The plugin is Ana's, and its cursor began. */
export async function acme(o: Parameters<typeof plugin>[2] = {}, page?: number) {
  const ana = await newMachine()
  const t = await AcmeTeam.create(ana)
  const ben = await t.join(ana, 'Bén', await newMachine())
  const cat = await t.join(ana, 'Cat', await newMachine())
  const s = mailService(t, page)
  for (const r of t.records) s.record(r)
  const p = await plugin(ana, s, o)
  await p.resume()
  s.asked.length = 0
  return { t, ana, ben, cat, s, p }
}
