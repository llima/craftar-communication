// The program agents call (Spec 69 sections 5.3 and 6.1)
// Plain JavaScript for Node 22+, imports only node: modules

import { Socket } from 'node:net'
import { readFileSync, lstatSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))

const USAGE = `usage:
  craftar-message people
  craftar-message send --to PERSON --stdin
  craftar-message send --to PERSON --file PATH
  craftar-message reply DELIVERY --stdin
  craftar-message reply DELIVERY --file PATH
  craftar-message read DELIVERY [PART]`

const NO_ANSWER = 'Craftar Communication does not answer. Is Orca running, with the plugin on?'
const NO_FILE = 'There is no regular file at that path.'
const TOO_LONG = 'The text is longer than 32,768 bytes. Make it shorter, or write two messages.'
const PLACEHOLDER_MSG = 'Put what follows --to in the list of people in place of PERSON.'

const TIMEOUT_MS = 5000
const MAX_INPUT_BYTES = 40000

const WORKER_LABEL = 'craftar-communication/v1/channel/worker'
const PROGRAM_LABEL = 'craftar-communication/v1/channel/program'

function exit(code, message) {
  if (message) {
    if (code === 0) {
      process.stdout.write(message + '\n')
    } else {
      process.stderr.write(message + '\n')
    }
  }
  process.exit(code)
}

function parseArgs(args) {
  const command = args[0]

  if (!command) {
    return { error: 2, message: USAGE }
  }

  if (command === 'people') {
    if (args.length !== 1) {
      return { error: 2, message: USAGE }
    }
    return { command: 'people' }
  }

  if (command === 'send') {
    // send --to PERSON --stdin | send --to PERSON --file PATH
    let to = null
    let stdin = false
    let file = null
    let i = 1

    while (i < args.length) {
      if (args[i] === '--to' && i + 1 < args.length) {
        to = args[i + 1]
        i += 2
      } else if (args[i] === '--stdin') {
        stdin = true
        i++
      } else if (args[i] === '--file' && i + 1 < args.length) {
        file = args[i + 1]
        i += 2
      } else {
        return { error: 2, message: USAGE }
      }
    }

    if (!to) {
      return { error: 2, message: USAGE }
    }

    if (stdin && file) {
      return { error: 2, message: USAGE }
    }

    if (!stdin && !file) {
      return { error: 2, message: USAGE }
    }

    // Check placeholder BEFORE connecting
    if (to.toLowerCase() === 'person') {
      return { error: 2, message: PLACEHOLDER_MSG }
    }

    return { command: 'send', to, stdin, file }
  }

  if (command === 'reply') {
    // reply DELIVERY --stdin | reply DELIVERY --file PATH
    if (args.length < 2) {
      return { error: 2, message: USAGE }
    }

    const delivery = args[1]
    let stdin = false
    let file = null
    let i = 2

    while (i < args.length) {
      if (args[i] === '--stdin') {
        stdin = true
        i++
      } else if (args[i] === '--file' && i + 1 < args.length) {
        file = args[i + 1]
        i += 2
      } else {
        return { error: 2, message: USAGE }
      }
    }

    if (stdin && file) {
      return { error: 2, message: USAGE }
    }

    if (!stdin && !file) {
      return { error: 2, message: USAGE }
    }

    return { command: 'reply', delivery, stdin, file }
  }

  if (command === 'read') {
    // read DELIVERY [PART]
    if (args.length < 2 || args.length > 3) {
      return { error: 2, message: USAGE }
    }

    const delivery = args[1]
    let part = 1

    if (args.length === 3) {
      const p = parseInt(args[2], 10)
      if (isNaN(p) || String(p) !== args[2]) {
        return { error: 2, message: USAGE }
      }
      part = p
    }

    return { command: 'read', delivery, part }
  }

  return { error: 2, message: USAGE }
}

async function readInput(parsed) {
  if (parsed.file) {
    // Check it's a regular file, not a link
    try {
      const stat = lstatSync(parsed.file)
      if (!stat.isFile()) {
        return { error: 1, message: NO_FILE }
      }
    } catch {
      return { error: 1, message: NO_FILE }
    }

    try {
      const data = readFileSync(parsed.file)
      if (data.length > MAX_INPUT_BYTES) {
        return { error: 1, message: TOO_LONG }
      }
      return { input: data.toString('base64url') }
    } catch {
      return { error: 1, message: NO_FILE }
    }
  }

  if (parsed.stdin) {
    return new Promise((resolve) => {
      const chunks = []
      let totalBytes = 0

      process.stdin.on('data', (chunk) => {
        totalBytes += chunk.length
        if (totalBytes > MAX_INPUT_BYTES) {
          process.stdin.destroy()
          resolve({ error: 1, message: TOO_LONG })
          return
        }
        chunks.push(chunk)
      })

      process.stdin.on('end', () => {
        const data = Buffer.concat(chunks)
        resolve({ input: data.toString('base64url') })
      })

      process.stdin.on('error', () => {
        resolve({ error: 1, message: 'Could not read input.' })
      })
    })
  }

  return { input: null }
}

function buildRequest(parsed, input, terminal) {
  const base = { v: 1, terminal }

  if (parsed.command === 'people') {
    return { ...base, command: 'people' }
  }

  if (parsed.command === 'send') {
    return { ...base, command: 'send', to: parsed.to, input }
  }

  if (parsed.command === 'reply') {
    return { ...base, command: 'reply', delivery: parsed.delivery, input }
  }

  if (parsed.command === 'read') {
    return { ...base, command: 'read', delivery: parsed.delivery, part: parsed.part }
  }

  return base
}

async function talk(runDir, request) {
  const socketPath = join(runDir, 'worker.sock')
  const secretPath = join(runDir, 'secret')

  // Read secret
  let secret
  try {
    secret = readFileSync(secretPath, 'utf8').trim()
    if (secret.length !== 64) {
      return { error: 3, message: NO_ANSWER }
    }
  } catch {
    return { error: 3, message: NO_ANSWER }
  }

  const secretBuf = Buffer.from(secret, 'hex')

  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      client.destroy()
      resolve({ error: 3, message: NO_ANSWER })
    }, TIMEOUT_MS)

    const client = new Socket()
    let data = ''
    let myNonce = ''
    let workerNonce = ''
    let sentRequest = false

    client.connect(socketPath, () => {
      myNonce = randomBytes(32).toString('base64url')
      client.write(JSON.stringify({ v: 1, nonce: myNonce }) + '\n')
    })

    client.on('data', (chunk) => {
      data += chunk.toString()
      const lines = data.split('\n')

      // First response: worker's nonce and MAC
      if (!workerNonce && lines.length >= 1 && lines[0]) {
        try {
          const resp = JSON.parse(lines[0])

          // Check for immediate error response (wrong version)
          if (typeof resp.exit === 'number') {
            clearTimeout(timeout)
            client.destroy()
            resolve({ error: resp.exit, message: resp.text || '' })
            return
          }

          if (!resp.nonce || !resp.mac) {
            clearTimeout(timeout)
            client.destroy()
            resolve({ error: 3, message: NO_ANSWER })
            return
          }

          workerNonce = resp.nonce

          // Verify worker MAC
          const workerMsg = `${WORKER_LABEL}\n${myNonce}\n${workerNonce}`
          const expectedMac = createHmac('sha256', secretBuf).update(workerMsg).digest('hex')

          if (resp.mac !== expectedMac) {
            clearTimeout(timeout)
            client.destroy()
            resolve({ error: 3, message: NO_ANSWER })
            return
          }

          // Send our MAC and request
          const programMsg = `${PROGRAM_LABEL}\n${myNonce}\n${workerNonce}`
          const programMac = createHmac('sha256', secretBuf).update(programMsg).digest('hex')

          client.write(JSON.stringify({ mac: programMac, request }) + '\n')
          sentRequest = true
        } catch {
          // Not complete yet
        }
      }

      // Second response: answer
      if (sentRequest && lines.length >= 2 && lines[1]) {
        try {
          const answer = JSON.parse(lines[1])
          clearTimeout(timeout)
          client.destroy()
          resolve({ error: answer.exit, message: answer.text || '' })
        } catch {
          // Not complete yet
        }
      }
    })

    client.on('error', () => {
      clearTimeout(timeout)
      resolve({ error: 3, message: NO_ANSWER })
    })

    client.on('close', () => {
      clearTimeout(timeout)
      if (!data.includes('"exit"')) {
        resolve({ error: 3, message: NO_ANSWER })
      }
    })
  })
}

async function main() {
  const args = process.argv.slice(2)
  const parsed = parseArgs(args)

  if (parsed.error !== undefined) {
    exit(parsed.error, parsed.message)
  }

  // Read input if needed
  let input = null
  if (parsed.stdin || parsed.file) {
    const result = await readInput(parsed)
    if (result.error !== undefined) {
      exit(result.error, result.message)
    }
    input = result.input
  }

  // Find run/ beside this script
  const runDir = join(__dirname, 'run')

  // Get terminal handle from environment
  const terminal = process.env.ORCA_TERMINAL_HANDLE || null

  // Build and send request
  const request = buildRequest(parsed, input, terminal)
  const result = await talk(runDir, request)

  exit(result.error, result.message)
}

main().catch((err) => {
  exit(1, 'Internal error.')
})
