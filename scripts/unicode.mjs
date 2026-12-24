#!/usr/bin/env node
// Generates unicode-marks.ts and unicode-confusables.ts from Unicode 16.0.0 data files.
// Usage: node scripts/unicode.mjs <folder>
// The folder must contain: confusables.txt, DerivedCoreProperties.txt, DerivedGeneralCategory.txt
// Each file's SHA-256 is verified before use.

import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const EXPECTED_HASHES = {
  'confusables.txt': '95bd0aad6dced5ebc63436f459c06ab21a8d107cd842fb57f5c3a1e91bca8611',
  'DerivedCoreProperties.txt': '39d35161f2954497f69e08bdb9e701493f476a3d30222de20028feda36c1dabd',
  'DerivedGeneralCategory.txt': '7676ab755a41ef82108460238569e60ad65c191ddafe61b36c6765ec1353f293',
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex')
}

function verifyAndRead(folder, filename) {
  const path = join(folder, filename)
  const data = readFileSync(path)
  const hash = sha256(data)
  if (hash !== EXPECTED_HASHES[filename]) {
    console.error(`Error: ${filename} has wrong SHA-256`)
    console.error(`  Expected: ${EXPECTED_HASHES[filename]}`)
    console.error(`  Got:      ${hash}`)
    process.exit(1)
  }
  return data.toString('utf8')
}

// Parse a range line like "0000..001F" or "0020"
function parseRange(rangeStr) {
  if (rangeStr.includes('..')) {
    const [start, end] = rangeStr.split('..')
    return [parseInt(start, 16), parseInt(end, 16)]
  }
  const cp = parseInt(rangeStr, 16)
  return [cp, cp]
}

// Extract ranges for a property from a file
function extractRanges(content, propertyName) {
  const ranges = []
  for (const line of content.split('\n')) {
    if (line.startsWith('#') || line.trim() === '') continue
    // Format: XXXX..YYYY ; PropertyName # ...
    // or:     XXXX       ; PropertyName # ...
    const match = line.match(/^([0-9A-Fa-f.]+)\s*;\s*(\w+)/)
    if (match && match[2] === propertyName) {
      ranges.push(parseRange(match[1].trim()))
    }
  }
  return ranges
}

// Merge adjacent and overlapping ranges
function mergeRanges(ranges) {
  if (ranges.length === 0) return []
  ranges.sort((a, b) => a[0] - b[0])
  const merged = [ranges[0]]
  for (let i = 1; i < ranges.length; i++) {
    const last = merged[merged.length - 1]
    const current = ranges[i]
    if (current[0] <= last[1] + 1) {
      last[1] = Math.max(last[1], current[1])
    } else {
      merged.push(current)
    }
  }
  return merged
}

// Convert a string to escaped format (no dashes allowed)
function escapeString(s) {
  let result = ''
  for (const char of s) {
    const cp = char.codePointAt(0)
    if (cp >= 0x20 && cp <= 0x7e && char !== '\\' && char !== "'" && char !== '"') {
      result += char
    } else if (cp <= 0xffff) {
      result += `\\u${cp.toString(16).padStart(4, '0')}`
    } else {
      result += `\\u{${cp.toString(16)}}`
    }
  }
  return result
}

function main() {
  const folder = process.argv[2]
  if (!folder) {
    console.error('Usage: node scripts/unicode.mjs <folder>')
    process.exit(1)
  }

  // Read and verify all files
  const confusables = verifyAndRead(folder, 'confusables.txt')
  const coreProps = verifyAndRead(folder, 'DerivedCoreProperties.txt')
  const genCat = verifyAndRead(folder, 'DerivedGeneralCategory.txt')

  console.log('All files verified.')

  // === Generate unicode-marks.ts ===
  // Marked characters: Cf, Default_Ignorable_Code_Point, Cc (but not 0x0A and 0x09), Zl, Zp, Zs (but not 0x20), U+2800

  // Get ranges from files
  const cfRanges = extractRanges(genCat, 'Cf')
  const ccRanges = extractRanges(genCat, 'Cc')
  const zlRanges = extractRanges(genCat, 'Zl')
  const zpRanges = extractRanges(genCat, 'Zp')
  const zsRanges = extractRanges(genCat, 'Zs')
  const ignorableRanges = extractRanges(coreProps, 'Default_Ignorable_Code_Point')

  // Combine all ranges
  let allMarkedRanges = [
    ...cfRanges,
    ...ignorableRanges,
    ...zlRanges,
    ...zpRanges,
    [0x2800, 0x2800], // U+2800 Braille Pattern Blank
  ]

  // Add Cc ranges but exclude newline (0x0A) and tab (0x09)
  for (const [start, end] of ccRanges) {
    // Add ranges that don't include 0x09 or 0x0A
    if (end < 0x09) {
      allMarkedRanges.push([start, end])
    } else if (start > 0x0A) {
      allMarkedRanges.push([start, end])
    } else {
      // Need to split around 0x09 and 0x0A
      if (start < 0x09) {
        allMarkedRanges.push([start, 0x08])
      }
      if (end > 0x0A) {
        allMarkedRanges.push([0x0B, end])
      }
    }
  }

  // Add Zs ranges but exclude space (0x20)
  for (const [start, end] of zsRanges) {
    if (end < 0x20) {
      allMarkedRanges.push([start, end])
    } else if (start > 0x20) {
      allMarkedRanges.push([start, end])
    } else {
      if (start < 0x20) {
        allMarkedRanges.push([start, 0x1F])
      }
      if (end > 0x20) {
        allMarkedRanges.push([0x21, end])
      }
    }
  }

  allMarkedRanges = mergeRanges(allMarkedRanges)
  
  // Keep Default_Ignorable_Code_Point alone for skeleton function
  const ignorableOnly = mergeRanges(ignorableRanges)

  // Generate the marks file
  let marksContent = `// Generated from Unicode 16.0.0 data files by scripts/unicode.mjs
// Do not edit manually.

// Ranges of code points that are marked (displayed as [U+XXXX])
// Includes: Cf, Default_Ignorable_Code_Point, Cc (except newline and tab), Zl, Zp, Zs (except space), U+2800
export const MARKED_RANGES: [number, number][] = [
`
  for (const [start, end] of allMarkedRanges) {
    marksContent += `  [0x${start.toString(16).toUpperCase()}, 0x${end.toString(16).toUpperCase()}],\n`
  }
  marksContent += `]

// Ranges of Default_Ignorable_Code_Point alone (for skeleton function, UTS 39)
export const IGNORABLE_RANGES: [number, number][] = [
`
  for (const [start, end] of ignorableOnly) {
    marksContent += `  [0x${start.toString(16).toUpperCase()}, 0x${end.toString(16).toUpperCase()}],\n`
  }
  marksContent += `]
`

  writeFileSync(join(process.cwd(), 'src', 'unicode-marks.ts'), marksContent)
  console.log(`Written src/unicode-marks.ts (${marksContent.length} bytes)`)

  // === Generate unicode-confusables.ts ===
  // Parse confusables.txt - format: XXXX ; YYYY ZZZZ ; MA # comment
  // We need a map from source code point to target string (may be multiple code points)
  
  const confusableMap = new Map()
  
  for (const line of confusables.split('\n')) {
    if (line.startsWith('#') || line.trim() === '') continue
    // Format: 05AD ; 0596 ; MA # comment
    const match = line.match(/^([0-9A-Fa-f]+)\s*;\s*([0-9A-Fa-f ]+)\s*;/)
    if (match) {
      const source = parseInt(match[1], 16)
      const targetCodes = match[2].trim().split(/\s+/).map(x => parseInt(x, 16))
      const target = String.fromCodePoint(...targetCodes)
      confusableMap.set(source, target)
    }
  }

  // Build the confusables as a single string with entries split by a delimiter
  // Format: source\x00target\x00source\x00target\x00...
  // We'll encode each entry as: sourceCodePoint (as string char) + targetString
  // Actually, let's use a simpler format: array of [source, target] pairs
  // But the plan says "one string split at load" - so let's use a delimiter-based format
  
  // Sort by source code point for consistency
  const sortedEntries = Array.from(confusableMap.entries()).sort((a, b) => a[0] - b[0])
  
  // Build a string where each entry is: sourceChar + targetString + \x00
  let confusableString = ''
  for (const [source, target] of sortedEntries) {
    confusableString += String.fromCodePoint(source) + target + '\x00'
  }

  // Escape the string for the TypeScript file
  const escapedConfusables = escapeString(confusableString)

  let confusablesContent = `// Generated from Unicode 16.0.0 data files by scripts/unicode.mjs
// Do not edit manually.

// Confusables data as a single string, split by \\x00 at load time.
// Format: sourceChar + targetString + \\x00 for each entry.
const CONFUSABLES_RAW = '${escapedConfusables}'

// Parse at module load time
const confusablesMap = new Map<number, string>()
const parts = CONFUSABLES_RAW.split('\\x00')
for (const part of parts) {
  if (part.length === 0) continue
  const source = part.codePointAt(0)!
  const sourceLen = source > 0xFFFF ? 2 : 1
  const target = part.slice(sourceLen)
  confusablesMap.set(source, target)
}

export function getConfusable(codePoint: number): string | undefined {
  return confusablesMap.get(codePoint)
}
`

  writeFileSync(join(process.cwd(), 'src', 'unicode-confusables.ts'), confusablesContent)
  console.log(`Written src/unicode-confusables.ts (${confusablesContent.length} bytes)`)
}

main()
