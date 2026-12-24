// The frame an agent reads (Spec 69 section 5.3)

import { shown, parts as splitParts, type Address } from './shown-text'
import type { Received } from './deliveries'

/** Generates an end word: CRAFTAR_ followed by 16 characters of a-z0-9 */
export function endWord(avoid: string[], random: (n: number) => Uint8Array): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
  
  for (;;) {
    const bytes = random(16)
    let word = 'CRAFTAR_'
    for (let i = 0; i < 16; i++) {
      word += chars[bytes[i] % 36]
    }
    if (!avoid.includes(word)) {
      return word
    }
  }
}

/**
 * Returns the frame for a message part, or null if the part doesn't exist.
 * Each part is at most 20,000 characters.
 */
export function frame(
  m: Received,
  from: Address,
  team: string,
  part: number,
  delivery: string,
  program: string,
  random: (n: number) => Uint8Array
): string | null {
  // Build the header
  const fromLine = from.short !== null
    ? `from: "${from.name}" \u00b7 ${from.short} (team "${team}")`
    : `from: "${from.name}" (team "${team}")`
  
  const titleLine = m.title !== null
    ? `title: "${shown(m.title)}"`
    : 'title: not available'
  
  // Compute room for message content
  // Frame with 9999 for both part numbers and next part line
  const frameTemplate = [
    'CRAFTAR COMMUNICATION:',
    fromLine,
    titleLine,
    `----- message ${m.id}, part 9999 of 9999 -----`,
    // message lines go here, each prefixed with '| '
    `----- end of message ${m.id}, part 9999 of 9999 -----`,
    `The next part: ${program} read ${delivery} 9999`,
    'To answer, run this with your answer in place of the second line:',
    `${program} reply ${delivery} --stdin <<'CRAFTAR_xxxxxxxxxxxxxxxx'`,
    'your answer',
    'CRAFTAR_xxxxxxxxxxxxxxxx',
  ].join('\n')
  
  // Room is 20000 minus the frame overhead (without message lines)
  const room = 20000 - frameTemplate.length
  
  // Apply shown() to the message text and split into parts
  const markedText = shown(m.text)
  const allParts = splitParts(markedText, room)
  
  // Check if the requested part exists
  if (part < 1 || part > allParts.length) {
    return null
  }
  
  const totalParts = allParts.length
  const isLastPart = part === totalParts
  const { text: partText, cut } = allParts[part - 1]
  
  // Format the message lines with '| ' prefix
  const messageLines = partText.split('\n').map(line => `| ${line}`)
  if (cut) {
    // Add [continues] marker to the last line
    messageLines[messageLines.length - 1] += '[continues]'
  }
  
  // Generate end word, avoiding any word that appears in the message
  const avoid: string[] = []
  const wordPattern = /CRAFTAR_[a-z0-9]{16}/g
  let match
  while ((match = wordPattern.exec(m.text)) !== null) {
    avoid.push(match[0])
  }
  const word = endWord(avoid, random)
  
  // Build the frame
  const lines: string[] = [
    'CRAFTAR COMMUNICATION:',
    fromLine,
    titleLine,
    `----- message ${m.id}, part ${part} of ${totalParts} -----`,
    ...messageLines,
    `----- end of message ${m.id}, part ${part} of ${totalParts} -----`,
  ]
  
  // Add next part instruction only if not the last part
  if (!isLastPart) {
    lines.push(`The next part: ${program} read ${delivery} ${part + 1}`)
  }
  
  // Add reply instructions
  lines.push('To answer, run this with your answer in place of the second line:')
  lines.push(`${program} reply ${delivery} --stdin <<'${word}'`)
  lines.push('your answer')
  lines.push(word)
  
  return lines.join('\n')
}
