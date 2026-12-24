// The connection with the service (Spec 68 section 8), and the two calls. The only file that reaches the network.

import {
  FRAME_BYTES, fromB64, hostOf, parseJson, readServerFrame, signAuth, writeFrame,
  type ClientFrame, type ErrorCode, type ServerFrame, type SignKey, type TeamEvent,
} from '../protocol/index'
import type { TeamClock } from './clock'
import { service } from './service'

export type Login = { team: string; role: 'machine' | 'invite' | 'recovery'; id?: string; code?: string; key: SignKey }
/** `off`: nobody to connect as, or no address. `reading`: signed in, the log not read yet. `why` is the last end's. */
export type Line = { state: 'off' | 'connecting' | 'reading' | 'ready' | 'offline'; why: ErrorCode | 'lost' | 'garbage' | null }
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
/** To sign in, to answer a question or a call */
const ANSWER = 30_000
const MINUTE = 60_000
/** A timer of Node holds 24 days, and a longer one ends at once */
const LONGEST = 24 * 60 * MINUTE
/** Events that wait for a slow disk. With more than this the connection ends, and `sync` brings them again. */
const WAITING_BYTES = 32 * FRAME_BYTES

/** The only ends after which the same thing is worth trying again (Spec 68 section 8.5) */
const AGAIN: readonly Line['why'][] = ['lost', 'garbage', 'internal', 'restoring', 'rate_limited']
/** The log is still served after these */
const LOG_ONLY: readonly Line['why'][] = ['removed', 'team_deleted']

type On = {
  hello(h: Hello): void
  /** Reads the log to its head and asks for what was missed. Until it ends no live event is told. */
  ready(r: Ready): Promise<void>
  event(e: TeamEvent): Promise<void>
  line(l: Line): void
}
type Waiter = { answer: ServerFrame['type']; resolve(f: ServerFrame): void; reject(e: ServiceError): void; stop(): void }

export class Connection {
  private readonly on: On
  private readonly clock: TeamClock
  private who: Login | null
  private socket: Socket | null = null
  private now: Line = { state: 'off', why: null }
  private failures = 0
  private cancelWait = () => {}

  constructor(who: Login | null, on: On, clock: TeamClock) {
    this.who = who
    this.on = on
    this.clock = clock
  }

  /** Also what tries again after an end that waits for the owner */
  start(): void {
    if (this.socket?.live) return
    this.dial()
  }

  stop(): void {
    this.leave()
    this.say('off', null)
  }

  line(): Line {
    return this.now
  }

  /** The same object, so that whoever asks keeps asking here */
  as(who: Login | null): void {
    this.leave()
    this.who = who
    this.failures = 0
    this.dial()
  }

  /** One frame and its answer. The parts of a longer one are asked for by the caller. */
  ask<T extends ServerFrame['type']>(frame: Ask, answer: T): Promise<Extract<ServerFrame, { type: T }>> {
    if (!this.socket) return Promise.reject(new ServiceError('lost'))
    return this.socket.ask(frame, answer) as Promise<Extract<ServerFrame, { type: T }>>
  }

  private leave(): void {
    this.cancelWait()
    const s = this.socket
    this.socket = null
    s?.end()
  }

  private say(state: Line['state'], why: Line['why']): void {
    if (this.now.state === state && this.now.why === why) return
    this.now = { state, why }
    this.on.line(this.now)
  }

  private dial(): void {
    this.leave()
    const url = service()
    const who = this.who
    if (!who || !url) return this.say('off', null)
    this.say('connecting', null)
    const s: Socket = new Socket(url, who, this.clock, {
      ...this.on,
      line: (l) => this.socket === s && this.say(l.state, l.why),
      settled: () => (this.failures = 0),
      ended: (why, retryAfter) => {
        this.socket = null
        this.say('offline', why)
        if (!AGAIN.includes(why)) return
        const bound = Math.min(1_000 * 2 ** this.failures, MINUTE)
        // The first one is any part of a second, so that a whole team does not come back at once
        const wait = this.failures === 0 ? bound * timers.random() : bound * (0.5 + timers.random() / 2)
        this.failures++
        this.cancelWait = timers.after(Math.min(Math.max(wait, (retryAfter ?? 0) * 1_000), LONGEST), () => this.dial())
      },
    })
    this.socket = s
    s.open()
  }
}

/** One websocket, from its hello to its end. After the end it tells nobody anything. */
class Socket {
  live = true
  private readonly url: string
  private readonly who: Login
  private readonly clock: TeamClock
  private readonly on: On & { settled(): void; ended(why: Line['why'], retryAfter: number | null): void }
  private ws: WebSocket | null = null
  private phase: 'hello' | 'auth' | 'open' = 'hello'
  /** An end that the service gave, while the log is still served */
  private over: Line['why'] = null
  private n = 0
  private readonly waiters = new Map<number, Waiter>()
  private readonly stops = new Set<() => void>()
  private told: Promise<void> = Promise.resolve()
  private waiting = 0
  private missed = 0

  constructor(url: string, who: Login, clock: TeamClock, on: Socket['on']) {
    this.url = url
    this.who = who
    this.clock = clock
    this.on = on
  }

  open(): void {
    try {
      this.ws = new WebSocket(`${this.url}/v1/teams/${this.who.team}`)
    } catch {
      // Told after `open` returned, as every other end is
      queueMicrotask(() => this.finish('lost'))
      return
    }
    const ws = this.ws
    ws.binaryType = 'arraybuffer'
    ws.onmessage = (e) => this.message(e.data)
    ws.onerror = () => this.finish('lost')
    ws.onclose = (e) => {
      // The service closes after a join or a recover: the owner connects as the new machine
      const expected = this.phase === 'open' && this.who.role !== 'machine' && e.code === 1000
      this.finish(this.over ?? (expected ? null : 'lost'))
    }
    const signedIn = this.after(ANSWER, () => this.phase !== 'open' && this.finish('lost'))
    this.signedIn = () => {
      signedIn()
      this.after(MINUTE, () => this.on.settled())
      this.beat()
    }
  }
  private signedIn = () => {}

  ask(frame: Ask, answer: ServerFrame['type']): Promise<ServerFrame> {
    if (!this.live || this.phase !== 'open' || !this.ws) return Promise.reject(new ServiceError('lost'))
    const n = ++this.n
    return new Promise((resolve, reject) => {
      // One that is never answered would hold what waits behind it for ever
      this.waiters.set(n, { answer, resolve, reject, stop: this.after(ANSWER, () => this.finish('lost')) })
      try {
        this.ws?.send(writeFrame({ ...frame, n } as ClientFrame))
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
      this.frame(readServerFrame(data as string), (data as string).length)
    } catch {
      this.finish('garbage')
    }
  }

  private frame(f: ServerFrame, size: number): void {
    if (f.type === 'error' && f.n === undefined) return this.refused(f.code, f.retryAfter ?? null)
    if (this.phase === 'hello' && f.type === 'hello') return this.greet(f)
    if (this.phase === 'auth' && f.type === 'ready') return this.enter(f)
    if (this.phase !== 'open') throw new Error('out of order')
    if (f.type === 'event') return this.tell(size, () => this.on.event(f))
    const w = 'n' in f && f.n !== undefined ? this.waiters.get(f.n) : undefined
    if (!w || (f.type !== 'error' && f.type !== w.answer)) throw new Error('not asked')
    this.waiters.delete((f as { n: number }).n)
    w.stop()
    if (f.type === 'error') w.reject(new ServiceError(f.code, f.retryAfter ?? null))
    else w.resolve(f)
  }

  private greet(h: Hello): void {
    this.phase = 'auth'
    this.clock.hello(h.time)
    this.on.hello(h)
    if (!h.versions.includes(VERSION)) return this.finish('unsupported_version')
    const { team, role, id, code, key } = this.who
    signAuth({ v: VERSION, nonce: h.nonce, team, host: hostOf(this.url), role, id, code }, key)
      .then((s) => this.live && this.ws?.send(writeFrame({ type: 'auth', payload: s.payload, sig: s.sig })))
      .catch(() => this.finish('lost'))
  }

  private enter(r: Ready): void {
    this.phase = 'open'
    this.signedIn()
    this.on.line({ state: 'reading', why: null })
    this.tell(0, async () => {
      await this.on.ready(r)
      if (this.live && this.over === null) this.on.line({ state: 'ready', why: null })
    })
  }

  private refused(code: ErrorCode, retryAfter: number | null): void {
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
    this.told = this.told.then(async () => {
      if (!this.live) return
      try {
        await work()
      } catch {
        this.finish('lost')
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
