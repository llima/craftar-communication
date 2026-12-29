import '../test-support/no-network'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { RETENTION_MAX, RETENTION_MIN } from '../protocol/index'
import { READY, RULE, computer, notice, person, settle, someone, today, w } from '../test-support/panel'

let changes: { items: unknown[]; before: number | null }
let seen: Record<string, string | null>
const more: Record<string, (i: any) => unknown> = {}
const acts = () => w.of('cc.act')
const pressed = (act: string, target: string | null, press: string, o: object = {}) => ({ act, target, press, typed: null, days: null, ...o })
const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString()
const invite = (o: object = {}) => ({ id: 'i1', kind: 'member' as const, person: null, until: hours(48), code: 'EXAMPLE-0000', press: 'cancel i1', ...o })

after(() => w.show({}, { screen: 'closed', team: null, projects: null }))
beforeEach(async () => {
  await import('./panel')
  await w.show({}, { screen: 'closed', team: null, projects: null })
  ;[changes, seen] = [{ items: [], before: null }, { a2: today(8, 10) }]
  for (const k of Object.keys(more)) delete more[k]
  Object.assign(w, { asked: [], copied: [] })
  w.answer = (name, i) => more[name]?.(i) ?? (name === 'cc.changes' ? changes : name === 'cc.seen' ? seen : { ok: true })
  await w.show()
  await w.tab('Team')
})

test('the team of an owner', () => {
  assert.equal(w.words(), 'Invite someonePeopleAna (you)owner \u00b7 2 computersBenmember \u00b7 1 computerRemoveYour computersOfficethis computerLaptoplast seen today, 08:10Turn off'
    + 'Add a computerHistoryKeep messages12 months, for the whole teamChangeYour agentsSkill and programreadyRemovePermission rulesClaude CodeCopyChange the recovery codeDelete team')
})

test('a member sees no button of an owner', async () => {
  await w.show({ owner: false, people: [someone('Ana', { role: 'owner', press: null }), someone('Ben', { me: true, press: null })] })
  assert.deepEqual(w.buttons(), ['Turn off', 'Add a computer', 'Remove', 'Copy'])
})

test('a computer never seen says nothing of when', async () => {
  seen = {}
  await w.show({}, { screen: 'closed', team: null, projects: null })
  await w.show()
  w.not('last seen')
})

test('an invitation: its code, once told that it was shown, and what is left of it', async () => {
  await w.click('Invite someone')
  assert.deepEqual(acts(), [pressed('invite', null, 'inv')])
  await w.show({ invites: [invite()] })
  w.says('InvitationEXAMPLE-0000Copy codeCancel invitationSend it to one person. It works once, for 48 hours. They paste it in Craftar Communication, in their Orca.', 'Open invitations', 'ends in 48 hours')
  await w.show({ invites: [invite()] })
  assert.deepEqual(w.of('cc.shown'), [{ id: 'i1' }])
  await w.click('Copy code')
  assert.deepEqual(w.copied, ['EXAMPLE-0000'])
  await w.click('Cancel invitation')
  assert.deepEqual(acts().at(-1), pressed('cancel', 'i1', 'cancel i1'))
  await w.show({ invites: [invite({ code: null, until: hours(0.5) })] })
  w.says('ends in 30 minutesIts code cannot be shown again. Cancel it and invite again.')
  w.not('EXAMPLE')
})

test('a code that nobody looks at is not told as shown', async () => {
  w.page.document.visibilityState = 'hidden'
  await w.show({ invites: [invite({ id: 'i2' })] })
  assert.deepEqual(w.of('cc.shown'), [])
  w.page.document.visibilityState = 'visible'
  await w.show({ invites: [invite({ id: 'i2' })] })
  assert.deepEqual(w.of('cc.shown'), [{ id: 'i2' }])
})

test('a computer of one\u2019s own', async () => {
  await w.click('Add a computer')
  assert.deepEqual(acts(), [pressed('computer', 'Ana', 'add')])
  await w.show({ invites: [invite({ kind: 'machine', person: person('Ana') })] })
  w.says('Add a computerEXAMPLE-0000Copy codeCancelPaste it in Craftar Communication on your other computer. It works once, for 15 minutes.')
  await w.click('Turn off')
  assert.deepEqual(acts().at(-1), pressed('turn-off', 'a2', 'off a2'))
})

test('Remove asks first, and the name of the team when it is an owner', async () => {
  await w.click('Remove Ben')
  assert.deepEqual(acts(), [])
  assert.equal(w.words(), 'Remove Ben from acme?Ben\u2019s computer is disconnected, and the team gets a new key. Ben keeps what was already received. To come back, Ben needs a new invitation.Remove BenKeep Ben')
  await w.click('Keep Ben')
  w.says('People')
  await w.click('Remove Ben')
  await w.click('Remove Ben')
  assert.deepEqual(acts(), [pressed('remove', 'Ben', 'remove Ben')])
  w.says('People')

  const people = [someone('Ana', { me: true, role: 'owner' }), someone('Ben', { role: 'owner', removeTyped: true })]
  await w.show({ people })
  await w.click('Remove Ben')
  assert.equal(w.words(), 'Remove Ben, an owner, from acme?Ben\u2019s computer is disconnected, and the team gets a new key and a new recovery code. Ben keeps what was already received.Type acme to confirmRemove BenKeep Ben')
  assert.deepEqual(w.buttons(), ['-Remove Ben', 'Keep Ben'])
  await w.types('ACME')
  assert.deepEqual(w.buttons(), ['-Remove Ben', 'Keep Ben'])
  await w.types(' acme ')
  await w.click('Remove Ben')
  assert.deepEqual(acts().at(-1), pressed('remove', 'Ben', 'remove Ben', { typed: ' acme ' }))
})

test('what was typed for one question never stands for another', async () => {
  await w.click('Delete team')
  await w.types('acme')
  await w.click('Keep it')
  await w.click('Delete team')
  assert.deepEqual([w.field().value, w.buttons()], ['', ['-Delete acme', 'Keep it']])
})

test('Remove refused is told beside the question, which stays', async () => {
  more['cc.act'] = () => ({ ok: false, say: 'Only an owner can do this now.', marked: null })
  await w.click('Remove Ben')
  await w.click('Remove Ben')
  w.says('Remove Ben from acme?', 'Only an owner can do this now.')
  // Somebody else took them out meanwhile
  await w.show({ people: [someone('Ana', { me: true, role: 'owner' })] })
  w.not('Remove Ben')
  await w.show()
  w.not('Remove Ben from acme?')
})

test('a person: their role, their computers, and a code when they have none', async () => {
  await w.click('Ben')
  assert.equal(w.words(), 'Back to TeamBenmemberComputer 1Turn offMake ownerRemoveAn owner can invite and remove people, other owners included, and can delete the team.')
  await w.click('Make owner')
  w.says('Make Ben an owner?An owner can invite and remove people, you included, and can delete the team.Make ownerKeep as member')
  await w.click('Make owner')
  assert.deepEqual(acts(), [pressed('owner', 'Ben', 'role Ben')])
  await w.show({ people: [someone('Ana', { me: true, role: 'owner' }), someone('Ben', { role: 'owner', computers: [computer('b1', 'Computer 1', { typed: true })] })] })
  await w.click('Make member')
  w.says('Make Ben a member?Ben stays in the team, and can no longer invite, remove or change it. The team gets a new recovery code.Make memberKeep as owner')
  await w.click('Keep as owner')
  await w.click('Turn off')
  w.says('Turn off Computer 1 of Ben?Ben is an owner and this is Ben\u2019s last computer. Ben cannot use the team until someone makes a code for a new one.Type acme to confirm')
  assert.deepEqual(w.buttons(), ['-Turn off', 'Keep it on'])
  await w.types('acme')
  await w.click('Turn off')
  assert.deepEqual(acts().at(-1), pressed('turn-off', 'b1', 'off b1', { typed: 'acme' }))

  const none = [someone('Ana', { me: true, role: 'owner' }), someone('Ben', { computers: [] })]
  await w.show({ people: none })
  assert.equal(w.words(), 'Back to TeamBenno computerA code lets whoever pastes it enter as Ben, read Ben\u2019s conversations and write as Ben. Send it only to Ben. Once it is used, Changes shows everyone that you made it.Code for a new computerRemove')
  await w.click('Code for a new computer')
  assert.deepEqual(acts().at(-1), pressed('computer', 'Ben', 'code Ben'))
  await w.show({ people: none, invites: [invite({ kind: 'machine', person: person('Ben') })] })
  w.says('EXAMPLE-0000', 'Send it only to Ben. It works once, for 48 hours.')
  w.not('A code lets')
  await w.click('Back to Team')
  w.says('no computer')
})

test('the days: what a shorter time deletes is counted before the button is there', async () => {
  let count: (v: unknown) => void = () => {}
  more['cc.preview'] = () => new Promise((r) => { count = r })
  await w.click('Change')
  assert.deepEqual([w.field().value, w.buttons()], ['365', ['-Change', 'Keep 12 months']])
  for (const bad of ['29', '36501', '-90', '9.5', 'x']) {
    await w.types(bad)
    assert.equal(w.buttons()[0], '-Change', bad)
  }
  await w.types('90', 330)
  assert.deepEqual([w.of('cc.preview'), w.buttons()[0]], [[{ days: 90 }], '-Change'])
  w.says('Keep messages for 90 days?', 'Days, from 30, or empty for no limit')
  count({ count: 41, say: null })
  await settle(710)
  await w.show()
  w.says('This deletes 41 messages for the whole team. A computer that is off deletes them when it connects.')
  await w.click('Change and delete')
  assert.deepEqual(acts(), [pressed('retention', null, 'ret', { days: 90 })])
  // Another number is another count, and one for the number before does not stand for it
  await w.click('Change')
  await w.types('90', 330)
  await w.types('60')
  count({ count: 41, say: null })
  await settle()
  w.not('This deletes')
  assert.equal(w.buttons()[0], '-Change')
  await settle(330)
  count({ count: null, say: 'Too many requests. Try again at 11:20.' })
  await settle()
  w.says('Too many requests.')
  assert.equal(w.buttons()[0], '-Change')
  // The count of a number that was left comes after that of the one that is there
  await w.types('90', 330)
  const late = count
  await w.types('45', 330)
  count({ count: 7, say: null })
  await settle()
  late({ count: 41, say: null })
  await settle()
  w.says('This deletes 7 messages for the whole team. A computer that is off deletes them when it connects.')
  await w.types('')
  await w.show()
  await w.click('Change')
  assert.deepEqual(acts().at(-1), pressed('retention', null, 'ret'))
})

test('the limits of the days are the protocol\u2019s', async () => {
  const { DAYS } = await import('./panel-team')
  assert.deepEqual([...DAYS], [RETENTION_MIN, RETENTION_MAX])
})

test('while a change is not done the others are off, and each person or computer says it', async () => {
  const text = 'Ben is not removed yet. Ben is still in the team and can still read new messages. Craftar Communication keeps trying.'
  await w.show({ busy: true, people: [someone('Ana', { me: true, role: 'owner' }), someone('Ben', { pending: 'still in the team' })] }, { notices: [notice({ kind: 'pending', text })] })
  w.says(text, 'member \u00b7 still in the team')
  assert.deepEqual(w.buttons().filter((b) => !b.startsWith('-')), ['Ben', 'Remove', 'Copy'], 'those of the agents\u2019 files stay')
})

test('the recovery code, and the whole team', async () => {
  await w.click('Change the recovery code')
  w.says('Change the recovery code?The team gets a new code and a new key, and the old code stops working. Open invitations stop working too.')
  await w.click('Change it')
  assert.deepEqual(acts(), [pressed('recovery', null, 'rec')])
  await w.show({}, { notices: [notice({ kind: 'recovery_code', title: 'Ben was removed', text: 'why', act: 'saved', code: 'AAA' })] })
  w.says('Ben was removedwhyAAACopy codeI saved it')
  await w.show()
  await w.click('Delete team')
  w.says('Delete the team acme?Every message is deleted on the server now, and on each computer that connects in the next 30 days. A computer that connects later, or that was removed before, can still have its copy. Nobody can use this team again. For up to 30 days the operator could still restore it, encrypted.')
  await w.types('acme')
  await w.click('Delete acme')
  assert.deepEqual(acts().at(-1), pressed('delete-team', null, 'del', { typed: 'acme' }))
})

test('a team of one is told the same when it is deleted', async () => {
  await w.show({ people: [someone('Ana', { me: true, role: 'owner' })] })
  await w.click('Delete team')
  w.says('Delete the team acme?Every message is deleted on the server now, and on each computer that connects in the next 30 days. A computer that connects later, or that was removed before, can still have its copy. Nobody can use this team again. For up to 30 days the operator could still restore it, encrypted.')
  w.not('people')
})

test('one owner is told, but not to a team of one', async () => {
  await w.show({ oneOwner: true })
  w.says('Your team has one owner. If you lose your computers and the recovery code')
  await w.show({ oneOwner: true, people: [someone('Ana', { me: true, role: 'owner' })] })
  w.not('one owner')
})

test('Changes: the approved ones, and the older ones near the end of the page', async () => {
  const change = (seq: number, text: string | null) => ({ seq, at: today(9, 20), type: 'x', text, by: text && 'invited by Ana' })
  const pages: Record<string, object> = { null: { items: [change(9, 'Cora joined'), change(8, null)], before: 8 }, 8: { items: [change(7, 'Ben joined')], before: null } }
  more['cc.changes'] = (i) => pages[String(i.before)]
  await w.show()
  w.says('ChangesCora joinedinvited by Ana \u00b7 09:20')
  w.not('Ben joined')
  w.place().scrollTop = 200
  w.place().dispatch('scroll')
  await settle()
  w.says('Ben joined')
  // The first page read again keeps what came after it, wherever the page is
  w.place().scrollTop = 0
  await w.show()
  w.says('Ben joined')
})

test('the permission rule is on the page only when it could not be copied, and is what is selected', async () => {
  const FAILED = 'Could not copy. The text is selected: copy it with your keyboard.'
  const { clipboard } = navigator
  const chosen = w.page.selected.length
  await w.show()
  w.not(RULE)
  try {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('no') } } })
    for (const n of [1, 2]) {
      await w.click('Copy')
      w.says(RULE + FAILED)
      assert.equal(w.page.selected.length, chosen + n)
      assert.equal(w.page.selected.at(-1)?.textContent, RULE)
    }
    // On a page that was left, nothing is selected any more
    for (const [away, back] of [[() => w.tab('Projects'), () => w.tab('Team')], [() => w.click('Ben'), () => w.click('Back to Team')], [() => w.click('Delete team'), () => w.click('Keep it')]]) {
      await away()
      await back()
      w.not(RULE, FAILED)
      await w.click('Copy')
      w.says(RULE + FAILED)
    }
    // The rule that is to be deleted by hand was not copied yet, and nobody says that it is selected
    more['cc.setup'] = () => {
      w.view!.setup = { ...READY, state: 'none', hand: false, ours: false, rule: null }
      return { did: { ok: true }, ruleToDelete: RULE, kept: [] }
    }
    await w.click('Remove', w.place().all.find((e) => e.className === 'row' && e.textContent.startsWith('Skill and program'))!)
    w.says(RULE + 'Copy rule')
    w.not(FAILED)
  } finally {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard })
    delete more['cc.setup']
  }
  await w.show({}, { screen: 'closed', team: null, projects: null })
  await w.show()
  await w.tab('Team')
  await w.click('Copy')
  w.not(RULE, FAILED)
  w.copied.splice(0)
})

test('the agents\u2019 files: Remove, what stays, and the rule that is the person\u2019s to delete', async () => {
  await w.click('Copy')
  assert.deepEqual(w.copied, [RULE])
  more['cc.setup'] = () => {
    w.view!.setup = { ...READY, state: 'none', hand: false, ours: false, rule: null }
    return { did: { ok: true }, ruleToDelete: RULE, kept: [] }
  }
  await w.click('Remove', w.place().all.find((e) => e.className === 'row' && e.textContent.startsWith('Skill and program'))!)
  assert.deepEqual(w.of('cc.setup'), [{ act: 'remove', seen: 'set' }])
  w.says('Your agentsThe skill and the program were removed. If you copied the permission rule, delete it from your settings too:' + RULE + 'Copy rule')
  await w.show({}, { screen: 'closed', team: null, projects: null })
  await w.show()
  await w.tab('Team')
  more['cc.setup'] = () => {
    w.view!.setup = { ...READY, state: 'none', hand: false, ours: false, rule: null }
    return { did: { ok: true }, ruleToDelete: RULE, kept: ['~/b/craftar-message'] }
  }
  await w.click('Remove', w.place().all.find((e) => e.className === 'row' && e.textContent.startsWith('Skill and program'))!)
  w.says('This file was changed by hand, so it stays:~/b/craftar-messageIf you copied the permission rule, delete it from your settings too:' + RULE)
  w.not('were removed')
  await w.show({}, { screen: 'closed', team: null, projects: null })
  await w.show()
  await w.tab('Team')
  more['cc.setup'] = () => {
    w.view!.setup = { ...READY, state: 'none', hand: false, ours: false, rule: null }
    return { did: { ok: true }, ruleToDelete: null, kept: ['~/b/one', '~/b/two'] }
  }
  await w.click('Remove', w.place().all.find((e) => e.className === 'row' && e.textContent.startsWith('Skill and program'))!)
  w.says('These files were changed by hand, so they stay:~/b/one~/b/two')
})

test('Remove and Turn off count the computers', async () => {
  const laptops = (n: number) => Array.from({ length: n }, (_, i) => computer(`b${i}`, `Laptop ${i}`))
  for (const [n, says] of [[0, 'The team gets a new key.'], [1, 'Ben\u2019s computer is disconnected, and the team gets a new key.'], [2, 'All of Ben\u2019s computers are disconnected, and the team gets a new key.']] as const) {
    for (const typed of [false, true]) {
      await w.show({ people: [someone('Ana', { me: true, role: 'owner' }), someone('Ben', { computers: laptops(n), role: typed ? 'owner' : 'member', removeTyped: typed })] })
      await w.tab('Team')
      if (w.buttons().includes('Ben')) await w.click('Ben')
      await w.click('Remove')
      w.says((typed ? 'Remove Ben, an owner, from acme?' : 'Remove Ben from acme?') + (typed ? says.replace(/\.$/, ' and a new recovery code.') : says) + ' Ben keeps what was already received.')
      await w.click('Keep Ben')
      if (w.buttons().includes('Back to Team')) await w.click('Back to Team')
    }
  }
  await w.show({ people: [someone('Ana', { me: true, role: 'owner' }), someone('Ben', { computers: laptops(3) })] })
  await w.click('Ben')
  await w.click('Turn off', w.place().all.find((e) => e.className === 'row')!)
  w.says('Ben keeps the other computers.')
})

test('agents\u2019 files that are not there', async () => {
  await w.show({}, { setup: { ...READY, state: 'none', hand: false, ours: false, rule: null } })
  w.says('Your agents cannot read messages yet.')
  await w.click('Set up')
  assert.ok(w.buttons().includes('Not now'))
})

test('a code for somebody else: when it was made, how long it works, and why it was not cancelled', async () => {
  const people = [someone('Ana', { me: true, role: 'owner' }), someone('Ben', { computers: [] })]
  const invites = [invite({ id: 'i7', kind: 'machine' as const, person: person('Ben'), until: hours(47.99) })]
  await w.show({ people, invites })
  w.says('Created today', 'Ben \u00b7 ends in 48 hours')
  assert.deepEqual(w.of('cc.shown'), [], 'its code is on the page of Ben')
  await w.click('Ben')
  await settle()
  assert.deepEqual(w.of('cc.shown'), [{ id: 'i7' }])
  w.not('15 minutes')
  more['cc.act'] = () => ({ ok: false, say: 'The service did not answer. Try again when you are connected.', marked: null })
  await w.click('Cancel')
  assert.equal(w.words().split('The service did not answer.').length, 2)
  await w.click('Back to Team')
  assert.equal(w.words().split('The service did not answer.').length, 2)
})

test('a shorter time that was refused is counted again, and can be pressed', async () => {
  let n = 41
  more['cc.preview'] = () => ({ count: n, say: null })
  more['cc.act'] = () => ({ ok: false, say: 'Too many requests. Try again at 11:20.', marked: null })
  await w.click('Change')
  await w.types('60', 330)
  await w.click('Change and delete')
  w.says('Too many requests.')
  n = 50
  await settle(330)
  assert.equal(w.of('cc.preview').length, 2)
  w.says('This deletes 50 messages for the whole team. A computer that is off deletes them when it connects.')
  await w.click('Change and delete')
  assert.equal(acts().length, 1, 'another number is another press')
  await w.click('Change and delete')
  assert.equal(acts().length, 2)
})

test('nothing of one team shows in the next', async () => {
  more['cc.act'] = () => ({ ok: false, say: 'Only an owner can do this now.', marked: null })
  await w.click('Invite someone')
  w.says('Only an owner can do this now.')
  let late: (v: unknown) => void = () => {}
  more['cc.changes'] = () => new Promise((r) => { late = r })
  await w.show()
  await w.show({}, { screen: 'enter', team: null, projects: null })
  const old = late
  await w.show()
  old({ items: [{ seq: 1, at: today(9, 0), type: 'x', text: 'Old joined', by: 'invited by Zoe' }], before: null })
  await settle()
  w.not('Only an owner can do this now.', 'Old joined')
  late({ items: [], before: null })
  await settle()
})

test('one reading at a time, and when each computer was seen once a minute', async () => {
  let [now, most] = [0, 0]
  more['cc.changes'] = async () => { most = Math.max(most, ++now); await settle(8); now--; return { items: [], before: null } }
  const n = w.of('cc.seen').length
  for (let i = 0; i < 3; i++) await w.show()
  await settle(40)
  assert.deepEqual([most, w.of('cc.seen').length], [1, n])
})

test('an answer to one question does not close the next', async () => {
  let done: (v: unknown) => void = () => {}
  more['cc.act'] = () => new Promise((r) => { done = r })
  await w.click('Remove Ben')
  await w.click('Remove Ben')
  await w.click('Keep Ben')
  await w.click('Change the recovery code')
  done({ ok: true })
  await settle()
  w.says('Change the recovery code?')
})

test('a code that Ben made for a second computer lives 15 minutes', async () => {
  await w.show({ people: [someone('Ana', { me: true, role: 'owner' }), someone('Ben')], invites: [invite({ kind: 'machine' as const, person: person('Ben'), until: hours(0.2) })] })
  w.says('Created today', 'Ben \u00b7 ends in 12 minutes')
})

test('a count that failed is made again once there is a connection, and says so once', async () => {
  const say = 'The service did not answer. Try again when you are connected.'
  let n: number | null = 41
  more['cc.preview'] = () => ({ count: n, say: n === null ? say : null })
  more['cc.act'] = () => ({ ok: false, say, marked: null })
  await w.click('Change')
  await w.types('60', 330)
  n = null
  await w.click('Change and delete')
  await settle(330)
  assert.equal(w.words().split(say).length, 2)
  n = 41
  await w.show()
  await settle(330)
  await w.show()
  await w.click('Change and delete')
  assert.equal(acts().length, 2)
})

test('a press that fails after the team was left says nothing in the next', async () => {
  let done: (v: unknown) => void = () => {}
  more['cc.act'] = () => new Promise((r) => { done = r })
  await w.click('Invite someone')
  await w.show({}, { screen: 'enter', team: null, projects: null })
  done({ ok: false, say: 'Only an owner can do this now.', marked: null })
  await settle()
  await w.show()
  w.not('Only an owner can do this now.')
})

test('an invitation whose time ended leaves by itself: the view is read, and not only the tab', async () => {
  const { setTimeout: real } = globalThis
  const due: (() => void)[] = []
  Object.assign(globalThis, { setTimeout: (f: () => void, ms: number) => (ms === 60_000 ? (due.push(f), 0) : real(f, ms)) })
  try {
    await w.show({ invites: [invite({})] })
    await settle()
    w.says('Open invitations')
    w.view = { ...w.view!, team: { ...w.view!.team!, invites: [] } }
    due.at(-1)!()
    await settle()
    w.not('Open invitations')
  } finally {
    Object.assign(globalThis, { setTimeout: real })
  }
})

test('no limit: the question, and the row after it', async () => {
  await w.click('Change')
  await w.types('')
  w.says('Keep messages with no limit?')
  await w.types('7')
  w.not('with no limit?')
  w.says('Keep messages')
  await w.show({ retentionDays: null })
  await w.show({}, { screen: 'closed', team: null, projects: null })
  await w.show({ retentionDays: null })
  await w.tab('Team')
  w.says('Keep messagesno limit, for the whole team')
})

test('a computer that is not the last one of its person: what turning it off does', async () => {
  await w.show({ people: [someone('Ana', { me: true, role: 'owner' }), someone('Ben', { computers: [computer('b1', 'Laptop'), computer('b2', 'Office')] })] })
  await w.click('Ben')
  await w.click('Turn off', w.place().all.find((e) => e.className === 'row')!)
  w.says('Turn off Laptop of Ben?', 'It is disconnected, and the team gets a new key. Ben keeps the other computer.')
})

test('a change that nobody else made has only its time', async () => {
  changes = { items: [{ seq: 3, at: today(8, 10), type: 'recover', text: 'Ana came back with the recovery code', by: '' }], before: null }
  await w.show()
  w.says('Ana came back with the recovery code08:10')
})

test('files that were removed only in part: why, and Remove again', async () => {
  const setup = { ...READY, state: 'broken' as const, hand: false, rule: null }
  more['cc.setup'] = () => ({ did: { ok: false, say: 'Some files for your agents could not be removed. Try again.', marked: null }, ruleToDelete: null, kept: [] })
  await w.show({}, { setup })
  await w.click('Remove', w.place().all.find((e) => e.className === 'row' && e.textContent.startsWith('Skill and program'))!)
  w.says('Your agents cannot read messages yet.', 'Skill and program', 'Some files for your agents could not be removed. Try again.')
  w.not('Skill and programready')
  await w.show({}, { setup: { ...setup, ours: false } })
  w.not('Skill and program')
})

test('what was removed is told until another tab is opened, and then it can be set up again', async () => {
  await w.show()
  await w.tab('Team')
  more['cc.setup'] = () => {
    w.view!.setup = { ...READY, state: 'none', hand: false, ours: false, rule: null }
    return { did: { ok: true }, ruleToDelete: RULE, kept: [] }
  }
  await w.click('Remove', w.place().all.find((e) => e.className === 'row' && e.textContent.startsWith('Skill and program'))!)
  w.says('The skill and the program were removed.')
  await w.tab('Team')
  w.says('The skill and the program were removed.')
  await w.tab('Projects')
  await w.tab('Team')
  w.not('were removed')
  assert.ok(w.buttons().includes('Set up'))
})
