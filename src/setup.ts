// What Set up writes for the agents, only on a click and never over a file of somebody else (Spec 69 section 8)

import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync, type Stats } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { ACCEPTED, PROGRAM_VERSION } from './channel'
import { inside, openToOthers, ownGroup, type Groups, type Node } from './node-finder'

/**
 * Two hashes for one path mean that an update began: either is ours. `fresh` is the mark in the name of each file being
 * written: recorded first, so that one a stopped worker left is known to be ours whatever it holds.
 */
export type Recorded = { node: Node; protocol: number; version: string; files: { path: string; sha256: string }[]; folders: string[]; fresh?: string }

export const WHY = {
  folder: 'Another program put a folder there.',
  link: 'It is a link.',
  edited: 'It was changed by hand. Delete it, then press Set up again.',
  open: 'Other accounts of this computer can write there.',
  long: 'The path is too long.',
  letters: 'The path has a character that cannot be used here.',
  disk: 'That disk does not allow it.',
  old: 'That Node did not answer as version 22 or later. This one is next.',
  node: 'No Node of version 22 or later was found.',
} as const

export type Note = { path: string; why: keyof typeof WHY }
export type Look = {
  state: 'unsupported' | 'none' | 'ready' | 'update' | 'broken' | 'no_node'
  hand: boolean
  /** Files that it wrote are recorded */
  ours: boolean
  node: Node | null
  folders: string[]
  notes: Note[]
  rule: string | null
}

/** What the panel showed when it was pressed */
export type Seen = Pick<Look, 'node' | 'folders'>

export type Parts = {
  home: string
  plugin: string
  version: string
  candidates(): Promise<Node[]>
  passes(n: Node): Promise<boolean>
  load(): Promise<Recorded | null>
  save(r: Recorded | null): Promise<void>
  /** Whether the recorded Node is still there, and still only the person can change it */
  still(n: Node): boolean
  groups(): Groups | null
  uid?: number
  platform?: string
  now?: () => number
  /** Called right before each step that changes something: how a test stops one, or gets in between */
  before?: (step: 'record' | 'folder' | 'link' | 'rename' | 'last', path: string) => void
}

type File = { path: string; bytes: Buffer; sha256: string; mode: number }
type Read = { look: Look; blocked: boolean; record: Recorded | null; missing: string[] }

const BARE = /^[A-Za-z0-9/._-]+$/
// No letter in the first set: one that both sides took doubled the time of a refusal with each letter
const QUOTED = /^(?:[0-9/._ -]|(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{M}])+$/u
const KEPT = 60_000

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

function its(path: string): Stats | null {
  try {
    return lstatSync(path)
  } catch (e) {
    if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return null
    throw e
  }
}

/** The hash of a file, '' for what is there and is not a file that can be read, null for nothing */
function hashAt(path: string): string | null {
  const there = its(path)
  if (!there) return null
  try {
    return there.isFile() ? sha256(readFileSync(path)) : ''
  } catch {
    return ''
  }
}

export class Setup {
  private p: Parts
  private home: string
  private base: string
  private uid: number
  private passed = new Set<string>()
  private kept: { look: Look; at: number } | null = null
  private turn: Promise<unknown> = Promise.resolve()

  constructor(p: Parts) {
    this.p = p
    this.home = resolve(p.home)
    this.base = join(this.home, '.local/share/craftar/communication')
    this.uid = p.uid ?? process.getuid?.() ?? -1
  }

  /** The path of the program as every command, notice, skill and rule carries it */
  program(): string {
    const path = join(this.base, 'craftar-message')
    return BARE.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`
  }

  /** `~/...`, as the panel shows it. A folder that a link leads out of there is shown where it is. */
  fromHome(path: string): string {
    const home = [this.home, this.leads(this.home)].find((h) => path === h || path.startsWith(h + sep))
    return home === undefined ? path : '~' + path.slice(home.length)
  }

  /** For the panel, which asks at each change: kept for 60 seconds or until the next act. Nothing is decided by it. */
  look(): Promise<Look> {
    return this.inTurn(async () => {
      const kept = this.kept
      const age = kept ? this.now() - kept.at : -1
      return kept && age >= 0 && age < KEPT ? kept.look : this.show((await this.read()).look)
    })
  }
  /** As the disk is now: what *Hand over* asks at each press */
  check(): Promise<Look> {
    return this.inTurn(async () => this.show((await this.read()).look))
  }
  install(seen: Seen): Promise<Look> {
    return this.inTurn(() => this.write('install', seen))
  }
  update(seen: Seen): Promise<Look> {
    return this.inTurn(() => this.write('update', seen))
  }

  remove(): Promise<{ look: Look; ruleToDelete: string }> {
    return this.inTurn(async () => {
      const ruleToDelete = this.rule()
      const record = this.supported() ? await this.p.load() : null
      if (record) {
        // One that now leads elsewhere is not followed: what is there is not what Set up wrote
        const group = ownGroup(this.p.groups(), this.uid)
        const away = this.leaves().filter((leaf) => ['link', 'folder'].includes(this.place(leaf, record.folders, group).note?.why ?? ''))
        const reach = (path: string) => !away.some((leaf) => inside(path, leaf))
        this.sweep(record, reach)
        for (const path of new Set(record.files.map((f) => f.path).filter(reach))) {
          const hash = hashAt(path)
          if (record.files.some((f) => f.path === path && f.sha256 === hash)) unlinkSync(path)
        }
        for (const folder of [...record.folders].filter(reach).sort((a, b) => b.length - a.length)) {
          try {
            rmdirSync(folder)
          } catch {
            // It holds something of the person, or is gone
          }
        }
        // A folder that stays is still one that Set up made
        const files = record.files.filter((f) => !reach(f.path))
        const stays = files.length > 0 || this.leaves().some((leaf) => record.folders.includes(leaf) && its(leaf))
        await this.p.save(stays ? { ...record, files, folders: record.folders.filter((f) => its(f)) } : null)
      }
      return { look: this.show((await this.read()).look), ruleToDelete }
    })
  }

  private inTurn<T>(act: () => Promise<T>): Promise<T> {
    const mine = this.turn.then(act)
    this.turn = mine.catch(() => {})
    return mine
  }
  private now(): number {
    return (this.p.now ?? Date.now)()
  }
  private supported(): boolean {
    return (this.p.platform ?? process.platform) !== 'win32'
  }
  private rule(): string {
    return `Bash(${this.program()} read *)`
  }
  private show(look: Look): Look {
    this.kept = { look, at: this.now() }
    return look
  }

  private leaves(): string[] {
    return [this.base, ...['.agents', '.claude'].map((f) => join(this.home, f, 'skills/craftar-communication'))]
  }
  /** The folders to use: without Claude Code's when there is none, or when it is the same one by a link */
  private places(): string[] {
    const [base, agents, claude] = this.leaves()
    return its(join(this.home, '.claude')) && this.leads(claude) !== this.leads(agents) ? [base, agents, claude] : [base, agents]
  }
  private leads(path: string): string {
    try {
      return realpathSync(path)
    } catch {
      return path === this.home ? path : join(this.leads(dirname(path)), basename(path))
    }
  }

  /** The skill comes last: an agent never finds it before the program it names */
  private files(node: Node): File[] {
    const file = (path: string, bytes: Buffer, mode = 0o600) => ({ path, bytes, sha256: sha256(bytes), mode })
    const [base, ...skills] = this.places()
    const skill = readFileSync(join(this.p.plugin, 'skill/SKILL.md'), 'utf8').replaceAll('{{program}}', () => this.program())
    return [
      file(join(base, 'craftar-message.mjs'), readFileSync(join(this.p.plugin, 'program/craftar-message.mjs'))),
      file(join(base, 'node-path'), Buffer.from(node.path + '\n')),
      file(join(base, 'craftar-message'), readFileSync(join(this.p.plugin, 'program/craftar-message')), 0o700),
      ...skills.map((folder) => file(join(folder, 'SKILL.md'), Buffer.from(skill))),
    ]
  }

  /** One folder of the three: where it really is, what has to be made, and why it cannot be used */
  private place(leaf: string, ours: string[], group: number | null): { real: string; missing: string[]; note: Note | null } {
    const home = realpathSync(this.home)
    let there = this.home
    const missing: string[] = []
    for (const part of relative(this.home, leaf).split(sep)) {
      const next = join(missing.at(-1) ?? there, part)
      if (missing.length > 0 || !its(next)) missing.push(next)
      else there = next
    }
    const no = (why: Note['why'], path = there) => ({ real: leaf, missing: [], note: { path, why } })
    if (missing.length === 0) {
      if (its(leaf)?.isSymbolicLink()) return no('link')
      if (!ours.includes(leaf)) return no('folder')
    }
    let real: string
    try {
      real = realpathSync(there)
    } catch {
      return no('link')
    }
    if (!inside(real, home)) return no('link')
    for (let at = real; ; at = dirname(at)) {
      const what = statSync(at)
      if (!what.isDirectory()) return no('folder', at)
      if (openToOthers(what, this.uid, group, false)) return no('open', at)
      if (at === home) break
    }
    return { real: join(real, relative(there, leaf)), missing, note: null }
  }

  /** What is on the disk now. Nothing is written and nothing runs. */
  private async read(): Promise<Read> {
    if (!this.supported()) {
      const look: Look = { state: 'unsupported', hand: false, ours: false, node: null, folders: [], notes: [], rule: null }
      return { look, blocked: true, record: null, missing: [] }
    }
    const record = await this.p.load()
    const has = record !== null && record.files.length > 0
    const notes: Note[] = []
    const folders: string[] = []
    const missing: string[] = []

    const path = join(this.base, 'craftar-message')
    if (!QUOTED.test(path)) notes.push({ path: this.home, why: 'letters' })
    const most = (this.p.platform ?? process.platform) === 'darwin' ? 103 : 107
    if (Buffer.byteLength(join(this.base, 'run/worker.sock')) > most) notes.push({ path: this.home, why: 'long' })
    const run = join(this.base, 'run')
    try {
      const group = ownGroup(this.p.groups(), this.uid)
      for (const leaf of this.places()) {
        const place = this.place(leaf, record?.folders ?? [], group)
        folders.push(place.real)
        missing.push(...place.missing)
        if (place.note) notes.push(place.note)
      }
      const its_ = its(run)
      if (!its_) missing.push(run)
      else if (notes.length === 0) {
        if (!its_.isDirectory()) notes.push({ path: run, why: its_.isSymbolicLink() ? 'link' : 'folder' })
        // The channel takes it only as Set up made it
        else if (its_.uid !== this.uid || (its_.mode & 0o777) !== 0o700) notes.push({ path: run, why: 'open' })
      }
    } catch {
      notes.push({ path: this.home, why: 'disk' })
    }
    const blocked = notes.length > 0

    const alive = has && this.p.still(record.node)
    const node = alive ? record.node : ((await this.p.candidates()).find((n) => !this.passed.has(n.path)) ?? null)

    let right = has && !blocked && its(run) !== null
    const known = new Set(record?.files.map((f) => f.path))
    for (const file of known) {
      const hash = hashAt(file)
      if (record?.files.some((f) => f.path === file && f.sha256 === hash) && this.usable(file)) continue
      right = false
      if (hash !== null) notes.push({ path: file, why: its(file)?.isSymbolicLink() ? 'link' : 'edited' })
    }
    let more = false
    let same = true
    if (!blocked && record)
      for (const file of this.files(record.node)) {
        if (known.has(file.path)) {
          if (!record.files.some((f) => f.path === file.path && f.sha256 === file.sha256)) same = false
          continue
        }
        same = false
        // One that is in a folder of ours, and that no record knows
        if (its(file.path)) notes.push({ path: file.path, why: 'edited' })
        // Such as the skill of a Claude Code installed later
        else more = true
      }

    // By its files too, or a version that changed none would offer them. An update that a crash cut still has to end.
    const current = !more && (record?.version === this.p.version || (!!record && !record.fresh && same))
    const state = !has ? 'none' : !right ? 'broken' : !alive ? 'no_node' : current ? 'ready' : 'update'
    if (!node) notes.push({ path: '', why: 'node' })
    const hand = state === 'ready' || (state === 'update' && ACCEPTED.includes(record!.protocol))
    return { look: { state, hand, ours: has, node, folders, notes, rule: hand ? this.rule() : null }, blocked, record, missing }
  }

  /** Of this account, and with the mode it was written with */
  private usable(path: string): boolean {
    const there = its(path)
    const mode = path === join(this.base, 'craftar-message') ? 0o700 : 0o600
    return there !== null && there.uid === this.uid && (there.mode & 0o777) === mode
  }

  private async write(kind: 'install' | 'update', shown: Seen): Promise<Look> {
    const { look, blocked, record, missing } = await this.read()
    // Only what the person saw when they pressed: another Node, or another folder, is shown first
    const seen = (l: Seen) => JSON.stringify([l.node && [l.node.path, l.node.asOrca], l.folders])
    if (seen(shown) !== seen(look) || blocked) return this.show(look)
    const has = record !== null && record.files.length > 0
    if (kind === 'update' && !has) return this.show(look)

    const nodeFile = join(this.base, 'node-path')
    // Every Node that is recorded was run once before it
    const needs = !has || its(nodeFile) === null || (kind === 'update' && !this.p.still(record.node))
    if (needs) {
      if (!look.node) return this.show(look)
      if (!(await this.p.passes(look.node))) {
        this.passed.add(look.node.path)
        const next = (await this.read()).look
        if (next.node) next.notes.push({ path: look.node.path, why: 'old' })
        return this.show(next)
      }
    }
    const node = needs ? look.node : record.node
    if (!node) return this.show(look)

    const files = this.files(node)
    const recorded = (path: string) => (record?.files ?? []).filter((f) => f.path === path)
    const writes = files.filter((f) => {
      const hash = hashAt(f.path)
      if (hash === null) return true
      return kind === 'update' && hash !== f.sha256 && recorded(f.path).some((r) => r.sha256 === hash)
    })
    // A path that a link now joins to one of these is that file, and is not kept apart
    const others = (record?.files ?? []).filter((r) => its(r.path) && !files.some((f) => f.path === r.path || this.leads(f.path) === this.leads(r.path)))
    const entry = (f: File) => ({ path: f.path, sha256: f.sha256 })
    const folders = [...new Set([...(record?.folders ?? []), ...missing])]

    // Before anything is written, so that whatever a crash leaves is known to be ours. Until an update ends, the record
    // keeps the old version and the old Node, and takes the old and the new form of each file.
    if (record) this.sweep(record, () => true)
    const fresh = randomBytes(8).toString('hex')
    this.p.before?.('record', '')
    await this.p.save({
      node: has && its(nodeFile) ? record.node : node,
      protocol: has ? record.protocol : PROGRAM_VERSION,
      version: has ? record.version : this.p.version,
      files: [
        ...others,
        ...files.flatMap((f) => {
          const old = recorded(f.path).filter((r) => r.sha256 !== f.sha256)
          return writes.includes(f) || old.length === 0 ? [...old, entry(f)] : recorded(f.path)
        }),
      ],
      folders,
      fresh,
    })

    const failed: Note[] = []
    const made: string[] = []
    let at = ''
    try {
      for (at of missing) {
        this.p.before?.('folder', at)
        mkdirSync(at, { mode: 0o700 })
        made.push(at)
      }
      for (const file of writes) {
        at = file.path
        if (!this.put(file, recorded(file.path), fresh)) failed.push({ path: at, why: 'edited' })
      }
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === undefined) throw e
      failed.push({ path: at, why: code === 'EEXIST' ? 'folder' : 'disk' })
    }

    const now = files.map((f) => ({ f, hash: hashAt(f.path) }))
    const whole = now.every(({ f, hash }) => hash === f.sha256)
    const program = now[0].hash === now[0].f.sha256
    this.p.before?.('last', '')
    await this.p.save({
      node: now[1].hash === now[1].f.sha256 || !has ? node : record.node,
      protocol: program || !has ? PROGRAM_VERSION : record.protocol,
      version: whole || !has ? this.p.version : record.version,
      files: [...others, ...now.map(({ f, hash }) => recorded(f.path).find((r) => r.sha256 === hash) ?? entry(f))],
      folders: folders.filter((f) => !missing.includes(f) || made.includes(f)),
    })
    const after = (await this.read()).look
    after.notes.push(...failed.filter((n) => !after.notes.some((m) => m.path === n.path)))
    // What the disk refused is told once, by the press: no folder is in the way, and the card stays whole
    this.show({ ...after, notes: after.notes.filter((n) => !failed.includes(n) || n.why !== 'disk') })
    return after
  }

  /** Writes beside the file, then gives it its name. False when what is there is not ours. */
  private put(file: File, old: { sha256: string }[], mark: string): boolean {
    const fresh = this.fresh(file.path, mark)
    try {
      writeFileSync(fresh, file.bytes, { mode: file.mode, flag: 'wx', flush: true })
      chmodSync(fresh, file.mode)
      if (hashAt(file.path) === null) {
        this.p.before?.('link', file.path)
        // Fails when the name was taken meanwhile
        linkSync(fresh, file.path)
        unlinkSync(fresh)
        return true
      }
      this.p.before?.('rename', file.path)
      const hash = hashAt(file.path)
      if (old.some((r) => r.sha256 === hash)) {
        renameSync(fresh, file.path)
        return true
      }
      unlinkSync(fresh)
      return false
    } catch (e) {
      // With no code it is no answer of the disk: left as a stopped worker leaves it, for the next act to remove
      const code = (e as NodeJS.ErrnoException).code
      if (code !== undefined && its(fresh)) unlinkSync(fresh)
      if (code === 'EEXIST') return false
      throw e
    }
  }
  private fresh(path: string, mark: string): string {
    return join(dirname(path), `.${basename(path)}.${mark}.new`)
  }
  /** Removes what a worker that stopped was writing */
  private sweep(record: Recorded, reach: (path: string) => boolean): void {
    if (record.fresh === undefined) return
    for (const path of new Set(record.files.map((f) => f.path).filter(reach))) {
      const fresh = this.fresh(path, record.fresh)
      if (its(fresh)?.isFile()) unlinkSync(fresh)
    }
  }
}
