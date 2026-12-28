// A restore of the service, seen by the whole plugin and by its page (Spec 69 section 5.6).

import '../test-support/no-network'
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { waitsIn } from '../test-support/panel-reads'
import { acme, drafted, endWorlds, enter, member, quiet, sends, until, type Acme, type Orca } from '../test-support/acme-world'
import { invitation } from '../test-support/acme-computer'
import { restore } from '../test-support/acme-restore'
import { newMachine } from '../test-support/acme-team'
import { nonJsonPath } from '../test-support/orca-json'
import type { Service } from '../test-support/acme-plugin'
import { ServiceError } from './connection'
import type { Talk } from './requests'
import type { ChangeView, Press, View } from './view'

afterEach(endWorlds)

const FIVE_MINUTES = 5 * 60_000
const asks = async <T>(w: Orca, name: string, input: unknown = {}): Promise<T> => {
  const answer = await (w.worker.request as any)(name, input)
  assert.equal(nonJsonPath(answer), null, name)
  return answer as T
}
const view = (w: Orca) => asks<View>(w, 'cc.view')
const waits = (w: Orca) => waitsIn((name, input) => asks(w, name, input))
const notices = async (w: Orca) => (await view(w)).notices.map((n) => n.kind)

/** The service goes back to that record, and every connection is cut */
async function back(a: Acme, seq: number) {
  const r = await restore(a.g.service() as Service, seq)
  a.s.incarnation = r.incarnation
  a.s.drop()
  return { ...r, open: async (n = 0) => { await r.confirm(n); a.s.drop() }, r }
}
const ready = (w: Orca) => until(() => w.plugin.connection.line().state === 'ready')

test('while the team is restored: what is here can be read, the operator\u2019s line is an owner\u2019s, and it goes on after', async () => {
  const a = await acme()
  const w = await member(a)
  const m = await sends(a, w, { title: 'before' })
  await until(() => w.plugin.mail.item(m.id))
  const at = a.t.state
  const r = await back(a, at.seq)
  await until(async () => (await notices(w)).includes('restoring'))
  const v = await view(w)
  assert.deepEqual([v.screen, v.online, v.notices.map((n) => [n.kind, n.more])], ['team', false, [['restoring', null]]])
  assert.equal((await asks<{ items: unknown[] }>(w, 'cc.history', { words: 'before', before: null })).items.length, 1)
  await w.pass(60_000)
  assert.deepEqual(await notices(w), ['restoring'], 'and not that it is offline')
  await r.open()
  await until(async () => (await view(w)).online)
  assert.deepEqual(await notices(w), [])
  const later = await sends(a, w, { title: 'after' })
  await until(() => w.plugin.mail.item(later.id))
})

test('an offer that stopped is said, with the record that is here', async () => {
  const a = await acme()
  const w = await member(a)
  const seq = a.t.state.seq
  await a.t.join(a.ana, 'Dan', await newMachine())
  await w.plugin.mail.check()
  const { hash } = a.t.state
  const r = await back(a, seq)
  r.r.refuse = () => 'limit_reached'
  a.s.drop()
  await until(async () => (await notices(w)).includes('offer_stopped'))
  const [n, ...more] = (await view(w)).notices
  assert.deepEqual([n.more, more], [`For the operator: this computer has record ${seq + 2}, ${hash}`, []])
})

test('left out: the page says what the team lacks, the history opens, and the copy goes by a press', async () => {
  const a = await acme('Ana', ['Cora'])
  const w = await member(a)
  const m = await sends(a, w, { title: 'kept' })
  const seq = a.t.state.seq
  await a.t.remove(a.ana, { persons: [a.others[0].person] })
  await a.t.add('settings', a.ana, { retentionDays: 40 })
  await w.plugin.mail.check()
  const r = await back(a, seq)
  await r.open()
  await until(async () => (await view(w)).screen === 'gone')
  const { gone, projects, team } = await view(w)
  assert.deepEqual([gone!.how, gone!.copy, gone!.owner, projects, team], ['left_out', 'here', null, null, null])
  assert.deepEqual(gone!.lost!.map((c: ChangeView) => [c.type, c.text, c.by]), [['remove', 'Cora was removed', 'by Ana'], ['settings', 'Messages are now kept for 40 days', 'by Ana']])
  const asked = a.s.count('history')
  assert.equal((await asks<{ items: unknown[] }>(w, 'cc.history', { words: 'kept', before: null })).items.length, 1)
  assert.deepEqual((await asks<any>(w, 'cc.conversation', { id: m.conversation, count: 50, older: 1 })).say, null)
  assert.equal(a.s.count('history'), asked)
  // And after a restart, before the service says anything
  a.s.says = 'restoring'
  const again = await w.again()
  await until(async () => (await view(again)).screen === 'gone')
  const { gone: its } = await view(again)
  assert.equal(its!.how, 'left_out')
  a.s.says = null
  assert.deepEqual(await asks(again, 'cc.erase', { press: its!.press }), { ok: true })
  await until(async () => (await view(again)).screen === 'enter')
  await enter(a, again, 'Ben')
  assert.equal((await view(again)).screen, 'team')
})

test('left out with nothing but invitations: they are told there, and not in Changes', async () => {
  const a = await acme()
  const w = await member(a)
  const seq = a.t.state.seq
  const { id } = await invitation(a.g, a.ana)
  await a.t.keep(await a.t.signed('invite-revoked', a.ana, { invite: id }))
  await w.plugin.mail.check()
  assert.equal((await asks<{ items: ChangeView[] }>(w, 'cc.changes', { before: null })).items.some((c) => c.type.startsWith('invite')), false)
  const r = await back(a, seq)
  await r.open()
  await until(async () => (await view(w)).screen === 'gone')
  const { lost } = (await view(w)).gone!
  assert.deepEqual(lost!.map((c) => [c.seq, c.text, c.by]), [[seq + 1, 'An invitation was made', 'by Ana'], [seq + 2, 'An invitation was cancelled', 'by Ana']])
})

test('a computer that the restored service does not know keeps trying, and its copy goes only by a press', async () => {
  const a = await acme()
  const seq = a.t.state.seq
  const w = await member(a)
  const state = w.plugin.team.state()
  const r = await back(a, seq)
  await until(async () => (await notices(w)).includes('not_known'))
  const n = a.s.logins
  await w.pass(FIVE_MINUTES)
  await until(() => a.s.logins > n)
  await quiet()
  const v = await view(w)
  assert.deepEqual([v.screen, v.online, v.notices.length, w.plugin.team.state()], ['team', false, 1, state])
  await r.open()
  assert.deepEqual(await asks(w, 'cc.erase', { press: 'x' as Press }), { ok: false, say: 'This changed while you were looking. Read it again.', marked: null })
  assert.deepEqual(await asks(w, 'cc.erase', { press: v.notices[0].press }), { ok: true })
  assert.equal((await view(w)).screen, 'enter')
  await enter(a, w, 'Ben')
})

test('a service that says twice that it is restoring, before anything is asked', async () => {
  const a = await acme()
  const w = await member(a)
  a.s.says = 'restoring'
  a.s.drop()
  await until(async () => (await notices(w)).includes('restoring'))
  a.s.says = null
  await ready(w)
  await until(async () => (await notices(w)).length === 0)
})

test('a message that the service lost is above to be sent, in no other part, and leaves by its press', async () => {
  const a = await acme()
  const w = await member(a)
  const service = a.g.service() as Service
  const event = service.next() - 1
  const d = await drafted(w.plugin, a.ana.person, 'one', 'x')
  await w.plugin.outbox.press(d, 'x')
  await until(() => w.plugin.outbox.waiting().length === 0)
  const r = await restore(service, a.t.state.seq, event)
  a.s.incarnation = r.incarnation
  await r.confirm()
  a.s.drop()
  await until(async () => (await waits(w)).drafts.length === 1)
  const { projects, count } = await view(w)
  assert.equal((await waits(w)).drafts[0].why, 'Not delivered. The service lost it in a restore. Send it again if you still want to.')
  assert.deepEqual([projects!.none.map((r) => r.state), projects!.projects, projects!.other, projects!.leaving, count], [['send'], [], 0, [], 1])
  const history = async () => (await asks<{ items: { state: string }[] }>(w, 'cc.history', { words: '', before: null })).items.map((i) => i.state)
  assert.deepEqual(await history(), ['not delivered'])
  assert.equal(await w.plugin.outbox.press({ id: d.id }, 'x'), true)
  await until(() => w.plugin.outbox.waiting().length === 0)
  assert.deepEqual([(await waits(w)).drafts, await history(), a.s.count('send')], [[], ['sent'], 2])
})

test('two lost messages of one conversation, of two agents: each comes back with the name of the one that wrote it', async () => {
  const a = await acme()
  const w = await member(a)
  const service = a.g.service() as Service
  const event = service.next() - 1
  const from = (n: number, name: string) => ({ terminal: `term_${n}`, agent: 'claude', session: `s${n}`, tab: name, workspace: { id: `w${n}`, name: `acme-shop \u00b7 ${name}`, alone: name, project: { id: 'p:a', name: 'acme-shop' } } })
  const { plugin: p } = w
  const sent: string[] = []
  for (const [n, name] of [[1, 'FIRST'], [2, 'SECOND']] as const) {
    const before = sent[0] && p.mail.item(sent[0])
    const d = (await p.drafts.add({ to: a.ana.person, conversation: before ? before.conversation : null, inReplyTo: before ? before.id : null, title: before ? null : 'one', text: name, origin: from(n, name) })) as { id: string }
    await p.outbox.press(d, name)
    await until(() => p.outbox.waiting().length === 0 && p.mail.item(d.id) !== null)
    sent.push(d.id)
  }
  const r = await restore(service, a.t.state.seq, event)
  a.s.incarnation = r.incarnation
  await r.confirm()
  a.s.drop()
  await until(async () => p.outbox.back().length === 2)
  const { drafts, items } = await asks<Talk>(w, 'cc.conversation', { id: p.mail.item(sent[0])!.conversation, count: 50, older: 0 })
  assert.deepEqual(sent.map((id) => { const d = drafts.find((x) => x.id === id)!; return [d.agent, d.place] }), [['FIRST', 'FIRST'], ['SECOND', 'SECOND']])
  assert.deepEqual(sent.map((id) => items.find((x) => x.id === id)!.by?.agent), ['FIRST', 'SECOND'])
  // Only the second one's terminal is known as that of its message
  const [first, second] = sent.map((id) => p.outbox.back().find((b) => b.draft.id === id)!.draft.origin)
  assert.deepEqual([first.terminal, first.workspace?.project, second.terminal], [null, { id: 'p:a', name: 'acme-shop' }, 'term_2'])
  // Sent again, its answer is offered to nobody in advance, and no terminal is said to be closed
  assert.equal(await p.outbox.press({ id: sent[0] }, 'FIRST'), true)
  await until(() => p.outbox.waiting().length === 0 && p.outbox.back().length === 1)
  assert.equal(p.outbox.asker(p.mail.item(sent[0])!.conversation, sent[0]), null)
})

test('a lost message whose person then left is never said to be unsent, also after a Send that was refused', async () => {
  for (const [refused, why] of [[null, 'not_delivered'], ['limit_reached', 'refused']] as const) {
    const a = await acme('Ana', ['Cora'])
    const w = await member(a)
    const [cora] = a.others
    const service = a.g.service() as Service
    const event = service.next() - 1
    const d = await drafted(w.plugin, cora.person, 'one', 'x')
    await w.plugin.outbox.press(d, 'x')
    await until(() => w.plugin.outbox.waiting().length === 0)
    const r = await restore(service, a.t.state.seq, event)
    a.s.incarnation = r.incarnation
    await r.confirm()
    a.s.drop()
    await until(async () => (await waits(w)).drafts.length === 1)
    if (refused) {
      a.g.before = async (f: any) => { if (f.type === 'send') throw new ServiceError(refused) }
      await w.plugin.outbox.press({ id: d.id }, 'x')
      await until(() => w.plugin.outbox.back()[0]?.why === 'refused')
      assert.match((await waits(w)).drafts[0].why!, /^Not sent\. The service has no more room/)
    }
    await a.t.remove(a.ana, { persons: [cora.person] })
    a.s.drop()
    await until(async () => (await waits(w)).drafts[0].canSend === false)
    assert.deepEqual([w.plugin.outbox.back()[0].why, (await waits(w)).drafts[0].why],
      [why, 'Cora is no longer in the team, and the service lost this message in a restore. Copy what you need, then discard it.'])
  }
})
