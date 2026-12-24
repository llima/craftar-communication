// The four commands (Spec 69 section 5.3)

import { fromB64 } from '../protocol/bytes'
import { addresses, findPerson, quoted } from './shown-text'
import { frame, endWord } from './frame'
import { readInput, Drafts } from './drafts'
import type { Book, Person, Received, Origin, Deliveries, Delivery } from './deliveries'

export type { Book, Person, Received, Origin }

export type Request = {
  v: 1
  command: 'people' | 'send' | 'reply' | 'read'
  terminal: string | null
  to?: string
  delivery?: string
  part?: number
  input?: string
}

export type Answer = {
  exit: 0 | 1 | 2
  text: string
}

/** The SAY table: all refusal texts. <name> is replaced with quoted(name). Exit 1 unless noted. */
export const SAY = {
  drafted: 'The message to <name> waits for your user in Craftar Communication. It is not sent yet.',
  no_team: 'Craftar Communication is not in a team yet. Ask your user to open it in Orca.',
  not_yours: 'This message was not handed over to this terminal, or it is no longer open here. Ask your user to hand it over again.',
  read_first: 'Read the message first, with the command of the notice.',
  placeholder: 'Put what follows --to in the list of people in place of PERSON.',
  bad_request: "Craftar Communication does not understand this program. Ask your user to press Update the agents' files.",
  unsure: 'Orca did not confirm this terminal. Wait a moment and run the same command again.',
  no_part: 'This message has no such part. Run read again with no part number.',
  no_person: 'Nobody in the team matches that. Run people and copy what follows --to.',
  two_persons: 'More than one person matches that. Run people and copy what follows --to.',
  yourself: 'That is your own user. Choose another person.',
  too_long: 'The text is longer than 32,768 bytes. Make it shorter, or write two messages.',
  bad_text: 'The text is empty, is not UTF-8, or has control characters. Write it as plain text.',
  bad_title: 'The first line is the title: 1 to 200 characters, with no tab.',
  no_blank: 'Leave the second line empty, between the title and the message.',
  full: '20 messages already wait for your user. Ask them to send or discard some.',
  failed: 'Craftar Communication could not keep the message. Ask your user to open it in Orca.',
} as const

export type Say = keyof typeof SAY

function say(key: Say, name?: string): Answer {
  let text: string = SAY[key]
  if (name !== undefined) {
    text = text.replace('<name>', name)
  }
  
  // Exit codes: 0 for drafted, 2 for placeholder/bad_request/no_blank, 1 otherwise
  let exit: 0 | 1 | 2 = 1
  if (key === 'drafted') exit = 0
  if (key === 'placeholder' || key === 'bad_request' || key === 'no_blank') exit = 2
  
  return { exit, text }
}

type On = {
  book: Book
  deliveries: Deliveries
  drafts: Drafts
  program: string
  origin(terminal: string | null): Promise<Origin>
  random(n: number): Uint8Array
}

export async function answer(r: unknown, on: On): Promise<Answer> {
  // Validate request shape
  if (r === null || typeof r !== 'object') {
    return say('bad_request')
  }
  
  const req = r as Record<string, unknown>
  
  if (req.v !== 1) {
    return say('bad_request')
  }
  
  const command = req.command
  if (command !== 'people' && command !== 'send' && command !== 'reply' && command !== 'read') {
    return say('bad_request')
  }
  
  const terminal = req.terminal as string | null
  
  // Check if in a team
  const teamName = on.book.teamName()
  if (teamName === null) {
    return say('no_team')
  }
  
  // Get people (all for addresses, current for commands)
  const allPeople = on.book.people()
  const currentPeople = allPeople.filter(p => p.current)
  const addressMap = addresses(allPeople)
  
  if (command === 'people') {
    return handlePeople(teamName, currentPeople, addressMap, on.program, on.random)
  }
  
  if (command === 'send') {
    return handleSend(req, teamName, currentPeople, addressMap, terminal, on)
  }
  
  if (command === 'read') {
    return handleRead(req, allPeople, addressMap, teamName, on)
  }
  
  if (command === 'reply') {
    return handleReply(req, allPeople, addressMap, terminal, on)
  }
  
  return say('bad_request')
}

function handlePeople(
  teamName: string,
  people: Person[],
  addressMap: Map<string, { name: string; short: string | null; to: string }>,
  program: string,
  random: (n: number) => Uint8Array
): Answer {
  const lines: string[] = []
  lines.push(`team "${teamName}"`)
  
  for (const person of people) {
    const addr = addressMap.get(person.id)
    if (!addr) continue
    
    const role = person.role
    const name = addr.name
    const to = addr.to
    const short = addr.short
    
    if (person.me) {
      lines.push(`"${name}" (${role}), your user`)
    } else if (short !== null) {
      // Unsafe name: show with short id
      lines.push(`a member, --to ${to}`)
      lines.push(`  only for reading, never to type: "${name}" \u00b7 ${short}`)
    } else {
      lines.push(`"${name}" (${role}), --to ${to}`)
    }
  }
  
  // Generate end word
  const word = endWord([], random)
  
  lines.push('To write to one of them, put what follows --to above in place of PERSON, the title on the first line, and leave the second empty:')
  lines.push(`${program} send --to PERSON --stdin <<'${word}'`)
  lines.push('the title')
  lines.push('')
  lines.push('your message')
  lines.push(word)
  lines.push('Your user reads the message and decides whether to send it.')
  
  return { exit: 0, text: lines.join('\n') }
}

async function handleSend(
  req: Record<string, unknown>,
  teamName: string,
  currentPeople: Person[],
  addressMap: Map<string, { name: string; short: string | null; to: string }>,
  terminal: string | null,
  on: On
): Promise<Answer> {
  const to = req.to as string | undefined
  const inputB64 = req.input as string | undefined
  
  if (to === undefined || inputB64 === undefined) {
    return say('bad_request')
  }
  
  // Find the person
  const found = findPerson(currentPeople, to)
  if (found === 'placeholder') {
    return say('placeholder')
  }
  if (found === 'none') {
    return say('no_person')
  }
  if (found === 'two') {
    return say('two_persons')
  }
  
  // Check if sending to self
  const targetPerson = currentPeople.find(p => p.id === found.id)
  if (targetPerson?.me) {
    return say('yourself')
  }
  
  // Parse input
  let inputBytes: Uint8Array
  try {
    inputBytes = fromB64(inputB64)
  } catch {
    return say('bad_request')
  }
  
  const parsed = readInput(inputBytes, true)
  if ('refuse' in parsed) {
    return say(parsed.refuse)
  }
  
  // Get origin
  const origin = await on.origin(terminal)
  
  // Add draft
  const result = await on.drafts.add({
    to: found.id,
    conversation: null,
    inReplyTo: null,
    title: parsed.title,
    text: parsed.text,
    origin,
  })
  
  if (result === 'full') {
    return say('full')
  }
  
  // Get the person's shown name for the response
  const addr = addressMap.get(found.id)
  const quotedName = addr ? quoted(addr.name) : `"${to}"`
  
  return say('drafted', quotedName)
}

async function handleRead(
  req: Record<string, unknown>,
  allPeople: Person[],
  addressMap: Map<string, { name: string; short: string | null; to: string }>,
  teamName: string,
  on: On
): Promise<Answer> {
  const deliveryId = req.delivery as string | undefined
  const part = (req.part as number | undefined) ?? 1
  const terminal = req.terminal as string | null
  
  if (deliveryId === undefined) {
    return say('bad_request')
  }
  
  // Use the delivery
  const result = await on.deliveries.use(deliveryId, terminal, 'read')
  
  if (result === 'refused') {
    return say('not_yours')
  }
  if (result === 'unsure') {
    return say('unsure')
  }
  if (result === 'read_first') {
    return say('read_first')
  }
  
  // Get the message
  const delivery = result as Delivery
  const message = await on.book.received(delivery.message)
  
  if (message === null) {
    return say('not_yours')
  }
  
  // Get the sender's address (from all people, not just current)
  const fromAddr = addressMap.get(message.from)
  if (!fromAddr) {
    return say('not_yours')
  }
  
  // Build the frame
  const frameText = frame(
    message,
    fromAddr,
    teamName,
    part,
    deliveryId,
    on.program,
    on.random
  )
  
  if (frameText === null) {
    return say('no_part')
  }
  
  return { exit: 0, text: frameText }
}

async function handleReply(
  req: Record<string, unknown>,
  allPeople: Person[],
  addressMap: Map<string, { name: string; short: string | null; to: string }>,
  terminal: string | null,
  on: On
): Promise<Answer> {
  const deliveryId = req.delivery as string | undefined
  const inputB64 = req.input as string | undefined
  
  if (deliveryId === undefined || inputB64 === undefined) {
    return say('bad_request')
  }
  
  // Use the delivery for reply
  const result = await on.deliveries.use(deliveryId, terminal, 'reply')
  
  if (result === 'refused') {
    return say('not_yours')
  }
  if (result === 'unsure') {
    return say('unsure')
  }
  if (result === 'read_first') {
    return say('read_first')
  }
  
  // Get the original message to find the sender
  const delivery = result as Delivery
  const message = await on.book.received(delivery.message)
  
  if (message === null) {
    return say('not_yours')
  }
  
  // Parse input (reply has no title)
  let inputBytes: Uint8Array
  try {
    inputBytes = fromB64(inputB64)
  } catch {
    return say('bad_request')
  }
  
  const parsed = readInput(inputBytes, false)
  if ('refuse' in parsed) {
    return say(parsed.refuse)
  }
  
  // Get origin
  const origin = await on.origin(terminal)
  
  // Add draft as reply
  const draftResult = await on.drafts.add({
    to: message.from,
    conversation: message.conversation,
    inReplyTo: message.id,
    title: null,
    text: parsed.text,
    origin,
  })
  
  if (draftResult === 'full') {
    return say('full')
  }
  
  // Get the sender's shown name for the response
  const addr = addressMap.get(message.from)
  const quotedName = addr ? quoted(addr.name) : '"unknown"'
  
  return say('drafted', quotedName)
}
