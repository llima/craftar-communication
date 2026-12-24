import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Refused } from '../protocol/index'
import { Stopped } from './changes'
import { ServiceError } from './connection'
import { StoreFailed } from './host'
import { SAY, cameBack, notDone, notRead, why, type During } from './sentences'

const at = (h: number, m: number) => new Date(2026, 0, 2, h, m).getTime()

test('why a press failed: never as done, and never a sentence for another cause', () => {
  const now = at(11, 0)
  for (const [e, during, says] of [
    [new StoreFailed(), 'send', 'Craftar Communication could not save this. Nothing was sent.'],
    [new Stopped('changed'), 'remove', 'This changed while you were looking. Read it again.'],
    [new Stopped('owner'), 'remove', 'Only an owner can do this now.'],
    [new Stopped('no_key'), 'remove', null],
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
    [new Refused('invalid', 'name'), 'join', null],
    [new ServiceError('forbidden'), 'join', null],
    [new ServiceError('limit_reached'), 'invite', SAY.invites],
  ] as [unknown, During, string | null][]) assert.equal(why(e, during, SAY.invites, now), says, `${String(e)} ${during}`)
  assert.equal(why(new ServiceError('limit_reached'), 'recovery'), null, 'a limit nobody can name is not given the name of another')
})

test('a change that has no answer is said as not done, with who it touches', () => {
  const keeps = ' Craftar Communication keeps trying.'
  assert.equal(notDone('remove', 'Ben'), 'Ben is not removed yet. Ben is still in the team and can still read new messages.' + keeps)
  assert.equal(notDone('turn-off', 'Ben', 'Laptop'), 'Laptop of Ben is not turned off yet. It can still read and send messages.' + keeps)
  assert.equal(notDone('delete-message', 'Ben'), 'This message is not deleted yet. Ben still has it.' + keeps)
  assert.equal(notDone('delete-team'), 'The team is not deleted yet. Everyone still has it.' + keeps)
  assert.equal(notDone('computer', 'Ben'), notDone('invite'))
  assert.equal(notDone('owner', 'Ben'), 'This change is not done yet.' + keeps)
})

test('a text that came back, and a message that nobody read, say why', () => {
  const back = (why: string, code: string | null = null, until: string | null = null) => cameBack({ why, code, until } as any, 'Ben')
  assert.equal(back('unconfirmed'), 'The service cannot confirm that this was sent. Send makes a new message, so Ben may get it twice.')
  assert.equal(back('conversation_gone'), 'That conversation no longer exists on the server. This would start a new one.')
  assert.equal(back('refused', 'rate_limited', new Date(at(11, 20)).toISOString()), 'Not sent. You reached 60 messages in one hour. You can send it again at 11:20.')
  assert.equal(back('refused', 'too_large'), SAY.long)
  // The service has no more room: nothing changed, and its sentence waits for the user
  assert.equal(back('refused', 'limit_reached'), null)
  assert.equal(back('recipient_left'), null)
  assert.equal(notRead('unread', 'COORDINATOR', 'acme-shop'), 'COORDINATOR in acme-shop did not read it in 24 hours. Choose again.')
  assert.equal(notRead('changed', 'COORDINATOR', 'acme-shop'), 'COORDINATOR in acme-shop started a new conversation before it read this. Choose again.')
  assert.equal(notRead('closed', 'COORDINATOR', 'acme-shop'), null)
})
