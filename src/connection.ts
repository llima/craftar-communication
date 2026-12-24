// The connection with the service (Spec 68 section 8), and the two calls. The only file that reaches the network.

import {
  FRAME_BYTES, fromB64, hostOf, parseJson, readServerFrame, signAuth, writeFrame,
  type ClientFrame, type ErrorCode, type ServerFrame, type SignKey, type TeamEvent,
} from '../protocol/index'
import type { TeamClock } from './clock'
import { Queue } from './host'
import { service } from './service'

export type Login = { team: string; role: 'machine' | 'invite' | 'recovery'; id?: string; code?: string; key: SignKey }
/** `off`: nobody to connect as, or no address. `reading`: signed in, the log not read yet. `why` is the last end's. */
/** `until`: the time that the service asked for, by this computer's clock */
export type Line = { until?: number; state: 'off' | 'connecting' | 'reading' | 'ready' | 'offline'; why: ErrorCode | 'lost' | 'garbage' | null }
export type Hello = Extract<ServerFrame, { type: 'hello' }>
export type Ready = Extract<ServerFrame, { type: 'ready' }>
type WithoutN<F> = F extends { n: number } ? Omit<F, 'n'> : never
export type Ask = WithoutN<ClientFrame>

/** What `ask` and `post` reject with, and nothing else */
export class ServiceError extends Error {
  readonly code: ErrorCode | 'lost'
  /** In whole seconds */
  readonly retryAfter: number | null
  constructor(code: ErrorCode | 'lost', retryAfter: number | null = null) {
    super(code)
    this.code = code
    this.retryAfter = retryAfter
  }
}

type Timers = { after(ms: number, run: () => void): () => void; random(): number }
const REAL: Timers = {
  after(ms, run) {
    const t = setTimeout(run, ms)
    return () => clearTimeout(t)
  },
  random: Math.random,
}
let timers = REAL
export function setTimersForTests(t: Timers | null): void {
  timers = t ?? REAL
}

const VERSION = 1
const PING = 30_000
const SIGN_IN = 30_000
/** For a question or a call. A full frame at 20 kilobytes a second still arrives. */
const ANSWER = 60_000
const MINUTE = 60_000
/** Longer than any wait that a service should ask for, and short enough for a timer */
const LONGEST = 24 * 60 * MINUTE
/** Events that wait for a slow disk, as they came. With more than this the connection ends, and `sync` brings them again. */
const WAITING_BYTES = 32 * FRAME_BYTES
/** What holding one costs beside its text */
const EACH = 256
/** What only reads, and goes on by itself after the wait that the service asks for. A person waits for the others. */
const READS: readonly Ask['type'][] = ['log', 'sync']
/** Sockets that were closed here and not yet by the service. Node can not cut one, so past this number none is added. */
const CLOSING = 16

/** The only ends after which the same thing is worth trying again (Spec 68 section 8.5) */
const AGAIN: readonly Line['why'][] = ['lost', 'garbage', 'internal', 'restoring', 'rate_limited']
/** The log is still served after these. A cut is then a cut: the owner stops once it has read the record that says so. */
const LOG_ONLY: readonly Line['why'][] = ['removed', 'team_deleted']
/** With no number, these are about one frame that could not be read, and the connection goes on */
const ONE_FRAME: readonly ErrorCode[] = ['invalid', 'too_large']

type On = {
  hello(h: Hello): void
  /** Reads the log to its head and asks for what was missed. Until it ends no live event is told. */
  ready(r: Ready): Promise<void>
  event(e: TeamEvent): Promise<void>
  /** `why` beside `reading` or `ready` is about one frame only */
  line(l: Line): void
}
type Waiter = { type: Ask['type']; answer: ServerFrame['type']; resolve(f: ServerFrame): void; reject(e: ServiceError): void; stop(): void }

export class Connection {
  private readonly on: On
  private readonly clock: TeamClock
  private who: Login | null
  private socket: Socket | null = null
  private now: Line = { state: 'off', why: null }
  private failures = 0
  /** The time to let pass after a failure, whoever dials next */
  private wait: { dial: boolean; why: Line['why'] } | null = null
  /** The handlers, one at a time and in order, those of an earlier socket first */
  private readonly told = new Queue()
  private readonly closing = new Set<Socket>()

  constructor(who: Login | null, on: On, clock: TeamClock) {
    this.who = who
    this.on = on
    this.clock = clock
  }

  /** Also what tries again after an end that waits for the owner */
  start(): void {
    if (this.socket) return
    if (!this.wait) return this.dial()
    this.wait.dial = true
    if (this.who && this.now.state === 'off') this.say('offline', this.wait.why)
  }

  /** In place of a connection that the service keeps open for the log only, too */
  redial(): void {
    if (this.now.state === 'offline') this.leave()
    this.start()
  }

  /** Also from inside a handler. A wait still holds for whoever starts it again. */
  stop(): void {
    if (this.wait) this.wait.dial = false
    this.leave()
    this.say('off', null)
  }

  /** Ends once no handler is at work, so that what they write can be erased. Never waited for inside one: it would wait for itself. */
  idle(): Promise<void> {
    return this.told.run(async () => {})
  }

  line(): Line {
    return this.now
  }

  /** The same object, so that whoever asks keeps asking here */
  as(who: Login | null): void {
    this.leave()
    this.who = who
    if (who) this.start()
    else this.stop()
  }

  /** One frame and its answer. The parts of a longer one are asked for by the caller. */
  ask<T extends ServerFrame['type']>(frame: Ask, answer: T): Promise<Extract<ServerFrame, { type: T }>> {
    if (!this.socket) return Promise.reject(new ServiceError('lost'))
    return this.socket.ask(frame, answer) as Promise<Extract<ServerFrame, { type: T }>>
  }

  private leave(): void {
    const s = this.socket
    this.socket = null
    s?.end()
  }

  /** The last thing that whoever calls it does: the owner may stop, or change, in its callback */
  private say(state: Line['state'], why: Line['why'], retryAfter: number | null = null): void {
    if (this.now.state === state && this.now.why === why && retryAfter === null) return
    this.now = { state, why, ...(retryAfter !== null && { until: Date.now() + retryAfter * 1_000 }) }
    try {
      this.on.line(this.now)
    } catch {
      // What the owner shows is not what holds the connection
    }
  }

  private dial(): void {
    const url = service()
    const who = this.who
    if (!who || !url) return this.say('off', null)
    if (this.closing.size >= CLOSING) return this.ended('lost', null)
    const s: Socket = new Socket(url, who, this.clock, {
      hello: (h) => this.on.hello(h),
      ready: (r) => this.on.ready(r),
      event: (e) => this.on.event(e),
      line: (l) => { if (this.socket === s) this.say(l.state, l.why) },
      settled: () => { this.failures = 0 },
      ended: (why, retryAfter) => this.ended(why, retryAfter),
      closed: () => { this.closing.delete(s) },
    }, this.told)
    this.socket = s
    // A handler of the earlier one asks nothing of this one, nor writes beside its handlers
    void this.told.run(async () => {
      if (!s.live) return
      this.closing.add(s)
      s.open()
    })
    this.say('connecting', null)
  }

  private ended(why: Line['why'], retryAfter: number | null): void {
    this.socket = null
    if (why !== null) this.hold(why, retryAfter)
    this.say('offline', why, retryAfter)
  }

  private hold(why: NonNullable<Line['why']>, retryAfter: number | null): void {
    const bound = Math.min(1_000 * 2 ** this.failures, MINUTE)
    // The first one is any part of a second, so that a whole team does not come back at once
    const ms = this.failures === 0 ? bound * timers.random() : bound * (0.5 + timers.random() / 2)
    this.failures++
    const wait = (this.wait = { dial: AGAIN.includes(why) || LOG_ONLY.includes(why), why })
    timers.after(Math.min(Math.max(ms, (retryAfter ?? 0) * 1_000), LONGEST), () => {
      this.wait = null
      if (wait.dial) this.dial()
    })
  }
}

/** One websocket, from its hello to its end. After the end it tells nobody anything. */
class Socket {
  live = true
  private readonly url: string
  private readonly who: Login
  private readonly clock: TeamClock
  private readonly on: On & { settled(): void; ended(why: Line['why'], retryAfter: number | null): void; closed(): void }
  private readonly told: Queue
  private ws: WebSocket | null = null
  private phase: 'hello' | 'auth' | 'open' = 'hello'
  /** An end that the service gave, while the log is still served */
  private over: Line['why'] = null
  private n = 0
  private readonly waiters = new Map<number, Waiter>()
  private readonly stops = new Set<() => void>()
  private readonly pauses = new Set<() => void>()
  /** The service took the join, or the recover, of this connection */
  private entered = false
  private state: 'reading' | 'ready' = 'reading'
  private waiting = 0
  private missed = 0

  constructor(url: string, who: Login, clock: TeamClock, on: Socket['on'], told: Queue) {
    this.url = url
    this.who = who
    this.clock = clock
    this.on = on
    this.told = told
  }

  open(): void {
    try {
      this.ws = new WebSocket(`${this.url}/v1/teams/${this.who.team}`)
    } catch {
      this.on.closed()
      return this.finish('lost')
    }
    const ws = this.ws
    ws.binaryType = 'arraybuffer'
    ws.onmessage = (e) => this.message(e.data)
    ws.onerror = () => this.finish('lost')
    ws.onclose = (e) => {
      this.on.closed()
      // The service closes after a join or a recover: the owner connects as the new machine
      const expected = this.entered && e.code === 1000
      this.finish(this.over ?? (expected ? null : 'lost'))
    }
    const signedIn = this.after(SIGN_IN, () => this.phase !== 'open' && this.finish('lost'))
    this.signedIn = () => {
      signedIn()
      this.after(MINUTE, () => this.on.settled())
      this.beat()
    }
  }
  private signedIn = () => {}

  async ask(frame: Ask, answer: ServerFrame['type']): Promise<ServerFrame> {
    for (let waited = 0; ; ) {
      try {
        return await this.once(frame, answer)
      } catch (e) {
        if (!(READS.includes(frame.type) || (frame.type === 'append' && frame.lost)) || !(e instanceof ServiceError) || e.code !== 'rate_limited') throw e
        const ms = Math.max(e.retryAfter ?? 1, 1) * 1_000
        // Its volume is counted by the minute: one that never gives way holds the press, and what waits behind it
        waited += ms
        if (waited > 2 * MINUTE) throw e
        await this.pause(ms)
      }
    }
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const cut = () => reject(new ServiceError('lost'))
      if (!this.live) return cut()
      this.pauses.add(cut)
      this.after(ms, () => {
        this.pauses.delete(cut)
        resolve()
      })
    })
  }

  private once(frame: Ask, answer: ServerFrame['type']): Promise<ServerFrame> {
    if (!this.live || this.phase !== 'open' || !this.ws) return Promise.reject(new ServiceError('lost'))
    const n = ++this.n
    const text = writeFrame({ ...frame, n } as ClientFrame)
    // The service would refuse it without its number, and nobody would know whose it was
    if (Buffer.byteLength(text) > FRAME_BYTES) return Promise.reject(new ServiceError('too_large'))
    return new Promise((resolve, reject) => {
      // One that is never answered would hold what waits behind it for ever
      this.waiters.set(n, { type: frame.type, answer, resolve, reject, stop: this.after(ANSWER, () => this.finish('lost')) })
      try {
        this.ws?.send(text)
      } catch {
        this.finish('lost')
      }
    })
  }

  /** By the owner: nothing is told */
  end(): void {
    if (!this.live) return
    this.live = false
    for (const stop of this.stops) stop()
    for (const w of this.waiters.values()) w.reject(new ServiceError('lost'))
    this.waiters.clear()
    for (const cut of this.pauses) cut()
    this.pauses.clear()
    try {
      this.ws?.close()
    } catch {
      // It was not open
    }
  }

  private finish(why: Line['why'], retryAfter: number | null = null): void {
    if (!this.live) return
    this.end()
    this.on.ended(why, retryAfter)
  }

  private after(ms: number, run: () => void): () => void {
    const cancel = timers.after(ms, () => {
      this.stops.delete(stop)
      run()
    })
    const stop = () => {
      this.stops.delete(stop)
      cancel()
    }
    this.stops.add(stop)
    return stop
  }

  private beat(): void {
    this.after(PING, () => {
      if (this.missed === 2) return this.finish('lost')
      this.missed++
      // What was counted is kept while the plugin runs, whoever looks at it
      this.clock.atLeast()
      try {
        this.ws?.send('ping')
      } catch {
        return this.finish('lost')
      }
      this.beat()
    })
  }

  private message(data: unknown): void {
    if (!this.live) return
    if (data === 'pong') return void (this.missed = 0)
    try {
      // The size, the depth and every field are the reader's to refuse
      this.frame(readServerFrame(data as string), data as string)
    } catch {
      this.finish('garbage')
    }
  }

  private frame(f: ServerFrame, text: string): void {
    if (f.type === 'error' && f.n === undefined) return this.refused(f.code, f.retryAfter ?? null)
    if (this.phase === 'hello' && f.type === 'hello') return this.greet(f)
    if (this.phase === 'auth' && f.type === 'ready') return this.enter(f)
    if (this.phase !== 'open') throw new Error('out of order')
    // Held as it came: read, some texts take twenty times their size
    if (f.type === 'event') return this.tell(text.length + EACH, () => this.on.event(readServerFrame(text) as { type: 'event' } & TeamEvent))
    const w = 'n' in f && f.n !== undefined ? this.waiters.get(f.n) : undefined
    if (!w || (f.type !== 'error' && f.type !== w.answer)) throw new Error('not asked')
    this.waiters.delete((f as { n: number }).n)
    w.stop()
    if (f.type === 'error') w.reject(new ServiceError(f.code, f.retryAfter ?? null))
    else {
      this.entered ||= w.type === 'append' && this.who.role !== 'machine'
      w.resolve(f)
    }
  }

  private greet(h: Hello): void {
    this.phase = 'auth'
    this.clock.hello(h.time)
    try {
      this.on.hello(h)
    } catch {
      return this.finish('lost')
    }
    if (!h.versions.includes(VERSION)) return this.finish('unsupported_version')
    const { team, role, id, code, key } = this.who
    signAuth({ v: VERSION, nonce: h.nonce, team, host: hostOf(this.url), role, id, code }, key)
      .then((s) => this.ws?.send(writeFrame({ type: 'auth', payload: s.payload, sig: s.sig })))
      .catch(() => this.finish('lost'))
  }

  private enter(r: Ready): void {
    this.phase = 'open'
    this.signedIn()
    this.on.line({ state: 'reading', why: null })
    this.tell(0, async () => {
      await this.on.ready(r)
      this.state = 'ready'
      if (this.live && this.over === null) this.on.line({ state: 'ready', why: null })
    })
  }

  private refused(code: ErrorCode, retryAfter: number | null): void {
    if (this.phase === 'open' && ONE_FRAME.includes(code)) return void (this.over ?? this.on.line({ state: this.state, why: code }))
    if (this.phase === 'hello' || !LOG_ONLY.includes(code)) return this.finish(code, retryAfter)
    this.over = code
    if (this.phase === 'auth') {
      this.phase = 'open'
      this.signedIn()
    }
    this.on.line({ state: 'offline', why: code })
  }

  /** One at a time and in order, behind the reading of the log. A handler that fails ends the connection, and what it did not keep comes again. */
  private tell(size: number, work: () => Promise<void>): void {
    this.waiting += size
    if (this.waiting > WAITING_BYTES) return this.finish('lost')
    void this.told.run(async () => {
      if (!this.live) return
      try {
        await work()
      } catch (e) {
        // Its wait goes on in the time until the next connection
        if (e instanceof ServiceError && e.code === 'rate_limited') this.finish(e.code, e.retryAfter)
        else this.finish('lost')
      }
      this.waiting -= size
    })
  }
}

/** `team` is the answer of both */
export async function post(path: '/v1/teams' | '/v1/owner-codes', body: unknown): Promise<{ team: string }> {
  const url = service()
  if (!url) throw new ServiceError('lost')
  // ws and wss, http and https: the same host with the same protection
  const address = `http${url.slice('ws'.length)}${path}`
  const stop = new AbortController()
  const cancel = timers.after(ANSWER, () => stop.abort())
  try {
    const answer = await fetch(address, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'error', signal: stop.signal,
    })
    const text = await whole(answer)
    if (answer.ok) return { team: teamOf(parseJson(text)) }
    const f = readServerFrame(text)
    throw f.type === 'error' ? new ServiceError(f.code, f.retryAfter ?? null) : new ServiceError('lost')
  } catch (e) {
    throw e instanceof ServiceError ? e : new ServiceError('lost')
  } finally {
    cancel()
    stop.abort()
  }
}

function teamOf(value: unknown): string {
  const team = (value as { team?: unknown } | null)?.team
  fromB64(team, 32)
  return team as string
}

async function whole(answer: Response): Promise<string> {
  const reader = answer.body?.getReader()
  const parts: Uint8Array[] = []
  for (let size = 0; reader; ) {
    const { done, value } = await reader.read()
    if (done) break
    if ((size += value.length) > FRAME_BYTES) throw new ServiceError('lost')
    parts.push(value)
  }
  return Buffer.concat(parts).toString('utf8')
}
