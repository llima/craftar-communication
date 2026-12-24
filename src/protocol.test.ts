import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cases } from '../protocol/vectors/runner'

const thisDir = dirname(fileURLToPath(import.meta.url))
const vectorDir = join(thisDir, '..', 'protocol', 'vectors')

function load(file: string): unknown {
  const path = join(vectorDir, file)
  return JSON.parse(readFileSync(path, 'utf8'))
}

const allCases = cases(load)

// Count the total cases in each JSON file to verify we loaded them all
const files = ['encoding.json', 'keys.json', 'codes.json', 'log.json', 'message.json', 'frames.json']
let expectedCount = 0
for (const file of files) {
  const data = load(file) as { cases: unknown[] }
  expectedCount += data.cases.length
}

test('vector count matches', () => {
  assert.equal(allCases.length, expectedCount)
  assert.ok(allCases.length > 0, 'must have at least one case')
})

for (const c of allCases) {
  test(`${c.file}: ${c.name}`, async () => {
    await c.run()
  })
}
