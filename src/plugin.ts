// The parts together (Spec 69). It decides nothing about a message: it starts each part, tells it of the others, and keeps
// them running when one fails. Nothing here sends, hands over, signs or deletes: only a press does, through the parts.

import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { randomBytes } from '../protocol/index'
import { Changes, Stopped } from './changes'
import { openChannel, type Channel } from './channel'
import { TeamClock } from './clock'
import { answer } from './commands'
import { Connection, post, type Line, type Ready } from './connection'
import { coordinatorNames, listProjects, listRows, look, origin, type Listed } from './coordinators'
import { Deliveries, type Book, type Delivery, type Project } from './deliveries'
import { Drafts, type Draft } from './drafts'
import { Ending } from './ending'
import { Entering, type Entry } from './entering'
import { Queue } from './host'
import type { makeLog } from './log'
import { Mail, type Item } from './mail'
import { candidates, passes, still, systemGroups } from './node-finder'
import { findOrcaCli, NO_ANSWER, runOrca, type OpenForm, type Ran, type SendForm } from './orca-cli'
import { Outbox } from './outbox'
import { Recovery } from './recovery'
import { Restorer } from './restore'
import { Setup, type Parts as SetupParts } from './setup'
import { item, Notices } from './status'
import { addresses, alike, shown } from './shown-text'
import { Talks, projectName } from './talks'
import { Store } from './store'
import { Team, type Gone } from './team'
import { Vault } from './vault'

/** What a test holds in its hand: the home, the time, and which Node there is */
export type World = {
  home: string
  after(ms: number, run: () => void): () => void
  /** Milliseconds that only grow */
  count(): number
  nodes?: Pick<SetupParts, 'candidates' | 'passes' | 'still'>
}

type Log = ReturnType<typeof makeLog>
type Cancel = () => void

const RUN = '.local/share/craftar/communication/run'
const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** Until this computer dials again after an answer that the connection does not repeat by itself */
const REDIAL = 5 * MINUTE
/** At most this often, with nobody asking */
const LOOK = 10_000
/** Between two looks at the terminals that have a message nobody read */
const SWEEP = 30_000
/** The service's word that this computer is out, or that a restore is on its way. The log is read, and only what it says is believed. */
const HINTS: readonly Line['why'][] = ['removed', 'team_deleted', 'not_found', 'unauthenticated', 'restoring']

/** What belongs to one team. All of it is made again when the storage is opened again: nothing of an earlier team stays in memory. */
type Its = {
  team: Team; drafts: Drafts; deliveries: Deliveries; talks: Talks; mail: Mail; outbox: Outbox; recovery: Recovery; changes: Changes; entering: Entering
  restorer: Restorer; notices: Notices; ending: Ending
}

type Farewell = { how: Gone['how'] | 'not_known'; team: string; /** The person did it, on another computer */ mine: boolean; by: { name: string; short: string | null } | null; at: string | null; /** Its person came back with the recovery code, which turned it off */ recovered?: true }

export class Plugin {
  readonly vault: Vault
  readonly store: Store
  readonly setup: Setup
  readonly connection: Connection
  readonly version: string
  private readonly orca: OrcaWorkerApi
  private readonly world: World
  private readonly log: Log
  private readonly clock: TeamClock
  private its: Its

  /** Opening, erasing and opening again, one at a time */
  private readonly turn = new Queue()
  private readonly gate = new Queue()
  private served: Channel | null = null
  private stopped = false
  /** The storage or the key store did not open, and a minute later they are tried again */
  private failed = false
  /** The erase that is on its way: the same signed record may be seen again before it ends */
  private erasing: Promise<void> | null = null
  /** Somebody pressed to enter after that erase: another press to erase is another one */
  private entered = false
  /** An erase that did not end. It is made again before anything is opened: nobody gets back what they erased. */
  private unerased: { key: string | null; refused?: 'key' | 'disk' } | null = null
  /** A start could not end an erase that a stop had cut */
  private cut = false
  /** The team whose copy is erased: why, who and when, in memory only. Of one that was deleted, until the person goes on. */
  private last: Farewell | null = null
  /** What the settings said last. Without an answer nothing is shown. */
  private notify = false
  private down = false
  private opened = false
  private open!: () => void
  /** Resolves then, whether they opened or not */
  readonly opening = new Promise<void>((done) => { this.open = done })
  private told: 'connected' | 'offline' | null = null
  private due = false
  private bar = ''
  private projects: Listed[] = []
  private looked = -Infinity
  /** From when a name that the disk refused is tried again: each failure is drawn, and a drawing asks for the names */
  private renames = -Infinity
  private readonly listeners: (() => void)[] = []
  /** Mine by name, so that each is set once, and those of the parts, which go with them */
  private readonly timers = new Map<string, Cancel>()
  private readonly theirs = new Set<Cancel>()

  constructor(orca: OrcaWorkerApi, world: World, folder: string, log: Log) {
    this.orca = orca
    this.world = world
    this.log = log
    this.vault = new Vault(this.watchedSecrets(orca), async () => (await orca.host.call('secrets.protection')).status)
    this.store = new Store(this.watched(orca), this.vault, log)
    this.clock = new TeamClock(this.store.blob<string>('clock'), world.count)
    this.connection = new Connection(null, {
      hello: (h) => this.team.hello(h),
      ready: (r) => this.guarded(() => this.ready(r)),
      event: (e) => this.guarded(async () => {
        await this.mail.event(e)
        // What was pressed while the log was behind waits for this
        if (!this.settle() && (e.kind === 'record' || this.outbox.leaves())) void this.quietly(() => this.outbox.run())
      }),
      line: (l) => this.line(l),
    }, this.clock)
    this.version = versionOf(folder)
    this.setup = new Setup({
      home: world.home, plugin: folder, version: this.version, groups: systemGroups, load: this.store.setup.load, save: this.store.setup.save,
      candidates: () => this.nodes(), passes, still: (node) => still(node, systemGroups(), process.getuid?.() ?? -1), ...world.nodes,
    })
    this.its = this.made()
  }

  get team(): Team { return this.its.team }
  get mail(): Mail { return this.its.mail }
  get drafts(): Drafts { return this.its.drafts }
  get talks(): Talks { return this.its.talks }
  get deliveries(): Deliveries { return this.its.deliveries }
  get outbox(): Outbox { return this.its.outbox }
  get changes(): Changes { return this.its.changes }
  get recovery(): Recovery { return this.its.recovery }
  get entering(): Entering { return this.its.entering }
  get restorer(): Restorer { return this.its.restorer }

  // Beginning and ending

  /** A press to enter waits for what is being opened or erased, and nothing is opened under it after that */
  create(p: Parameters<Entering['create']>[0]): Promise<Entry> { return this.enters((e) => e.create(p)) }
  join(p: Parameters<Entering['join']>[0]): Promise<Entry> { return this.enters((e) => e.join(p)) }
  recover(p: Parameters<Entering['recover']>[0]): Promise<Entry> { return this.enters((e) => e.recover(p)) }

  private async enters(work: (e: Entering) => Promise<Entry>): Promise<Entry> {
    this.entered = true
    const { its } = await this.turn.run(async () => {
      if (this.unerased) await this.erased()
      // Whoever enters is told of that, and not of the team before
      this.forget()
      const its = work(this.entering)
      its.catch(() => {})
      return { its }
    })
    return its
  }

  /** Each part that fails leaves the others running */
  async start(): Promise<void> {
    await this.retry()
    this.opened = true
    this.open()
    // What a stop left with an agent was settled above, before an agent can ask
    await this.quietly(async () => {
      if ((await this.setup.check()).hand) await this.openChannel()
    }, 'setup_failed')
    if (this.stopped) return
    await this.hourly()
    this.touch()
  }

  /** Whether the storage and the key store were asked once */
  started(): boolean {
    return this.opened
  }

  async stop(): Promise<void> {
    this.stopped = true
    for (const cancel of [...this.timers.values(), ...this.theirs]) cancel()
    this.timers.clear()
    this.theirs.clear()
    this.connection.as(null)
    await this.closeChannel()
    // Orca waits two seconds
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([this.connection.idle(), new Promise<void>((r) => { timer = setTimeout(r, 1_000) })])
    clearTimeout(timer)
    this.end()
  }

  /** Opens what did not open. Also the person's *Try again*. */
  retry(): Promise<void> {
    return this.turn.run(async () => {
      try {
        // Its last write is in doubt, and everything else is as it was
        if (this.unerased) return await this.erased()
        if (this.store.isOpen() && this.vault.state() === 'locked') await this.vault.open(true)
        // Whoever enters opens it, and what enters is not replaced under it
        if (!this.store.isOpen() && !this.its.entering.busy()) await this.reopen()
        else if (this.vault.state() === 'ready' && !this.settle()) this.connection.redial()
        this.failed = false
      } catch {
        this.failed = true
      }
      this.mend()
      this.watch()
    })
  }

  /** The storage, then the key store, then every part again. Only after the person's press, or the signed record that the team was deleted. */
  erase(stands: () => boolean = () => true): Promise<void> {
    if (this.erasing && !this.entered) return this.erasing
    this.entered = false
    const its = this.turn.run(async () => {
      // What was pressed may have changed while it waited
      if (!stands()) throw new Stopped('changed')
      this.part()
      await this.erased()
    }).finally(() => { if (this.erasing === its) this.erasing = null })
    // The team's own end may have come meanwhile, and waited for this
    its.catch((e) => { if (e instanceof Stopped) this.settle() })
    return (this.erasing = its)
  }

  private async erased(): Promise<void> {
    const { key } = (this.unerased ??= { key: this.vault.named() })
    let refused: 'key' | 'disk' = 'disk'
    try {
      // The doors first: what was cut would dial again. Whatever fails after this, nobody is served what was erased.
      this.end()
      this.store.close()
      this.its = this.made()
      this.connection.as(null)
      await this.connection.idle()
      await this.store.erase(async () => {
        await this.vault.erase(key).catch((e) => { refused = 'key'; throw e })
      })
      this.unerased = null
      await this.reopen()
      this.failed = false
    } catch {
      this.failed = true
      if (this.unerased) this.unerased.refused = refused
      this.mend()
      throw new Error('store_failed')
    } finally {
      this.watch()
    }
  }

  /** Its timers, its presses and its reach */
  private end(): void {
    for (const cancel of this.theirs) cancel()
    this.theirs.clear()
    this.its.entering.close()
    this.its.ending.end()
  }

  private async reopen(): Promise<void> {
    const there = await this.store.look()
    if (there !== 'erasing') this.cut = false
    let state = await this.vault.open(there === 'sealed')
    if (there === 'erasing') {
      // It did not answer: nothing says that the key is gone
      if (state === 'missing') state = await this.vault.open(true)
      try {
        await this.store.endErase(state, () => this.vault.erase())
      } catch (e) {
        // A key store that does not answer, or is not there, is said first. A mark of an older key ends no team.
        this.cut = await this.store.erases(state).catch(() => false)
        throw e
      }
      this.cut = false
      state = await this.vault.open((await this.store.look()) === 'sealed')
    }
    if (state === 'ready') await this.store.open()
    if (this.stopped) return
    this.end()
    const its = (this.its = this.made())
    await its.team.load()
    if (!this.store.isOpen()) return
    await this.quietly(() => its.outbox.restart(), 'store_failed')
    await this.quietly(() => its.deliveries.restart(NO_ANSWER), 'store_failed')
    if (this.stopped || this.settle()) return
    await its.entering.resume()
  }

  private made(): Its {
    const ending = new Ending()
    const { clock } = this
    const [vault, store, connection] = [ending.within(this.vault), ending.within(this.store, ['table', 'blob', 'keys', 'messages']), ending.within(this.connection)]
    const ask: Connection['ask'] = (frame, answer) => ending.race(() => connection.ask(frame, answer))
    const connected = () => ['reading', 'ready'].includes(connection.line().state)
    const now = () => this.now()
    const after = (ms: number, run: () => void) => {
      if (this.stopped || ending.isOver()) return
      const cancel = this.world.after(ms, () => {
        this.theirs.delete(cancel)
        run()
      })
      this.theirs.add(cancel)
    }
    const team = new Team({ vault, store, ask, clock, connected })
    const drafts = new Drafts(store.table<Draft>('drafts'), now)
    const deliveries = new Deliveries(store.table<Delivery>('deliveries'), now, look(this.orca.host), (id): Promise<void> => mail.handed(id))
    const talks = new Talks(store)
    const mail: Mail = new Mail({ team, store, deliveries, drafts, talks, ask, clock, after, arrived: (i) => this.arrived(i), notDelivered: (id): Promise<void> => outbox.notDelivered(id), forget: (id): Promise<void> => outbox.forget(id), answers: () => outbox.answers() })
    talks.here = () => mail.all()
    const outbox: Outbox = new Outbox({ team, mail, vault, store, drafts, talks, ask, clock, connected, after })
    const recovery = new Recovery({ team, store })
    const changes = new Changes({ team, mail, vault, store, recovery, ask, clock, connected, random: randomBytes, after })
    const entering = new Entering({ vault, store, team, recovery, clock, connection, post: (path, body) => ending.race(() => post(path, body)), random: randomBytes, after })
    const restorer = new Restorer({ team, ask })
    const notices = new Notices((n) => void this.quietly(() => this.orca.host.call('notifications.show', n)), after)
    return { team, drafts, deliveries, talks, mail, outbox, recovery, changes, entering, restorer, notices, ending }
  }

  // The connection

  /** The log to its head, then what was missed, then what was pressed and waits */
  private async ready(r: Ready): Promise<void> {
    const its = this.its
    its.team.served()
    // Until the team is open again, with the log that is here, nothing else is asked
    if (its.entering.byMachine() && !(await its.restorer.ready(r))) return
    if (!(await its.entering.ready(r)) || this.settle()) return
    if (!(await its.restorer.open(r, () => its.mail.resume(r)))) return
    if (this.settle()) return
    // Each tries again by itself: what one of them could not do keeps no message from coming
    await this.quietly(() => its.outbox.run())
    await this.quietly(() => its.changes.run())
  }

  /** What is thrown ends the connection, and another one brings the same again */
  private async guarded(work: () => Promise<void>): Promise<void> {
    try {
      await work()
    } catch (e) {
      this.mend()
      throw e
    }
  }

  private line(l: Line): void {
    if (this.stopped) {
      if (l.state !== 'off') this.connection.as(null)
      return
    }
    const its = this.its
    const enters = its.entering.waiting() !== null
    // Called now: it knows whose word this is by the moment it comes
    const told = its.entering.line(l)
    void this.quietly(async () => {
      await told
      if (l.state === 'offline' && !enters && HINTS.includes(l.why)) {
        const out = l.why === 'removed' || l.why === 'team_deleted'
        await (out ? its.restorer.refused() : Promise.resolve()).then(() => its.team.refused(l.why as 'removed')).catch(() => {})
      }
      if (its === this.its && !this.settle() && l.state === 'offline') this.once('redial', REDIAL, () => this.redial())
    })
    this.watch()
    this.touch()
  }

  /** Some answers wait for the person, or for the service to know this computer again. It keeps asking. */
  private redial(): void {
    if (this.settle()) return
    if (this.entering.inTeam()) this.connection.redial()
    // Also when nothing could be dialled now
    if (this.lacks()) this.once('redial', REDIAL, () => this.redial())
  }

  /** Whether the log says that this computer is out. A removal ends the connection; the team's end erases what was here. */
  private settle(): boolean {
    const how = this.out()
    if (!how || this.entering.waiting() !== null) return false
    this.connection.as(null)
    // Not waited for: it waits for the handler that this may be called from
    if (how === 'deleted' && !this.erasing) void this.quietly(() => this.erase())
    return true
  }

  private part(): void {
    const state = this.team.state()
    const gone = this.team.gone() ?? (this.stranger() || this.entering.noKeys() ? { how: 'not_known' as const, by: null, at: null } : null)
    if (!state || !gone) return
    const a = addresses(state.persons).get(gone.by ?? '')
    this.last = { how: gone.how, team: state.teamName, mine: gone.by !== null && gone.by === this.team.me().person, by: a ? { name: a.name, short: a.short } : null, at: gone.at, ...('recovered' in gone && { recovered: true as const }) }
  }

  /** `erased`: what was here is gone too, which is told of a team that was deleted. A press to enter ends it. */
  farewell(): (Farewell & { erased: boolean }) | null {
    if (this.cut) return { how: 'not_known', team: '', mine: false, by: null, at: null, erased: false }
    if (!this.last) return null
    if (this.unerased) return { ...this.last, erased: false }
    return this.last.how === 'deleted' ? { ...this.last, erased: true } : null
  }

  /** Why the last try to erase did not end, when only the person can help. `saving`: Orca took not even the mark, and a restart forgets it. */
  eraseStopped(): 'restart' | 'saving' | 'locked' | null {
    if (this.cut) return 'restart'
    if (!this.unerased) return null
    if (this.unerased.refused === 'disk' || this.store.stuck() || this.vault.stuck()) return this.store.erasing() ? 'restart' : 'saving'
    return this.unerased.refused ? 'locked' : null
  }

  forget(): void {
    this.last = null
  }

  /** By a signed record only */
  private out(): 'removed' | 'deleted' | null {
    const how = this.entering.inTeam() ? this.team.gone()?.how : null
    return how === 'removed' || how === 'deleted' ? how : null
  }

  /** The service's time, or this computer's before it was ever told */
  now(): number {
    return Date.parse(this.clock.atLeast() ?? new Date().toISOString())
  }

  /** For a minute with no connection, while there is somebody to be connected for */
  offline(): boolean {
    return this.down
  }

  /** The restored service does not know this computer, which may delete its copy */
  stranger(): boolean {
    return this.team.warnings().some((w) => w.kind === 'not_known')
  }

  /** Whether what is sent leaves, and what is sent here comes */
  online(): boolean {
    return this.connection.line().state === 'ready' && !this.team.warnings().some((w) => w.kind === 'restoring') && this.team.gone()?.how !== 'left_out'
  }

  private lacks(): boolean {
    const wanted = !this.out() && (this.entering.inTeam() || this.failed || this.vault.state() === 'locked')
    return !this.online() && wanted
  }

  private watch(): void {
    if (this.stopped) return
    const { state } = this.connection.line()
    if (this.lacks()) {
      if (!this.down) this.once('down', MINUTE, () => { this.down = true; this.touch() })
    } else {
      this.cancel('down')
      if (this.down) this.touch()
      this.down = false
    }
    const say = state === 'ready' ? 'connected' : state === 'offline' ? 'offline' : this.told
    if (say && say !== this.told) this.log(say)
    this.told = say
  }

  // The agents of this computer

  channel(): Channel | null {
    return this.served
  }

  /** Once Set up made its folder */
  openChannel(): Promise<void> {
    return this.gate.run(async () => {
      if (this.stopped || this.served?.ours()) return
      const was = this.served?.state
      await this.served?.close()
      this.served = await openChannel(join(this.world.home, RUN), (r, open) => answer(r, this.serves(), open), this.log)
      if (this.stopped) await this.served.close()
      if (this.served.state !== was) this.touch()
    })
  }

  closeChannel(): Promise<void> {
    return this.gate.run(async () => {
      const its = this.served
      this.served = null
      await its?.close()
      this.touch()
    })
  }

  private serves(): Parameters<typeof answer>[1] {
    const { deliveries, drafts } = this
    return { book: this.book(), deliveries, drafts, program: this.setup.program(), origin: origin(this.orca.host, existsSync), random: randomBytes }
  }

  private book(): Book {
    const { team, mail } = this
    return {
      teamName: () => (this.out() ? null : (team.state()?.teamName ?? null)),
      people: () => {
        const [s, me] = [team.state(), team.me().person]
        return (s?.persons ?? []).map((p) => ({ id: p.id, name: p.name, role: p.role, me: p.id === me, current: p.to === null }))
      },
      received: async (id) => {
        const i = mail.item(id)
        const c = i && !i.mine && i.key === 'open' ? await mail.content(id) : null
        return i && c && { id, conversation: i.conversation, from: i.from, title: await mail.titleOf(id), text: c.text, at: i.at }
      },
      project: (conversation) => this.talks.project(conversation)?.id ?? null,
    }
  }

  async rows(): ReturnType<typeof listRows> {
    const names = (await this.settings()).coordinatorNames
    const listed = await listRows(this.orca.host, coordinatorNames(typeof names === 'string' ? names : ''), existsSync)
    await this.named(listed)
    return listed
  }

  /** The projects as Orca last named them. A list that it cut short adds to it, and one that failed changes nothing. */
  listed(): Listed[] {
    return this.projects
  }

  /** To be shown: a press looks at what is written, and not at this */
  projectOf(conversation: string): Project | null {
    return this.talks.project(conversation) ?? this.outbox.project(conversation)
  }

  /** The name that is shown everywhere: that of now, or the last one that was kept, or else the one that it comes with */
  nameOf({ id, name }: Project): string {
    return shown(projectName((this.projects.find((x) => x.id === id) ?? this.talks.all().find((x) => x.id === id))?.name ?? name)).trim()
  }

  /** Its folder on this computer, only when another project's name reads the same. `null` too when Orca does not name it now. `more`: those that only drafts name. */
  folderOf(project: Project, more: Project[] = []): string | null {
    const its = this.projects.find((x) => x.id === project.id)
    const name = this.nameOf(project)
    const same = (x: Project) => x.id !== project.id && alike(this.nameOf(x), name)
    return its && [...this.projects, ...this.talks.all(), ...more].some(same) ? shown(this.setup.fromHome(its.folder)) : null
  }

  /** Their names and folders as they are now, asked with nobody waiting: what changes is drawn after */
  lookAtProjects(): void {
    if (this.world.count() - this.looked < LOOK) return
    this.looked = this.world.count()
    void this.quietly(async () => {
      const found = await listProjects(this.orca.host, existsSync)
      // How many agents each has is only known by the rows
      const agents = (id: string) => this.projects.find((p) => p.id === id)?.agents ?? 0
      if (found) await this.named({ ...found, projects: found.projects.map((p) => ({ ...p, agents: agents(p.id) })) })
    })
  }

  private async named({ projects, cut }: { projects: Listed[]; cut: boolean }): Promise<void> {
    if (this.stopped) return
    const begun = [...this.drafts.all(), ...this.outbox.back().map((b) => b.draft)].flatMap((d) => d.origin.workspace?.project ?? [])
    const drawn = () => JSON.stringify(this.projects.map((p) => JSON.stringify([p.id, this.nameOf(p), this.folderOf(p, begun)])).sort())
    const [before, ids] = [drawn(), new Set(projects.map((p) => p.id))]
    this.projects = cut ? [...this.projects.filter((p) => !ids.has(p.id)), ...projects] : projects
    let renamed = false
    if (this.talks.differ(projects) && this.world.count() >= this.renames) {
      renamed = await this.talks.seen(projects).catch(() => false)
      if (this.talks.differ(projects)) this.renames = this.world.count() + LOOK
    }
    if (renamed || drawn() !== before) this.touch()
  }

  /** One of the two forms, by the person's press */
  async run(form: SendForm | OpenForm): Promise<Ran> {
    const { orcaCli } = await this.settings()
    const ran = await runOrca(findOrcaCli(typeof orcaCli === 'string' ? orcaCli : '', process.env.PATH ?? ''), form)
    if (!ran.ok) this.log('orca_failed')
    return ran
  }

  private async settings(): Promise<Record<string, unknown>> {
    return this.orca.settings.get().catch(() => ({}))
  }

  /** Never one in a workspace, where an agent could change it. When Orca does not name them all, only its own. */
  private async nodes(): ReturnType<SetupParts['candidates']> {
    const { workspaces, truncated } = await this.orca.host.call('workspace.list').catch(() => ({ workspaces: [], truncated: true }))
    return candidates({
      groups: systemGroups, pathEnv: truncated ? '' : (process.env.PATH ?? ''), execPath: process.execPath, execVersion: process.version,
      uid: process.getuid?.() ?? -1, tmp: [tmpdir(), '/tmp', '/var/tmp'], workspaces: workspaces.map((w) => w.path),
    })
  }

  // What is shown

  /** After any change that the panel would show */
  onChange(listen: () => void): void {
    this.listeners.push(listen)
  }

  private async arrived(i: Item): Promise<void> {
    if (i.mine) return
    const { notices, ending } = this.its
    const set = await this.orca.settings.get().catch(() => null)
    if (set) this.notify = set.notify !== false
    if (!this.notify || ending.isOver()) return
    notices.came(i.from, this.team.state()?.persons ?? [])
  }

  private touch(): void {
    if (this.due || this.stopped) return
    this.due = true
    setImmediate(() => {
      this.due = false
      if (this.stopped) return
      void this.quietly(async () => this.refresh())
      for (const listen of this.listeners) void this.quietly(async () => listen())
    })
  }

  private refresh(): void {
    this.watch()
    this.mend()
    const unsure = this.outbox.back().filter((b) => !this.drafts.get(b.draft.id)).length
    const now = item({ toSend: this.drafts.all().length + unsure, toHand: this.mail.toHand().length, offline: this.down, trying: this.vault.state() !== 'locked' || this.timers.has('mend') })
    const text = JSON.stringify(now)
    if (text !== this.bar) {
      this.bar = text
      this.orca.host.call('statusBar.update', { id: 'inbox', ...now }).catch(() => {
        this.bar = ''
        this.once('bar', MINUTE, () => this.touch())
      })
    }
    const unread = this.store.table<Delivery>('deliveries').all().some((d) => d.readAt === null && d.cancelled === null)
    if (unread || this.deliveries.marked()) this.once('sweep', SWEEP, () => void this.quietly(() => this.deliveries.sweep()).then(() => this.touch()))
  }

  /** The storage tells of every change that lasts */
  private watched(orca: OrcaWorkerApi): OrcaWorkerApi['storage'] {
    const s = orca.storage
    return {
      get: (key) => s.get(key), keys: () => s.keys(), onDidChange: (listen) => s.onDidChange(listen),
      set: (key, value) => s.set(key, value).finally(() => this.touch()),
      delete: (key) => s.delete(key).finally(() => this.touch()),
    }
  }

  /** So does the key store */
  private watchedSecrets({ secrets: s }: OrcaWorkerApi): OrcaWorkerApi['secrets'] {
    const told = <T>(p: Promise<T>) => p.finally(() => this.touch())
    return { ...s, get: (k) => told(s.get(k)), set: (k, v) => told(s.set(k, v)), delete: (k) => told(s.delete(k)) }
  }

  // Time

  private async hourly(): Promise<void> {
    this.once('hour', HOUR, () => void this.hourly())
    // Another Orca may have ended since
    if (this.served && !this.served.ours()) await this.quietly(() => this.openChannel(), 'setup_failed')
    // A deletion that is over is forgotten before the retention forgets the event that says so
    await this.quietly(() => this.changes.run())
    await this.quietly(() => this.mail.sweep())
  }

  /** A key store that never answered waits for the person: asking it again may show a window of the system */
  private mend(): void {
    const unsaved = this.store.isOpen() && this.vault.state() !== 'ready'
    if (this.failed || unsaved) this.once('mend', MINUTE, () => void this.retry())
  }

  private once(name: string, ms: number, run: () => void): void {
    if (this.stopped || this.timers.has(name)) return
    this.timers.set(name, this.world.after(ms, () => {
      this.timers.delete(name)
      run()
    }))
  }

  private cancel(name: string): void {
    this.timers.get(name)?.()
    this.timers.delete(name)
  }

  /** Its error goes nowhere: it could quote what somebody wrote */
  private async quietly(work: () => unknown, event: Parameters<Log>[0] = 'internal'): Promise<void> {
    try {
      await work()
    } catch {
      if (!this.stopped) this.log(event)
    }
  }
}

function versionOf(folder: string): string {
  try {
    return String(JSON.parse(readFileSync(join(folder, 'orca-plugin.json'), 'utf8')).version)
  } catch {
    return '0.0.0'
  }
}
