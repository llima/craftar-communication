import '../test-support/no-network'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Refused } from '../protocol/index'
import { Stopped } from './changes'
import { ServiceError } from './connection'
import { StoreFailed } from './host'
import { SAY, cameBack, changeWords, lostAndLeft, notDone, notRead, why, whyStopped, type During } from './sentences'

const at = (h: number, m: number) => new Date(2026, 0, 2, h, m).getTime()

test('why a press failed: never as done, and never a sentence for another cause', () => {
  const now = at(11, 0)
  for (const [e, during, says] of [
    [new StoreFailed(), 'send', 'Craftar Communication could not save this. Nothing was sent.'],
    [new Stopped('changed'), 'remove', 'This changed while you were looking. Read it again.'],
    [new Stopped('owner'), 'remove', 'Only an owner can do this now.'],
    [new Stopped('no_key'), 'remove', 'This computer does not hold the current team key yet. Nothing was changed. Try again later.'],
    [new Refused('code_invalid', 'recovery'), 'recover', 'This is not the recovery code of this team now.'],
    [new Refused('code_invalid', 'code'), 'join', 'This code is not right. Copy it again, whole.'],
    [new ServiceError('code_invalid'), 'join', 'This code no longer works. Ask for a new one.'],
    [new ServiceError('invite_closed'), 'join', 'This code no longer works. Ask for a new one.'],
    [new ServiceError('unauthenticated'), 'recover', 'This is not the recovery code of this team now.'],
    [new ServiceError('code_invalid'), 'recover', 'This code no longer works. Ask for a new one.'],
    [new ServiceError('forbidden'), 'invite', 'Only an owner can do this now.'],
    [new ServiceError('restoring'), 'invite', 'The service is restoring your team. Nothing was changed. Try again when it is ready.'],
    [new ServiceError('rate_limited', 1_200), 'invite', 'Too many requests. Try again at 11:20.'],
    [new ServiceError('too_large'), 'send', 'This text is too long. Make it shorter, or write two messages.'],
    [new ServiceError('lost'), 'remove', 'The service did not answer. Try again when you are connected.'],
    [new Error('anything'), 'remove', null],
    [new Refused('invalid', 'name'), 'join', 'Each name needs 1 to 60 characters, on one line.'],
    [new ServiceError('forbidden'), 'join', 'This computer is already in a team, or is still joining one.'],
    [new ServiceError('limit_reached'), 'invite', SAY.invites],
    [new ServiceError('limit_reached'), 'create', 'No new teams can be created now. You can still join a team with a code.'],
  ] as [unknown, During, string | null][]) assert.equal(why(e, during, SAY.invites, now), says, `${String(e)} ${during}`)
  const limit = 'Your team reached a limit of the service. Nothing was changed. Try again later.'
  assert.equal(why(new ServiceError('limit_reached'), 'recovery'), limit, 'a limit nobody can name is not given the name of another')
  assert.equal(whyStopped('limit_reached', 'invite', null), limit)
  assert.equal(whyStopped('rate_limited', 'remove', null), 'Your last change was not made: the service had too many requests. Do it again in a few minutes.')
})

test('a change that has no answer is said as not done, with who it touches', () => {
  const keeps = ' Craftar Communication keeps trying.'
  assert.equal(notDone('remove', 'Ben'), 'Ben is not removed yet. Ben is still in the team and can still read new messages.' + keeps)
  assert.equal(notDone('turn-off', 'Ben', 'Laptop'), 'Laptop of Ben is not turned off yet. It can still read and send messages.' + keeps)
  assert.equal(notDone('delete-message', 'Ben'), 'This message is not deleted yet. Ben still has it.' + keeps)
  assert.equal(notDone('delete-team'), 'The team is not deleted yet. Everyone still has it.' + keeps)
  assert.equal(notDone('delete-team', '', '', true), 'The team is not deleted yet.' + keeps)
  assert.equal(notDone('computer', 'Ben'), notDone('invite'))
  assert.equal(notDone('owner', 'Ben'), 'This change is not done yet.' + keeps)
})

test('a text that came back, and a message that nobody read, say why', () => {
  const back = (why: string, code: string | null = null, until: string | null = null) => cameBack({ why, code, until } as any, 'Ben')
  assert.equal(back('unconfirmed'), 'The service cannot confirm that this was sent. Send makes a new message, so Ben may get it twice.')
  assert.equal(back('conversation_gone'), 'That conversation no longer exists on the server. This would start a new one.')
  assert.equal(back('refused', 'rate_limited', new Date(at(11, 20)).toISOString()), 'Not sent. You reached 60 messages in one hour. You can send it again at 11:20.')
  assert.equal(back('refused', 'too_large'), SAY.long)
  assert.equal(back('refused', 'limit_reached'), 'Not sent. The service has no more room for your messages. Delete old ones that you wrote, then send it again.')
  assert.equal(back('recipient_left'), 'Ben is no longer in the team, so this was not sent. Copy what you need, then discard it.')
  assert.equal(back('not_delivered'), 'Not delivered. The service lost it in a restore. Send it again if you still want to.')
  assert.equal(lostAndLeft('Ben'), 'Ben is no longer in the team, and the service lost this message in a restore. Copy what you need, then discard it.')
  assert.equal(notRead('unread', 'COORDINATOR', 'acme-shop'), 'COORDINATOR in acme-shop did not read it in 24 hours. Choose again.')
  assert.equal(notRead('changed', 'COORDINATOR', 'acme-shop'), 'COORDINATOR in acme-shop started a new conversation before it read this. Choose again.')
  assert.equal(notRead('closed', 'COORDINATOR', 'acme-shop'), null)
  assert.equal(notRead('moved', 'COORDINATOR', 'acme-shop'), null)
})

test('each record of the log in the words of Changes', () => {
  const says = (type: string, o: { machine?: string; is?: unknown } = {}) => changeWords({ type, machine: null, is: null, ...o } as any, 'Ben', 'Ana', 'Laptop')
  const by = 'by Ana'
  assert.deepEqual(says('role', { is: 'member' }), { text: 'Ben is now a member', by })
  assert.deepEqual(says('role', { is: 'owner' }), { text: 'Ben is now an owner', by })
  assert.deepEqual(says('remove'), { text: 'Ben was removed', by })
  assert.deepEqual(says('remove', { is: 'recovery' }), { text: 'Ben was removed', by })
  assert.deepEqual(says('remove', { machine: 'm' }), { text: 'Laptop of Ben was turned off', by })
  assert.deepEqual(says('rekey'), { text: 'The team has a new key', by })
  assert.deepEqual(says('rekey', { is: 'recovery' }), { text: 'The team has a new recovery code', by })
  assert.deepEqual(says('settings', { is: 90 }), { text: 'Messages are now kept for 90 days', by })
  assert.deepEqual(says('settings', { is: 365 }), { text: 'Messages are now kept for 12 months', by })
  assert.deepEqual(says('settings'), { text: 'Messages are now kept with no limit', by })
  assert.deepEqual(says('recover', { machine: 'm', is: 'recovery' }), { text: 'Ben came back with the recovery code', by: '' })
  assert.deepEqual(says('invite'), { text: 'An invitation was made', by })
  assert.deepEqual(says('invite-revoked'), { text: 'An invitation was cancelled', by })
  assert.equal(says('team-deleted'), null)
})
