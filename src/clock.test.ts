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
  assert.equal(w.stored, at(11))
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

test('what was counted is kept too, so a restart loses ten minutes at most', () => {
  const { w, clock, make } = setup()
  clock.hello(at(10))
  w.count += HOUR
  clock.now()
  w.count += HOUR + 9 * 60_000
  clock.atLeast()
  w.count += 9 * 60_000
  clock.atLeast()
  assert.ok(Date.parse(w.stored!) >= Date.parse(at(12)) + 9 * 60_000, w.stored!)
  assert.ok(Date.parse(make().atLeast()!) >= Date.parse(at(12)) + 9 * 60_000)
  const stored = w.stored
  w.count += 30_000
  clock.atLeast()
  assert.equal(w.stored, stored, 'not at each look')
})

test('a disk that can not be read is no time, and one at the end of time is still written as a time', () => {
  const broken = new TeamClock({ get: () => { throw new Error('x') }, put: async () => {} }, () => 0)
  assert.equal(broken.atLeast(), null)
  broken.hello(at(10))
  assert.equal(broken.now(), at(10))
  const { w, clock } = setup()
  clock.hello('9999-12-31T23:59:59.999Z')
  w.count += HOUR + 0.5
  assert.equal(checkTime(clock.now()!), '9999-12-31T23:59:59.999Z')
})

test('a time far beyond this computer\'s own serves to sign, and erases nothing, then or after a restart', () => {
  const w = { stored: null as string | null }
  const make = () => new TeamClock({ get: () => w.stored, put: async (t) => { w.stored = t } }, () => 0, () => Date.parse(at(10)))
  const clock = make()
  clock.hello('2027-01-01T00:00:00.000Z')
  assert.deepEqual([clock.now(), clock.atLeast()], ['2027-01-01T00:00:00.000Z', '2026-01-02T10:00:00.000Z'])
  clock.hello(at(11))
  assert.deepEqual([clock.now(), clock.atLeast(), make().atLeast()], ['2026-01-02T10:00:00.000Z', '2026-01-02T10:00:00.000Z', '2026-01-02T10:00:00.000Z'])
})
