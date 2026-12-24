// The local channel between the program and the worker (Spec 69 section 6.5)

import * as net from 'node:net'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import type { Answer } from './commands'
import type { LogEvent } from './log'

export type Log = (event: LogEvent, numbers?: Record<string, number>) => void

export type Channel = {
  state: 'ours' | 'other' | 'failed'
  ours(): boolean
  close(): Promise<void>
}

export const PROGRAM_VERSION = 1
export const ACCEPTED = [1]

const MAX_BYTES = 256 * 1024 // 256 KiB
const TIMEOUT_MS = 5000
const MAX_CONNECTIONS = 8

const WORKER_LABEL = 'craftar-communication/v1/channel/worker'
const PROGRAM_LABEL = 'craftar-communication/v1/channel/program'
const UPDATE_TEXT = "Press Update the agents' files in Craftar Communication."

type LineHandler = (line: string) => void

export async function openChannel(
  folder: string,
  answer: (r: unknown) => Promise<Answer>,
  log: Log
): Promise<Channel> {
  const socketPath = path.join(folder, 'worker.sock')
  const secretPath = path.join(folder, 'secret')

  // Check folder: must be real, 0700, owned by us
  try {
    const stat = fs.lstatSync(folder)
    if (!stat.isDirectory()) {
      log('channel_failed')
      return makeFailedChannel()
    }
    if ((stat.mode & 0o777) !== 0o700) {
      log('channel_failed')
      return makeFailedChannel()
    }
    if (stat.uid !== process.getuid?.()) {
      log('channel_failed')
      return makeFailedChannel()
    }
    // Check it's not a symlink
    if (stat.isSymbolicLink()) {
      log('channel_failed')
      return makeFailedChannel()
    }
  } catch {
    log('channel_failed')
    return makeFailedChannel()
  }

  // If socket exists, try talking to it first
  if (fs.existsSync(socketPath)) {
    const existing = fs.existsSync(secretPath) ? fs.readFileSync(secretPath, 'utf8').trim() : ''
    if (existing && existing.length === 64) {
      const result = await tryExisting(socketPath, existing)
      if (result === 'alive') {
        // Another worker is there
        log('channel_failed')
        return {
          state: 'other',
          ours: () => false,
          close: async () => {},
        }
      }
    }
    // Stale socket, remove it
    try {
      fs.unlinkSync(socketPath)
    } catch {
      // ignore
    }
  }

  // Create new secret
  const secret = crypto.randomBytes(32).toString('hex')
  const secretBuf = Buffer.from(secret, 'hex')

  // Write secret atomically
  const tmpSecret = secretPath + '.tmp.' + process.pid
  try {
    fs.writeFileSync(tmpSecret, secret, { mode: 0o600 })
    fs.renameSync(tmpSecret, secretPath)
  } catch {
    try {
      fs.unlinkSync(tmpSecret)
    } catch {
      /* ignore */
    }
    log('channel_failed')
    return makeFailedChannel()
  }

  // Create server
  let server: net.Server
  let activeConnections = 0
  let ourInode: bigint | number = 0

  try {
    server = net.createServer((socket) => {
      // Enforce connection limit
      if (activeConnections >= MAX_CONNECTIONS) {
        socket.destroy()
        return
      }
      activeConnections++

      let totalBytes = 0
      let data = ''
      let clientNonce = ''
      let myNonce = ''
      let closed = false
      let answered = false

      const timeout = setTimeout(() => {
        if (!closed) {
          closed = true
          activeConnections--
          socket.destroy()
        }
      }, TIMEOUT_MS)

      const cleanup = () => {
        clearTimeout(timeout)
        if (!closed) {
          closed = true
          activeConnections--
        }
      }

      socket.on('close', () => {
        cleanup()
      })

      socket.on('data', (chunk) => {
        if (closed) return

        totalBytes += chunk.length
        if (totalBytes > MAX_BYTES) {
          cleanup()
          socket.destroy()
          return
        }

        data += chunk.toString()
        const lines = data.split('\n')

        // First line: client's nonce and version
        if (!clientNonce && lines.length >= 1 && lines[0]) {
          try {
            const line1 = JSON.parse(lines[0]) as { v?: number; nonce?: string }

            if (line1.v !== 1) {
              // Wrong version
              socket.write(JSON.stringify({ exit: 1, text: UPDATE_TEXT }) + '\n')
              cleanup()
              socket.end()
              return
            }

            if (typeof line1.nonce !== 'string' || line1.nonce.length < 10) {
              cleanup()
              socket.destroy()
              return
            }

            clientNonce = line1.nonce
            myNonce = crypto.randomBytes(32).toString('base64url')

            const workerMsg = `${WORKER_LABEL}\n${clientNonce}\n${myNonce}`
            const workerMac = crypto.createHmac('sha256', secretBuf).update(workerMsg).digest('hex')

            socket.write(JSON.stringify({ nonce: myNonce, mac: workerMac }) + '\n')
          } catch {
            cleanup()
            socket.destroy()
            return
          }
        }

        // Second line: client's MAC and request
        if (clientNonce && !answered && lines.length >= 2 && lines[1]) {
          try {
            const line2 = JSON.parse(lines[1]) as { mac?: string; request?: unknown }

            if (typeof line2.mac !== 'string' || line2.mac.length !== 64) {
              cleanup()
              socket.destroy()
              return
            }

            // Verify program MAC
            const programMsg = `${PROGRAM_LABEL}\n${clientNonce}\n${myNonce}`
            const expectedMac = crypto.createHmac('sha256', secretBuf).update(programMsg).digest('hex')

            try {
              if (!crypto.timingSafeEqual(Buffer.from(line2.mac, 'hex'), Buffer.from(expectedMac, 'hex'))) {
                cleanup()
                socket.destroy()
                return
              }
            } catch {
              cleanup()
              socket.destroy()
              return
            }

            answered = true

            // Handle request
            answer(line2.request)
              .then((result) => {
                if (!closed) {
                  socket.write(JSON.stringify(result) + '\n')
                  cleanup()
                  socket.end()
                }
              })
              .catch(() => {
                if (!closed) {
                  cleanup()
                  socket.destroy()
                }
              })
          } catch {
            // Not complete yet, wait for more data
          }
        }
      })

      socket.on('error', () => {
        cleanup()
      })

      socket.on('close', () => {
        cleanup()
      })
    })

    server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        // Another came first, try talking once more
        log('channel_failed')
      }
    })

    await new Promise<void>((resolve, reject) => {
      server.listen(socketPath, () => {
        fs.chmodSync(socketPath, 0o600)
        const stat = fs.statSync(socketPath)
        ourInode = stat.ino
        resolve()
      })
      server.on('error', reject)
    })
  } catch {
    // Could not listen, try once more to see if another came first
    if (fs.existsSync(socketPath)) {
      const existing = fs.readFileSync(secretPath, 'utf8').trim()
      const result = await tryExisting(socketPath, existing)
      if (result === 'alive') {
        log('channel_failed')
        return {
          state: 'other',
          ours: () => false,
          close: async () => {},
        }
      }
    }
    log('channel_failed')
    return makeFailedChannel()
  }

  log('started')

  return {
    state: 'ours',
    ours: () => {
      try {
        const stat = fs.statSync(socketPath)
        return stat.ino === ourInode
      } catch {
        return false
      }
    },
    close: async () => {
      return new Promise((resolve) => {
        server.close(() => {
          try {
            if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath)
          } catch {
            /* ignore */
          }
          try {
            if (fs.existsSync(secretPath)) fs.unlinkSync(secretPath)
          } catch {
            /* ignore */
          }
          resolve()
        })
      })
    },
  }
}

function makeFailedChannel(): Channel {
  return {
    state: 'failed',
    ours: () => false,
    close: async () => {},
  }
}

/** Try to talk to an existing socket. Returns 'alive' if another worker answers correctly. */
async function tryExisting(socketPath: string, secret: string): Promise<'alive' | 'dead'> {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      client.destroy()
      resolve('dead')
    }, 1000)

    const client = new net.Socket()
    let data = ''
    let myNonce = ''

    client.connect(socketPath, () => {
      myNonce = crypto.randomBytes(32).toString('base64url')
      client.write(JSON.stringify({ v: 1, nonce: myNonce }) + '\n')
    })

    client.on('data', (chunk) => {
      data += chunk.toString()
      const lines = data.split('\n')

      if (lines.length >= 1 && lines[0]) {
        try {
          const resp = JSON.parse(lines[0]) as { nonce?: string; mac?: string }
          if (resp.nonce && resp.mac) {
            // Verify worker MAC
            const secretBuf = Buffer.from(secret, 'hex')
            const workerMsg = `${WORKER_LABEL}\n${myNonce}\n${resp.nonce}`
            const expectedMac = crypto.createHmac('sha256', secretBuf).update(workerMsg).digest('hex')

            if (resp.mac === expectedMac) {
              clearTimeout(timeout)
              client.destroy()
              resolve('alive')
              return
            }
          }
        } catch {
          // Invalid response
        }
        clearTimeout(timeout)
        client.destroy()
        resolve('dead')
      }
    })

    client.on('error', () => {
      clearTimeout(timeout)
      resolve('dead')
    })

    client.on('close', () => {
      clearTimeout(timeout)
      resolve('dead')
    })
  })
}
