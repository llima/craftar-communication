import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { button, fakePage, press, type, type FakeElement } from '../test-support/dom'
import { draw, h, type Kid } from './dom'
import { WAIT, setClockForTests } from './press'

let clock = 0
let body: FakeElement
beforeEach(() => {
  clock = 10_000
  setClockForTests(() => clock)
  const page = fakePage()
  ;(globalThis as any).document = page.document
  body = page.body
})
const show = (...kids: Kid[]) => draw(body as any, kids)
const pressed: string[] = []
const row = (id: string, target = id, more: object = {}) =>
  h('div', { key: id, class: 'card' }, h('p', {}, id), h('button', { press: { target, act: async () => { pressed.push(target) }, ...more } }, 'Do ' + id))
beforeEach(() => { pressed.length = 0 })
const settle = () => new Promise((r) => setTimeout(r, 0))

test('text is text: markup makes no element, in any place it is put', () => {
  const bad = '<img src=x onerror=alert(1)><b>x</b>'
  show(h('p', { title: bad, label: bad, class: 'm' }, bad), h('input', { value: bad, placeholder: bad }))
  assert.deepEqual(body.all.map((e) => e.tagName), ['P', 'INPUT'])
  assert.equal(body.textContent, bad)
  assert.throws(() => show(h('script', {}, 'x')))
  assert.throws(() => show(h('a', {}, 'x')))
})

test('a drawing keeps the elements that stay, with their field and their place', () => {
  const field = (id: string, value: string, fresh = '1') => h('textarea', { key: id, value, fresh })
  show(field('a', 'one'), field('b', 'two'), field('c', 'three'))
  const [a, b, c] = body.all
  type(b, 'mine')
  c.scrollTop = 40
  show(field('b', 'other'), field('c', 'three'), field('d', 'four'))
  assert.deepEqual([body.all[0] === b, body.all[1] === c, body.all.includes(a)], [true, true, false])
  assert.deepEqual([b.value, c.scrollTop, b.placed, c.placed], ['mine', 40, 1, 1])
  show(field('b', 'marked', '2'))
  assert.equal(b.value, 'marked')
})

test('a press waits 700 ms after its button shows up, gets another target or moves', async () => {
  const tries = async (words: string, ms: number) => { clock += ms; press(button(body, words)); await settle(); return pressed.splice(0) }
  show(row('one'), row('two'))
  assert.deepEqual(await tries('Do one', WAIT - 1), [])
  assert.deepEqual(await tries('Do one', 1), ['one'])
  // The same button, for another text
  show(row('one', 'one again'), row('two'))
  assert.deepEqual(await tries('Do one', WAIT - 1), [])
  assert.deepEqual(await tries('Do two', 0), ['two'])
  assert.deepEqual(await tries('Do one', 1), ['one again'])
  clock += WAIT
  // Only what moved waits again
  const two = button(body, 'Do two')
  body.all.forEach((e) => { e.addEventListener('none', () => {}) })
  const move = { get: () => (body.childNodes.length > 2 ? 90 : 0) }
  Object.defineProperty(two, 'top', move)
  show(row('one', 'one again'), row('two'), row('three'))
  assert.deepEqual(await tries('Do two', WAIT - 1), [])
  assert.deepEqual(await tries('Do one', 0), ['one again'])
  assert.deepEqual(await tries('Do two', 1), ['two'])
  // Drawn again with nothing changed: no new wait
  clock += WAIT
  show(row('one', 'one again'), row('two'), row('three'))
  assert.deepEqual(await tries('Do two', 0), ['two'])
})

test('only the person presses, and one press is one act', async () => {
  let end = () => {}
  let acts = 0
  show(h('button', { press: { target: 'x', act: () => (acts++, new Promise<void>((r) => { end = r })) } }, 'Send'))
  clock += WAIT
  const send = button(body, 'Send')
  press(send, { trusted: false })
  assert.equal(acts, 0)
  press(send)
  send.dispatch('click', true)
  assert.deepEqual([acts, send.disabled], [1, true])
  end()
  await settle()
  assert.equal(send.disabled, false)
  // The second click of a double one, right after the answer
  press(send)
  assert.equal(acts, 1)
  clock += WAIT
  press(send)
  assert.equal(acts, 2)
})

test('a press that fails leaves its button working', async () => {
  let acts = 0
  show(h('button', { press: { target: 'x', act: async () => { acts++; throw new Error('no') } } }, 'Send'))
  for (let i = 0; i < 2; i++) { clock += WAIT; press(button(body, 'Send')); await settle() }
  assert.equal(acts, 2)
})

test('a text that scrolls is read to its end first; another text, again', () => {
  const card = (target: string, text: string | null) => [text !== null && h('p', { key: 'text', read: 'd1' }, text), row('d1', target, { seen: 'd1' })]
  show(...card('one', null))
  const send = button(body, 'Do d1')
  assert.equal(send.disabled, true, 'no text yet')
  show(...card('one', 'long'))
  const text = body.all.find((e) => e.textContent === 'long')!
  Object.assign(text, { scrollHeight: 500, clientHeight: 190 })
  show(...card('two', 'long'))
  assert.equal(send.disabled, true)
  text.scrollTop = 300
  text.dispatch('scroll', true)
  assert.equal(send.disabled, true)
  text.scrollTop = 309
  text.dispatch('scroll', true)
  assert.equal(send.disabled, false)
  text.scrollTop = 0
  show(...card('two', 'long'))
  assert.equal(send.disabled, false, 'it was read')
  show(...card('three', 'long'))
  assert.equal(send.disabled, true)
})

test('a button that is off stays off', () => {
  show(h('button', { disabled: true, press: { target: 'x', act: async () => {} } }, 'Send'))
  assert.equal(button(body, 'Send').disabled, true)
  show(h('button', { press: { target: 'x', act: async () => {} } }, 'Send'))
  assert.equal(button(body, 'Send').disabled, false)
})
