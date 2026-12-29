import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { HostApi } from 'orca/host'
import { coordinatorNames, listProjects, listRows, look, offReason, origin } from './coordinators'

type Agent = { terminalId: string | null; title?: string | null; agent: string | null; state: string; stateStartedAt?: number; sessionId?: string | null }
type Space = { id: string; name?: string; project?: string | null; projectId?: string | null; kind?: string; hostId?: string | null; path?: string; terminals?: { id: string; title?: string }[]; agents?: Agent[]; cut?: boolean }
type Fail = (method: string, workspace: string | undefined, n: number) => unknown

function orca(spaces: Space[], more: { cut?: boolean; fail?: Fail } = {}) {
  const calls: string[] = []
  let now = 0
  let most = 0
  const call = async (method: string, params?: { workspaceId?: string }) => {
    const asked = `${method} ${params?.workspaceId ?? ''}`.trim()
    calls.push(asked)
    // Counted now: another call may be the last one after the wait
    const n = calls.filter((c) => c === asked).length
    most = Math.max(most, ++now)
    await new Promise((r) => setTimeout(r, 1))
    now--
    const failed = await more.fail?.(method, params?.workspaceId, n)
    if (failed) throw failed
    if (method === 'workspace.list')
      return { truncated: more.cut ?? false, workspaces: spaces.map((s) => ({ id: s.id, name: s.name ?? s.id, kind: s.kind ?? 'worktree', project: s.project === undefined ? (s.name ?? s.id) : s.project, ...(s.projectId !== undefined && { projectId: s.projectId }), hostId: s.hostId === undefined ? 'local' : s.hostId, path: s.path ?? '/acme' })) }
    const s = spaces.find((x) => x.id === params?.workspaceId)
    if (!s) throw new Error('no workspace')
    if (method === 'terminal.list') return { terminals: s.terminals ?? [], truncated: s.cut ?? false }
    return { agents: (s.agents ?? []).map((a) => ({ title: null, stateStartedAt: 5, sessionId: null, ...a })) }
  }
  return { host: { call, has: () => true } as unknown as HostApi<'worker'>, calls, most: () => most }
}
const HERE = () => true
const agent = (terminalId: string, state = 'done', more: Partial<Agent> = {}): Agent => ({ terminalId, agent: 'claude', state, ...more })

test('coordinators first, then the others, each with its state', async () => {
  const { host } = orca([
    { id: 'w1', name: 'acme', terminals: [{ id: 't1', title: 'worker' }, { id: 't2', title: '  coordenador acme' }, { id: 't3', title: 'build' }], agents: [agent('t1', 'working', { sessionId: 's1', stateStartedAt: 7 }), agent('t2')] },
    { id: 'w2', terminals: [{ id: 't4', title: 'Coordinator' }, { id: 't5', title: 'ask' }, { id: 't6', title: 'wait' }], agents: [agent('t4', 'done', { agent: 'codex' }), agent('t5', 'blocked'), agent('t6', 'waiting')] },
  ])
  const { rows, cut } = await listRows(host, ['COORDINATOR', 'COORDENADOR'], HERE)
  assert.equal(cut, false)
  assert.deepEqual(rows.map((r) => [r.terminal, r.agent, r.state, r.coordinator]), [
    ['t2', 'claude', 'idle', true], ['t4', 'codex', 'idle', true], ['t1', 'claude', 'working', false], ['t5', 'claude', 'waits', false], ['t6', 'claude', 'waits', false],
  ])
  assert.deepEqual(rows[2], { terminal: 't1', workspace: { id: 'w1', name: 'acme', alone: 'acme', project: { id: 'w:w1', name: 'acme' } }, title: 'worker', agent: 'claude', session: 's1', state: 'working', since: 7, coordinator: false, showSince: false })
})

test('only workspaces of this computer', async () => {
  const at = (id: string, hostId: string | null, path = '/here'): Space => ({ id, hostId, path, terminals: [{ id: 't' + id }], agents: [agent('t' + id)] })
  const { host, calls } = orca([at('1', 'local'), at('2', null), at('3', null, '/away'), at('4', 'ssh:acme'), at('5', 'runtime:x')])
  const { rows } = await listRows(host, [], (path) => path === '/here')
  assert.deepEqual(rows.map((r) => r.terminal), ['t1', 't2'])
  assert.ok(!calls.some((c) => /[345]$/.test(c)))
})

test('one with no state is a row only when its tab is a coordinator; no kind, or no terminal', async () => {
  const { host } = orca([{ id: 'w', terminals: [{ id: 't1', title: 'COORDINATOR x' }, { id: 't2', title: 'shell' }, { id: 't3' }], agents: [agent('t3', 'done', { agent: null }), { ...agent('x'), terminalId: null }, agent('closed')] }])
  const { rows } = await listRows(host, ['coordinator'], HERE)
  assert.deepEqual(rows.map((r) => [r.terminal, r.agent, r.state, r.since]), [['t1', '', 'none', null], ['t3', '', 'none', 5]])
})

test('the setting: names apart by commas, and none left puts nobody first', async () => {
  assert.deepEqual(coordinatorNames('COORDINATOR, COORDENADOR'), ['COORDINATOR', 'COORDENADOR'])
  assert.deepEqual(coordinatorNames(' , '), [])
  const { host } = orca([{ id: 'w', terminals: [{ id: 't1', title: 'any' }, { id: 't2', title: '' }], agents: [agent('t1')] }])
  for (const names of [[], ['', ' ']]) assert.deepEqual((await listRows(host, names, HERE)).rows.map((r) => [r.terminal, r.coordinator]), [['t1', false]])
})

test('rows that read the same say since when', async () => {
  const { host } = orca([
    { id: 'w1', name: 'acme', terminals: [{ id: 't1', title: 'a' }, { id: 't2', title: 'a' }, { id: 't3', title: 'a' }], agents: [agent('t1'), agent('t2'), agent('t3', 'working')] },
    { id: 'w2', name: 'acme', terminals: [{ id: 't4', title: 'a' }], agents: [agent('t4')] },
    { id: 'w3', name: 'other', terminals: [{ id: 't5', title: 'a' }], agents: [agent('t5')] },
  ])
  const { rows } = await listRows(host, [], HERE)
  assert.deepEqual(rows.filter((r) => r.showSince).map((r) => r.terminal), ['t1', 't2', 't4'])
})

test('each row says its project, as Orca names it, and one name once', async () => {
  const t = (n: number) => ({ terminals: [{ id: 't' + n, title: 'COORDINATOR' }], agents: [agent('t' + n)] })
  const { host, calls } = orca([
    { id: 'w1', name: 'main', project: 'acme-shop', ...t(1) }, { id: 'w2', name: 'main', project: 'acme-billing', ...t(2) },
    { id: 'w3', name: 'acme-docs', project: 'acme-docs', ...t(3) }, { id: 'w4', name: ' acme-docs ', project: 'acme-docs', ...t(4) },
    // Orca names no project: the folder does
    { id: 'w5', name: 'notes', project: null, path: '/home/ana/acme-notes', ...t(5) }, { id: 'w6', name: 'acme-notes', project: null, path: '/home/ana/acme-notes/', ...t(6) },
    { id: 'w7', name: 'main', project: '  ', path: '/home/ana/acme-api', ...t(7) }, { id: 'w8', name: 'main', project: null, path: '/', ...t(8) },
    { id: 'w9', name: '', project: 'acme-empty', ...t(9) },
  ])
  const { rows } = await listRows(host, [], HERE)
  assert.deepEqual(rows.map((r) => r.workspace.name), [
    'acme-shop \u00b7 main', 'acme-billing \u00b7 main', 'acme-docs', 'acme-docs', 'acme-notes \u00b7 notes', 'acme-notes', 'acme-api \u00b7 main', 'main', 'acme-empty',
  ])
  // Also when only the project tells them apart
  assert.deepEqual(rows.filter((r) => r.showSince).map((r) => r.terminal), ['t1', 't2', 't3', 't4', 't7', 't8'])
  assert.equal(calls.filter((c) => c === 'workspace.list').length, 1)
  assert.ok(calls.every((c) => /^(workspace|terminal|agents)\.list/.test(c)), 'nothing more is asked of Orca')
  assert.deepEqual((await origin(host)('t1')).workspace, { id: 'w1', name: 'acme-shop \u00b7 main', alone: 'main', project: { id: 'w:w1', name: 'acme-shop' } })
  // Two that are drawn the same, by other names
  const drawn = orca([{ id: 'w1', name: 'b \u00b7 c', project: 'a', ...t(1) }, { id: 'w2', name: 'c', project: 'a \u00b7 b', ...t(2) }])
  assert.deepEqual((await listRows(drawn.host, [], HERE)).rows.map((r) => r.showSince), [true, true])
})

test('a list cut short says so, and one workspace that fails keeps the others', async () => {
  const spaces: Space[] = ['1', '2'].map((n) => ({ id: 'w' + n, terminals: [{ id: 't' + n, title: 'tab' + n }], agents: [agent('t' + n)] }))
  assert.equal((await listRows(orca(spaces, { cut: true }).host, [], HERE)).cut, true)
  assert.equal((await listRows(orca([{ ...spaces[0], cut: true }]).host, [], HERE)).cut, true)
  for (const method of ['agents.list', 'terminal.list']) {
    const { rows, cut } = await listRows(orca(spaces, { fail: (m, w) => m === method && w === 'w1' && new Error('MARKER') }).host, [], HERE)
    assert.equal(cut, true)
    assert.ok(rows.some((r) => r.terminal === 't2'))
  }
  assert.deepEqual(await listRows(orca(spaces, { fail: () => new Error('MARKER') }).host, [], HERE), { rows: [], projects: [], cut: true })
  // An agent that a list cut short does not name is still there
  const { rows } = await listRows(orca([{ id: 'w', cut: true, agents: [agent('t9', 'done', { title: 'its own' })] }]).host, [], HERE)
  assert.deepEqual(rows.map((r) => [r.terminal, r.title]), [['t9', 'its own']])
})

test('the stand-in counts each call apart, whatever is asked meanwhile', async () => {
  const seen: string[] = []
  const { host } = orca([{ id: 'w1' }, { id: 'w2' }], { fail: (_, w, n) => void seen.push(`${w} ${n}`) })
  const ask = (workspaceId: string) => host.call('agents.list', { workspaceId })
  await Promise.all([ask('w1'), ask('w1'), ask('w2')])
  assert.deepEqual(seen, ['w1 1', 'w1 2', 'w2 1'])
})

test('four calls at a time, and a wait that Orca asks for is done once', async () => {
  const many: Space[] = Array.from({ length: 12 }, (_, i) => ({ id: 'w' + i, terminals: [{ id: 't' + i }], agents: [agent('t' + i)] }))
  const busy = Object.assign(new Error('busy'), { code: 'rate_limited', retryAfterMs: 20 })
  const once = orca(many, { fail: (m, w, n) => m === 'agents.list' && w === 'w3' && n === 1 && busy })
  const { rows, cut } = await listRows(once.host, [], HERE)
  assert.deepEqual([rows.length, cut, once.most()], [12, false, 4])
  assert.equal(once.calls.filter((c) => c === 'agents.list w3').length, 2)
  const always = orca(many.slice(0, 1), { fail: (m) => m === 'agents.list' && busy })
  assert.equal((await listRows(always.host, [], HERE)).cut, true)
  assert.equal(always.calls.filter((c) => c === 'agents.list w0').length, 2)
})

test('why Hand over is off', () => {
  const on = { hand: true, channel: 'ours' as const }
  const why = (state: 'idle' | 'working' | 'waits' | 'none', more = {}) => offReason({ state }, { ...on, ...more })
  assert.deepEqual([why('idle'), why('working')], [null, null])
  assert.equal(why('none'), "Orca cannot notify it. Turn on agent status in Orca\u2019s settings.")
  assert.equal(why('waits'), 'Answer its question first.')
  for (const state of ['idle', 'waits'] as const) {
    assert.equal(why(state, { channel: 'failed' }), 'Your agents cannot read messages yet.')
    assert.equal(why(state, { hand: false }), 'Your agents cannot read messages yet.')
    assert.equal(why(state, { hand: false, channel: 'other' }), 'Another Orca on this computer already serves your agents.')
  }
})

test('one terminal now: open with its agent, closed only by a whole list, or no answer', async () => {
  const at = (s: Partial<Space>, fail?: Fail) => look(orca([{ id: 'w', ...s }], { fail }).host, 200)('t1', 'w')
  const terminals = [{ id: 't1' }]
  assert.deepEqual(await at({ terminals, agents: [agent('t1', 'done', { sessionId: 's1' })] }), { answered: true, open: true, agent: 'claude', session: 's1' })
  assert.deepEqual(await at({ terminals }), { answered: true, open: true, agent: null, session: null })
  assert.deepEqual(await at({ terminals: [{ id: 't2' }] }), { answered: true, open: false, agent: null, session: null })
  assert.deepEqual(await at({ cut: true }), { answered: false })
  assert.deepEqual(await at({ cut: true, agents: [agent('t1')] }), { answered: true, open: true, agent: 'claude', session: null })
  for (const method of ['terminal.list', 'agents.list']) {
    assert.deepEqual(await at({ terminals }, (m) => m === method && new Error('x')), { answered: false })
    const from = Date.now()
    assert.deepEqual(await at({ terminals }, (m) => m === method && new Promise(() => {})), { answered: false })
    assert.ok(Date.now() - from < 1_000)
  }
})

test('where a draft was written, and only empty places when Orca does not say', async () => {
  const spaces: Space[] = [{ id: 'w1' }, { id: 'w2', name: 'acme', terminals: [{ id: 't1', title: 'tab' }], agents: [agent('t1', 'done', { sessionId: 's' })] }]
  const nowhere = { terminal: 't1', agent: null, session: null, tab: null, workspace: null }
  assert.deepEqual(await origin(orca(spaces).host)('t1'), { terminal: 't1', agent: 'claude', session: 's', tab: 'tab', workspace: { id: 'w2', name: 'acme', alone: 'acme', project: { id: 'w:w2', name: 'acme' } } })
  assert.deepEqual(await origin(orca(spaces).host)('t9'), { ...nowhere, terminal: 't9' })
  const none = orca(spaces)
  assert.deepEqual(await origin(none.host)(null), { ...nowhere, terminal: null })
  assert.deepEqual(none.calls, [])
  assert.deepEqual(await origin(orca(spaces, { fail: () => new Error('x') }).host)('t1'), nowhere)
  assert.deepEqual(await origin(orca(spaces, { fail: () => new Promise(() => {}) }).host, HERE, 100)('t1'), nowhere)
  assert.deepEqual(await origin(orca(spaces, { fail: (m) => m === 'agents.list' && new Error('x') }).host)('t1'), { ...nowhere, tab: 'tab', workspace: { id: 'w2', name: 'acme', alone: 'acme', project: { id: 'w:w2', name: 'acme' } } })
})

test('a refused list of agents says nothing of them: no row blames a setting', async () => {
  const spaces: Space[] = [{ id: 'w', terminals: [{ id: 't1', title: 'COORDINATOR' }], agents: [agent('t1')] }]
  assert.deepEqual(await listRows(orca(spaces, { fail: (m) => m === 'agents.list' && new Error('x') }).host, ['coordinator'], HERE), { rows: [], projects: [{ id: 'w:w', name: 'w', folder: '/acme', agents: 0 }], cut: true })
})

test('one workspace that never answers is left out, and the others show', async () => {
  const spaces: Space[] = ['1', '2'].map((n) => ({ id: 'w' + n, terminals: [{ id: 't' + n }], agents: [agent('t' + n)] }))
  const never = new Promise(() => {})
  const from = Date.now()
  const { rows, cut } = await listRows(orca(spaces, { fail: (_, w) => w === 'w1' && never }).host, [], HERE, 100)
  assert.deepEqual([rows.map((r) => r.terminal), cut], [['t2'], true])
  assert.deepEqual(await listRows(orca(spaces, { fail: () => never }).host, [], HERE, 100), { rows: [], projects: [], cut: true })
  assert.ok(Date.now() - from < 1_500)
})

test('titles that look the same count as the same, and one with no time says none', async () => {
  const titles = ['a b', 'a  b', 'a b ', 'a\u200b b', '\u0430 b', 'c']
  const { host } = orca([{ id: 'w', terminals: titles.map((title, i) => ({ id: 't' + i, title })), agents: titles.map((_, i) => agent('t' + i)) }])
  assert.deepEqual((await listRows(host, [], HERE)).rows.map((r) => r.showSince), [true, true, true, true, true, false])
  const none = orca([{ id: 'w', terminals: [{ id: 't1', title: 'C' }, { id: 't2', title: 'C' }] }])
  assert.deepEqual((await listRows(none.host, ['c'], HERE)).rows.map((r) => [r.state, r.showSince]), [['none', false], ['none', false]])
})

test('two agents named for one terminal: the newest', async () => {
  const s: Space = { id: 'w', terminals: [{ id: 't1' }], agents: [agent('t1', 'done', { sessionId: 'old', stateStartedAt: 1 }), agent('t1', 'done', { sessionId: 'new', stateStartedAt: 9 })] }
  assert.deepEqual((await listRows(orca([s]).host, [], HERE)).rows.map((r) => r.session), ['new'])
  assert.equal(((await look(orca([s]).host)('t1', 'w')) as { session: string }).session, 'new')
  assert.equal((await origin(orca([s]).host)('t1')).session, 'new')
})

test('two questions of a reply that Orca never answers fit in the 5 seconds of the program', async () => {
  const { host } = orca([{ id: 'w' }], { fail: () => new Promise(() => {}) })
  const from = Date.now()
  // One after the other, as a reply asks them
  await look(host)('t1', 'w')
  await origin(host)('t1')
  assert.ok(Date.now() - from < 4_500)
})

test('where a draft was written is known as soon as one workspace has it, and nothing more is asked', async () => {
  const spaces: Space[] = [{ id: 'w0' }, { id: 'w1', terminals: [{ id: 't1' }] }, ...Array.from({ length: 8 }, (_, i) => ({ id: 'x' + i }))]
  const o = orca(spaces, { fail: (_, w) => w === 'w0' && new Promise(() => {}) })
  assert.equal((await origin(o.host, HERE, 500)('t1')).workspace?.id, 'w1')
  assert.ok(o.calls.length < 9, String(o.calls.length))
  const late = orca(spaces.slice(2), { fail: (m) => m === 'terminal.list' && new Promise((r) => setTimeout(r, 80)) })
  await origin(late.host, HERE, 40)('t1')
  const asked = late.calls.length
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(late.calls.length, asked)
})

const shop = (id: string, projectId: string | null | undefined, more: Partial<Space> = {}): Space =>
  ({ id, name: 'main', project: 'shop', projectId, path: `/home/ana/${id}/shop`, terminals: [{ id: 't' + id }], agents: [agent('t' + id)], ...more })

test('a project is known by the id that Orca gives it, never by its name', async () => {
  const { rows, projects } = await listRows(orca([shop('1', 'a'), shop('2', 'b'), shop('3', 'a', { name: 'pay' }), shop('4', 'c', { project: 'docs', terminals: [], agents: [] })]).host, [], HERE)
  assert.deepEqual(rows.map((r) => [r.terminal, r.workspace.project.id, r.workspace.alone, r.workspace.name]), [
    ['t1', 'p:a', 'main', 'shop \u00b7 main'], ['t2', 'p:b', 'main', 'shop \u00b7 main'], ['t3', 'p:a', 'pay', 'shop \u00b7 pay'],
  ])
  assert.deepEqual(projects, [
    { id: 'p:a', name: 'shop', folder: '/home/ana/1/shop', agents: 2 }, { id: 'p:b', name: 'shop', folder: '/home/ana/2/shop', agents: 1 },
    { id: 'p:c', name: 'docs', folder: '/home/ana/4/shop', agents: 0 },
  ])
})

test('a workspace with no project id is a project of its own, and nothing is joined by a name or by an id of the other kind', async () => {
  const spaces = [shop('1', undefined), shop('2', null), shop('3', ''), shop('4', '1'), shop('5', null, { kind: 'folder', name: 'whole', project: null }), shop('6', ' ')]
  const { rows, projects } = await listRows(orca(spaces).host, [], HERE)
  assert.deepEqual(rows.map((r) => r.workspace.project), [
    { id: 'w:1', name: 'shop' }, { id: 'w:2', name: 'shop' }, { id: 'w:3', name: 'shop' }, { id: 'p:1', name: 'shop' }, { id: 'w:5', name: 'shop' }, { id: 'w:6', name: 'shop' },
  ])
  assert.deepEqual(projects.map((p) => p.agents), [1, 1, 1, 1, 1, 1])
  // A workspace with no name of its own is called as its project
  assert.equal((await listRows(orca([shop('1', 'a', { name: ' ' })]).host, [], HERE)).rows[0].workspace.alone, 'shop')
  // By the folder where Orca names no project, by the workspace where there is neither, and never too long
  const named = [shop('1', 'a', { project: '  ' }), shop('2', 'b', { project: null, path: '/', name: 'main' }), shop('3', 'c', { project: '\u{1F600}'.repeat(300) })]
  assert.deepEqual((await listProjects(orca(named).host, HERE))!.projects.map((p) => p.name), ['shop', 'main', '\u{1F600}'.repeat(200)])
})

test('the projects alone: no terminal is asked about, none of another host, and `null` when Orca does not answer', async () => {
  const o = orca([shop('1', 'a'), shop('2', 'b', { hostId: 'ssh:acme' }), shop('3', 'a')])
  assert.deepEqual(await listProjects(o.host, HERE), { projects: [{ id: 'p:a', name: 'shop', folder: '/home/ana/1/shop', agents: 0 }], cut: false })
  assert.deepEqual(o.calls, ['workspace.list'])
  assert.equal(await listProjects(orca([], { fail: () => new Error('MARKER') }).host, HERE), null)
  assert.equal(await listProjects(orca([], { fail: () => new Promise(() => {}) }).host, HERE, 50), null, 'nor when it says nothing')
  assert.equal((await listProjects(orca([shop('1', 'a')], { cut: true }).host, HERE))!.cut, true)
  assert.deepEqual((await listRows(orca([shop('2', 'b', { hostId: 'ssh:acme' })]).host, [], HERE)).projects, [])
})

test('where a draft was written says its project', async () => {
  assert.deepEqual((await origin(orca([shop('1', 'a')]).host)('t1')).workspace, { id: '1', name: 'shop \u00b7 main', alone: 'main', project: { id: 'p:a', name: 'shop' } })
})
