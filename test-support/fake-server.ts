// A service on loopback that says what a test tells it to. It has no rule of its own.
// Written over node:http, since Node has no websocket server: text frames in one piece, closing, no compression.
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { randomBytes, toB64 } from '../protocol/index'

export type Peer = {
  path: string
  /** An object as JSON, or a text as it is */
  send(frame: object | string): void
  binary(bytes: Uint8Array): void
  /** The next frame of the client, as an object. Its `ping`s are answered and left out. */
  next(): Promise<any>
  close(code?: number): void
  /** From here on its closing frames are not answered */
  deaf(): void
  /** Cut, with no closing frame */
  drop(): void
  closed: Promise<void>
}
export const hello = (over: object = {}) => ({ type: 'hello', nonce: toB64(randomBytes(32)), time: '2026-01-01T00:00:00.000Z', versions: [1], incarnation: toB64(randomBytes(16)), ...over })
export const READY = { type: 'ready', seq: 1, event: 0, wrap: null }

/** Up to and with `ready` */
export async function welcome(p: Peer): Promise<any> {
  p.send(hello())
  const auth = await p.next()
  p.send(READY)
  return auth
}

export async function fakeServer(
  /** One for each connection, in order; the last one serves the others too */
  scripts: ((p: Peer) => Promise<unknown>)[],
  answer: (req: IncomingMessage, body: string, res: ServerResponse) => void = (_req, _body, res) => res.writeHead(404).end()
) {
  const w = { connections: 0, open: () => sockets.size, pings: 0, pongs: true, /** What stands before the service answers in its place, whole */ refuses: null as string | null, failed: [] as unknown[] }
  const sockets = new Set<Socket>()
  const http = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8').on('data', (c) => (body += c)).on('end', () => answer(req, body, res))
  })
  http.on('connection', (s) => {
    sockets.add(s)
    s.on('close', () => sockets.delete(s)).on('error', () => {})
  })
  http.on('upgrade', (req: IncomingMessage, socket: Socket) => {
    if (w.refuses !== null) return void socket.end(w.refuses)
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    const put = (op: number, data: Uint8Array) => {
      const n = data.length
      const head = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : Buffer.alloc(10)
      if (n >= 65536) {
        head.set([0x80 | op, 127])
        head.writeBigUInt64BE(BigInt(n), 2)
      }
      if (!socket.destroyed) socket.write(Buffer.concat([head, data]))
    }
    const got: unknown[] = []
    const waiting: ((frame: unknown) => void)[] = []
    let deaf = false
    let data = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      data = Buffer.concat([data, chunk])
      for (;;) {
        if (data.length < 2) return
        const short = data[1] & 127
        const from = short < 126 ? 2 : short === 126 ? 4 : 10
        if (data.length < from + 4) return
        const n = short < 126 ? short : short === 126 ? data.readUInt16BE(2) : Number(data.readBigUInt64BE(2))
        if (data.length < from + 4 + n) return
        const text = Buffer.from(data.subarray(from + 4, from + 4 + n).map((b, i) => b ^ data[from + (i % 4)]))
        const op = data[0] & 15
        data = data.subarray(from + 4 + n)
        if (op === 8 && deaf) continue
        if (op === 8) {
          put(8, text)
          socket.end()
        } else if (op === 1 && text.toString() === 'ping') {
          w.pings++
          if (w.pongs) put(1, Buffer.from('pong'))
        } else if (op === 1) {
          const frame = JSON.parse(text.toString())
          const first = waiting.shift()
          if (first) first(frame)
          else got.push(frame)
        }
      }
    })
    const peer: Peer = {
      path: req.url ?? '',
      send: (f) => put(1, Buffer.from(typeof f === 'string' ? f : JSON.stringify(f))),
      binary: (b) => put(2, b),
      next: () => (got.length > 0 ? Promise.resolve(got.shift()) : new Promise((r) => waiting.push(r))),
      close: (code = 1000) => {
        put(8, Buffer.from([code >> 8, code & 255]))
        socket.end()
      },
      deaf: () => void (deaf = true),
      drop: () => socket.destroy(),
      closed: new Promise((r) => socket.on('close', () => r())),
    }
    const script = scripts[Math.min(w.connections++, scripts.length - 1)]
    script(peer).catch((e) => w.failed.push(e))
  })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
  return {
    w,
    url: `ws://127.0.0.1:${(http.address() as AddressInfo).port}`,
    async stop() {
      for (const s of sockets) s.destroy()
      await new Promise((r) => http.close(r))
    },
  }
}
