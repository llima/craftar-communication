import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isMarked,
  markCharacters,
  shown,
  quoted,
  skeleton,
  addresses,
  findPerson,
  counts,
  parts,
  type Named,
} from './shown-text'

// ----- isMarked tests -----

// Cf (Format characters)
test('isMarked returns true for U+202E (Right-to-Left Override, Cf)', () => {
  assert.equal(isMarked(0x202e), true)
})

test('isMarked returns true for U+200B (Zero Width Space, Cf)', () => {
  assert.equal(isMarked(0x200b), true)
})

test('isMarked returns true for U+2066 (Left-to-Right Isolate, Cf)', () => {
  assert.equal(isMarked(0x2066), true)
})

test('isMarked returns true for U+00AD (Soft Hyphen, Cf)', () => {
  assert.equal(isMarked(0x00ad), true)
})

// Default_Ignorable_Code_Point
test('isMarked returns true for U+E0041 (Tag Latin Capital Letter A, Default_Ignorable)', () => {
  assert.equal(isMarked(0xe0041), true)
})

// Cc (Control characters) but not newline and tab
test('isMarked returns true for U+001B (Escape, Cc)', () => {
  assert.equal(isMarked(0x001b), true)
})

test('isMarked returns true for U+0000 (Null, Cc)', () => {
  assert.equal(isMarked(0x0000), true)
})

test('isMarked returns false for U+000A (Newline)', () => {
  assert.equal(isMarked(0x000a), false)
})

test('isMarked returns false for U+0009 (Tab)', () => {
  assert.equal(isMarked(0x0009), false)
})

// Zs (Space separator) but not U+0020
test('isMarked returns true for U+3000 (Ideographic Space, Zs)', () => {
  assert.equal(isMarked(0x3000), true)
})

test('isMarked returns true for U+00A0 (No-Break Space, Zs)', () => {
  assert.equal(isMarked(0x00a0), true)
})

test('isMarked returns false for U+0020 (Space)', () => {
  assert.equal(isMarked(0x0020), false)
})

// Zl (Line separator) and Zp (Paragraph separator)
test('isMarked returns true for U+2028 (Line Separator, Zl)', () => {
  assert.equal(isMarked(0x2028), true)
})

test('isMarked returns true for U+2029 (Paragraph Separator, Zp)', () => {
  assert.equal(isMarked(0x2029), true)
})

// U+2800 (Braille Pattern Blank)
test('isMarked returns true for U+2800 (Braille Pattern Blank)', () => {
  assert.equal(isMarked(0x2800), true)
})

// Regular characters should not be marked
test('isMarked returns false for regular letter e with acute', () => {
  assert.equal(isMarked(0x00e9), false) // e
})

test('isMarked returns false for regular ASCII letter', () => {
  assert.equal(isMarked(0x0041), false) // A
})

// ----- markCharacters tests -----

test('markCharacters marks U+202E as [U+202E]', () => {
  assert.equal(markCharacters('a\u202Eb'), 'a[U+202E]b')
})

test('markCharacters marks U+200B as [U+200B]', () => {
  assert.equal(markCharacters('hello\u200Bworld'), 'hello[U+200B]world')
})

test('markCharacters marks U+2066 as [U+2066]', () => {
  assert.equal(markCharacters('\u2066text'), '[U+2066]text')
})

test('markCharacters marks U+00AD as [U+00AD]', () => {
  assert.equal(markCharacters('soft\u00ADhyphen'), 'soft[U+00AD]hyphen')
})

test('markCharacters marks U+3000 as [U+3000]', () => {
  assert.equal(markCharacters('wide\u3000space'), 'wide[U+3000]space')
})

test('markCharacters marks U+E0041 with five hex digits', () => {
  // U+E0041 is a 5-digit code point
  assert.equal(markCharacters('tag\u{E0041}letter'), 'tag[U+E0041]letter')
})

test('markCharacters shows [U+200D] in emoji with joiner', () => {
  // Family emoji: man + ZWJ + woman + ZWJ + girl
  const emoji = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'
  const result = markCharacters(emoji)
  assert.ok(result.includes('[U+200D]'), 'should show [U+200D] for zero-width joiner')
})

test('markCharacters leaves newline untouched', () => {
  assert.equal(markCharacters('line1\nline2'), 'line1\nline2')
})

test('markCharacters leaves tab untouched', () => {
  assert.equal(markCharacters('col1\tcol2'), 'col1\tcol2')
})

test('markCharacters leaves e with acute untouched', () => {
  assert.equal(markCharacters('\u00e9'), '\u00e9')
})

test('markCharacters marks ANSI escape sequence', () => {
  // \x1b[31m (red color ANSI)
  assert.equal(markCharacters('\u001b[31m'), '[U+001B][31m')
})

test('markCharacters marks unpaired high surrogate', () => {
  // A string with an unpaired high surrogate
  const s = 'a\uD800b'
  const result = markCharacters(s)
  assert.ok(result.includes('[U+D800]'), 'should mark unpaired high surrogate')
})

test('markCharacters marks unpaired low surrogate', () => {
  // A string with an unpaired low surrogate
  const s = 'a\uDC00b'
  const result = markCharacters(s)
  assert.ok(result.includes('[U+DC00]'), 'should mark unpaired low surrogate')
})

// ----- shown tests -----

test('shown keeps exactly 20 spaces as is', () => {
  const twentySpaces = ' '.repeat(20)
  assert.equal(shown(twentySpaces), twentySpaces)
})

test('shown replaces 21 spaces with [21 spaces]', () => {
  const twentyOneSpaces = ' '.repeat(21)
  assert.equal(shown(twentyOneSpaces), '[21 spaces]')
})

test('shown replaces 24 spaces with [24 spaces]', () => {
  const twentyFourSpaces = ' '.repeat(24)
  assert.equal(shown(twentyFourSpaces), '[24 spaces]')
})

test('shown keeps exactly 5 empty lines as is', () => {
  // 5 empty lines means 6 newlines
  const fiveEmpty = '\n\n\n\n\n\n'
  const result = shown('a' + fiveEmpty + 'b')
  assert.equal(result, 'a' + fiveEmpty + 'b')
})

test('shown replaces 6 empty lines with [6 empty lines] on its own line', () => {
  // 6 empty lines means 7 newlines
  const sixEmpty = '\n\n\n\n\n\n\n'
  const result = shown('a' + sixEmpty + 'b')
  assert.equal(result, 'a\n[6 empty lines]\nb')
})

test('shown replaces 7 empty lines with [7 empty lines] on its own line', () => {
  // 7 empty lines means 8 newlines
  const sevenEmpty = '\n\n\n\n\n\n\n\n'
  const result = shown('a' + sevenEmpty + 'b')
  assert.equal(result, 'a\n[7 empty lines]\nb')
})

test('shown handles 6 empty lines at the very start of text', () => {
  // 6 empty lines at start means 6 newlines before content
  // Split: ['', '', '', '', '', '', 'content'] = 6 empty + 1 content
  const sixEmptyStart = '\n\n\n\n\n\n'
  const result = shown(sixEmptyStart + 'content')
  assert.equal(result, '[6 empty lines]\ncontent')
})

test('shown handles 6 empty lines at the very end of text', () => {
  // 6 empty lines at end means 6 newlines after content
  // Split: ['content', '', '', '', '', '', ''] = 1 content + 6 empty
  const sixEmptyEnd = '\n\n\n\n\n\n'
  const result = shown('content' + sixEmptyEnd)
  assert.equal(result, 'content\n[6 empty lines]')
})

test('shown handles text with only 6 empty lines', () => {
  // 6 newlines = 7 empty strings when split = 7 empty lines
  const sixNewlines = '\n\n\n\n\n\n'
  const result = shown(sixNewlines)
  assert.equal(result, '[7 empty lines]')
})

test('shown leaves 5 empty lines at start untouched', () => {
  // 5 empty lines at start = 5 newlines before content
  const fiveEmptyStart = '\n\n\n\n\n'
  const result = shown(fiveEmptyStart + 'content')
  assert.equal(result, fiveEmptyStart + 'content')
})

test('shown leaves 5 empty lines at end untouched', () => {
  // 5 empty lines at end = 5 newlines after content
  const fiveEmptyEnd = '\n\n\n\n\n'
  const result = shown('content' + fiveEmptyEnd)
  assert.equal(result, 'content' + fiveEmptyEnd)
})

test('shown keeps spaces at the start of a line', () => {
  const result = shown('   indented')
  assert.equal(result, '   indented')
})

test('shown marks characters before collapsing runs', () => {
  // A run of format characters should each be marked
  const result = shown('\u200B\u200B\u200B')
  assert.equal(result, '[U+200B][U+200B][U+200B]')
})

// ----- quoted tests -----

test('quoted returns JSON string of shown name', () => {
  assert.equal(quoted('Ana'), '"Ana"')
})

test('quoted escapes special characters in name', () => {
  assert.equal(quoted('O"Brien'), '"O\\"Brien"')
})

test('quoted marks invisible characters', () => {
  const result = quoted('Ana\u200B')
  assert.equal(result, '"Ana[U+200B]"')
})

// ----- skeleton tests -----

test('skeleton of Cyrillic A followed by na equals skeleton of Ana', () => {
  // \u0410 is Cyrillic Capital Letter A, visually identical to Latin A
  assert.equal(skeleton('\u0410na'), skeleton('Ana'))
})

test('skeleton preserves case', () => {
  // skeleton no longer changes case - ANA and ana have different skeletons
  assert.notEqual(skeleton('ANA'), skeleton('ana'))
})

test('skeleton of capital I and small L are equal due to confusable', () => {
  // 'I' maps to 'l' in confusables, so skeleton('Ian') = skeleton('lan')
  // This is correct - they are confusable
  assert.equal(skeleton('Ian'), skeleton('lan'))
})

test('skeleton normalizes accents via NFD', () => {
  // e + combining acute should equal e-acute
  assert.equal(skeleton('e\u0301'), skeleton('\u00e9'))
})

// ----- addresses tests -----

test('addresses gives short id when two names are equal', () => {
  const people: Named[] = [
    { id: 'abc12345', name: 'Ana' },
    { id: 'def67890', name: 'Ana' },
  ]
  const addrs = addresses(people)
  const addr1 = addrs.get('abc12345')!
  const addr2 = addrs.get('def67890')!
  assert.ok(addr1.short !== null, 'first Ana should have short id')
  assert.ok(addr2.short !== null, 'second Ana should have short id')
  assert.ok(addr1.to.startsWith('id:'), 'first Ana to should use id:')
  assert.ok(addr2.to.startsWith('id:'), 'second Ana to should use id:')
})

test('addresses gives short id when names differ only by case', () => {
  const people: Named[] = [
    { id: 'abc12345', name: 'Ana' },
    { id: 'def67890', name: 'ana' },
  ]
  const addrs = addresses(people)
  const addr1 = addrs.get('abc12345')!
  const addr2 = addrs.get('def67890')!
  assert.ok(addr1.short !== null, 'Ana should have short id')
  assert.ok(addr2.short !== null, 'ana should have short id')
})

test('addresses gives short id for Ian and lan (capital I and small L)', () => {
  // capital I and small L are confusable via skeleton(s).toLowerCase()
  const people: Named[] = [
    { id: 'abc12345', name: 'Ian' },
    { id: 'def67890', name: 'lan' },
  ]
  const addrs = addresses(people)
  const addr1 = addrs.get('abc12345')!
  const addr2 = addrs.get('def67890')!
  assert.ok(addr1.short !== null, 'Ian should have short id')
  assert.ok(addr2.short !== null, 'lan should have short id')
})

test('addresses gives short id for Ana and ANA', () => {
  const people: Named[] = [
    { id: 'abc12345', name: 'Ana' },
    { id: 'def67890', name: 'ANA' },
  ]
  const addrs = addresses(people)
  const addr1 = addrs.get('abc12345')!
  const addr2 = addrs.get('def67890')!
  assert.ok(addr1.short !== null, 'Ana should have short id')
  assert.ok(addr2.short !== null, 'ANA should have short id')
})

test('addresses gives short id for Ana and Cyrillic A in either case', () => {
  // \u0410 is Cyrillic Capital A, \u0430 is Cyrillic small a
  const people: Named[] = [
    { id: 'abc12345', name: 'Ana' },
    { id: 'def67890', name: '\u0410na' }, // Cyrillic capital A
  ]
  const addrs = addresses(people)
  assert.ok(addrs.get('abc12345')!.short !== null, 'Latin Ana should have short id')
  assert.ok(addrs.get('def67890')!.short !== null, 'Cyrillic Ana should have short id')
  
  // Also with small Cyrillic a
  const people2: Named[] = [
    { id: 'abc12345', name: 'ana' },
    { id: 'def67890', name: '\u0430na' }, // Cyrillic small a
  ]
  const addrs2 = addresses(people2)
  assert.ok(addrs2.get('abc12345')!.short !== null, 'Latin ana should have short id')
  assert.ok(addrs2.get('def67890')!.short !== null, 'Cyrillic ana should have short id')
})

test('addresses gives short id for PAUL and Cyrillic P capitals', () => {
  // \u0420 is Cyrillic Capital P (looks like Latin P)
  const people: Named[] = [
    { id: 'abc12345', name: 'PAUL' },
    { id: 'def67890', name: '\u0420AUL' }, // Cyrillic P
  ]
  const addrs = addresses(people)
  assert.ok(addrs.get('abc12345')!.short !== null, 'PAUL should have short id')
  assert.ok(addrs.get('def67890')!.short !== null, 'Cyrillic PAUL should have short id')
})

test('addresses gives no short id for Ana and Ben (not confusable)', () => {
  const people: Named[] = [
    { id: 'abc12345', name: 'Ana' },
    { id: 'def67890', name: 'Ben' },
  ]
  const addrs = addresses(people)
  assert.equal(addrs.get('abc12345')!.short, null, 'Ana should not have short id')
  assert.equal(addrs.get('def67890')!.short, null, 'Ben should not have short id')
})

test('addresses gives short id for confusable names', () => {
  // Cyrillic A vs Latin A
  const people: Named[] = [
    { id: 'abc12345', name: 'Ana' },
    { id: 'def67890', name: '\u0410na' }, // Cyrillic A
  ]
  const addrs = addresses(people)
  const addr1 = addrs.get('abc12345')!
  const addr2 = addrs.get('def67890')!
  assert.ok(addr1.short !== null, 'Latin Ana should have short id')
  assert.ok(addr2.short !== null, 'Cyrillic Ana should have short id')
})

test('addresses gives short id of 4 characters when ids share first 5', () => {
  const people: Named[] = [
    { id: '12345abc', name: 'Ana' },
    { id: '12345def', name: 'Ben' },
  ]
  const addrs = addresses(people)
  const addrAna = addrs.get('12345abc')!
  const addrBen = addrs.get('12345def')!
  // Short ids should be longer than 4 to disambiguate
  assert.ok(addrAna.short === null || addrAna.short.length > 4, 'should disambiguate ids')
  assert.ok(addrBen.short === null || addrBen.short.length > 4, 'should disambiguate ids')
})

test('addresses gives no short id for Ana and Ben with distinct ids', () => {
  const people: Named[] = [
    { id: 'abc12345', name: 'Ana' },
    { id: 'def67890', name: 'Ben' },
  ]
  const addrs = addresses(people)
  const addrAna = addrs.get('abc12345')!
  const addrBen = addrs.get('def67890')!
  assert.equal(addrAna.short, null, 'Ana should not need short id')
  assert.equal(addrBen.short, null, 'Ben should not need short id')
  assert.equal(addrAna.to, '"Ana"', 'Ana to should be quoted name')
  assert.equal(addrBen.to, '"Ben"', 'Ben to should be quoted name')
})

test('addresses gives short id for name that is "person" (case insensitive)', () => {
  const people: Named[] = [
    { id: 'abc12345', name: 'Person' },
  ]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.ok(addr.short !== null, 'Person should have short id')
  assert.ok(addr.to.startsWith('id:'), 'Person to should use id:')
})

test('addresses gives to with quoted name for Ana Lima', () => {
  const people: Named[] = [{ id: 'abc12345', name: 'Ana Lima' }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.equal(addr.to, '"Ana Lima"')
})

test('addresses gives to with quoted name for J.-P. Acme', () => {
  const people: Named[] = [{ id: 'abc12345', name: 'J.-P. Acme' }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.equal(addr.to, '"J.-P. Acme"')
})

test('addresses gives to with quoted name for Jose with accent', () => {
  const people: Named[] = [{ id: 'abc12345', name: 'Jos\u00e9' }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.equal(addr.to, '"Jos\u00e9"')
})

test('addresses gives to with quoted name for ana_l', () => {
  const people: Named[] = [{ id: 'abc12345', name: 'ana_l' }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.equal(addr.to, '"ana_l"')
})

test('addresses gives to with id: for name $(id)', () => {
  const people: Named[] = [{ id: 'abc12345', name: '$(id)' }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.ok(addr.to.startsWith('id:'), '$(id) should use id:')
})

test('addresses gives to with id: for name with backtick', () => {
  const people: Named[] = [{ id: 'abc12345', name: 'back`tick' }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.ok(addr.to.startsWith('id:'), 'name with backtick should use id:')
})

test('addresses gives to with id: for name with double quote', () => {
  const people: Named[] = [{ id: 'abc12345', name: 'O"Brien' }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.ok(addr.to.startsWith('id:'), 'name with double quote should use id:')
})

test('addresses gives to with id: for name with single quote', () => {
  const people: Named[] = [{ id: 'abc12345', name: "O'Brien" }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.ok(addr.to.startsWith('id:'), 'name with single quote should use id:')
})

test('addresses gives to with id: for name with semicolon', () => {
  const people: Named[] = [{ id: 'abc12345', name: 'name;cmd' }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.ok(addr.to.startsWith('id:'), 'name with semicolon should use id:')
})

test('addresses gives to with id: for name with newline', () => {
  const people: Named[] = [{ id: 'abc12345', name: 'line1\nline2' }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.ok(addr.to.startsWith('id:'), 'name with newline should use id:')
})

test('addresses gives to with id: for name with tab', () => {
  const people: Named[] = [{ id: 'abc12345', name: 'col1\tcol2' }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.ok(addr.to.startsWith('id:'), 'name with tab should use id:')
})

test('addresses gives to with id: for name starting with -x', () => {
  const people: Named[] = [{ id: 'abc12345', name: '-x' }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.ok(addr.to.startsWith('id:'), 'name starting with - should use id:')
})

test('addresses gives to with id: for name with tilde', () => {
  const people: Named[] = [{ id: 'abc12345', name: '~user' }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.ok(addr.to.startsWith('id:'), 'name with ~ should use id:')
})

test('addresses gives to with id: for name with asterisk', () => {
  const people: Named[] = [{ id: 'abc12345', name: 'star*' }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.ok(addr.to.startsWith('id:'), 'name with * should use id:')
})

test('addresses gives to with id: for name with colon', () => {
  const people: Named[] = [{ id: 'abc12345', name: 'name:value' }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.ok(addr.to.startsWith('id:'), 'name with : should use id:')
})

test('addresses gives to with id: for name with U+200B', () => {
  const people: Named[] = [{ id: 'abc12345', name: 'Ana\u200B' }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.ok(addr.to.startsWith('id:'), 'name with invisible character should use id:')
})

test('addresses gives short id for name id:7kq2', () => {
  const people: Named[] = [{ id: 'abc12345', name: 'id:7kq2' }]
  const addrs = addresses(people)
  const addr = addrs.get('abc12345')!
  assert.ok(addr.short !== null, 'name starting with id: should have short id')
})

test('addresses gives to with quoted name for person named 7kq2 beside one whose id begins with 7kq2', () => {
  // A name that is the beginning of another's id does NOT need a short id
  // The name 7kq2 is used as "7kq2" (quoted), and findPerson('7kq2') finds this person
  const people: Named[] = [
    { id: '7kq2abcd', name: 'Ben' },
    { id: 'xyz12345', name: '7kq2' },
  ]
  const addrs = addresses(people)
  const addr = addrs.get('xyz12345')!
  // The name should be quoted, not id:
  assert.equal(addr.to, '"7kq2"')
  assert.equal(addr.short, null, '7kq2 name should not need short id')
})

test('findPerson finds person named 7kq2 when searching for 7kq2', () => {
  const people: Named[] = [
    { id: '7kq2abcd', name: 'Ben' },
    { id: 'xyz12345', name: '7kq2' },
  ]
  // findPerson('7kq2') should find the person named '7kq2', not search by id
  const result = findPerson(people, '7kq2')
  assert.deepEqual(result, { id: 'xyz12345' })
})

test('findPerson with id:7kq2 finds the person whose id starts with 7kq2', () => {
  const people: Named[] = [
    { id: '7kq2abcd', name: 'Ben' },
    { id: 'xyz12345', name: '7kq2' },
  ]
  // id:7kq2 finds the person with id starting with 7kq2
  const result = findPerson(people, 'id:7kq2')
  assert.deepEqual(result, { id: '7kq2abcd' })
})

// ----- findPerson tests -----

test('findPerson returns id for exact name match (case insensitive)', () => {
  const people: Named[] = [
    { id: 'abc12345', name: 'Ana' },
    { id: 'def67890', name: 'Ben' },
  ]
  const result = findPerson(people, 'ana')
  assert.deepEqual(result, { id: 'abc12345' })
})

test('findPerson returns id for id: prefix match', () => {
  const people: Named[] = [
    { id: 'abc12345', name: 'Ana' },
    { id: 'def67890', name: 'Ben' },
  ]
  const result = findPerson(people, 'id:abc1')
  assert.deepEqual(result, { id: 'abc12345' })
})

test('findPerson returns two when two Anas and searching for ANA', () => {
  const people: Named[] = [
    { id: 'abc12345', name: 'Ana' },
    { id: 'def67890', name: 'ANA' },
  ]
  const result = findPerson(people, 'ANA')
  assert.equal(result, 'two')
})

test('findPerson returns none for non-existent name', () => {
  const people: Named[] = [
    { id: 'abc12345', name: 'Ana' },
  ]
  const result = findPerson(people, 'Bob')
  assert.equal(result, 'none')
})

test('findPerson returns none for 7kq2 without id: prefix', () => {
  const people: Named[] = [
    { id: '7kq2abcd', name: 'Ana' },
  ]
  // 7kq2 alone should not match the id, only names
  const result = findPerson(people, '7kq2')
  assert.equal(result, 'none')
})

test('findPerson returns none for id: with no characters after', () => {
  const people: Named[] = [
    { id: 'abc12345', name: 'Ana' },
  ]
  const result = findPerson(people, 'id:')
  assert.equal(result, 'none')
})

test('findPerson returns none for id: with fewer than 4 characters (team of one)', () => {
  const people: Named[] = [
    { id: 'abc12345', name: 'Ana' },
  ]
  assert.equal(findPerson(people, 'id:a'), 'none')
  assert.equal(findPerson(people, 'id:ab'), 'none')
  assert.equal(findPerson(people, 'id:abc'), 'none')
  // 4 characters is the minimum
  assert.deepEqual(findPerson(people, 'id:abc1'), { id: 'abc12345' })
})

test('findPerson returns none for id: with fewer than 4 characters (team of three)', () => {
  const people: Named[] = [
    { id: 'abc12345', name: 'Ana' },
    { id: 'def67890', name: 'Ben' },
    { id: 'ghi11111', name: 'Cal' },
  ]
  assert.equal(findPerson(people, 'id:a'), 'none')
  assert.equal(findPerson(people, 'id:ab'), 'none')
  assert.equal(findPerson(people, 'id:abc'), 'none')
  // 4 characters is the minimum
  assert.deepEqual(findPerson(people, 'id:abc1'), { id: 'abc12345' })
})

test('findPerson treats ID:7kq2 as a name, not an id prefix', () => {
  // ID: (uppercase) is not the id: prefix, it's a name lookup
  const people: Named[] = [
    { id: '7kq2abcd', name: 'Ana' },
  ]
  // 'ID:7kq2' is a name, which nobody has, so 'none'
  const result = findPerson(people, 'ID:7kq2')
  assert.equal(result, 'none')
})

test('findPerson returns id for id:7kq2 when id starts with 7kq2', () => {
  const people: Named[] = [
    { id: '7kq2abcd', name: 'Ana' },
  ]
  const result = findPerson(people, 'id:7kq2')
  assert.deepEqual(result, { id: '7kq2abcd' })
})

test('findPerson returns placeholder for PERSON', () => {
  const people: Named[] = [
    { id: 'abc12345', name: 'Ana' },
  ]
  const result = findPerson(people, 'PERSON')
  assert.equal(result, 'placeholder')
})

test('findPerson returns placeholder for person in any case', () => {
  const people: Named[] = [
    { id: 'abc12345', name: 'Ana' },
  ]
  assert.equal(findPerson(people, 'person'), 'placeholder')
  assert.equal(findPerson(people, 'Person'), 'placeholder')
  assert.equal(findPerson(people, 'PERSON'), 'placeholder')
})

test('findPerson finds person named Person via id: prefix', () => {
  const people: Named[] = [
    { id: 'abc12345', name: 'Person' },
  ]
  // Using id: should find them even though the name is Person
  const result = findPerson(people, 'id:abc1')
  assert.deepEqual(result, { id: 'abc12345' })
})

// ----- counts tests -----

test('counts returns correct line and character counts', () => {
  const result = counts('Hello\nWorld')
  assert.equal(result.lines, 2)
  assert.equal(result.characters, 11)
})

test('counts handles surrogate pairs correctly', () => {
  // A string with an emoji (U+1F600 = 2 UTF-16 code units, 1 character)
  const result = counts('\u{1F600}')
  assert.equal(result.characters, 1)
})

// ----- parts tests -----

test('parts of 40000 letters join back into input', () => {
  const input = 'a'.repeat(40000)
  const room = 20000
  const result = parts(input, room)
  // The parts, when joined, should reconstruct the input
  // If a part is cut (cut: true), the next part continues directly
  // If a part is not cut, it's a full line and needs a newline before the next
  let joined = ''
  for (let i = 0; i < result.length; i++) {
    if (i > 0 && !result[i - 1].cut) {
      joined += '\n'
    }
    joined += result[i].text
  }
  
  // Debug output if failure
  if (joined !== input) {
    console.log('Number of parts:', result.length)
    for (let i = 0; i < Math.min(result.length, 5); i++) {
      console.log(`Part ${i}: length=${result[i].text.length}, cut=${result[i].cut}`)
    }
    console.log('Joined length:', joined.length, 'Input length:', input.length)
  }
  
  assert.equal(joined, input)
})

test('parts of 5000 short lines join back into input', () => {
  const lines = Array.from({ length: 5000 }, (_, i) => `line${i}`).join('\n')
  const room = 20000
  const result = parts(lines, room)
  const joined = result.map((p) => p.text).join('\n')
  // Verify it reconstructs correctly
  assert.equal(joined, lines)
})

test('parts of line exactly room long returns single part not cut', () => {
  const room = 100
  const line = 'a'.repeat(room - 3) // minus 3 for '| ' and newline
  const result = parts(line, room)
  assert.equal(result.length, 1)
  assert.equal(result[0].cut, false)
  assert.equal(result[0].text, line)
})

test('parts never cuts inside [U+XXXX] mark (4 digits)', () => {
  // Create a line that would need to be cut, with [U+200B] at positions near the cut
  const room = 50
  const prefix = 'a'.repeat(20)
  const mark = '[U+200B]'
  const suffix = 'b'.repeat(30)
  const line = prefix + mark + suffix // 20 + 8 + 30 = 58 chars
  
  // Test cut before mark
  const result1 = parts(prefix + mark + suffix, room)
  for (const part of result1) {
    // No part should end with an incomplete mark
    assert.ok(!part.text.endsWith('[U+'), 'should not cut after [U+')
    assert.ok(!part.text.endsWith('[U+2'), 'should not cut after [U+2')
    assert.ok(!part.text.endsWith('[U+20'), 'should not cut after [U+20')
    assert.ok(!part.text.endsWith('[U+200'), 'should not cut after [U+200')
    assert.ok(!part.text.endsWith('[U+200B'), 'should not cut after [U+200B')
  }
})

test('parts never cuts inside [U+XXXXX] mark (5 digits)', () => {
  const room = 50
  const prefix = 'a'.repeat(20)
  const mark = '[U+E0041]'
  const suffix = 'b'.repeat(30)
  const line = prefix + mark + suffix
  
  const result = parts(line, room)
  for (const part of result) {
    assert.ok(!part.text.endsWith('[U+'), 'should not cut after [U+')
    assert.ok(!part.text.endsWith('[U+E'), 'should not cut after [U+E')
    assert.ok(!part.text.endsWith('[U+E0'), 'should not cut after [U+E0')
    assert.ok(!part.text.endsWith('[U+E00'), 'should not cut after [U+E00')
    assert.ok(!part.text.endsWith('[U+E004'), 'should not cut after [U+E004')
    assert.ok(!part.text.endsWith('[U+E0041'), 'should not cut after [U+E0041')
  }
})

test('parts never cuts inside [U+XXXXXX] mark (6 digits)', () => {
  const room = 50
  const prefix = 'a'.repeat(20)
  const mark = '[U+10FFFF]'
  const suffix = 'b'.repeat(30)
  const line = prefix + mark + suffix
  
  const result = parts(line, room)
  for (const part of result) {
    assert.ok(!part.text.endsWith('[U+'), 'should not cut after [U+')
    assert.ok(!part.text.endsWith('[U+1'), 'should not cut after [U+1')
    assert.ok(!part.text.endsWith('[U+10'), 'should not cut after [U+10')
    assert.ok(!part.text.endsWith('[U+10F'), 'should not cut after [U+10F')
    assert.ok(!part.text.endsWith('[U+10FF'), 'should not cut after [U+10FF')
    assert.ok(!part.text.endsWith('[U+10FFF'), 'should not cut after [U+10FFF')
    assert.ok(!part.text.endsWith('[U+10FFFF'), 'should not cut after [U+10FFFF')
  }
})

test('parts never cuts inside [N spaces] mark', () => {
  const room = 50
  const prefix = 'a'.repeat(15)
  const mark = '[25 spaces]'
  const suffix = 'b'.repeat(30)
  const line = prefix + mark + suffix
  
  const result = parts(line, room)
  for (const part of result) {
    // Should not cut inside the mark
    assert.ok(!part.text.match(/\[[\d]+ space$/), 'should not cut inside [N spaces]')
    assert.ok(!part.text.match(/\[[\d]+ spaces$/), 'should not cut before closing ]')
    assert.ok(!part.text.endsWith('[25'), 'should not cut after [25')
    assert.ok(!part.text.endsWith('[25 '), 'should not cut after [25 ')
    assert.ok(!part.text.endsWith('[25 s'), 'should not cut after [25 s')
  }
})

test('parts never cuts inside [N empty lines] mark', () => {
  const room = 50
  const prefix = 'a'.repeat(15)
  const mark = '[10 empty lines]'
  const suffix = 'b'.repeat(30)
  const line = prefix + mark + suffix
  
  const result = parts(line, room)
  for (const part of result) {
    // Should not cut inside the mark
    assert.ok(!part.text.match(/\[[\d]+ empty$/), 'should not cut inside [N empty lines]')
    assert.ok(!part.text.match(/\[[\d]+ empty lines$/), 'should not cut before closing ]')
    assert.ok(!part.text.endsWith('[10'), 'should not cut after [10')
    assert.ok(!part.text.endsWith('[10 '), 'should not cut after [10 ')
    assert.ok(!part.text.endsWith('[10 e'), 'should not cut after [10 e')
  }
})

test('parts handles mark at every offset around the cut for long line', () => {
  // For each mark type, test with the mark starting at various positions around the cut point
  const room = 60
  const maxChars = room - 3 - 11 // 46 chars max before cut
  
  const marks = ['[U+200B]', '[U+E0041]', '[U+10FFFF]', '[25 spaces]', '[10 empty lines]']
  
  for (const mark of marks) {
    // Test mark starting at positions: cut-10 to cut+5
    for (let offset = -10; offset <= 5; offset++) {
      const startPos = maxChars + offset - mark.length
      if (startPos < 0) continue
      
      const prefix = 'a'.repeat(startPos)
      const suffix = 'b'.repeat(80)
      const line = prefix + mark + suffix
      
      const result = parts(line, room)
      const joined = result.map((p, i) => {
        if (i > 0 && result[i - 1].cut) return p.text
        return (i > 0 ? '\n' : '') + p.text
      }).join('')
      
      // Verify the joined result equals the input (not on per-line basis since this is a single line)
      let reconstructed = ''
      for (let i = 0; i < result.length; i++) {
        if (i > 0 && !result[i - 1].cut) {
          reconstructed += '\n'
        }
        reconstructed += result[i].text
      }
      assert.equal(reconstructed, line, `mark ${mark} at offset ${offset} should reconstruct correctly`)
      
      // Check no part ends inside the mark
      for (const part of result) {
        if (part.cut) {
          // The cut part should not end inside any of our marks
          const text = part.text
          // Check for incomplete [U+XXXX] marks
          assert.ok(!text.match(/\[U\+[0-9A-F]{0,5}$/), `part should not end inside [U+XXXX]: "${text.slice(-15)}"`)
          // Check for incomplete [N spaces] marks
          assert.ok(!text.match(/\[\d+ ?s?p?a?c?e?s?$/), `part should not end inside [N spaces]: "${text.slice(-15)}"`)
          // Check for incomplete [N empty lines] marks
          assert.ok(!text.match(/\[\d+ ?e?m?p?t?y? ?l?i?n?e?s?$/), `part should not end inside [N empty lines]: "${text.slice(-20)}"`)
        }
      }
    }
  }
})

// ----- shell safety tests for addresses.to -----

test('addresses.to values are shell-safe when typed into sh', async () => {
  const { execSync } = await import('node:child_process')
  
  const testCases: Named[] = [
    { id: 'a1', name: 'Ana Lima' },
    { id: 'a2', name: 'J.-P. Acme' },
    { id: 'a3', name: 'Jos\u00e9' },
    { id: 'a4', name: 'ana_l' },
    { id: 'a5', name: '$(id)' },
    { id: 'a6', name: 'back`tick' },
    { id: 'a7', name: 'O"Brien' },
    { id: 'a8', name: "O'Brien" },
    { id: 'a9', name: 'name;cmd' },
    { id: 'aa', name: '-x' },
    { id: 'ab', name: '~user' },
    { id: 'ac', name: 'star*' },
    { id: 'ad', name: 'name:value' },
  ]
  
  const addrs = addresses(testCases)
  
  for (const person of testCases) {
    const addr = addrs.get(person.id)!
    const toValue = addr.to
    
    // Try to printf the value through sh - it should print itself unchanged
    // and not execute any commands or create files
    try {
      const result = execSync(`sh -c 'printf %s ${toValue}'`, {
        encoding: 'utf8',
        timeout: 1000,
      })
      
      // For id: values, the printed result should be the id: prefix + short id
      if (toValue.startsWith('id:')) {
        assert.equal(result, toValue, `id: value should print unchanged: ${toValue}`)
      } else {
        // For quoted names, the shell removes the quotes, so we compare with unquoted
        const unquoted = JSON.parse(toValue)
        assert.equal(result, unquoted, `quoted value should print the name: ${toValue}`)
      }
    } catch (e) {
      assert.fail(`Shell command failed for to value: ${toValue}`)
    }
  }
})
