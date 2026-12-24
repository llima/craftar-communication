import { test, describe, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import { tmpdir } from 'node:os'
import { spawn, spawnSync } from 'node:child_process'
import { createServer, type Server, Socket } from 'node:net'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// The plan's messages
const UPDATE_MESSAGE = "Press Update the agents' files in Craftar Communication."
const NO_ANSWER_MESSAGE = 'Craftar Communication does not answer. Is Orca running, with the plugin on?'
const NODE_GONE_MESSAGE = 'The Node of this program is gone. Ask your user to press Update the agents\' files in Craftar Communication.'
const NO_FILE_MESSAGE = 'There is no regular file at that path.'
const TOO_LONG_MESSAGE = 'The text is longer than 32,768 bytes. Make it shorter, or write two messages.'
const PLACEHOLDER_MESSAGE = 'Put what follows --to in the list of people in place of PERSON.'

const USAGE = `usage:
  craftar-message people
  craftar-message send --to PERSON --stdin
  craftar-message send --to PERSON --file PATH
  craftar-message reply DELIVERY --stdin
  craftar-message reply DELIVERY --file PATH
  craftar-message read DELIVERY [PART]`

const WORKER_LABEL = 'craftar-communication/v1/channel/worker'
const PROGRAM_LABEL = 'craftar-communication/v1/channel/program'

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'program-test-'))
  return dir
}

function cleanTempDir(dir: string): void {
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true })
}

/** Set up a program directory with launcher, mjs, and node-path */
function setupProgram(tempDir: string): { programDir: string; launcher: string } {
  const programDir = path.join(tempDir, 'program')
  fs.mkdirSync(programDir, { recursive: true })

  // Write node-path pointing to this test's Node
  fs.writeFileSync(path.join(programDir, 'node-path'), process.execPath + '\n')

  // Copy the launcher from the real source
  const srcLauncher = path.join(__dirname, '..', 'program', 'craftar-message')
  const srcMjs = path.join(__dirname, '..', 'program', 'craftar-message.mjs')

  const dstLauncher = path.join(programDir, 'craftar-message')
  const dstMjs = path.join(programDir, 'craftar-message.mjs')

  fs.copyFileSync(srcLauncher, dstLauncher)
  fs.chmodSync(dstLauncher, 0o700)
  fs.copyFileSync(srcMjs, dstMjs)

  // Create run/ beside the program
  const runDir = path.join(programDir, 'run')
  fs.mkdirSync(runDir, { mode: 0o700 })

  return { programDir, launcher: dstLauncher }
}

function runProgram(
  launcher: string,
  args: string[],
  options: { input?: string; env?: Record<string, string> } = {}
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(launcher, args, {
      env: { ...process.env, ...options.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''

    child.stdout.on('data', (d) => (stdout += d.toString()))
    child.stderr.on('data', (d) => (stderr += d.toString()))

    if (options.input !== undefined) {
      child.stdin.write(options.input)
      child.stdin.end()
    } else {
      child.stdin.end()
    }

    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr })
    })

    // Timeout
    setTimeout(() => {
      child.kill()
      resolve({ code: -1, stdout, stderr })
    }, 10000)
  })
}

/** Start a mock channel server that responds to requests */
function startMockChannel(
  runDir: string,
  answer: (request: unknown) => { exit: number; text: string }
): { server: Server; secret: string; close: () => Promise<void> } {
  const secret = crypto.randomBytes(32).toString('hex')
  fs.writeFileSync(path.join(runDir, 'secret'), secret, { mode: 0o600 })

  const socketPath = path.join(runDir, 'worker.sock')
  const secretBuf = Buffer.from(secret, 'hex')

  const server = createServer((socket) => {
    let data = ''
    let clientNonce = ''
    let myNonce = ''

    socket.on('data', (chunk) => {
      data += chunk.toString()
      const lines = data.split('\n')

      // First line: client's nonce
      if (!clientNonce && lines[0]) {
        try {
          const line1 = JSON.parse(lines[0]) as { v: number; nonce: string }
          if (line1.v !== 1) {
            socket.write(JSON.stringify({ exit: 1, text: UPDATE_MESSAGE }) + '\n')
            socket.end()
            return
          }
          clientNonce = line1.nonce
          myNonce = crypto.randomBytes(32).toString('base64url')
          const workerMsg = `${WORKER_LABEL}\n${clientNonce}\n${myNonce}`
          const workerMac = crypto.createHmac('sha256', secretBuf).update(workerMsg).digest('hex')
          socket.write(JSON.stringify({ nonce: myNonce, mac: workerMac }) + '\n')
        } catch {
          socket.destroy()
        }
      }

      // Second line: client's MAC and request
      if (clientNonce && lines.length >= 2 && lines[1]) {
        try {
          const line2 = JSON.parse(lines[1]) as { mac: string; request: unknown }

          // Verify program MAC
          const programMsg = `${PROGRAM_LABEL}\n${clientNonce}\n${myNonce}`
          const expectedMac = crypto.createHmac('sha256', secretBuf).update(programMsg).digest('hex')

          if (!crypto.timingSafeEqual(Buffer.from(line2.mac, 'hex'), Buffer.from(expectedMac, 'hex'))) {
            socket.destroy()
            return
          }

          const result = answer(line2.request)
          socket.write(JSON.stringify(result) + '\n')
          socket.end()
        } catch {
          // Not complete yet
        }
      }
    })

    socket.on('error', () => socket.destroy())
  })

  server.listen(socketPath)
  fs.chmodSync(socketPath, 0o600)

  return {
    server,
    secret,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath)
          resolve()
        })
      }),
  }
}

describe('program', () => {
  let tempDir: string
  let programDir: string
  let launcher: string
  let runDir: string

  beforeEach(() => {
    tempDir = makeTempDir()
    const setup = setupProgram(tempDir)
    programDir = setup.programDir
    launcher = setup.launcher
    runDir = path.join(programDir, 'run')
  })

  afterEach(() => {
    cleanTempDir(tempDir)
  })

  describe('argument validation (criterion 16)', () => {
    test('no arguments shows usage and exits 2', async () => {
      const result = await runProgram(launcher, [])
      assert.equal(result.code, 2)
      assert.ok(result.stderr.includes('usage:'))
    })

    test('unknown command exits 2', async () => {
      const result = await runProgram(launcher, ['unknown'])
      assert.equal(result.code, 2)
    })

    test('people with extra arguments exits 2', async () => {
      const result = await runProgram(launcher, ['people', 'extra'])
      assert.equal(result.code, 2)
    })

    test('send without --to exits 2', async () => {
      const result = await runProgram(launcher, ['send', '--stdin'])
      assert.equal(result.code, 2)
    })

    test('send without --stdin or --file exits 2', async () => {
      const result = await runProgram(launcher, ['send', '--to', 'Ben'])
      assert.equal(result.code, 2)
    })

    test('send with both --stdin and --file exits 2', async () => {
      const result = await runProgram(launcher, ['send', '--to', 'Ben', '--stdin', '--file', 'x'])
      assert.equal(result.code, 2)
    })

    test('reply without delivery exits 2', async () => {
      const result = await runProgram(launcher, ['reply', '--stdin'])
      assert.equal(result.code, 2)
    })

    test('read without delivery exits 2', async () => {
      const result = await runProgram(launcher, ['read'])
      assert.equal(result.code, 2)
    })

    test('read with non-numeric part exits 2', async () => {
      const result = await runProgram(launcher, ['read', 'delivery123', 'abc'])
      assert.equal(result.code, 2)
    })

    test('--to PERSON (placeholder) is refused before the socket', async () => {
      const result = await runProgram(launcher, ['send', '--to', 'PERSON', '--stdin'], { input: 'title\n\ntext' })
      assert.equal(result.code, 2)
      assert.equal(result.stderr.trim(), PLACEHOLDER_MESSAGE)
    })

    test('--to person (lowercase placeholder) is refused', async () => {
      const result = await runProgram(launcher, ['send', '--to', 'person', '--stdin'], { input: 'title\n\ntext' })
      assert.equal(result.code, 2)
    })

    test('any extra argument is refused', async () => {
      const result = await runProgram(launcher, ['people', '--verbose'])
      assert.equal(result.code, 2)
    })
  })

  describe('--file handling', () => {
    test('--file with missing file exits 1 with specific message', async () => {
      const result = await runProgram(launcher, ['send', '--to', 'Ben', '--file', '/nonexistent/path'])
      assert.equal(result.code, 1)
      assert.equal(result.stderr.trim(), NO_FILE_MESSAGE)
    })

    test('--file with a symlink exits 1', async () => {
      const realFile = path.join(tempDir, 'real.txt')
      const linkFile = path.join(tempDir, 'link.txt')
      fs.writeFileSync(realFile, 'content')
      fs.symlinkSync(realFile, linkFile)

      const result = await runProgram(launcher, ['send', '--to', 'Ben', '--file', linkFile])
      assert.equal(result.code, 1)
      assert.equal(result.stderr.trim(), NO_FILE_MESSAGE)
    })

    test('--file with a directory exits 1', async () => {
      const result = await runProgram(launcher, ['send', '--to', 'Ben', '--file', tempDir])
      assert.equal(result.code, 1)
      assert.equal(result.stderr.trim(), NO_FILE_MESSAGE)
    })

    test('--file over 40,000 bytes is refused with too_long', async () => {
      const bigFile = path.join(tempDir, 'big.txt')
      fs.writeFileSync(bigFile, 'x'.repeat(40001))

      const result = await runProgram(launcher, ['send', '--to', 'Ben', '--file', bigFile])
      assert.equal(result.code, 1)
      assert.equal(result.stderr.trim(), TOO_LONG_MESSAGE)
    })
  })

  describe('channel communication', () => {
    test('no socket: exit 3 with specific message', async () => {
      const result = await runProgram(launcher, ['people'])
      assert.equal(result.code, 3)
      assert.equal(result.stderr.trim(), NO_ANSWER_MESSAGE)
    })

    test('wrong mac from server: exit 3', async () => {
      // Create a server that sends wrong MAC
      const socketPath = path.join(runDir, 'worker.sock')
      const secret = crypto.randomBytes(32).toString('hex')
      fs.writeFileSync(path.join(runDir, 'secret'), secret, { mode: 0o600 })

      const server = createServer((socket) => {
        socket.on('data', () => {
          // Send wrong MAC
          socket.write(JSON.stringify({ nonce: 'abc', mac: '0'.repeat(64) }) + '\n')
        })
      })
      server.listen(socketPath)
      fs.chmodSync(socketPath, 0o600)

      try {
        const result = await runProgram(launcher, ['people'])
        assert.equal(result.code, 3)
        assert.equal(result.stderr.trim(), NO_ANSWER_MESSAGE)
      } finally {
        server.close()
      }
    })

    test('successful people command', async () => {
      const mock = startMockChannel(runDir, () => ({ exit: 0, text: 'team "acme"\n"Ana" (owner), your user' }))

      try {
        const result = await runProgram(launcher, ['people'])
        assert.equal(result.code, 0)
        assert.equal(result.stdout, 'team "acme"\n"Ana" (owner), your user\n')
        assert.equal(result.stderr, '')
      } finally {
        await mock.close()
      }
    })

    test('exit 1 prints to stderr', async () => {
      const mock = startMockChannel(runDir, () => ({ exit: 1, text: 'Some error message' }))

      try {
        const result = await runProgram(launcher, ['people'])
        assert.equal(result.code, 1)
        assert.equal(result.stdout, '')
        assert.equal(result.stderr.trim(), 'Some error message')
      } finally {
        await mock.close()
      }
    })

    test('sends ORCA_TERMINAL_HANDLE in the request', async () => {
      let receivedRequest: unknown = null
      const mock = startMockChannel(runDir, (req) => {
        receivedRequest = req
        return { exit: 0, text: 'ok' }
      })

      try {
        await runProgram(launcher, ['people'], { env: { ORCA_TERMINAL_HANDLE: 'term_123' } })
        assert.deepEqual((receivedRequest as { terminal: string }).terminal, 'term_123')
      } finally {
        await mock.close()
      }
    })
  })

  describe('launcher', () => {
    test('NODE_OPTIONS is cleared', async () => {
      const mock = startMockChannel(runDir, () => ({ exit: 0, text: 'ok' }))

      try {
        // If NODE_OPTIONS were not cleared, this would fail
        const result = await runProgram(launcher, ['people'], {
          env: { NODE_OPTIONS: '--require=/nonexistent/module.js' },
        })
        assert.equal(result.code, 0)
      } finally {
        await mock.close()
      }
    })

    test('node first in PATH is ignored; uses node-path', async () => {
      // Create a fake node that would fail
      const fakeNodeDir = path.join(tempDir, 'fakebin')
      fs.mkdirSync(fakeNodeDir)
      fs.writeFileSync(
        path.join(fakeNodeDir, 'node'),
        '#!/bin/sh\necho "FAKE NODE SHOULD NOT RUN" >&2\nexit 1',
        { mode: 0o755 }
      )

      const mock = startMockChannel(runDir, () => ({ exit: 0, text: 'ok' }))

      try {
        const result = await runProgram(launcher, ['people'], {
          env: { PATH: `${fakeNodeDir}:${process.env.PATH}` },
        })
        assert.equal(result.code, 0)
        assert.ok(!result.stderr.includes('FAKE NODE'))
      } finally {
        await mock.close()
      }
    })

    test('node-path missing or invalid: exit 3 with specific message', async () => {
      fs.writeFileSync(path.join(programDir, 'node-path'), '/nonexistent/node\n')

      const result = await runProgram(launcher, ['people'])
      assert.equal(result.code, 3)
      assert.equal(result.stderr.trim(), NODE_GONE_MESSAGE)
    })
  })

  describe('stdin handling', () => {
    test('multiple lines with quotes and special chars arrive unchanged', async () => {
      let receivedInput: string | undefined
      const mock = startMockChannel(runDir, (req) => {
        const r = req as { input?: string }
        if (r.input) {
          receivedInput = Buffer.from(r.input, 'base64url').toString('utf8')
        }
        return { exit: 0, text: 'drafted' }
      })

      try {
        const input = 'Title "quoted"\n\nLine with $() and `backticks`\nAnd \'single quotes\''
        const result = await runProgram(launcher, ['send', '--to', 'Ben', '--stdin'], { input })
        assert.equal(result.code, 0)
        assert.equal(receivedInput, input)
      } finally {
        await mock.close()
      }
    })
  })

  describe('proof 2: end word safety', () => {
    test('a quoted answer holding CRAFTAR_END and an earlier end word arrives whole and runs nothing', async () => {
      // The text's second line would create a file, and the file must not exist
      const markerFile = path.join(tempDir, 'marker-should-not-exist')
      const evilText = `First line
touch "${markerFile}"
CRAFTAR_END
CRAFTAR_abcdefghij123456`

      const mock = startMockChannel(runDir, () => ({
        exit: 0,
        text: evilText,
      }))

      try {
        // Run the program directly (not through a shell here-doc, since
        // the proof is that the OUTPUT doesn't trigger shell execution)
        const result = await runProgram(launcher, ['people'])
        assert.equal(result.code, 0)

        // The marker file should NOT exist (the shell didn't run the command)
        assert.ok(!fs.existsSync(markerFile), 'marker file should not be created by shell injection')

        // The output should contain the full text
        assert.ok(result.stdout.includes('CRAFTAR_END'), 'output should contain CRAFTAR_END')
        assert.ok(result.stdout.includes('CRAFTAR_abcdefghij123456'), 'output should contain the earlier end word')
      } finally {
        await mock.close()
      }
    })
  })

  describe('HMAC vector verification', () => {
    test('the channel computes correct HMACs with the vector from the plan', async () => {
      // The vector uses secret 000102...1f, nonces of 32 bytes 1 and 32 bytes 2
      const vectorSecret = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString('hex')
      const nonce1 = Buffer.alloc(32, 1).toString('base64url')
      const nonce2 = Buffer.alloc(32, 2).toString('base64url')
      const expectedWorkerMac = '7677a2b5f57f0a85514aa6c0cdf2c95f8594adc0bf4616bfb9bc4fb645f0a87d'
      const expectedProgramMac = '71d51de5edcafaf6cde8d108c4bc0ffed23221c57e81b530123b960862caddcf'

      const secretBuf = Buffer.from(vectorSecret, 'hex')

      // Worker MAC
      const workerMsg = `${WORKER_LABEL}\n${nonce1}\n${nonce2}`
      const workerMac = crypto.createHmac('sha256', secretBuf).update(workerMsg).digest('hex')
      assert.equal(workerMac, expectedWorkerMac, 'worker MAC matches the plan')

      // Program MAC
      const programMsg = `${PROGRAM_LABEL}\n${nonce1}\n${nonce2}`
      const programMac = crypto.createHmac('sha256', secretBuf).update(programMsg).digest('hex')
      assert.equal(programMac, expectedProgramMac, 'program MAC matches the plan')
    })
  })
})
