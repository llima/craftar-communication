import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Table, Draft, Origin } from './drafts'

// Tests for drafts.ts - written before implementation to show failing first

// ----- Helper: in-memory table -----

function memoryTable<T>(): Table<T> & { data: Map<string, T> } {
  const data = new Map<string, T>()
  return {
    data,
    get(id: string): T | null {
      return data.get(id) ?? null
    },
    all(): T[] {
      return [...data.values()]
    },
    async put(id: string, value: T): Promise<void> {
      data.set(id, value)
    },
    async remove(id: string): Promise<void> {
      data.delete(id)
    },
  }
}

function makeOrigin(): Origin {
  return {
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    tab: 'tab1',
    workspace: { id: 'ws1', name: 'My Workspace' },
  }
}

// ----- Drafts.add tests -----

test('Drafts.add creates a draft with a base64url id of 16 random bytes', async () => {
  const { Drafts } = await import('./drafts')

  const table = memoryTable<Draft>()
  const now = () => 1000000

  const drafts = new Drafts(table, now)
  const result = await drafts.add({
    to: 'person1',
    conversation: null,
    inReplyTo: null,
    title: 'Test Title',
    text: 'Test message',
    origin: makeOrigin(),
  })

  assert.ok(result !== 'full', 'should create a draft')
  // base64url of 16 bytes = 22 characters (no padding)
  assert.match(result.id, /^[A-Za-z0-9_-]{22}$/, 'id should be base64url of 16 random bytes')
  assert.equal(result.to, 'person1')
  assert.equal(result.title, 'Test Title')
  assert.equal(result.text, 'Test message')
  assert.equal(result.at, 1000000)
})

test('Drafts.add accepts up to 20 drafts', async () => {
  const { Drafts } = await import('./drafts')

  const table = memoryTable<Draft>()
  const now = () => 1000000

  const drafts = new Drafts(table, now)

  for (let i = 0; i < 20; i++) {
    const result = await drafts.add({
      to: `person${i}`,
      conversation: null,
      inReplyTo: null,
      title: `Title ${i}`,
      text: `Message ${i}`,
      origin: makeOrigin(),
    })
    assert.ok(result !== 'full', `should accept draft ${i + 1}`)
  }

  assert.equal(drafts.all().length, 20, 'should have 20 drafts')
})

test('Drafts.add returns full for the 21st draft', async () => {
  const { Drafts } = await import('./drafts')

  const table = memoryTable<Draft>()
  const now = () => 1000000

  const drafts = new Drafts(table, now)

  for (let i = 0; i < 20; i++) {
    await drafts.add({
      to: `person${i}`,
      conversation: null,
      inReplyTo: null,
      title: `Title ${i}`,
      text: `Message ${i}`,
      origin: makeOrigin(),
    })
  }

  const result = await drafts.add({
    to: 'person21',
    conversation: null,
    inReplyTo: null,
    title: 'Title 21',
    text: 'Message 21',
    origin: makeOrigin(),
  })

  assert.equal(result, 'full', 'should refuse the 21st draft')
})

// ----- Drafts.back tests -----

test('Drafts.back accepts a draft that returns from sending regardless of count', async () => {
  const { Drafts } = await import('./drafts')

  const table = memoryTable<Draft>()
  const now = () => 1000000

  const drafts = new Drafts(table, now)

  // Fill up to 20
  for (let i = 0; i < 20; i++) {
    await drafts.add({
      to: `person${i}`,
      conversation: null,
      inReplyTo: null,
      title: `Title ${i}`,
      text: `Message ${i}`,
      origin: makeOrigin(),
    })
  }

  // back() should still work
  const returnedDraft: Draft = {
    id: 'returned_draft_id_abc',
    to: 'personX',
    conversation: null,
    inReplyTo: null,
    title: 'Returned Title',
    text: 'Returned message',
    origin: makeOrigin(),
    at: 2000000,
  }

  await drafts.back(returnedDraft)

  assert.equal(drafts.all().length, 21, 'back should accept a draft even at 20')
  assert.ok(drafts.get('returned_draft_id_abc'), 'returned draft should be retrievable')
})

// ----- Drafts.get tests -----

test('Drafts.get returns null for unknown id', async () => {
  const { Drafts } = await import('./drafts')

  const table = memoryTable<Draft>()
  const now = () => 1000000

  const drafts = new Drafts(table, now)

  assert.equal(drafts.get('nonexistent'), null)
})

test('Drafts.get returns the draft for known id', async () => {
  const { Drafts } = await import('./drafts')

  const table = memoryTable<Draft>()
  const now = () => 1000000

  const drafts = new Drafts(table, now)
  const result = await drafts.add({
    to: 'person1',
    conversation: null,
    inReplyTo: null,
    title: 'Test Title',
    text: 'Test message',
    origin: makeOrigin(),
  })

  assert.ok(result !== 'full')
  const retrieved = drafts.get(result.id)
  assert.equal(retrieved?.id, result.id)
  assert.equal(retrieved?.to, 'person1')
})

// ----- Drafts.all tests -----

test('Drafts.all returns all drafts', async () => {
  const { Drafts } = await import('./drafts')

  const table = memoryTable<Draft>()
  const now = () => 1000000

  const drafts = new Drafts(table, now)

  await drafts.add({
    to: 'person1',
    conversation: null,
    inReplyTo: null,
    title: 'Title 1',
    text: 'Message 1',
    origin: makeOrigin(),
  })

  await drafts.add({
    to: 'person2',
    conversation: null,
    inReplyTo: null,
    title: 'Title 2',
    text: 'Message 2',
    origin: makeOrigin(),
  })

  const all = drafts.all()
  assert.equal(all.length, 2)
})

// ----- Drafts.discard tests -----

test('Drafts.discard removes a draft', async () => {
  const { Drafts } = await import('./drafts')

  const table = memoryTable<Draft>()
  const now = () => 1000000

  const drafts = new Drafts(table, now)
  const result = await drafts.add({
    to: 'person1',
    conversation: null,
    inReplyTo: null,
    title: 'Test Title',
    text: 'Test message',
    origin: makeOrigin(),
  })

  assert.ok(result !== 'full')
  await drafts.discard(result.id)

  assert.equal(drafts.get(result.id), null)
  assert.equal(drafts.all().length, 0)
})

// ----- readInput tests -----

test('readInput parses titled input with title, blank line, and text', async () => {
  const { readInput } = await import('./drafts')

  const input = new TextEncoder().encode('My Title\n\nThis is the message body.')
  const result = readInput(input, true)

  assert.ok(!('refuse' in result), 'should not refuse')
  assert.equal(result.title, 'My Title')
  assert.equal(result.text, 'This is the message body.')
})

test('readInput parses untitled input as text only', async () => {
  const { readInput } = await import('./drafts')

  const input = new TextEncoder().encode('This is the message body.')
  const result = readInput(input, false)

  assert.ok(!('refuse' in result), 'should not refuse')
  assert.equal(result.title, null)
  assert.equal(result.text, 'This is the message body.')
})

test('readInput converts CRLF to LF', async () => {
  const { readInput } = await import('./drafts')

  const input = new TextEncoder().encode('Line 1\r\nLine 2\r\nLine 3')
  const result = readInput(input, false)

  assert.ok(!('refuse' in result), 'should not refuse')
  assert.equal(result.text, 'Line 1\nLine 2\nLine 3')
})

test('readInput drops one final newline', async () => {
  const { readInput } = await import('./drafts')

  const input = new TextEncoder().encode('The message\n')
  const result = readInput(input, false)

  assert.ok(!('refuse' in result), 'should not refuse')
  assert.equal(result.text, 'The message')
})

test('readInput drops one final CRLF', async () => {
  const { readInput } = await import('./drafts')

  const input = new TextEncoder().encode('The message\r\n')
  const result = readInput(input, false)

  assert.ok(!('refuse' in result), 'should not refuse')
  assert.equal(result.text, 'The message')
})

test('readInput refuses empty text with bad_text', async () => {
  const { readInput } = await import('./drafts')

  const input = new TextEncoder().encode('')
  const result = readInput(input, false)

  assert.ok('refuse' in result, 'should refuse')
  assert.equal(result.refuse, 'bad_text')
})

test('readInput refuses invalid UTF-8 with bad_text', async () => {
  const { readInput } = await import('./drafts')

  // Invalid UTF-8 sequence
  const input = new Uint8Array([0xff, 0xfe, 0x00, 0x01])
  const result = readInput(input, false)

  assert.ok('refuse' in result, 'should refuse')
  assert.equal(result.refuse, 'bad_text')
})

test('readInput refuses text with control characters with bad_text', async () => {
  const { readInput } = await import('./drafts')

  // Text with a control character (not newline or tab)
  const input = new TextEncoder().encode('Hello\x00World')
  const result = readInput(input, false)

  assert.ok('refuse' in result, 'should refuse')
  assert.equal(result.refuse, 'bad_text')
})

test('readInput refuses text longer than 32768 bytes with too_long', async () => {
  const { readInput } = await import('./drafts')

  // 32769 bytes
  const input = new TextEncoder().encode('a'.repeat(32769))
  const result = readInput(input, false)

  assert.ok('refuse' in result, 'should refuse')
  assert.equal(result.refuse, 'too_long')
})

test('readInput refuses titled input with empty title with bad_title', async () => {
  const { readInput } = await import('./drafts')

  const input = new TextEncoder().encode('\n\nMessage body')
  const result = readInput(input, true)

  assert.ok('refuse' in result, 'should refuse')
  assert.equal(result.refuse, 'bad_title')
})

test('readInput refuses titled input with title longer than 200 characters with bad_title', async () => {
  const { readInput } = await import('./drafts')

  const longTitle = 'a'.repeat(201)
  const input = new TextEncoder().encode(`${longTitle}\n\nMessage body`)
  const result = readInput(input, true)

  assert.ok('refuse' in result, 'should refuse')
  assert.equal(result.refuse, 'bad_title')
})

test('readInput refuses titled input with tab in title with bad_title', async () => {
  const { readInput } = await import('./drafts')

  const input = new TextEncoder().encode('Title\twith\ttabs\n\nMessage body')
  const result = readInput(input, true)

  assert.ok('refuse' in result, 'should refuse')
  assert.equal(result.refuse, 'bad_title')
})

test('readInput refuses titled input without blank second line with no_blank', async () => {
  const { readInput } = await import('./drafts')

  const input = new TextEncoder().encode('Title\nNot blank\nMessage body')
  const result = readInput(input, true)

  assert.ok('refuse' in result, 'should refuse')
  assert.equal(result.refuse, 'no_blank')
})

test('readInput accepts titled input with only title and blank line (empty message)', async () => {
  const { readInput } = await import('./drafts')

  // Title, blank line, and minimal message
  const input = new TextEncoder().encode('Title\n\na')
  const result = readInput(input, true)

  assert.ok(!('refuse' in result), 'should not refuse')
  assert.equal(result.title, 'Title')
  assert.equal(result.text, 'a')
})
