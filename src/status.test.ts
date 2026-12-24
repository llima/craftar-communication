import assert from 'node:assert/strict'
import { test } from 'node:test'
import { item, Notices } from './status'

test('the item counts what waits for a press, and says when it is offline', () => {
  assert.deepEqual(item({ toSend: 0, toHand: 0, offline: false }), { text: 'Messages', tone: 'neutral', tooltip: 'Craftar Communication' })
  assert.deepEqual(item({ toSend: 2, toHand: 1, offline: false }), { text: '3', tone: 'accent', tooltip: 'Craftar Communication: 2 to send, 1 to hand over' })
  assert.deepEqual(item({ toSend: 0, toHand: 1, offline: true }), { text: '1', tone: 'warning', tooltip: 'Craftar Communication: 1 to hand over. Offline. Trying again on its own.' })
})

function notices() {
  const [shown, due] = [[] as string[], [] as { ms: number; run: () => void }[]]
  const n = new Notices((x) => shown.push(x.body), (ms, run) => void due.push({ ms, run }))
  return { n, shown, due, pass: () => due.splice(0).forEach((d) => d.run()) }
}
const PEOPLE = [{ id: 'aaaa1', name: 'Ana' }, { id: 'bbbb1', name: 'Ben' }, { id: 'cccc1', name: 'ben' }, { id: 'dddd1', name: '<b>D</b> & co' }, { id: 'eeee1', name: 'E\u202eve' }]

test('the first message is told at once, and those of the 5 seconds after it together', () => {
  const { n, shown, due, pass } = notices()
  for (let i = 0; i < 4; i++) n.came('aaaa1', PEOPLE)
  assert.deepEqual([shown, due.map((d) => d.ms)], [['Ana sent you a message'], [5_000]])
  pass()
  assert.deepEqual(shown.splice(0), ['Ana sent you a message', '3 new messages'])
  n.came('aaaa1', PEOPLE)
  assert.deepEqual(shown, [], 'the group opened 5 seconds of its own')
  pass()
  assert.deepEqual(shown.splice(0), ['Ana sent you a message'])
  pass()
  pass()
  n.came('aaaa1', PEOPLE)
  assert.deepEqual(shown, ['Ana sent you a message'], 'nothing came for a while, so this one is told at once')
})

test('a name is shown with its marks and its short id, and never as markup', () => {
  for (const [id, body] of [['bbbb1', 'Ben \u00b7 bbbb'], ['cccc1', 'ben \u00b7 cccc']]) {
    const { n, shown } = notices()
    n.came(id, PEOPLE)
    assert.deepEqual(shown, [body + ' sent you a message'])
  }
  const a = notices()
  a.n.came('dddd1', PEOPLE)
  assert.match(a.shown[0], /^&lt;b&gt;D&lt;\/b&gt; &amp; co/)
  const b = notices()
  b.n.came('eeee1', PEOPLE)
  assert.ok(!b.shown[0].includes('\u202e') && b.shown[0].includes('202E'))
  const c = notices()
  c.n.came('nobody', PEOPLE)
  assert.deepEqual(c.shown, [])
})
