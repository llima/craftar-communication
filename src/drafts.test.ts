import { test } from 'node:test'
import assert from 'node:assert/strict'
import { utf8 } from '../protocol/bytes'
import type { Origin, Table } from './deliveries'
import { Drafts, readInput, type Draft } from './drafts'

const origin: Origin = { terminal: 't1', agent: 'claude', session: 's1', tab: 'acme', workspace: { id: 'w1', name: 'acme' } }
const plain: Omit<Draft, 'id' | 'at'> = { to: 'ben0', conversation: null, inReplyTo: null, title: 'a title', text: 'the text', origin }

function setup() {
  const data = new Map<string, Draft>()
  const table: Table<Draft> = {
    get: (id) => data.get(id) ?? null,
    all: () => [...data.values()],
    put: async (id, v) => void data.set(id, v),
    remove: async (id) => void data.delete(id),
  }
  return new Drafts(table, () => 7)
}

test('a draft gets an id of 16 bytes and the time', async () => {
  const drafts = setup()
  const d = (await drafts.add(plain)) as Draft
  assert.match(d.id, /^[A-Za-z0-9_-]{22}$/)
  assert.deepEqual(drafts.get(d.id), { ...plain, id: d.id, at: 7 })
  assert.notEqual(((await drafts.add(plain)) as Draft).id, d.id)
  await drafts.discard(d.id)
  assert.equal(drafts.get(d.id), null)
  assert.equal(drafts.all().length, 1)
})

test('the 21st is refused, also when asked at once; one that returns from sending never is', async () => {
  const drafts = setup()
  const made = await Promise.all(Array.from({ length: 21 }, () => drafts.add(plain)))
  assert.deepEqual(made.map((d) => d === 'full'), [...Array(20).fill(false), true])
  await drafts.back({ ...plain, id: 'returned', at: 1 })
  assert.equal(drafts.all().length, 21)
  assert.equal(drafts.get('returned')?.at, 1)
})

const long = '\u00e9'.repeat(16_384) // 32,768 bytes
const READS: [string, string, boolean, ReturnType<typeof readInput>][] = [
  ['title, empty line, text', 'title\n\none\n\ntwo', true, { title: 'title', text: 'one\n\ntwo' }],
  ['no title in an answer', 'title\n\none', false, { title: null, text: 'title\n\none' }],
  ['CRLF as LF', 'title\r\n\r\none\r\ntwo\r\n', true, { title: 'title', text: 'one\ntwo' }],
  ['one final newline dropped, not two', 'one\n\n', false, { title: null, text: 'one\n' }],
  ['exactly 32,768 bytes', long, false, { title: null, text: long }],
  ['exactly 32,768 bytes after a title', 'title\n\n' + long + '\n', true, { title: 'title', text: long }],
  ['one byte more', long + 'a', false, { refuse: 'too_long' }],
  ['one byte more after a title', 'title\n\n' + long + 'a', true, { refuse: 'too_long' }],
  ['empty', '', false, { refuse: 'bad_text' }],
  ['only a newline', '\n', false, { refuse: 'bad_text' }],
  ['a control character', 'a\u0007', false, { refuse: 'bad_text' }],
  ['a lone carriage return', 'a\rb', false, { refuse: 'bad_text' }],
  ['a title and nothing else', 'title', true, { refuse: 'bad_text' }],
  ['a title and an empty line', 'title\n\n', true, { refuse: 'bad_text' }],
  ['nothing at all, titled', '', true, { refuse: 'bad_title' }],
  ['an empty title', '\n\ntext', true, { refuse: 'bad_title' }],
  ['a tab in the title', 'a\tb\n\ntext', true, { refuse: 'bad_title' }],
  ['a title of 200 characters', 'a'.repeat(200) + '\n\nx', true, { title: 'a'.repeat(200), text: 'x' }],
  ['a title of 201 characters', 'a'.repeat(201) + '\n\nx', true, { refuse: 'bad_title' }],
  ['a second line that is not empty', 'title\ntext', true, { refuse: 'no_blank' }],
  ['a second line with a space', 'title\n \ntext', true, { refuse: 'no_blank' }],
]
for (const [name, written, titled, result] of READS) {
  test(`readInput, ${name}`, () => assert.deepEqual(readInput(utf8(written), titled), result))
}

test('readInput, bytes that are not UTF-8, and a mark of byte order that is kept', () => {
  assert.deepEqual(readInput(Uint8Array.of(0x61, 0xff), false), { refuse: 'bad_text' })
  assert.deepEqual(readInput(Uint8Array.of(0xef, 0xbb, 0xbf, 0x61), false), { title: null, text: '\ufeffa' })
})
