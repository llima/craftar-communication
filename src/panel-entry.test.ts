import '../test-support/no-network'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { button, press, type } from '../test-support/dom'
import { NOT_SET, READY } from '../test-support/frames'
import { computer, notice, person, sent, settle, someone, w } from '../test-support/panel'
import { NOTICE, notDone } from './sentences'
import type { EnterView, GoneView, SetupView, View } from './view'

type Known = { kind: string | null; label: string }
let known: Record<string, string> = {}
let slow: Record<string, Promise<void>> = {}
let did: (i: any) => unknown = () => ({ ok: true })
const out = (o: Partial<View>) => w.show({}, { teamName: null, projects: null, team: null, online: false, ...o })
const enter = (o: Partial<EnterView> = {}, setup: SetupView = NOT_SET) => out({ screen: 'enter', setup, enter: { waiting: null, text: null, stopped: null, ...o } })
const gone = (g: Partial<GoneView> = {}, team: string | null = 'acme', o: Partial<View> = {}) =>
  out({ screen: 'gone', teamName: team, gone: { how: 'removed', by: 'Ana', at: '2020-12-24T14:10:00', copy: 'here', stopped: null, press: 'gone', ...g }, ...o })
const input = (words: string) => {
  const l = w.place().all.find((e) => e.tagName === 'LABEL' && e.textContent === words)
  assert.ok(l, `${words} in: ${w.words()}`)
  return l.all.find((e) => e.tagName === 'INPUT')!
}
const labels = () => w.place().all.filter((e) => e.tagName === 'LABEL').map((e) => e.textContent)
const write = async (words: string, value: string) => { type(input(words), value); await settle(); w.wait() }
const joins = () => w.click('Join a team')
/** With no team, as the panel opens */
const opens = async (o: Partial<EnterView> = {}) => { await w.show(); await enter(o); w.asked = [] }
const tabs = () => w.page.body.all.some((e) => e.className === 'tabs')
const [CODE, NAME, HERE] = ['Your code', 'Your name, as the team sees it', 'Name of this computer']

beforeEach(async () => {
  known = { c1: 'invite', c2: 'machine', c3: 'team', c4: 'owner' }
  slow = {}
  did = () => ({ ok: true })
  w.answer = async (name, i) => {
    if (name === 'cc.code') { await slow[i.code]; return { kind: known[i.code] ?? null, label: 'Computer 1' } satisfies Known }
    if (name === 'cc.enter') return did(i)
    if (name === 'cc.changes') return { items: [], before: null }
    if (name === 'cc.conversation') return { title: 'one', person: null, project: 'acme-shop', drafts: [], leaving: [], state: 'answered', more: false, say: null, items: [{ id: 'm1', mine: true, from: { id: 'Ana', name: 'Ana', short: null }, at: '2020-12-24T10:42:00', counts: null, closed: null, read: null, canHand: false, state: 'sent', by: null, waits: null, hand: null, press: 'd' }] }
    if (name === 'cc.setup') return { did: { ok: true }, ruleToDelete: null, kept: [] }
    return name === 'cc.history' ? { items: [sent()], before: null, say: null } : { ok: true }
  }
  await import('./panel')
  await w.show()
  await enter()
  await joins()
  w.asked = []
})
test('left out after a restore: what the team lacks, what to do, and what is here can still be read', async () => {
  const lost = [
    { seq: 13, at: '2020-12-24T14:10:00', type: 'remove', text: 'Cora was removed', by: 'by Ana' },
    { seq: 14, at: '2020-12-24T14:12:00', type: 'rekey', text: null, by: null },
    { seq: 15, at: '2020-12-24T14:22:00', type: 'join', text: 'Dan joined', by: 'invited by Ana' },
  ]
  await gone({ how: 'left_out', by: null, at: null, lost, owner: null })
  const first = 'This computer is out of step with acmeThe team went on without these changes, which this computer has. It no longer sends or receives. What it had stays here.Cora was removedby Ana \u00b7 24 Dec, 14:10Dan joinedinvited by Ana \u00b7 24 Dec, 14:22'
  assert.equal(w.words(), `${first}Show this list to an owner. To come back, delete this copy and ask for a new code.Read the historyDelete this copyYour agentsSkill and programreadyRemove`)
  assert.ok(!tabs())
  await w.click('Read the history')
  assert.equal(w.of('cc.history').length, 1)
  w.says('one', first)
  await w.click('Delete this copy')
  w.says('Delete the copy on this computer?')
  await w.click('Delete this copy')
  assert.deepEqual(w.of('cc.erase'), [{ press: 'gone' }])
  await out({ screen: 'closed', say: NOTICE.closed })
  const owner = NOTICE.left_out_owner(['Cora'])
  assert.equal(owner, 'Cora is in the team again. From a computer that still follows the team, make these changes again, and remove Cora first. If no owner has one, ask the operator for a code, and use it with your recovery code from before.')
  await gone({ how: 'left_out', by: null, at: null, lost, owner })
  assert.equal(w.words(), `${first}${owner}Read the historyDelete this copyYour agentsSkill and programreadyRemove`)
})

test('a computer that the restored service does not know: its copy is deleted by a press and a second one', async () => {
  const of = (press: string) => w.show({}, { online: false, notices: [notice({ kind: 'not_known', text: NOTICE.not_known, act: 'erase', press })] })
  await of('p1')
  w.says('The service went back to an earlier moment and does not know this computer yet. It keeps what it has and keeps trying. If your team goes on without it, ask an owner for a new code.')
  await w.click('Delete this copy')
  assert.deepEqual(w.of('cc.erase'), [])
  w.says('Delete the copy on this computer?', 'The messages and keys of acme are deleted from here.')
  w.not('The service went back')
  await w.click('Keep it')
  w.says('The service went back')
  await w.click('Delete this copy')
  await w.click('Delete this copy')
  assert.deepEqual(w.of('cc.erase'), [{ press: 'p1' }])
  // It is known again: the question is over
  await w.show()
  await of('p2')
  w.says('The service went back')
})

after(() => out({ screen: 'closed', say: NOTICE.closed }))

const FIRST = 'Start hereCreate a teamYou start it, and invite the others.Join a teamYou have a code from someone in the team.Your messages are encrypted on this computer before they leave it.'
const TEAM = 'Name of the team'
const HIDES = 'The service can read these two names. It cannot read your messages.'
const NO_TEAMS = 'No new teams can be created now. You can still join a team with a code.'

test('no team: to create one or to join one, and who each is for', async () => {
  await opens()
  assert.ok(!tabs())
  assert.equal(w.words(), FIRST)
  assert.deepEqual([labels(), w.buttons()], [[], ['Create a team', 'Join a team']])
  assert.deepEqual(w.place().all.filter((e) => e.className.includes('go')).map((e) => e.textContent), ['Create a team'])
  assert.deepEqual(w.asked, [])
  await joins()
  assert.deepEqual(labels(), [CODE, NAME])
  await w.click('Back')
  assert.equal(w.words(), FIRST)
})

test('a team is created with two names, and no code is asked for or sent', async () => {
  await opens()
  await w.click('Create a team')
  assert.equal(w.words(), `BackCreate your team${TEAM}${NAME}Create${HIDES}`)
  assert.deepEqual([labels(), w.buttons()], [[TEAM, NAME], ['Back', '-Create']])
  await write(TEAM, 'acme')
  await write(NAME, ' ')
  assert.deepEqual(w.buttons(), ['Back', '-Create'])
  await write(NAME, 'Ana')
  assert.deepEqual(w.buttons(), ['Back', 'Create'])
  await w.click('Create')
  assert.deepEqual(w.asked.filter(([n]) => n === 'cc.enter' || n === 'cc.code'), [['cc.enter', { code: null, teamName: 'acme', name: 'Ana', label: null, recovery: null, person: null }]])
})

test('Back keeps the names, and forgets the code and what was said', async () => {
  await opens()
  await w.click('Create a team')
  await write(TEAM, 'acme')
  await write(NAME, 'Ana')
  did = () => ({ ok: false, say: NO_TEAMS, marked: null })
  await w.click('Create')
  w.says(NO_TEAMS)
  assert.deepEqual([input(TEAM).value, input(NAME).value], ['acme', 'Ana'])
  await w.click('Back')
  assert.equal(w.words(), FIRST)
  await joins()
  w.not(NO_TEAMS)
  assert.deepEqual([input(CODE).value, input(NAME).value], ['', 'Ana'])
  await write(CODE, 'c2')
  await w.click('Back')
  await joins()
  assert.deepEqual([labels(), input(CODE).value], [[CODE, NAME], ''])
  await w.click('Back')
  await w.click('Create a team')
  w.not(NO_TEAMS)
  assert.equal(input(TEAM).value, 'acme')
})

test('Back while the view is read after an answer: who comes back is not asked any more', async () => {
  did = () => ({ ok: false, say: null, marked: null, owners: { team: 'acme', people: [{ ...person('Ana'), id: 'a1' }, { ...person('Ana', '7kq2'), id: 'a2' }] } })
  await write(CODE, 'c4')
  await write('Recovery code of your team', 'r1')
  const { plugin } = (globalThis as any).orca
  const { request } = plugin
  let go = () => {}
  const held = new Promise<void>((r) => { go = r })
  plugin.request = async (name: string, i: unknown) => { if (name === 'cc.view') await held; return request(name, i) }
  try {
    await w.click('Recover')
    await write('Recovery code of your team', 'r2')
    await w.click('Back')
    go()
    await settle()
  } finally { plugin.request = request }
  assert.equal(w.words(), FIRST)
  for (const page of ['Create a team', 'Join a team']) {
    await w.click(page)
    w.not('Which one are you?')
    await w.click('Back')
  }
})

test('Back waits for the answer of a press, and for no longer when there is none', async () => {
  await opens()
  await w.click('Create a team')
  await write(TEAM, 'acme')
  await write(NAME, 'Ana')
  let fail: (e: Error) => void = () => {}
  did = () => new Promise((_, no) => { fail = no })
  await w.click('Create')
  assert.deepEqual(w.buttons(), ['-Back', '-Create'])
  await enter()
  assert.deepEqual(w.buttons(), ['-Back', '-Create'], 'another view meanwhile')
  fail(new Error('gone'))
  await settle()
  w.says('The service did not answer.')
  assert.deepEqual(w.buttons(), ['Back', 'Create'])
})

test('a creation that waits is on its page, with no way back, a restart of the page included', async () => {
  const text = notDone('create')
  await opens({ waiting: 'create', text })
  assert.equal(w.words(), `Create your team${text}Create`)
  assert.deepEqual([labels(), w.buttons()], [[], ['-Create']])
  // It stopped by itself: the page that opens says why, until something else is done
  await enter({ stopped: NO_TEAMS })
  w.says('Start here', NO_TEAMS)
  await w.click('Create a team')
  w.says(NO_TEAMS)
  await w.click('Back')
  w.not(NO_TEAMS)
  // With what was typed here
  await w.click('Create a team')
  await write(TEAM, 'acme')
  await write(NAME, 'Ana')
  await enter({ waiting: 'create', text })
  assert.deepEqual([labels(), w.buttons()], [[TEAM, NAME], ['-Create']])
  assert.ok(input(TEAM).disabled && input(NAME).disabled)
  w.not(HIDES)
  await enter({ stopped: NO_TEAMS })
  w.says(NO_TEAMS, HIDES)
  assert.deepEqual(w.buttons(), ['Back', 'Create'])
  // The code of another way in waits, whatever page was open
  await enter({ waiting: 'recover', text: 'Not yet.' })
  assert.equal(w.words(), 'Recover your teamNot yet.Recover')
})

test('out of a team, the panel opens again on the two choices', async () => {
  await gone()
  await w.show()
  await gone()
  await enter()
  assert.equal(w.words(), FIRST)
})

test('Paste a code leads to the field for it, also when an older view comes after', async () => {
  const pastes = async (erased: () => unknown) => {
    await w.show()
    await gone({ how: 'deleted', copy: 'gone' })
    const asks = w.answer
    w.answer = (name, i) => (name === 'cc.erase' ? erased() : asks(name, i))
    await w.click('Paste a code')
    w.answer = asks
  }
  const none = { screen: 'enter', teamName: null, projects: null, team: null, gone: null, setup: NOT_SET, enter: { waiting: null, text: null, stopped: null } } as const
  await pastes(() => { Object.assign(w.view!, none); return { ok: true } })
  assert.deepEqual(labels(), [CODE, NAME])
  // The view of before the erasure, still on its way
  await pastes(() => ({ ok: true }))
  await gone({ how: 'deleted', copy: 'gone' })
  await enter()
  assert.deepEqual(labels(), [CODE, NAME])
  // Nothing was erased
  await pastes(() => ({ ok: false, say: 'Not now.', marked: null }))
  w.says('Not now.', 'Paste a code')
  await enter()
  w.says('Start here')
})

test('no team: one field for every code, and where one comes from', async () => {
  assert.ok(!tabs())
  assert.deepEqual(labels(), [CODE, NAME])
  assert.equal(input(CODE).getAttribute('placeholder'), 'Paste the code you received')
  assert.equal(w.words(), `BackJoin a team${CODE}${NAME}JoinNo code? Ask the owner of your team for an invitation.`)
  assert.deepEqual(w.buttons(), ['Back', '-Join'])
  await write(CODE, 'c1')
  assert.deepEqual(w.buttons(), ['Back', '-Join'])
  await write(NAME, 'Ben')
  await w.click('Join')
  assert.deepEqual(w.of('cc.enter'), [{ code: 'c1', teamName: null, name: 'Ben', label: 'Computer 1', recovery: null, person: null }])
})

test('the fields follow the code, and the field of the code stays', async () => {
  const field = input(CODE)
  await write(CODE, 'c2')
  assert.equal(input(CODE), field)
  assert.equal(w.words(), `BackAdd this computer${CODE}${HERE}JoinThis computer joins as you, and reads your history.`)
  assert.equal(input(HERE).value, 'Computer 1')
  await write(HERE, 'Laptop')
  await w.click('Join')
  assert.deepEqual(w.of('cc.enter').at(-1), { code: 'c2', teamName: null, name: null, label: 'Laptop', recovery: null, person: null })

  await write(CODE, 'c3')
  assert.deepEqual(labels(), [CODE, 'Name of the team', NAME])
  assert.equal(w.words(), `BackCreate your team${CODE}Name of the team${NAME}Create`)
  await write('Name of the team', 'acme')
  assert.deepEqual(w.buttons(), ['Back', '-Create'])
  await write(NAME, 'Ana')
  await w.click('Create')
  assert.deepEqual(w.of('cc.enter').at(-1), { code: 'c3', teamName: 'acme', name: 'Ana', label: null, recovery: null, person: null })

  await write(CODE, 'c4')
  w.says('Recover your team', 'Your lost computers are turned off, and you get a new recovery code.')
  assert.deepEqual(labels(), ['Code from the operator', 'Recovery code of your team'])
  assert.equal(input('Code from the operator'), field)
  await write('Recovery code of your team', 'r1')
  await w.click('Recover')
  assert.deepEqual(w.of('cc.enter').at(-1), { code: 'c4', teamName: null, name: null, label: 'Computer 1', recovery: 'r1', person: null })
})

test('a name that was typed for the computer leaves only while its field is on the page', async () => {
  await write(CODE, 'c2')
  await write(HERE, 'Laptop of Ana')
  await write(CODE, 'c1')
  await write(NAME, 'Ben')
  await w.click('Join')
  assert.deepEqual(w.of('cc.enter'), [{ code: 'c1', teamName: null, name: 'Ben', label: 'Computer 1', recovery: null, person: null }])
  await write(CODE, 'c2')
  assert.equal(input(HERE).value, 'Laptop of Ana')
})

test('a code that nobody answered about is asked about again at the next view', async () => {
  const asks = w.answer
  await write(NAME, 'Ben')
  w.answer = (name, i) => (name === 'cc.code' ? Promise.reject(new Error('gone')) : asks(name, i))
  await write(CODE, 'c1')
  assert.deepEqual(w.buttons(), ['Back', '-Join'])
  w.answer = asks
  await enter()
  await settle()
  assert.deepEqual(w.buttons(), ['Back', 'Join'])
  const n = w.of('cc.code').length
  await enter()
  assert.equal(w.of('cc.code').length, n, 'once it is known, no more')
})

test('another kind of code makes another button: the press waits again', async () => {
  await write(NAME, 'Ben')
  await write(CODE, 'c2')
  type(input(CODE), 'c1')
  await settle()
  press(button(w.place(), 'Join'))
  await settle()
  assert.deepEqual(w.of('cc.enter'), [])
})

test('nothing leaves while what the code is for is not known, and a late answer about another says nothing', async () => {
  let go = () => {}
  await write(NAME, 'Ben')
  slow.c3 = new Promise((r) => { go = r })
  await write(CODE, 'c3')
  assert.deepEqual(w.buttons(), ['Back', '-Join'])
  await write(CODE, 'c1')
  assert.deepEqual(w.buttons(), ['Back', 'Join'])
  go()
  await settle()
  w.says('Join a team')
})

test('a code that is not right, or was refused, says so and what was typed stays', async () => {
  did = () => ({ ok: false, say: 'This code is not right. Copy it again, whole.', marked: null })
  await write(CODE, 'no')
  await write(NAME, 'Ben')
  await w.click('Join')
  w.says('This code is not right. Copy it again, whole.')
  assert.deepEqual([input(CODE).value, input(NAME).value], ['no', 'Ben'])
  // It was about the code before
  await write(CODE, 'c1')
  w.not('This code is not right.')
  await enter({ stopped: 'This code no longer works. Ask for a new one.' })
  w.says('This code no longer works. Ask for a new one.')
  // One reason at a time, the newest
  did = () => ({ ok: false, say: 'This code is not right. Copy it again, whole.', marked: null })
  await write(CODE, 'no')
  await w.click('Join')
  w.says('This code is not right.')
  w.not('This code no longer works.')
  // The next code is not answered by what was said of the ones before
  await write(CODE, 'c1')
  w.not('This code is not right.', 'This code no longer works.')
  // It went, and one stopped later for the same reason: that is news, seen waiting or not
  await enter()
  await enter({ stopped: 'This code no longer works. Ask for a new one.' })
  w.says('This code no longer works.')
  await write(CODE, 'c2')
  w.not('This code no longer works.')
  await enter({ waiting: 'join', text: 'waits' })
  await enter({ stopped: 'This code no longer works. Ask for a new one.' })
  w.says('This code no longer works.')
})

test('while it waits, nothing is pressed or typed again, a restart of the page included', async () => {
  for (const [code, waiting, title] of [['c1', 'join', 'Join a team'], ['c3', 'create', 'Create your team'], ['c4', 'recover', 'Recover your team']] as const) {
    await opens()
    await joins()
    await write(CODE, code)
    if (code !== 'c4') await write(NAME, 'Ben')
    else await write('Recovery code of your team', 'r1')
    await enter({ waiting, text: notDone(waiting) })
    w.says(title, notDone(waiting))
    assert.ok(w.buttons().every((b) => b.startsWith('-')) && w.buttons().length === 1)
    assert.ok(w.place().all.filter((e) => e.tagName === 'INPUT').every((e) => e.disabled))
    assert.deepEqual(labels(), { c1: [CODE, NAME], c3: [CODE, TEAM, NAME], c4: [] }[code])
    w.not('r1')
    await w.show()
    await enter({ waiting, text: notDone(waiting) })
    assert.deepEqual(labels(), [], 'nothing is held here')
  }
})

test('once in the team, no code typed here is kept', async () => {
  await write(CODE, 'c4')
  await write('Recovery code of your team', 'r1')
  await opens()
  await joins()
  assert.deepEqual([labels(), input(CODE).value], [[CODE, NAME], ''])
  await write(CODE, 'c1')
  await gone()
  await enter()
  assert.equal(input(CODE).value, '', 'nor over the page of one that is gone')
})

test('the next team opens at its first tab', async () => {
  for (const last of ['Team', 'History'] as const) {
    await w.show()
    await w.tab(last)
    await enter()
    await w.show()
    assert.equal(w.page.body.all.find((e) => e.getAttribute('aria-pressed') === 'true')?.textContent, 'Projects', last)
    await w.tab(last)
    await gone()
    await w.click('Read the history')
    await enter()
    await w.show()
    assert.equal(w.page.body.all.find((e) => e.getAttribute('aria-pressed') === 'true')?.textContent, 'Projects', last + ', its history read')
  }
})

test('no key store, one that is locked, and a service that is not open: no field for a code', async () => {
  await out({ screen: 'no_store' })
  assert.ok(!tabs())
  assert.equal(w.words(), 'Your computer has no key storeCraftar Communication locks your keys with the key store of your system, and never writes them in a plain file. Orca could not find one.On Linux, install and turn on a keyring, such as GNOME Keyring or KWallet, and restart Orca.Try again')
  await w.click('Try again')
  await out({ screen: 'locked', say: NOTICE.locked })
  assert.ok(tabs())
  assert.equal(w.words(), NOTICE.locked + 'Try again')
  await w.click('Try again')
  assert.equal(w.of('cc.try').length, 2)
  await out({ screen: 'closed', say: NOTICE.closed })
  assert.equal(w.words(), NOTICE.closed)
  assert.deepEqual([labels(), w.buttons()], [[], []])
})

const FIRST_CODE = notice({ kind: 'recovery_code', id: 'recovery_code', title: 'Team acme is ready', text: NOTICE.created, more: NOTICE.created_more, act: 'saved', code: 'R-1' })
const ALONE = { people: [someone('Ana', { me: true, role: 'owner', computers: [computer('a1')] })], computers: [{ ...computer('a1'), here: true }] }
const INVITED = { ...ALONE, invites: [{ id: 'i1', kind: 'member' as const, person: null, until: '2030-12-24T10:00:00', code: 'EXAMPLE-0000', press: 'x' }] }
const CARD = 'Save your recovery codeIf you lose this computer without it, you may not be able to come back as the owner.Show the code'
const OPEN = 'Save your recovery codeKeep it somewhere safe. It stays here until you press I saved it.R-1Copy codeI saved itIf every computer of the team is lost, this code and one from the operator open the history again.'
const LEADS = 'Team acme is readyInvite someoneYou are its owner. Invite the first person, or do it later.'
const tab = () => w.page.body.all.find((e) => e.getAttribute('aria-pressed') === 'true')?.textContent
const made = (team: object = ALONE, more: ReturnType<typeof notice>[] = []) => w.show(team, { notices: [FIRST_CODE, ...more] })

test('the team that was just made opens on Team, and its recovery code is a reminder, a restart included', async () => {
  await opens()
  await made()
  assert.ok(tabs())
  assert.equal(tab(), 'Team')
  assert.ok(w.words().startsWith(LEADS + CARD + 'PeopleAna (you)'), w.words())
  w.not('R-1')
  // Once: the person goes where they want, and a panel opened later starts where every one does
  await w.tab('Projects')
  await made()
  assert.equal(tab(), 'Projects')
  await out({ screen: 'closed', say: NOTICE.closed })
  await made()
  assert.equal(tab(), 'Projects')
  // It goes only once it was saved
  for (const name of ['Projects', 'History', 'Team'] as const) {
    await w.tab(name)
    w.says(CARD)
    w.not('R-1')
  }
  await w.show(ALONE)
  for (const name of ['Projects', 'History', 'Team'] as const) {
    await w.tab(name)
    w.not('Save your recovery code', 'is ready', 'Invite the first person')
  }
})

test('the recovery code is on the page from Show the code until it was saved', async () => {
  await made()
  await w.click('Show the code')
  w.says(OPEN)
  assert.deepEqual(w.of('cc.saved'), [])
  await made()
  await w.tab('History')
  w.says(OPEN)
  await w.click('Copy code')
  assert.equal(w.copied.at(-1), 'R-1')
  await w.click('I saved it')
  assert.deepEqual(w.of('cc.saved'), [{ code: 'R-1' }])
  // Of another team it is not open yet
  await w.show()
  await made()
  w.says(CARD)
  w.not('R-1')
  await w.click('Show the code')
  await enter()
  await made()
  w.says(CARD)
  w.not('R-1')
})

test('on Team, what to do first comes first, and the reminder after the invitation', async () => {
  await made()
  await w.tab('Team')
  const starts = (words: string) => assert.ok(w.words().startsWith(words), w.words())
  starts(LEADS + CARD + 'People')
  await made(INVITED)
  starts('Invite someoneInvitationEXAMPLE-0000Copy codeCancel invitationSend it to one person. It works once, for 48 hours. They paste it in Craftar Communication, in their Orca.' + CARD + 'Open invitations')
  await made({})
  starts('Invite someone' + CARD + 'People')
  // What the service asks to be seen is over it
  const warning = notice({ kind: 'missed', id: 'missed', text: 'Something else.' })
  await made(ALONE, [warning])
  starts('Something else.' + LEADS + CARD)
  // Beside a question it is with the notices
  await w.click('Change the recovery code')
  starts('Something else.')
  w.says(CARD, 'Change the recovery code?')
  w.not('is ready')
  await w.click('Keep it')
  // And beside the page of a person
  await made({})
  await w.click('Ben')
  w.says('Back to Team', CARD)
})

test('the reminder hides no warning, and a code that replaced another is shown at once', async () => {
  await made(ALONE, [notice({ kind: 'hidden_change', text: NOTICE.hidden_change, act: 'check' })])
  w.says(NOTICE.hidden_change, CARD)
  const next = notice({ kind: 'recovery_code', id: 'recovery_code', text: NOTICE.recovery, act: 'saved', code: 'R-2' })
  await w.show({}, { notices: [next] })
  w.says(NOTICE.recovery, 'R-2', 'I saved it')
  w.not('Show the code', 'Save your recovery code')
  // The first one is, too, once its team is not there to be opened
  await out({ screen: 'gone', teamName: 'acme', notices: [{ ...FIRST_CODE, title: null, text: NOTICE.recovery }], gone: { how: 'unknown', by: null, at: null, copy: 'here', stopped: null, press: 'gone' } })
  w.says(NOTICE.recovery, 'R-1', 'I saved it')
  w.not('Show the code')
})

test('this computer left: who did it, its history to read, and the copy deleted only after a question', async () => {
  await gone()
  assert.ok(!tabs())
  assert.equal(w.words(), 'This computer left acmeAna removed it on 24 Dec, 14:10. What it had received stays here. To come back, ask Ana for a code.Read the historyDelete this copyYour agentsSkill and programreadyRemove')
  assert.equal(w.of('cc.history').length, 0)
  await w.click('Read the history')
  await settle()
  w.says('This computer left acme', 'Search', 'one')
  assert.deepEqual(w.buttons().filter((b) => /copy|Read/.test(b)), ['Delete this copy'])
  await w.click('Delete this copy')
  assert.equal(w.words(), 'Delete the copy on this computer?The messages and keys of acme are deleted from here. This cannot be undone. The other people keep theirs.Delete this copyKeep it')
  await w.click('Keep it')
  w.says('Search', 'one')
  assert.equal(w.of('cc.erase').length, 0)
  press(button(w.place(), 'Delete this copy'))
  await settle()
  press(button(w.place(), 'Delete this copy'))
  assert.equal(w.of('cc.erase').length, 0, 'the second press waits')
  await settle()
  await gone()
  await w.click('Delete this copy')
  assert.deepEqual(w.of('cc.erase'), [{ press: 'gone' }])
  // Another team can then be joined
  await enter()
  w.says('Join a team')
  w.not('one')
})

test('a copy that goes: nothing says that it is here, and nothing of it is offered', async () => {
  const both = ['removed', 'unknown'] as const
  for (const how of both) {
    const o = how === 'unknown' ? { how, by: null, at: null } : { how }
    await gone(o)
    w.says(how === 'removed' ? 'What it had received stays here.' : 'Your copy is still on this computer.')
    await w.click(how === 'removed' ? 'Read the history' : 'Keep it')
    w.says('Search')
    await w.click('Delete this copy')
    await gone({ ...o, copy: 'going' })
    w.says(how === 'removed' ? 'Ana removed it on' : 'The server says it does not know this team.')
    w.not('stays here', 'still on this computer', 'To come back', 'Search', 'Delete the copy on this computer?')
    assert.deepEqual(w.buttons(), ['Delete this copy'])
    const n = w.of('cc.erase').length
    await w.click('Delete this copy')
    assert.equal(w.of('cc.erase').length, n + 1, 'it was asked once already')
    await enter()
  }
})

test('what is erased changed: its button is another one, and the press waits again', async () => {
  await gone()
  await w.click('Delete this copy')
  w.view!.gone!.press = 'other'
  await w.read()
  press(button(w.place(), 'Delete this copy'))
  await settle()
  assert.deepEqual(w.of('cc.erase'), [])
  w.wait()
  await w.click('Delete this copy')
  assert.deepEqual(w.of('cc.erase'), [{ press: 'other' }])
})

test('a recovery code that was not saved is over the copy that goes, and over its question', async () => {
  const code = notice({ kind: 'recovery_code', id: 'recovery_code', text: NOTICE.recovery, act: 'saved', code: 'R-1' })
  const show = () => out({ screen: 'gone', teamName: 'acme', notices: [code], gone: { how: 'unknown', by: null, at: null, copy: 'here', stopped: null, press: 'gone' } })
  await show()
  w.says('acme no longer exists on the server', NOTICE.recovery, 'R-1', 'I saved it')
  // Until it was saved, nothing else stands out
  const strong = () => w.place().all.filter((e) => e.className === 'b go').map((e) => e.textContent)
  assert.deepEqual(strong(), ['Copy code'])
  await w.click('Delete this copy')
  w.says('Delete the copy on this computer?', 'R-1')
  assert.deepEqual(strong(), ['Copy code'])
  await w.click('Copy code')
  assert.equal(w.copied.at(-1), 'R-1')
  // Also over the history, once, with a conversation open or not
  await w.click('Keep it')
  await w.click('Keep it')
  const once = () => assert.equal(w.words().split('R-1').length, 2, w.words())
  once()
  w.says('acme no longer exists on the server', 'Search')
  await w.click('one')
  await settle(20)
  once()
  w.says('Back to History')
  await w.click('I saved it')
  assert.deepEqual(w.of('cc.saved'), [{ code: 'R-1' }])
})

test('nothing of a history that is left can be changed or handed over, or asked of the service', async () => {
  await gone()
  const asks = w.answer
  const item = { id: 'm1', mine: true, from: { id: 'Ana', name: 'Ana', short: null }, at: '2020-12-24T10:42:00', counts: null, closed: null, read: null, canHand: false, press: 'd', state: 'sent', by: null, waits: null, hand: null }
  w.texts = { m1: 'Hi', m2: 'Fine' }
  w.answer = (name, i) => (name === 'cc.conversation'
    ? { title: 'one', person: null, project: 'acme-shop', drafts: [], leaving: [], state: 'answered', more: true, say: null, items: [item, { ...item, id: 'm2', mine: false, canHand: true, press: null }] } : asks(name, i))
  await w.click('Read the history')
  await settle()
  await w.click('one')
  await settle(20)
  w.says('Hi', 'Fine')
  assert.deepEqual(w.buttons(), ['Delete this copy', 'Back to History', 'Remove'])
  assert.deepEqual(w.of('cc.conversation').filter((i) => i.older === 1), [])
  // Nor when nothing of it is held
  await w.click('Back to History')
  w.answer = (name, i) => (name === 'cc.conversation' ? { title: 'one', person: null, project: 'acme-shop', drafts: [], leaving: [], state: 'answered', more: true, say: null, items: [] } : asks(name, i))
  await w.click('one')
  await settle(20)
  assert.deepEqual(w.of('cc.conversation').filter((i) => i.older === 1), [])
})

test('the service does not know the team: nothing goes without a press', async () => {
  await gone({ how: 'unknown', by: null, at: null })
  assert.equal(w.words(), 'acme no longer exists on the serverThe server says it does not know this team. It may have been deleted. Your copy is still on this computer.Delete this copyKeep itYour agentsSkill and programreadyRemove')
  await w.click('Keep it')
  await settle()
  w.says('Search', 'one')
  assert.equal(w.of('cc.erase').length, 0)
})

test('the team was deleted: who did it, and what is gone from here only once it is', async () => {
  const first = 'acme was deletedAna, an owner, deleted the team on 24 Dec, 14:10.'
  await gone({ how: 'deleted' })
  assert.equal(w.words(), first + 'Paste a code')
  await gone({ how: 'deleted', copy: 'going' })
  assert.equal(w.words(), first + 'Paste a code')
  await gone({ how: 'deleted', copy: 'gone' })
  assert.equal(w.words(), first + ' Its messages and keys were deleted from this computer.Paste a codeYour agentsSkill and programreadyRemove')
  await w.click('Paste a code')
  assert.deepEqual(w.of('cc.erase'), [{ press: 'gone' }])
})

test('more than one owner: which one comes back is asked, and the press carries that one', async () => {
  did = () => said
  let said: any = { ok: false, say: null, marked: null, owners: { team: 'acme', people: [{ ...person('Ana'), id: 'a1' }, { ...person('Ana', '7kq2'), id: 'a2' }] } }
  await enter()
  await write(CODE, 'c4')
  await write('Recovery code of your team', 'r1')
  await w.click('Recover')
  w.says('Recover your team', 'acme has more than one owner. Which one are you? The computers of the one you choose are turned off.', 'Anaowner', 'Ana \u00b7 7kq2owner')
  assert.deepEqual(labels(), [])
  assert.deepEqual(w.buttons(), ['This is me', 'This is me'])
  await enter()
  assert.deepEqual(w.buttons(), ['This is me', 'This is me'], 'another view does not take the question away')
  // What fails is said over the form again
  said = { ok: false, say: 'This code no longer works. Ask for a new one.', marked: null }
  const rows = w.place().all.filter((e) => e.className === 'row')
  await w.click('This is me', rows[1])
  assert.deepEqual(w.of('cc.enter').at(-1), { code: 'c4', teamName: null, name: null, label: 'Computer 1', recovery: 'r1', person: 'a2' })
  w.says('This code no longer works.')
  assert.ok(labels().length > 0)
})

test('a copy that is not fully erased says what the person can do, and nothing else', async () => {
  for (const how of ['removed', 'deleted', 'not_known'] as const) {
    await gone({ how, copy: 'going', stopped: 'Restart Orca to finish.' })
    assert.equal(w.words(), 'Restart Orca to finish.')
    assert.deepEqual(w.buttons(), [])
  }
})

test('the person turned this computer off: said as their own act', async () => {
  await gone({ mine: true })
  w.says('You turned it off on 24 Dec, 14:10. What it had received stays here. To come back, make a code on another of your computers.')
  w.not('Ana')
  await gone({ mine: true, copy: 'going' })
  w.says('You turned it off on 24 Dec, 14:10.')
  assert.deepEqual(w.buttons(), ['Delete this copy'])
})

test('a computer that a recovery turned off does not say that its person did it', async () => {
  await gone({ mine: true, recovered: true })
  w.says('It was turned off on 24 Dec, 14:10, when Ana came back with the recovery code. If that was not you, tell your team. What it had received stays here.')
  w.not('To come back')
  w.not('You turned it off')
  await gone({ mine: true, recovered: true, copy: 'going' })
  w.says('when Ana came back with the recovery code. If that was not you, tell your team.')
})

test('who is alone in the team is not told of other people when the copy goes', async () => {
  await gone({}, 'acme', { alone: true })
  await w.click('Delete this copy')
  assert.equal(w.words(), 'Delete the copy on this computer?The messages and keys of acme are deleted from here. This cannot be undone.Delete this copyKeep it')
})

test('out of the team, the agents\u2019 files can still be removed', async () => {
  await gone()
  w.says('Your agents', 'Skill and programready')
  assert.deepEqual(w.buttons().at(-1), 'Remove')
  const none = NOT_SET
  await w.click('Remove')
  assert.equal(w.of('cc.setup')[0].act, 'remove')
  await gone({}, 'acme', { setup: none })
  w.says('The skill and the program were removed.')
  w.not('Set up')
  // What was removed out of a team is not told in the next one
  await w.show({}, { setup: none })
  await w.tab('Team')
  w.says('Your agents cannot read messages yet.')
  // With none of them there is nothing to remove, and nothing to set up either
  await gone({}, 'acme', { setup: none })
  w.not('Set up', 'Your agents')
  await gone({ copy: 'going' })
  w.not('Your agents')
  // The Node that ran it is gone, and the files are there
  await gone({ press: 'p2' }, 'acme', { setup: { ...none, state: 'no_node', ours: true } })
  w.says('Skill and program')
})

test('with no team, the agents\u2019 files can still be removed, on every such screen', async () => {
  const none = NOT_SET
  const lost: GoneView['lost'] = []
  const screens: [string, (s: SetupView) => Promise<unknown>][] = [
    ['BackJoin a team', (s) => enter({}, s)],
    ['Start here', (s) => enter({}, s)],
    ['Join a team', (s) => enter({ waiting: 'join', text: 'Not yet.' }, s)],
    ['Create your team', (s) => enter({ waiting: 'create', text: 'Not yet.' }, s)],
    ['acme was deleted', (s) => gone({ how: 'deleted', copy: 'gone' }, 'acme', { setup: s })],
    ['acme no longer exists on the server', (s) => gone({ how: 'unknown', by: null, at: null }, 'acme', { setup: s })],
    ['This computer is out of step with acme', (s) => gone({ how: 'left_out', by: null, at: null, lost, owner: null }, 'acme', { setup: s })],
  ]
  for (const [title, show] of screens) {
    await show(READY)
    assert.ok(w.words().startsWith(title), w.words())
    assert.ok(w.words().endsWith('Your agentsSkill and programreadyRemove'), w.words())
    w.asked = []
    w.wait()
    await w.click('Remove')
    assert.deepEqual(w.of('cc.setup'), [{ act: 'remove', seen: READY.press }], title)
    await show(none)
    w.says(title, 'The skill and the program were removed.')
    w.not('Skill and programready', 'Set up')
    // In a team again nothing of it is told
    await w.show({}, { setup: none })
    await w.tab('Team')
    await show(none)
    w.not('Your agents', 'The skill and the program')
  }
  // Nor beside a question
  await gone({ how: 'left_out', by: null, at: null, lost, owner: null }, 'acme', { setup: READY })
  await w.click('Delete this copy')
  w.not('Your agents')
})

test('which owner: asked for the code that was pressed, whatever is typed or drawn meanwhile', async () => {
  let answer: (v: unknown) => void = () => {}
  const people = [{ ...person('Ana'), id: 'a1' }, { ...person('Cora'), id: 'a2' }]
  did = () => new Promise((r) => { answer = r })
  await enter()
  await write(CODE, 'c4')
  await write('Recovery code of your team', 'r1')
  await w.click('Recover')
  type(input('Recovery code of your team'), 'r2')
  answer({ ok: false, say: null, marked: null, owners: { team: 'acme', people } })
  await settle()
  // One read before the answer
  await enter({ waiting: 'recover', text: 'Not yet.' })
  w.not('This is me')
  await enter()
  did = () => ({ ok: true })
  await w.click('This is me', w.place().all.filter((e) => e.className === 'row')[1])
  const sent = w.of('cc.enter').at(-1)
  assert.deepEqual([sent.code, sent.recovery, sent.person], ['c4', 'r1', 'a2'])
})

test('which owner: a choice that got no answer, and then stopped, says why over the form', async () => {
  const people = [{ ...person('Ana'), id: 'a1' }, { ...person('Cora'), id: 'a2' }]
  did = () => ({ ok: false, say: null, marked: null, owners: { team: 'acme', people } })
  await enter()
  await write(CODE, 'c4')
  await write('Recovery code of your team', 'r1')
  await w.click('Recover')
  w.says('This is me')
  did = () => ({ ok: true })
  let fail: (e: Error) => void = () => {}
  did = () => new Promise((_, no) => { fail = no })
  await w.click('This is me', w.place().all.filter((e) => e.className === 'row')[1])
  await enter({ waiting: 'recover', text: 'Not yet.' })
  await enter({ stopped: 'This code no longer works. Ask for a new one.' })
  w.says('This code no longer works. Ask for a new one.')
  w.not('This is me')
  process.once('unhandledRejection', () => {})
  fail(new Error('gone'))
  await settle()
  did = () => ({ ok: true })
})

test('going, with no reason to tell: no empty line', async () => {
  await gone({ how: 'not_known', by: null, at: null, copy: 'going' })
  assert.deepEqual([w.words(), w.place().all.filter((e) => e.tagName === 'P' && e.textContent === '').length], ['Delete this copy', 0])
})
