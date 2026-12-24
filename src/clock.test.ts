import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkTime } from '../protocol/index'
import { TeamClock } from './clock'

const at = (hour: number) => `2026-01-01T${String(hour).padStart(2, '0')}:00:00.000Z`
const HOUR = 3_600_000

function setup(stored: string | null = null) {
  const w = { stored, count: 5_000, fails: false }
  const make = () => new TeamClock({ get: () => w.stored, put: async (t) => { if (w.fails) throw new Error('x'); w.stored = t } }, () => w.count)
  return { w, make, clock: make() }
}

test('no time to sign with before the first hello, then the time of the service and what was counted since', () => {
  const { w, clock } = setup()
  assert.deepEqual([clock.now(), clock.atLeast()], [null, null])
  clock.hello(at(10))
  w.count += HOUR
  assert.deepEqual([clock.now(), clock.atLeast()], [at(11), at(11)])
  assert.equal(checkTime(clock.now()!), at(11))
  assert.equal(w.stored, at(10))
})

test('it never goes back: with a new hello, a new connection or a restart', () => {
  const { w, clock, make } = setup()
  clock.hello(at(10))
  clock.hello(at(9))
  assert.equal(clock.now(), at(10))
  w.count += HOUR
  clock.hello(at(10))
  assert.equal(clock.now(), at(11))
  assert.equal(w.stored, at(11))
  const after = make()
  assert.equal(after.now(), null)
  assert.equal(after.atLeast(), at(11))
  w.count += HOUR
  assert.equal(after.atLeast(), at(12))
  after.hello(at(10))
  assert.deepEqual([after.now(), after.atLeast()], [at(12), at(12)])
  after.hello(at(15))
  assert.equal(after.now(), at(15))
})

test('a disk that refuses the time, or holds something else, stops nothing', async () => {
  const { w, clock } = setup('garbage')
  assert.equal(clock.atLeast(), null)
  w.fails = true
  clock.hello(at(10))
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(clock.now(), at(10))
})
