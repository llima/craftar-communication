// The only place that prepares other people's text (Spec 69 section 5.4)

import { MARKED_RANGES, IGNORABLE_RANGES } from './unicode-marks'
import { getConfusable } from './unicode-confusables'
import { countCharacters } from '../protocol/text'

// ----- isMarked -----

/** Returns true if the code point should be displayed as [U+XXXX] */
export function isMarked(codePoint: number): boolean {
  // Check if it's an unpaired surrogate (0xD800-0xDFFF)
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
    return true
  }
  
  // Binary search in sorted ranges
  let lo = 0
  let hi = MARKED_RANGES.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const [start, end] = MARKED_RANGES[mid]
    if (codePoint < start) {
      hi = mid - 1
    } else if (codePoint > end) {
      lo = mid + 1
    } else {
      return true
    }
  }
  return false
}

// ----- markCharacters -----

/** Replaces marked characters with [U+XXXX] notation. At least four hex digits, upper case. */
export function markCharacters(s: string): string {
  let result = ''
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    
    // Check for surrogate pairs
    if (code >= 0xd800 && code <= 0xdbff) {
      // High surrogate - check if followed by low surrogate
      const next = s.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        // Valid surrogate pair - compute the code point
        const cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
        if (isMarked(cp)) {
          result += `[U+${cp.toString(16).toUpperCase().padStart(4, '0')}]`
        } else {
          result += s[i] + s[i + 1]
        }
        i++ // Skip the low surrogate
      } else {
        // Unpaired high surrogate - mark it
        result += `[U+${code.toString(16).toUpperCase().padStart(4, '0')}]`
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      // Unpaired low surrogate - mark it
      result += `[U+${code.toString(16).toUpperCase().padStart(4, '0')}]`
    } else {
      // Regular BMP character
      if (isMarked(code)) {
        result += `[U+${code.toString(16).toUpperCase().padStart(4, '0')}]`
      } else {
        result += s[i]
      }
    }
  }
  return result
}

// ----- shown -----

/** 
 * Prepares text for display: marks characters, then collapses runs.
 * - More than 20 spaces become '[N spaces]'
 * - More than 5 empty lines become '[N empty lines]' on its own line
 */
export function shown(s: string): string {
  // First, mark invisible characters
  let marked = markCharacters(s)
  
  // Collapse runs of more than 20 spaces
  marked = marked.replace(/ {21,}/g, (match) => `[${match.length} spaces]`)
  
  // Collapse runs of more than 5 empty lines
  // Work on lines, not on count of newlines
  const lines = marked.split('\n')
  const result: string[] = []
  let emptyCount = 0
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line === '') {
      emptyCount++
    } else {
      // We hit a non-empty line, flush any empty lines
      if (emptyCount > 5) {
        // Replace with [N empty lines] on its own line
        result.push(`[${emptyCount} empty lines]`)
      } else {
        // Keep the empty lines as is
        for (let j = 0; j < emptyCount; j++) {
          result.push('')
        }
      }
      emptyCount = 0
      result.push(line)
    }
  }
  
  // Handle trailing empty lines
  if (emptyCount > 5) {
    result.push(`[${emptyCount} empty lines]`)
  } else {
    for (let j = 0; j < emptyCount; j++) {
      result.push('')
    }
  }
  
  return result.join('\n')
}

// ----- quoted -----

/** Returns JSON-quoted string of the shown name */
export function quoted(name: string): string {
  return JSON.stringify(shown(name))
}

// ----- skeleton -----

/** Check if a code point is Default_Ignorable_Code_Point */
function isIgnorable(codePoint: number): boolean {
  let lo = 0
  let hi = IGNORABLE_RANGES.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const [start, end] = IGNORABLE_RANGES[mid]
    if (codePoint < start) {
      hi = mid - 1
    } else if (codePoint > end) {
      lo = mid + 1
    } else {
      return true
    }
  }
  return false
}

/**
 * Computes the skeleton of a string for confusable detection (UTS 39).
 * Process: NFD normalize, REMOVE Default_Ignorable_Code_Point, apply confusable mappings, NFD normalize again.
 * No case folding - skeleton preserves case.
 */
export function skeleton(s: string): string {
  // Step 1: NFD normalize
  let result = s.normalize('NFD')
  
  // Step 2: Remove Default_Ignorable_Code_Point characters
  let noIgnorable = ''
  for (let i = 0; i < result.length; i++) {
    const code = result.charCodeAt(i)
    let cp: number
    
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < result.length) {
      const next = result.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
        if (!isIgnorable(cp)) {
          noIgnorable += result[i] + result[i + 1]
        }
        i++
        continue
      }
    }
    
    cp = code
    if (!isIgnorable(cp)) {
      noIgnorable += result[i]
    }
  }
  result = noIgnorable
  
  // Step 3: Apply confusable mappings
  let mapped = ''
  for (let i = 0; i < result.length; i++) {
    const code = result.charCodeAt(i)
    let cp: number
    
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < result.length) {
      const next = result.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
        i++
      } else {
        cp = code
      }
    } else {
      cp = code
    }
    
    const confusable = getConfusable(cp)
    if (confusable !== undefined) {
      mapped += confusable
    } else {
      mapped += String.fromCodePoint(cp)
    }
  }
  
  // Step 4: NFD normalize again
  return mapped.normalize('NFD')
}

// ----- Named and Address types -----

export type Named = { id: string; name: string }

export type Address = {
  name: string // shown name
  short: string | null // short id if needed
  to: string // what follows --to, ready for a shell
}

// Characters allowed in names for direct use (letters, digits, spaces, . - _)
// Name must begin with a letter or digit
// Pattern from spec 6.1
const SAFE_NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} .\-_]*$/u

/** Check if a name is safe to use directly (quoted) in a shell command */
function isNameSafe(name: string, shownName: string): boolean {
  // Name must match the safe pattern
  if (!SAFE_NAME_PATTERN.test(name)) return false
  
  // shown(name) must equal name (no invisible characters were marked)
  if (shownName !== name) return false
  
  // Name must not be 'person' (case insensitive)
  if (name.toLowerCase() === 'person') return false
  
  return true
}

// ----- addresses -----

/** What two names must not share */
function looks(name: string): [string, string, string] {
  // Names that differ only in their spaces look alike too
  const spaced = (s: string) => s.replace(/ +/g, ' ').trim()
  const its = spaced(skeleton(name))
  return [its, its.toLowerCase(), spaced(skeleton(name.toLowerCase()))]
}
export const alike = (a: string, b: string): boolean => looks(a).some((x, i) => x === looks(b)[i])

/**
 * Computes addresses for all people.
 * A person gets a short id when:
 * - Their name equals or is confusable to another's (share one of skeleton(s), skeleton(s).toLowerCase(), skeleton(s.toLowerCase()))
 * - Their name fails the safe characters check
 * - Their name is 'person' (case insensitive)
 * - shown(name) differs from name (has invisible characters)
 * 
 * Short id is the first 4 characters of the id, extended until unique.
 */
export function addresses(people: Named[]): Map<string, Address> {
  const result = new Map<string, Address>()
  
  // First pass: determine which people need short ids
  const needsShortId = new Set<string>()
  
  // For confusable detection, we track three skeleton variants per person
  // Two names are confusable if they share ANY of:
  // - skeleton(s)
  // - skeleton(s).toLowerCase()
  // - skeleton(s.toLowerCase())
  const skeletons = new Map<string, string[]>() // skeleton -> list of ids
  const skeletonsLower = new Map<string, string[]>() // skeleton(s).toLowerCase() -> list of ids
  const skeletonsOfLower = new Map<string, string[]>() // skeleton(s.toLowerCase()) -> list of ids
  
  for (const person of people) {
    const shownName = shown(person.name)
    const [skel, skelLower, skelOfLower] = looks(person.name)
    
    // Check if name is safe
    if (!isNameSafe(person.name, shownName)) {
      needsShortId.add(person.id)
    }
    
    // Track all three skeleton variants for confusable detection
    if (!skeletons.has(skel)) {
      skeletons.set(skel, [])
    }
    skeletons.get(skel)!.push(person.id)
    
    if (!skeletonsLower.has(skelLower)) {
      skeletonsLower.set(skelLower, [])
    }
    skeletonsLower.get(skelLower)!.push(person.id)
    
    if (!skeletonsOfLower.has(skelOfLower)) {
      skeletonsOfLower.set(skelOfLower, [])
    }
    skeletonsOfLower.get(skelOfLower)!.push(person.id)
  }
  
  // Mark all people with confusable names (any of the three matches)
  for (const [, ids] of skeletons) {
    if (ids.length > 1) {
      for (const id of ids) {
        needsShortId.add(id)
      }
    }
  }
  for (const [, ids] of skeletonsLower) {
    if (ids.length > 1) {
      for (const id of ids) {
        needsShortId.add(id)
      }
    }
  }
  for (const [, ids] of skeletonsOfLower) {
    if (ids.length > 1) {
      for (const id of ids) {
        needsShortId.add(id)
      }
    }
  }
  
  // Check for names that start with 'id:' (need short id to avoid confusion with id: prefix)
  for (const person of people) {
    // If name starts with 'id:' it needs a short id
    if (person.name.toLowerCase().startsWith('id:')) {
      needsShortId.add(person.id)
    }
  }
  
  // Note: A name that equals another person's id prefix does NOT need a short id.
  // The name is used as quoted "name", and findPerson('name') finds the person by name.
  // findPerson('id:name') would find the person by id prefix, but that's the user's choice.
  
  // Compute short ids for those who need them
  // Short id is first 4 chars of id, extended until unique among all people
  function computeShortId(id: string): string {
    for (let len = 4; len <= id.length; len++) {
      const prefix = id.slice(0, len)
      let unique = true
      for (const other of people) {
        if (other.id !== id && other.id.startsWith(prefix)) {
          unique = false
          break
        }
      }
      if (unique) return prefix
    }
    return id // Full id if still not unique
  }
  
  // Build the result map
  for (const person of people) {
    const shownName = shown(person.name)
    
    if (needsShortId.has(person.id)) {
      const short = computeShortId(person.id)
      result.set(person.id, {
        name: shownName,
        short,
        to: `id:${short}`,
      })
    } else {
      result.set(person.id, {
        name: shownName,
        short: null,
        to: JSON.stringify(person.name),
      })
    }
  }
  
  return result
}

// ----- findPerson -----

/**
 * Finds a person by --to value.
 * - `id:` prefix: matches by short id (case preserved, never compared with names)
 * - Otherwise: matches by name (NFC normalized, case insensitive)
 * - 'PERSON' in any case returns 'placeholder'
 */
export function findPerson(
  people: Named[],
  to: string
): { id: string } | 'none' | 'two' | 'placeholder' {
  // Check for placeholder
  if (to.toLowerCase() === 'person') {
    return 'placeholder'
  }
  
  // Check for id: prefix (must have at least 4 characters after)
  if (to.startsWith('id:')) {
    const shortId = to.slice(3)
    // id: with fewer than 4 characters is 'none'
    if (shortId.length < 4) return 'none'
    const matches = people.filter((p) => p.id.startsWith(shortId))
    if (matches.length === 0) return 'none'
    if (matches.length > 1) return 'two'
    return { id: matches[0].id }
  }
  
  // Match by name (NFC, case insensitive)
  const normalizedTo = to.normalize('NFC').toLowerCase()
  const matches = people.filter((p) => p.name.normalize('NFC').toLowerCase() === normalizedTo)
  
  if (matches.length === 0) return 'none'
  if (matches.length > 1) return 'two'
  return { id: matches[0].id }
}

// ----- counts -----

/** Returns line and character counts for a string */
export function counts(s: string): { lines: number; characters: number } {
  const lines = s.split('\n').length
  const characters = countCharacters(s)
  return { lines, characters }
}

// ----- parts -----

/** Our marks: [U+XXXX], [N spaces], [N empty lines]. A count has at most five digits, since a text has 32,768 bytes. */
const MARK_PATTERN = /\[(?:U\+[0-9A-F]{4,6}|[0-9]{1,5} (?:spaces|empty lines))\]/g

/**
 * Splits text into parts that fit within `room` characters.
 * Each line costs its length + 3 ('| ' prefix and newline).
 * A cut line adds 11 more ('[continues]').
 * A part is closed before the line that passes room.
 * A line that alone passes room is cut, never inside a surrogate pair or our marks.
 */
export function parts(s: string, room: number): { text: string; cut: boolean }[] {
  const lines = s.split('\n')
  const result: { text: string; cut: boolean }[] = []
  
  let currentPart: string[] = []
  let currentSize = 0
  
  for (const line of lines) {
    const lineCost = line.length + 3 // '| ' + line + '\n'
    
    if (currentSize + lineCost <= room) {
      // Line fits in current part
      currentPart.push(line)
      currentSize += lineCost
    } else if (line.length + 3 <= room) {
      // Line doesn't fit but would fit in a new part
      // Close current part and start new one
      if (currentPart.length > 0) {
        result.push({ text: currentPart.join('\n'), cut: false })
      }
      currentPart = [line]
      currentSize = lineCost
    } else {
      // Line is too long even for a whole part - need to cut it
      // Close current part first
      if (currentPart.length > 0) {
        result.push({ text: currentPart.join('\n'), cut: false })
        currentPart = []
        currentSize = 0
      }
      
      // Find all marks in this line so we can avoid cutting inside them
      const marks: { start: number; end: number }[] = []
      let match
      const markRegex = new RegExp(MARK_PATTERN.source, 'g')
      while ((match = markRegex.exec(line)) !== null) {
        marks.push({ start: match.index, end: match.index + match[0].length })
      }
      
      // Cut the line into pieces that fit
      let remaining = line
      let offset = 0 // Track position in original line
      while (remaining.length > 0) {
        // Max chars we can fit: room - 3 (for '| \n') - 11 (for '[continues]')
        const maxChars = room - 3 - 11
        
        if (remaining.length + 3 <= room) {
          // Rest fits without cutting
          currentPart = [remaining]
          currentSize = remaining.length + 3
          remaining = ''
        } else {
          // Need to cut - find safe cut point
          let cutPoint = maxChars
          
          // Don't cut inside a surrogate pair
          const code = remaining.charCodeAt(cutPoint - 1)
          if (code >= 0xd800 && code <= 0xdbff) {
            cutPoint-- // Don't split after high surrogate
          }
          
          // The cut position in the original line is offset + cutPoint
          const cutInOriginal = offset + cutPoint
          
          // Check if the cut falls strictly inside any mark
          for (const mark of marks) {
            if (cutInOriginal > mark.start && cutInOriginal < mark.end) {
              // Move back to the mark's start, never forward: a part keeps its size whatever the text holds
              if (mark.start > offset) cutPoint = mark.start - offset
              break
            }
          }
          
          if (cutPoint <= 0) cutPoint = 1 // Always cut at least 1 char
          
          const piece = remaining.slice(0, cutPoint)
          result.push({ text: piece, cut: true })
          offset += cutPoint
          remaining = remaining.slice(cutPoint)
        }
      }
    }
  }
  
  // Don't forget the last part
  if (currentPart.length > 0) {
    result.push({ text: currentPart.join('\n'), cut: false })
  }
  
  return result
}
