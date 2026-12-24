// The local channel between the program and the worker (Spec 69 section 6.5). It keeps other accounts of the
// machine out: both sides prove they know a secret that never crosses it.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, linkSync, lstatSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, type Stats } from 'node:fs'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import type { Answer } from './commands'
import type { LogEvent } from './log'

export type Log = (event: LogEvent, numbers?: Record<string, number>) => void
/** `open` is false once whoever asked is gone */
export type Handler = (r: unknown, open: () => boolean) => Promise<Answer>
export type Channel = { state: 'ours' | 'other' | 'failed'; ours(): boolean; close(): Promise<void> }

export const PROGRAM_VERSION = 1
/** What this worker still talks to */
export const ACCEPTED = [1]

const MAX_BYTES = 256 * 1024
const MAX_CONNECTIONS = 8
const NONCE = /^[A-Za-z0-9_-]{43}$/
const HEX_32 = /^[0-9a-f]{64}$/
const UPDATE = "Press Update the agents' files in Craftar Communication."

/** What each side proves with, over both nonces as the text they crossed as */
export function proofs(secret: string, program: string, worker: string): { worker: string; program: string } {
  const one = (side: string) =>
    createHmac('sha256', Buffer.from(secret, 'hex'))
      .update(`craftar-communication/v1/channel/${side}\n${program}\n${worker}`)
      .digest('hex')
  return { worker: one('worker'), program: one('program') }
}

function proves(mac: unknown, right: string): boolean {
  return typeof mac === 'string' && HEX_32.test(mac) && timingSafeEqual(Buffer.from(mac), Buffer.from(right))
}

/** Gives each whole line as an object. A line is read only once its end came, since a letter may be cut between two chunks. */
function lines(handle: (o: Record<string, unknown>) => void): (chunk: Buffer) => void {
  let held: Buffer[] = []
  return (chunk) => {
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10)) {
      const line = Buffer.concat([...held, chunk.subarray(0, end)])
      held = []
      chunk = chunk.subarray(end + 1)
      const o: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line))
      if (o === null || typeof o !== 'object' || Array.isArray(o)) throw new Error('line')
      handle(o as Record<string, unknown>)
    }
    if (chunk.length > 0) held.push(chunk)
  }
}

/** One connection, one request. Whatever breaks a rule is closed without an answer. */
function serve(socket: Socket, secret: string, answer: Handler, whole: number): void {
  const drop = () => void socket.destroy()
  const timer = setTimeout(drop, whole)
  socket.on('close', () => clearTimeout(timer))
  socket.on('error', drop)

  let step: 'nonce' | 'request' | 'answered' = 'nonce'
  let right = ''
  const read = lines((o) => {
    if (step === 'nonce') {
      if (!ACCEPTED.includes(o.v as number)) {
        step = 'answered'
        socket.end(JSON.stringify({ exit: 1, text: UPDATE }) + '\n')
        return
      }
      if (typeof o.nonce !== 'string' || !NONCE.test(o.nonce)) throw new Error('nonce')
      const nonce = randomBytes(32).toString('base64url')
      const both = proofs(secret, o.nonce, nonce)
      right = both.program
      step = 'request'
      socket.write(JSON.stringify({ nonce, mac: both.worker }) + '\n')
    } else if (step === 'request' && proves(o.mac, right)) {
      step = 'answered'
      new Promise<Answer>((done) => done(answer(o.request, () => !socket.destroyed))).then((a) => socket.end(JSON.stringify(a) + '\n'), drop)
    } else if (step !== 'answered') {
      throw new Error('proof')
    }
  })
  let bytes = 0
  socket.on('data', (chunk: Buffer) => {
    bytes += chunk.length
    if (bytes > MAX_BYTES) return drop()
    try {
      if (!socket.destroyed) read(chunk)
    } catch {
      drop()
    }
  })
}

/**
 * Whether anyone listens there. Only a refusal means nobody: one that is busy, paused or silent may be alive, and
 * its socket is left alone.
 */
function listens(path: string, wait: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(path)
    const end = (yes: boolean) => {
      clearTimeout(timer)
      socket.destroy()
      resolve(yes)
    }
    const timer = setTimeout(() => end(true), wait)
    socket.on('connect', () => end(true))
    socket.on('error', (e: NodeJS.ErrnoException) => end(e.code !== 'ECONNREFUSED' && e.code !== 'ENOENT'))
  })
}

function look(path: string): Stats | null {
  try {
    return lstatSync(path)
  } catch {
    return null
  }
}

function secretAt(path: string): string | null {
  const its = look(path)
  if (!its?.isFile() || (its.mode & 0o777) !== 0o600) return null
  const secret = readFileSync(path, 'utf8')
  return HEX_32.test(secret) ? secret : null
}

function stop(server: Server, open: Set<Socket>): Promise<void> {
  for (const socket of open) socket.destroy()
  return new Promise((done) => server.close(() => done()))
}

export async function openChannel(
  folder: string,
  answer: Handler,
  log: Log,
  times: { whole: number; hello: number } = { whole: 5_000, hello: 1_000 }
): Promise<Channel> {
  try {
    const its = lstatSync(folder)
    const own = its.isDirectory() && its.uid === process.getuid?.() && (its.mode & 0o777) === 0o700
    // Tried again once, when another worker was faster between the look and the claim
    const channel = own ? ((await claim(folder, answer, times)) ?? (await claim(folder, answer, times))) : null
    if (channel) return channel
  } catch {
    // Said below, with no detail: a path holds the name of an account
  }
  log('channel_failed')
  return { state: 'failed', ours: () => false, close: async () => {} }
}

/** The channel, or null when another socket came between the look and the claim */
async function claim(
  folder: string,
  answer: Handler,
  times: { whole: number; hello: number }
): Promise<Channel | null> {
  const path = join(folder, 'worker.sock')
  const secretPath = join(folder, 'secret')

  const there = look(path)
  if (there) {
    if (!there.isSocket()) throw new Error('not a socket')
    if (await listens(path, times.hello)) return { state: 'other', ours: () => false, close: async () => {} }
    const now = look(path)
    if (now && now.ino === there.ino && now.ctimeMs === there.ctimeMs) unlinkSync(path)
  }

  // Made under another name of the same length and linked: a link fails when the name is taken, so two workers never
  // share it, and Node, which erases the name it listened on, never erases the socket of somebody else.
  sweep(folder)
  const mark = randomBytes(3).toString('hex').slice(0, 5)
  const first = join(folder, `w${mark}.sock`)
  const secret = randomBytes(32).toString('hex')
  const open = new Set<Socket>()
  const server = createServer((socket) => {
    open.add(socket)
    socket.on('close', () => open.delete(socket))
    serve(socket, secret, answer, times.whole)
  })
  server.maxConnections = MAX_CONNECTIONS
  await new Promise<void>((done, fail) => {
    server.once('error', fail)
    server.listen(first, done)
  })
  server.on('error', () => {})

  const mine = lstatSync(first)
  const holds = () => {
    const now = look(path)
    return now !== null && now.ino === mine.ino && now.dev === mine.dev
  }
  const write = () => {
    const fresh = join(folder, `s${mark}`)
    writeFileSync(fresh, secret, { mode: 0o600, flag: 'wx' })
    renameSync(fresh, secretPath)
  }
  try {
    chmodSync(first, 0o600)
    linkSync(first, path)
    unlinkSync(first)
    write()
  } catch (e) {
    const taken = !holds() && look(path) !== null
    if (holds()) unlinkSync(path)
    await stop(server, open)
    if (taken) return null
    throw e
  }
  return {
    state: 'ours',
    ours: () => {
      try {
        if (!holds()) return false
        if (secretAt(secretPath) !== secret) write()
        return true
      } catch {
        return false
      }
    },
    close: async () => {
      try {
        // Only its own: another worker may have taken the place
        if (holds()) {
          unlinkSync(path)
          if (secretAt(secretPath) === secret) unlinkSync(secretPath)
        }
      } finally {
        await stop(server, open)
      }
    },
  }
}

/** What a worker killed while it claimed left under its own names, which last an instant in one that lives */
function sweep(folder: string): void {
  for (const name of readdirSync(folder)) {
    if (!/^(?:w[0-9a-f]{5}\.sock|s[0-9a-f]{5})$/.test(name)) continue
    const there = look(join(folder, name))
    if (there && Date.now() - there.mtimeMs > 60_000) unlinkSync(join(folder, name))
  }
}
