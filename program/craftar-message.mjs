// The program agents call (Spec 69 section 6.1). It holds no key of the team, opens no network connection, reads no
// setting and imports only Node's own modules. It asks the plugin through the socket beside it and prints the answer.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'

const USAGE = `usage:
people
send --to <person> --stdin
reply <delivery id> --stdin
read <delivery id> [<part>]`
const NO_ANSWER = 'Craftar Communication does not answer. Is Orca running, with the plugin on?'
const LATE = {
  again: 'Craftar Communication did not answer in time. Run the same command again.',
  ask: 'Craftar Communication did not answer in time. The message may already wait for your user, so ask them before you write it again.',
}
const UPDATE = "Press Update the agents' files in Craftar Communication."
const NO_FILE = 'There is no regular file at that path.'
const TOO_LONG = 'The text is longer than 32,768 bytes. Make it shorter, or write two messages.'
// The most that can still be within the limit: every byte a line of two, and a title
const MAX_INPUT = 70_000
const MAX_ANSWER = 1024 * 1024
const WAIT = 5_000

class Stop extends Error {
  constructor(exit, text) {
    super(text)
    this.exit = exit
  }
}

/** Exactly the forms of the spec, in their order; `null` for anything else */
function parse(args) {
  const [command, ...rest] = args
  if (command === 'people') return rest.length === 0 ? { request: { command } } : null
  if (command === 'read') {
    const [delivery, part = '1', ...more] = rest
    if (!id(delivery) || !/^[1-9][0-9]{0,8}$/.test(part) || more.length > 0) return null
    return { request: { command, delivery, part: Number(part) } }
  }
  if (command === 'send') {
    const [option, to, ...source] = rest
    const from = input(source)
    return option === '--to' && to && from ? { request: { command, to }, from } : null
  }
  if (command === 'reply') {
    const [delivery, ...source] = rest
    const from = input(source)
    return id(delivery) && from ? { request: { command, delivery }, from } : null
  }
  return null
}
const id = (s) => typeof s === 'string' && s !== '' && !s.startsWith('-')

function input(source) {
  if (source.length === 1 && source[0] === '--stdin') return { stdin: true }
  if (source.length === 2 && source[0] === '--file' && source[1] !== '') return { file: source[1] }
  return null
}

async function readStdin() {
  const chunks = []
  let size = 0
  for await (const chunk of process.stdin) {
    chunks.push(chunk)
    if ((size += chunk.length) > MAX_INPUT) throw new Stop(1, TOO_LONG)
  }
  return Buffer.concat(chunks)
}

function readRegular(path) {
  let its
  try {
    its = lstatSync(path)
  } catch {
    its = null
  }
  if (!its?.isFile()) throw new Stop(1, NO_FILE)
  if (its.size > MAX_INPUT) throw new Stop(1, TOO_LONG)
  let bytes
  try {
    bytes = readFileSync(path)
  } catch {
    throw new Stop(1, NO_FILE)
  }
  if (bytes.length > MAX_INPUT) throw new Stop(1, TOO_LONG)
  return bytes
}

/** Only this account may be able to change it: the proofs are worth what this file is */
function own(url, folder, mode) {
  const its = lstatSync(url)
  return (folder ? its.isDirectory() : its.isFile()) && its.uid === process.getuid() && (its.mode & 0o777) === mode
}

function ask(request) {
  return new Promise((resolve, reject) => {
    let proved = false
    const silent = () => {
      const late = request.command === 'people' || request.command === 'read' ? LATE.again : LATE.ask
      reject(new Stop(3, proved ? late : NO_ANSWER))
    }
    const run = new URL('./run/', import.meta.url)
    let secret
    try {
      if (!own(new URL('./run', import.meta.url), true, 0o700) || !own(new URL('secret', run), false, 0o600)) return silent()
      secret = readFileSync(new URL('secret', run), 'utf8')
    } catch {
      return silent()
    }
    if (!/^[0-9a-f]{64}$/.test(secret)) return silent()
    const nonce = randomBytes(32).toString('base64url')
    const proof = (side, theirs) =>
      createHmac('sha256', Buffer.from(secret, 'hex'))
        .update(`craftar-communication/v1/channel/${side}\n${nonce}\n${theirs}`)
        .digest('hex')

    const socket = connect(decodeURIComponent(new URL('worker.sock', run).pathname))
    const timer = setTimeout(() => socket.destroy(), WAIT)
    let size = 0
    let held = []
    const line = (o) => {
      if (proved) {
        if (![0, 1, 2].includes(o.exit) || typeof o.text !== 'string') throw new Error('answer')
        resolve({ exit: o.exit, text: o.text })
        return socket.destroy()
      }
      // A worker that no longer talks to this version says so before it proves anything: only our own words are printed
      if (o.exit === 1) reject(new Stop(1, UPDATE))
      const right = typeof o.nonce === 'string' && Buffer.from(proof('worker', o.nonce))
      const mac = Buffer.from(String(o.mac))
      if (!right || mac.length !== right.length || !timingSafeEqual(mac, right)) return socket.destroy()
      proved = true
      socket.write(JSON.stringify({ mac: proof('program', o.nonce), request }) + '\n')
    }
    socket.on('connect', () => socket.write(JSON.stringify({ v: 1, nonce }) + '\n'))
    socket.on('data', (chunk) => {
      try {
        if ((size += chunk.length) > MAX_ANSWER) throw new Error('answer')
        for (let end = chunk.indexOf(10); end !== -1 && !socket.destroyed; end = chunk.indexOf(10)) {
          // Decoded whole: a letter may be cut between two chunks
          const whole = Buffer.concat([...held, chunk.subarray(0, end)]).toString('utf8')
          held = []
          chunk = chunk.subarray(end + 1)
          line(JSON.parse(whole))
        }
        held.push(chunk)
      } catch {
        socket.destroy()
      }
    })
    socket.on('error', () => {})
    socket.on('close', () => {
      clearTimeout(timer)
      silent()
    })
  })
}

async function main() {
  const asked = parse(process.argv.slice(2))
  if (asked === null) throw new Stop(2, USAGE)
  const request = { v: 1, terminal: process.env.ORCA_TERMINAL_HANDLE || null, ...asked.request }
  if (asked.from) request.input = (asked.from.stdin ? await readStdin() : readRegular(asked.from.file)).toString('base64url')
  return ask(request)
}

main()
  .catch((e) => (e instanceof Stop ? { exit: e.exit, text: e.message } : { exit: 3, text: NO_ANSWER }))
  .then(({ exit, text }) => {
    // Ends only once everything is written: a pipe takes less at a time than a long part has
    const out = exit === 0 ? process.stdout : process.stderr
    out.on('error', () => process.exit(exit))
    out.write(text + '\n', () => process.exit(exit))
  })
