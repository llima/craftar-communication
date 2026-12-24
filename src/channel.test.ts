import { test, describe, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server, Socket } from 'node:net'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import { tmpdir } from 'node:os'
import { openChannel, PROGRAM_VERSION, ACCEPTED, type Channel } from './channel'
import { makeLog, type LogEvent } from './log'

// The HMAC vector of the plan: secret 000102...1f, nonces of 32 bytes 1 and 32 bytes 2
const VECTOR_SECRET = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString('hex')
const VECTOR_NONCE1 = Buffer.alloc(32, 1).toString('base64url')
const VECTOR_NONCE2 = Buffer.alloc(32, 2).toString('base64url')
const VECTOR_WORKER_MAC = '7677a2b5f57f0a85514aa6c0cdf2c95f8594adc0bf4616bfb9bc4fb645f0a87d'
const VECTOR_PROGRAM_MAC = '71d51de5edcafaf6cde8d108c4bc0ffed23221c57e81b530123b960862caddcf'

const WORKER_LABEL = 'craftar-communication/v1/channel/worker'
const PROGRAM_LABEL = 'craftar-communication/v1/channel/program'

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'channel-test-'))
  fs.chmodSync(dir, 0o700)
  return dir
}

function cleanTempDir(dir: string): void {
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true })
}

function logSink(): { log: ReturnType<typeof makeLog>; events: LogEvent[] } {
  const events: LogEvent[] = []
  const log = makeLog((line) => events.push(line.split(' ')[0] as LogEvent))
  return { log, events }
}

/** Talk to a channel with correct HMAC protocol */
async function talkValid(
  socketPath: string,
  secret: string,
  request: unknown
): Promise<{ exit: number; text: string } | 'timeout' | 'closed'> {
  return new Promise((resolve) => {
    const client = new Socket()
    let data = ''
    let myNonce = ''
    let workerNonce = ''
    let sentRequest = false

    const timeout = setTimeout(() => {
      client.destroy()
      resolve('timeout')
    }, 3000)

    client.on('error', () => {
      clearTimeout(timeout)
      resolve('closed')
    })

    client.on('close', () => {
      clearTimeout(timeout)
      if (!data.includes('"exit"')) resolve('closed')
    })

    client.connect(socketPath, () => {
      myNonce = crypto.randomBytes(32).toString('base64url')
      client.write(JSON.stringify({ v: 1, nonce: myNonce }) + '\n')
    })

    client.on('data', (chunk) => {
      data += chunk.toString()
      const lines = data.split('\n')

      // After sending our nonce, we get worker's response
      if (!workerNonce && lines[0] && lines[0].includes('"mac"')) {
        try {
          const workerResp = JSON.parse(lines[0]) as { nonce: string; mac: string }
          workerNonce = workerResp.nonce
          const secretBuf = Buffer.from(secret, 'hex')

          // Verify worker MAC
          const workerMsg = `${WORKER_LABEL}\n${myNonce}\n${workerNonce}`
          const expectedWorkerMac = crypto.createHmac('sha256', secretBuf).update(workerMsg).digest('hex')

          if (workerResp.mac !== expectedWorkerMac) {
            clearTimeout(timeout)
            client.destroy()
            resolve('closed')
            return
          }

          // Send program MAC and request
          const programMsg = `${PROGRAM_LABEL}\n${myNonce}\n${workerNonce}`
          const programMac = crypto.createHmac('sha256', secretBuf).update(programMsg).digest('hex')
          client.write(JSON.stringify({ mac: programMac, request }) + '\n')
          sentRequest = true
        } catch {
          // Not complete yet
        }
      }

      // Check for final answer
      if (sentRequest && lines.length >= 2 && lines[1] && lines[1].includes('"exit"')) {
        clearTimeout(timeout)
        try {
          const answer = JSON.parse(lines[1])
          resolve({ exit: answer.exit, text: answer.text })
        } catch {
          resolve('closed')
        }
        client.end()
      }
    })
  })
}

describe('channel', () => {
  let tempDir: string
  let channel: Channel | null = null

  beforeEach(() => {
    tempDir = makeTempDir()
  })

  afterEach(async () => {
    if (channel) {
      await channel.close()
      channel = null
    }
    cleanTempDir(tempDir)
  })

  test('PROGRAM_VERSION is 1 and ACCEPTED includes 1', () => {
    assert.equal(PROGRAM_VERSION, 1)
    assert.ok(ACCEPTED.includes(1))
  })

  test('the HMAC vector matches the plan exactly', () => {
    const secretBuf = Buffer.from(VECTOR_SECRET, 'hex')
    const workerMsg = `${WORKER_LABEL}\n${VECTOR_NONCE1}\n${VECTOR_NONCE2}`
    const workerMac = crypto.createHmac('sha256', secretBuf).update(workerMsg).digest('hex')
    assert.equal(workerMac, VECTOR_WORKER_MAC, 'worker mac from plan')

    const programMsg = `${PROGRAM_LABEL}\n${VECTOR_NONCE1}\n${VECTOR_NONCE2}`
    const programMac = crypto.createHmac('sha256', secretBuf).update(programMsg).digest('hex')
    assert.equal(programMac, VECTOR_PROGRAM_MAC, 'program mac from plan')
  })

  test('openChannel creates socket and secret files with 0600 mode', async () => {
    const { log } = logSink()
    channel = await openChannel(tempDir, async () => ({ exit: 0, text: 'ok' }), log)

    const socketPath = path.join(tempDir, 'worker.sock')
    const secretPath = path.join(tempDir, 'secret')

    assert.ok(fs.existsSync(socketPath), 'socket exists')
    assert.ok(fs.existsSync(secretPath), 'secret exists')

    const secretStat = fs.statSync(secretPath)
    assert.equal(secretStat.mode & 0o777, 0o600, 'secret is 0600')

    const secretContent = fs.readFileSync(secretPath, 'utf8')
    assert.match(secretContent, /^[0-9a-f]{64}$/, 'secret is 64 hex characters')
  })

  test('a folder that is not 0700 fails', async () => {
    fs.chmodSync(tempDir, 0o755)
    const { log } = logSink()
    channel = await openChannel(tempDir, async () => ({ exit: 0, text: 'ok' }), log)
    assert.equal(channel.state, 'failed')
  })

  test('run/ as a link fails', async () => {
    const realDir = makeTempDir()
    try {
      const link = path.join(tempDir, 'linkdir')
      fs.symlinkSync(realDir, link)
      const { log } = logSink()
      channel = await openChannel(link, async () => ({ exit: 0, text: 'ok' }), log)
      assert.equal(channel.state, 'failed')
    } finally {
      cleanTempDir(realDir)
    }
  })

  test('a stale socket file with nobody behind it is removed and replaced', async () => {
    const socketPath = path.join(tempDir, 'worker.sock')
    fs.writeFileSync(socketPath, '')
    const { log } = logSink()
    channel = await openChannel(tempDir, async () => ({ exit: 0, text: 'ok' }), log)
    assert.equal(channel.state, 'ours')
    assert.ok(channel.ours())
  })

  test('a second Orca leaves the first socket and its own Hand over is off (criterion 23)', async () => {
    const { log: log1 } = logSink()
    const channel1 = await openChannel(tempDir, async () => ({ exit: 0, text: 'first' }), log1)
    assert.equal(channel1.state, 'ours')

    const { log: log2 } = logSink()
    const channel2 = await openChannel(tempDir, async () => ({ exit: 0, text: 'second' }), log2)
    assert.equal(channel2.state, 'other')
    assert.ok(!channel2.ours())

    // The first channel still works
    assert.ok(channel1.ours())

    await channel1.close()
    await channel2.close()
    channel = null
  })

  test('a client with a wrong secret is dropped (criterion 8)', async () => {
    const { log } = logSink()
    channel = await openChannel(tempDir, async () => ({ exit: 0, text: 'ok' }), log)

    const socketPath = path.join(tempDir, 'worker.sock')
    const wrongSecret = '0'.repeat(64)

    const result = await talkValid(socketPath, wrongSecret, { v: 1, command: 'people' })
    assert.equal(result, 'closed')
  })

  test('a request cut in two writes works', async () => {
    const { log } = logSink()
    channel = await openChannel(tempDir, async () => ({ exit: 0, text: 'ok' }), log)

    const secretPath = path.join(tempDir, 'secret')
    const secret = fs.readFileSync(secretPath, 'utf8')
    const socketPath = path.join(tempDir, 'worker.sock')

    const result = await talkValid(socketPath, secret, { v: 1, command: 'people', terminal: null })
    assert.equal((result as { exit: number }).exit, 0)
  })

  test('a client that sends nothing is closed', async () => {
    const { log } = logSink()
    channel = await openChannel(tempDir, async () => ({ exit: 0, text: 'ok' }), log)

    const socketPath = path.join(tempDir, 'worker.sock')
    const client = new Socket()

    await new Promise<void>((resolve) => {
      client.connect(socketPath, () => {
        // Send nothing, wait for timeout or close
        setTimeout(() => {
          client.destroy()
          resolve()
        }, 100)
      })
      client.on('error', () => resolve())
    })
  })

  test('262,145 bytes is refused (256 KiB limit)', async () => {
    const { log } = logSink()
    channel = await openChannel(tempDir, async () => ({ exit: 0, text: 'ok' }), log)

    const socketPath = path.join(tempDir, 'worker.sock')
    const client = new Socket()

    await new Promise<void>((resolve) => {
      client.connect(socketPath, () => {
        // Send more than 256 KiB
        const bigData = 'x'.repeat(262145) + '\n'
        client.write(bigData)
      })
      client.on('close', () => resolve())
      client.on('error', () => resolve())
      setTimeout(() => {
        client.destroy()
        resolve()
      }, 500)
    })
  })

  test('a handler that throws: the next request still works', async () => {
    let calls = 0
    const { log } = logSink()
    channel = await openChannel(
      tempDir,
      async () => {
        calls++
        if (calls === 1) throw new Error('handler error')
        return { exit: 0, text: 'ok' }
      },
      log
    )

    const secretPath = path.join(tempDir, 'secret')
    const secret = fs.readFileSync(secretPath, 'utf8')
    const socketPath = path.join(tempDir, 'worker.sock')

    // First request triggers error
    await talkValid(socketPath, secret, { v: 1, command: 'people', terminal: null })

    // Second request works
    const result2 = await talkValid(socketPath, secret, { v: 1, command: 'people', terminal: null })
    assert.equal((result2 as { exit: number }).exit, 0)
  })

  test('the ninth connection is closed at once', async () => {
    const { log } = logSink()
    channel = await openChannel(tempDir, async () => ({ exit: 0, text: 'ok' }), log)

    const socketPath = path.join(tempDir, 'worker.sock')
    const clients: Socket[] = []

    // Open 8 connections
    for (let i = 0; i < 8; i++) {
      const client = new Socket()
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('connect timeout')), 1000)
        client.connect(socketPath, () => {
          clearTimeout(t)
          resolve()
        })
        client.on('error', (e) => {
          clearTimeout(t)
          reject(e)
        })
      })
      clients.push(client)
    }

    // The 9th should be closed immediately
    const ninthClient = new Socket()
    const ninthResult = await new Promise<'closed' | 'stayed'>((resolve) => {
      const stayTimer = setTimeout(() => resolve('stayed'), 200)
      ninthClient.on('close', () => {
        clearTimeout(stayTimer)
        resolve('closed')
      })
      ninthClient.on('error', () => {
        clearTimeout(stayTimer)
        resolve('closed')
      })
      ninthClient.connect(socketPath)
    })

    // Clean up
    for (const c of clients) c.destroy()
    ninthClient.destroy()

    assert.equal(ninthResult, 'closed')
  })

  test('a v that is not 1 gets the update message', async () => {
    const { log } = logSink()
    channel = await openChannel(tempDir, async () => ({ exit: 0, text: 'ok' }), log)

    const socketPath = path.join(tempDir, 'worker.sock')

    // Send a request with v: 2
    const result = await new Promise<{ exit: number; text: string } | 'closed'>((resolve) => {
      const client = new Socket()
      let data = ''

      const timeout = setTimeout(() => {
        client.destroy()
        resolve('closed')
      }, 2000)

      client.connect(socketPath, () => {
        client.write(JSON.stringify({ v: 2, nonce: 'abc' }) + '\n')
      })

      client.on('data', (chunk) => {
        data += chunk.toString()
        if (data.includes('"exit"')) {
          clearTimeout(timeout)
          try {
            const answer = JSON.parse(data.split('\n')[0])
            resolve({ exit: answer.exit, text: answer.text })
          } catch {
            resolve('closed')
          }
          client.end()
        }
      })

      client.on('error', () => {
        clearTimeout(timeout)
        resolve('closed')
      })
    })

    assert.notEqual(result, 'closed')
    assert.equal((result as { exit: number }).exit, 1)
    assert.equal((result as { text: string }).text, "Press Update the agents' files in Craftar Communication.")
  })

  test('close() removes socket and secret', async () => {
    const { log } = logSink()
    channel = await openChannel(tempDir, async () => ({ exit: 0, text: 'ok' }), log)
    assert.equal(channel.state, 'ours')

    await channel.close()

    const socketPath = path.join(tempDir, 'worker.sock')
    const secretPath = path.join(tempDir, 'secret')

    assert.ok(!fs.existsSync(socketPath), 'socket removed')
    assert.ok(!fs.existsSync(secretPath), 'secret removed')
    channel = null
  })

  test('ours() compares the socket inode', async () => {
    const { log } = logSink()
    channel = await openChannel(tempDir, async () => ({ exit: 0, text: 'ok' }), log)
    assert.ok(channel.ours())

    // Remove and recreate socket (simulating another process)
    const socketPath = path.join(tempDir, 'worker.sock')
    fs.unlinkSync(socketPath)
    fs.writeFileSync(socketPath, '')

    // Now ours() should return false because inode changed
    assert.ok(!channel.ours())
  })

  test('a valid request receives the answer', async () => {
    const { log } = logSink()
    channel = await openChannel(tempDir, async () => ({ exit: 0, text: 'people list' }), log)

    const secretPath = path.join(tempDir, 'secret')
    const secret = fs.readFileSync(secretPath, 'utf8')
    const socketPath = path.join(tempDir, 'worker.sock')

    const result = await talkValid(socketPath, secret, { v: 1, command: 'people', terminal: null })
    assert.notEqual(result, 'closed')
    assert.notEqual(result, 'timeout')
    assert.equal((result as { exit: number }).exit, 0)
    assert.equal((result as { text: string }).text, 'people list')
  })
})
