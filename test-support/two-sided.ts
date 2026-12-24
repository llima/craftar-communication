// The scenario of two-sided.mjs, which copies it to be a test. Each step is a line, and the first difference ends it.

import assert from 'node:assert/strict'
import { connect, createServer, type Socket } from 'node:net'
import { afterEach, test } from 'node:test'
import { deliveryOf, drafted, endWorlds, hands, orca, program, setUp, until, type Orca } from '../test-support/acme-world'
import type { Act } from './changes'
import { setServiceForTests } from './service'

afterEach(endWorlds)
const { ACME_SERVER = '', ACME_CODE = '', ACME_DESK = '' } = process.env
const agreed = (what: string) => console.log('agreed: ' + what)

/** Between the plugins and the server, to cut one write before or after the server has it */
async function wire(port: number) {
  const w = { cut: null as 'before' | 'after' | null, down: false, all: new Set<Socket>() }
  const door = createServer((mine) => {
    if (w.down) return void mine.destroy()
    const its = connect(port, '127.0.0.1')
    const end = () => (mine.destroy(), its.destroy(), w.all.delete(mine))
    w.all.add(mine)
    for (const s of [mine, its]) s.on('error', end).on('close', end)
    let waits = false
    mine.on('data', (d) => {
      if (w.cut === 'before') return void ((w.cut = null), end())
      if (w.cut === 'after') (w.cut = null), (waits = true)
      its.write(d)
    })
    its.on('data', (d) => (waits ? end() : mine.write(d)))
  })
  await new Promise<void>((done) => door.listen(0, '127.0.0.1', done))
  return Object.assign(w, { url: `ws://127.0.0.1:${(door.address() as { port: number }).port}`, close: () => { for (const s of w.all) s.destroy(); door.close() } })
}

/** What tells whether that plugin lost its connection since */
function falls(w: Orca): () => boolean {
  let fell = false
  w.plugin.onChange(() => { if (w.plugin.connection.line().state !== 'ready') fell = true })
  return () => fell
}
const ready = (w: Orca) => until(() => w.plugin.connection.line().state === 'ready' && !w.plugin.entering.waiting(), 'ready')
const press = (w: Orca, act: Act, target: string | null = null, more = {}) => w.plugin.changes.press({ act, target, seen: w.plugin.changes.view(act, target), ...more })
const person = (w: Orca, name: string) => w.plugin.team.state()!.persons.find((p) => p.name === name && p.to === null)!.id
async function code(w: Orca, act: 'invite' | 'computer', target: string | null = null): Promise<string> {
  const { invite } = await press(w, act, target)
  return w.plugin.changes.code(invite!)!.code
}
const joins = (w: Orca, code: string, name: string | null, label: string) => w.plugin.join({ code, name, label })
async function writes(w: Orca, to: string, title: string, text: string): Promise<string> {
  const d = await drafted(w.plugin, person(w, to), title, text)
  assert.equal(await w.plugin.outbox.press(d, text), true)
  return d.id
}
async function has(w: Orca, title: string, text: string): Promise<string> {
  let id = ''
  await until(async () => {
    for (const i of w.plugin.mail.all()) {
      const c = await w.plugin.mail.content(i.id)
      if (c?.title === title && c.text === text) id = i.id
    }
    return id
  }, 'has ' + title)
  assert.equal(w.plugin.mail.all().filter((i) => i.id === id).length, 1)
  return id
}

test('two sides', async () => {
  const net = await wire(Number(new URL(ACME_SERVER).port))
  try {
    setServiceForTests(net.url)
    let ana = await orca()
    let ben = await orca()
    assert.equal(await ana.plugin.create({ code: ACME_CODE, teamName: 'acme', name: 'Ana', label: 'Computer 1' }), 'in')
    await ready(ana)
    const recovery = ana.plugin.recovery.pending()!
    await ana.plugin.recovery.saved(recovery)
    agreed('a team is made')

    assert.equal(await joins(ben, await code(ana, 'invite'), 'Ben', 'Computer 1'), 'in')
    await ready(ben)
    await until(() => ana.plugin.team.state()!.persons.length === 2)
    agreed('a person joins by an invitation')

    await setUp(ben)
    await writes(ana, 'Ben', 'question', 'Which port?')
    const asked = await has(ben, 'question', 'Which port?')
    await hands(ben, asked)
    const read = await program(ben, ['read', deliveryOf(ben)])
    assert.ok(read.out.includes('Which port?'), read.err)
    assert.equal((await program(ben, ['reply', deliveryOf(ben), '--stdin'], 'The usual one\n')).exit, 0)
    const reply = ben.plugin.drafts.all().find((d) => d.inReplyTo === asked)!
    assert.equal(await ben.plugin.outbox.press(reply, reply.text), true)
    await until(() => ana.plugin.mail.conversation(ana.plugin.mail.item(asked)!.conversation).length === 2)
    agreed('a question and its answer, through the agent’s program')

    for (const cut of ['before', 'after'] as const) {
      const fell = falls(ana)
      net.cut = cut
      await writes(ana, 'Ben', 'cut ' + cut, 'once')
      await has(ben, 'cut ' + cut, 'once')
      await until(() => ana.plugin.outbox.waiting().length === 0 && ana.plugin.connection.line().state === 'ready')
      assert.ok(net.cut === null && fell(), 'it was cut')
      assert.equal(ana.plugin.outbox.back().length, 0)
      const seen = await Promise.all(ben.plugin.mail.all().map(async (i) => (await ben.plugin.mail.content(i.id))?.title))
      assert.equal(seen.filter((t) => t === 'cut ' + cut).length, 1)
      agreed(`a message whose connection is cut ${cut} the server has it arrives once`)
    }
    await ready(ben)
    const fell = falls(ana)
    net.cut = 'after'
    await press(ana, 'owner', person(ana, 'Ben'))
    await until(() => ana.plugin.changes.waiting() === null && ben.plugin.team.state()!.persons.find((p) => p.name === 'Ben')!.role === 'owner')
    assert.ok(net.cut === null && fell(), 'it was cut')
    agreed('a change cut after the server has it is made once')

    const cat = await orca()
    assert.equal(await joins(cat, await code(ana, 'invite'), 'Cat', 'Computer 1'), 'in')
    await ready(cat)
    await ready(ana)
    await ben.stop()
    const gone = await writes(ana, 'Ben', 'gone', 'erased while Ben is away')
    await writes(ana, 'Ben', 'missed', 'while you were away')
    await until(() => ana.plugin.outbox.waiting().length === 0)
    assert.equal((await press(ana, 'delete-message', gone)).done, true)
    assert.equal((await press(ana, 'delete-message', asked)).done, true)
    assert.equal((await press(ana, 'remove', person(ana, 'Cat'))).done, true)
    await until(() => cat.plugin.connection.line().state === 'off' && cat.plugin.team.gone()?.how === 'removed')
    ben = await ben.again()
    await ready(ben)
    await has(ben, 'missed', 'while you were away')
    assert.deepEqual([ben.plugin.mail.item(gone), ben.plugin.mail.item(asked)], [null, null])
    assert.equal(ben.plugin.team.state()!.persons.find((p) => p.name === 'Cat')!.to !== null, true)
    await writes(ben, 'Ana', 'after', 'under the new key')
    await has(ana, 'after', 'under the new key')
    agreed('a message, a deletion and a removal while one was away')

    const second = await orca()
    assert.equal(await joins(second, await code(ana, 'computer', person(ana, 'Ana')), null, 'Computer 2'), 'in')
    await ready(second)
    while ((await second.plugin.mail.older(null)).more);
    await has(second, 'missed', 'while you were away')
    await has(second, 'after', 'under the new key')
    agreed('a second computer has the history, with the keys of before')

    const back = await orca()
    const { code: owner } = (await (await fetch(ACME_DESK + encodeURIComponent('owner ' + ana.plugin.vault.secret().team!))).json()) as { code: string }
    const latest = ana.plugin.recovery.pending() ?? recovery
    assert.equal(await back.plugin.recover({ code: owner, recovery: latest, label: 'Computer 3', person: person(ana, 'Ana') }), 'in')
    await ready(back)
    while ((await back.plugin.mail.older(null)).more);
    await has(back, 'missed', 'while you were away')
    // Their other computers are out by the same record, and keep what they had
    for (const w of [ana, second]) await until(() => w.plugin.team.gone()?.how === 'removed' && w.plugin.connection.line().state === 'off', 'out')
    await has(second, 'after', 'under the new key')
    await ready(ben)
    await writes(back, 'Ben', 'back', 'from the new computer')
    await has(ben, 'back', 'from the new computer')
    agreed('an owner is back by the recovery code, and their other computers are out')

    await press(back, 'delete-team')
    for (const w of [ben, back]) await until(() => !w.plugin.entering.inTeam() && w.plugin.connection.line().state === 'off', 'erased')
    assert.ok(ana.plugin.team.state() && ana.plugin.mail.all().length > 0)
    agreed('the team is deleted, with the copy of whoever was in it')
  } finally {
    net.close()
  }
})
