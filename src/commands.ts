// What the program asks for, and what it is told (Spec 69 sections 5.3 and 6.1)

import { fromB64 } from '../protocol/bytes'
import { addresses, findPerson, quoted } from './shown-text'
import { endWord, frame } from './frame'
import { readInput, type Drafts } from './drafts'
import { cutName, titleMark, type Book, type Deliveries, type Delivery, type Origin, type Person, type Received } from './deliveries'

export type { Book, Origin, Person, Received }

export type Request = {
  v: 1
  command: 'people' | 'send' | 'reply' | 'read'
  terminal: string | null
  to?: string
  delivery?: string
  part?: number
  input?: string
}

export type Answer = { exit: 0 | 1 | 2; text: string }

/** Every sentence an agent is told. None repeats what it wrote. */
export const SAY = {
  drafted: 'The message to <name> waits for your user in Craftar Communication. It is not sent yet.',
  no_team: 'Craftar Communication is not in a team yet. Ask your user to open it in Orca.',
  not_yours: 'This message was not handed over to this terminal, or it is no longer open here. Ask your user to hand it over again.',
  read_first: 'Read the message first, with the command of the notice.',
  placeholder: 'Put what follows --to in the list of people in place of PERSON.',
  bad_request: "Craftar Communication does not understand this program. Ask your user to press Update the agents' files.",
  unsure: 'Orca did not confirm this terminal. Wait a moment and run the same command again.',
  left: 'The person who wrote this is no longer in the team, so there is nobody to answer. Tell your user.',
  no_part: 'This message has no such part. Run read again with no part number.',
  no_person: 'Nobody in the team matches that. Run people and copy what follows --to.',
  two_persons: 'More than one person matches that. Run people and copy what follows --to.',
  yourself: 'That is your own user. Choose another person.',
  too_long: 'The text is longer than 32,768 bytes. Make it shorter, or write two messages.',
  bad_text: 'The text is empty, is not UTF-8, or has control characters. Write it as plain text.',
  bad_title: 'The first line is the title: 1 to 200 characters, with no tab.',
  no_blank: 'Leave the second line empty, between the title and the message.',
  full: '20 messages already wait for your user. Ask them to send or discard some.',
  unopened: 'Craftar Communication could not open the message. Ask your user to open it in Orca.',
  failed: 'Craftar Communication could not keep the message. Ask your user to open it in Orca.',
} as const

export type Say = keyof typeof SAY

const EXIT: Partial<Record<Say, 0 | 2>> = { drafted: 0, placeholder: 2, bad_request: 2, no_blank: 2 }

function say(key: Say, name = ''): Answer {
  // A function, since a name may hold what `replace` reads as a pattern, such as $&
  return { exit: EXIT[key] ?? 1, text: SAY[key].replace('<name>', () => name) }
}

type On = {
  book: Book
  deliveries: Deliveries
  drafts: Drafts
  program: string
  origin(terminal: string | null): Promise<Origin>
  random(n: number): Uint8Array
}

const FIELDS: Record<Request['command'], { required: string[]; optional: string[] }> = {
  people: { required: [], optional: [] },
  send: { required: ['to', 'input'], optional: [] },
  reply: { required: ['delivery', 'input'], optional: [] },
  read: { required: ['delivery'], optional: ['part'] },
}

type Asked =
  | { command: 'people' }
  | { command: 'send'; terminal: string | null; to: string; input: Uint8Array }
  | { command: 'reply'; terminal: string | null; delivery: string; input: Uint8Array }
  | { command: 'read'; terminal: string | null; delivery: string; part: number }

// Long enough for any of them; the worker keeps the terminal, so a program of this account cannot fill the store with it
const TERMINAL = /^[\x21-\x7e]{1,200}$/
const WORD_CHARACTERS = 200

/** The request, or null for anything that is not exactly one of the four forms */
function readRequest(r: unknown): Asked | null {
  if (r === null || typeof r !== 'object' || Array.isArray(r)) return null
  const o = r as Record<string, unknown>
  if (o.v !== 1 || typeof o.command !== 'string' || !Object.hasOwn(FIELDS, o.command)) return null
  const command = o.command as Request['command']
  const { required, optional } = FIELDS[command]
  const known = ['v', 'command', 'terminal', ...required, ...optional]
  if (Object.keys(o).some((k) => !known.includes(k)) || required.some((k) => typeof o[k] !== 'string')) return null
  if (o.terminal !== null && (typeof o.terminal !== 'string' || !TERMINAL.test(o.terminal))) return null
  if ([o.to, o.delivery].some((s) => typeof s === 'string' && s.length > WORD_CHARACTERS)) return null
  if (command === 'people') return { command }

  const terminal = o.terminal
  if (command === 'read') {
    const part = Object.hasOwn(o, 'part') ? o.part : 1
    if (typeof part !== 'number' || !Number.isSafeInteger(part)) return null
    return { command, terminal, delivery: o.delivery as string, part }
  }
  let input: Uint8Array
  try {
    input = fromB64(o.input as string)
  } catch {
    return null
  }
  return command === 'send'
    ? { command, terminal, to: o.to as string, input }
    : { command, terminal, delivery: o.delivery as string, input }
}

/** `open` says whether whoever asked is still there: nothing is marked or kept for one that will never see the answer */
export async function answer(r: unknown, on: On, open: () => boolean = () => true): Promise<Answer> {
  const asked = readRequest(r)
  if (asked === null) return say('bad_request')
  try {
    const team = on.book.teamName()
    if (team === null) return say('no_team')
    if (asked.command === 'people') return people(team, on)
    if (asked.command === 'send') return await send(asked, on, open)
    if (asked.command === 'read') return await read(asked, team, on, open)
    return await reply(asked, on, open)
  } catch {
    // The error may hold what somebody wrote, so it goes nowhere
    return say(asked.command === 'read' ? 'unopened' : 'failed')
  }
}

function people(team: string, on: On): Answer {
  const everyone = on.book.people()
  const to = addresses(everyone)
  const lines = [`team ${quoted(team)}`]
  for (const p of everyone) {
    if (!p.current) continue
    const a = to.get(p.id)!
    const name = quoted(p.name)
    if (p.me) {
      lines.push(`${name}${a.short === null ? '' : ` \u00b7 ${a.short}`} (${p.role}), your user`)
    } else if (a.short === null) {
      lines.push(`${name} (${p.role}), --to ${a.to}`)
    } else {
      lines.push(`${p.role === 'owner' ? 'an owner' : 'a member'}, --to ${a.to}`)
      lines.push(`  only for reading, never to type: ${name} \u00b7 ${a.short}`)
    }
  }
  if (!everyone.some((p) => p.current && !p.me)) {
    lines.push('Nobody else is in the team now, so there is nobody to write to. Tell your user.')
    return { exit: 0, text: lines.join('\n') }
  }
  const word = endWord([], on.random)
  lines.push(
    'To write to one of them, put what follows --to above in place of PERSON, the title on the first line, and leave the second empty:',
    `${on.program} send --to PERSON --stdin <<'${word}'`,
    'the title',
    '',
    'your message',
    word,
    'Your user reads the message and decides whether to send it.'
  )
  return { exit: 0, text: lines.join('\n') }
}

async function send(asked: Extract<Asked, { command: 'send' }>, on: On, open: () => boolean): Promise<Answer> {
  // Looked for among everyone the log ever had: a name or an id printed for someone who left never reaches another
  const everyone = on.book.people()
  const found = findPerson(everyone, asked.to)
  if (found === 'placeholder') return say('placeholder')
  if (found === 'none') return say('no_person')
  if (found === 'two') return say('two_persons')
  const person = everyone.find((p) => p.id === found.id)!
  if (!person.current) return say('no_person')
  if (person.me) return say('yourself')
  return draft(asked, person, { conversation: null, inReplyTo: null }, on, open, () => true)
}

/** Whether it was handed over in the project that its conversation has now. Choosing another cancels every delivery that is known to be of it: one of an
 * earlier version, whose message had left the disk, is known only here. */
function its(d: Delivery, message: Received, on: On): boolean {
  const now = on.book.project(message.conversation)
  return now === null || d.project === now
}

async function elsewhere(d: Delivery, message: Received, on: On): Promise<Answer> {
  await on.deliveries.leave(d.id, on.book.project(message.conversation))
  return say('not_yours')
}

async function read(asked: Extract<Asked, { command: 'read' }>, team: string, on: On, open: () => boolean): Promise<Answer> {
  const d = await on.deliveries.use(asked.delivery, asked.terminal, 'read')
  if (d === 'unsure') return say('unsure')
  if (typeof d === 'string') return say('not_yours')
  const message = await on.book.received(d.message)
  const from = message && addresses(on.book.people()).get(message.from)
  if (!message || !from) return say('not_yours')
  if (!its(d, message, on)) return elsewhere(d, message, on)
  // Another title than the one on the screen at the press is not read
  const title = message.title !== null && titleMark(message.title) === d.title ? message.title : null
  const text = frame({ ...message, title }, from, team, asked.part, d.id, on.program, on.random)
  if (text === null) return say('no_part')
  if (!open()) return say('unsure')
  if (!its(d, message, on)) return elsewhere(d, message, on)
  // Only now is it read: a part that does not exist or a message that is gone marks nothing
  return (await on.deliveries.opened(d.id)) ? { exit: 0, text } : say('not_yours')
}

async function reply(asked: Extract<Asked, { command: 'reply' }>, on: On, open: () => boolean): Promise<Answer> {
  const d = await on.deliveries.use(asked.delivery, asked.terminal, 'reply')
  if (d === 'unsure' || d === 'read_first') return say(d)
  if (d === 'refused') return say('not_yours')
  const message = await on.book.received(d.message)
  const person = message && on.book.people().find((p) => p.id === message.from)
  if (!message || !person) return say('not_yours')
  if (!its(d, message, on)) return elsewhere(d, message, on)
  if (person.me) return say('yourself')
  if (!person.current) return say('left')
  const place = { conversation: message.conversation, inReplyTo: message.id, ...(d.received !== undefined && { received: d.received }) }
  return draft(asked, person, place, on, open, () => on.deliveries.holds(d.id) && its(d, message, on))
}

function short(o: Origin): Origin {
  const cut = (s: string | null) => (s === null ? null : cutName(s))
  const w = o.workspace
  const workspace = w && {
    id: w.id, name: cutName(w.name), ...(w.alone !== undefined && { alone: cutName(w.alone) }), ...(w.project && { project: { id: w.project.id, name: cutName(w.project.name) } }),
  }
  return { terminal: o.terminal, agent: cut(o.agent), session: cut(o.session), tab: cut(o.tab), workspace }
}

/** The quoted name, with the short id of one that is not what follows --to */
function called(person: Person, on: On): string {
  const short = addresses(on.book.people()).get(person.id)?.short
  return quoted(person.name) + (short ? ` \u00b7 ${short}` : '')
}

async function draft(
  asked: { command: 'send' | 'reply'; terminal: string | null; input: Uint8Array },
  person: Person,
  place: { conversation: string | null; inReplyTo: string | null; received?: string },
  on: On,
  open: () => boolean,
  holds: () => boolean
): Promise<Answer> {
  const written = readInput(asked.input, asked.command === 'send')
  if ('refuse' in written) return say(written.refuse)
  let origin: Origin
  try {
    origin = await on.origin(asked.terminal)
  } catch {
    origin = { terminal: asked.terminal, agent: null, session: null, tab: null, workspace: null }
  }
  // Asked last, since a deletion may have come while Orca answered
  if (!holds()) return say('not_yours')
  if (!open()) return say('unsure')
  const name = called(person, on)
  const made = await on.drafts.add({ to: person.id, ...place, ...written, origin: short(origin) })
  // Nothing that can fail comes after it is stored, or the agent would write it again
  return made === 'full' ? say('full') : say('drafted', name)
}
