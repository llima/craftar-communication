// Every sentence that the panel shows because of something the worker says, letter for letter as the user approved it
// (Spec 69 section 4). A name that comes in is already `shown`. `OPEN` names each one that is
// still to be approved, and `release.yml` releases nothing while it holds one.

import { Refused, type ErrorCode } from '../protocol/index'
import type { Act } from './changes'
import { Stopped } from './changes'
import { ServiceError } from './connection'
import type { Delivery } from './deliveries'
import { StoreFailed } from './host'
import type { Refusal } from './mail'
import type { Back } from './outbox'
import type { Change } from './team'

/** Waiting for the user: `SAY.no_teams`, which is the approved page's sentence without the limit that it named */
export const OPEN = ['no_teams'] as const

export const SAY = {
  changed: 'This changed while you were looking. Read it again.',
  typed: 'Type the name of the team exactly as it is shown.',
  service: 'The service did not answer. Try again when you are connected.',
  restoring: 'The service is restoring your team. Nothing was changed. Try again when it is ready.',
  owner: 'Only an owner can do this now.',
  full_team: 'The team is full: 100 people.',
  computers: 'You have 5 computers. Turn one off first.',
  invites: '20 invitations are open. Cancel one first.',
  store: 'Craftar Communication could not save this. Nothing was sent.',
  code: 'This code is not right. Copy it again, whole.',
  code_over: 'This code no longer works. Ask for a new one.',
  recovery: 'This is not the recovery code of this team now.',
  hidden: 'This text has hidden characters. They are now shown as codes. Read it again, then send.',
  empty: 'Write something first.',
  long: 'This text is too long. Make it shorter, or write two messages.',
  orca: 'Orca did not answer. Try again.',
  hand: 'Your agents cannot read messages yet.',
  other: 'Another Orca on this computer already serves your agents.',
  no_key: 'This computer does not hold the current team key yet. Nothing was changed. Try again later.',
  names: 'Each name needs 1 to 60 characters, on one line.',
  entering: 'This computer is already in a team, or is still joining one.',
  limit: 'Your team reached a limit of the service. Nothing was changed. Try again later.',
  no_teams: 'No new teams can be created now. You can still join a team with a code.',
  epochs: 'You turned off too many computers this month. Ask an owner to turn this one off.',
  own_codes: 'Too many codes for new computers are open. Wait 15 minutes, or cancel one of yours.',
  too_many: 'Your last change was not made: the service had too many requests. Do it again in a few minutes.',
  files: 'Some files for your agents could not be written. Your messages are safe. Try again.',
  files_stay: 'Some files for your agents could not be removed. Try again.',
} as const

const both = (all: string[]): string => (all.length < 2 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`)
const KEEPS = ' Craftar Communication keeps trying.'

export const NOTICE = {
  closed: 'The service is not open yet. Update Craftar Communication when it is.',
  restoring: 'The service is restoring your team. You can read what is here. Messages you send leave when it is ready.',
  operator: (seq: number, hash: string) => `For the operator, if asked: this computer has record ${seq}, ${hash}`,
  operator_stopped: (seq: number, hash: string) => `For the operator: this computer has record ${seq}, ${hash}`,
  not_known: 'The service went back to an earlier moment and does not know this computer yet. It keeps what it has and keeps trying. If your team goes on without it, ask an owner for a new code.',
  offer_stopped: 'This computer knows changes of the team that the service lost, and could not hand them over. Tell whoever runs the service, before they open the team again.',
  /** Whom this computer knows to be removed, and which computers turned off, that the team has again */
  left_out_owner: (persons: string[], computers: string[] = []) => {
    const back = [...persons, ...computers]
    const first = back.length === 0 ? '' : `${both(back)} ${back.length === 1 ? 'is' : 'are'} in the team again. `
    const acts = [persons.length > 0 && `remove ${both(persons)}`, computers.length > 0 && `turn off ${both(computers)}`].filter((x) => x !== false).join(' and ')
    const then = computers.length > 0 ? `. ${acts[0].toUpperCase()}${acts.slice(1)} first` : acts && `, and ${acts} first`
    return `${first}From a computer that still follows the team, make these changes again${then}. If no owner has one, ask the operator for a code, and use it with your recovery code from before.`
  },
  update: "Your team uses something this version does not know. Update Craftar Communication in Orca\u2019s plugins to connect again. Nothing is lost.",
  hidden_change: 'Someone in your team knows a change that the server does not show you. A person may have been removed. Ask your team before you send something private.',
  two_logs: (who: string) =>
    `${who}\u2019s computer and yours have two different histories of who belongs to the team. That message was refused. Compare with ${who}, outside this app, before you send something private.`,
  bad_key: (who: string) =>
    `The new team key that ${who} made does not open here. You cannot read or send until an owner repairs it. Some messages written meanwhile may stay closed.`,
  bad_key_repaired: (who: string) => `A team key that ${who} made did not open here. An owner repaired it. Some messages written meanwhile may stay closed.`,
  bad_log: 'The service shows a history of your team that this computer cannot confirm. Nothing new was accepted. Ask your team before you send something private.',
  unproved: 'The service says this computer is no longer in the team, but shows no proof. Nothing was erased.',
  not_saving: 'Orca stopped saving on this computer. Nothing new is kept until you restart Orca.',
  no_keys: 'This computer is in the team, but the team key did not come with the code. It cannot read or send. Ask an owner to remove it and invite you again.',
  missed: (who: string) => `This message was deleted here. The service had gone back to an earlier moment and no longer had it, so ${who} may still have it until it expires.`,
  erase_stopped: 'This copy is not fully erased yet. Restart Orca to finish.',
  erase_locked: 'This copy is not fully erased yet, because the key store of your system does not answer. Unlock it and keep Orca open. Craftar Communication keeps trying.',
  not_taken: (who: string) => `The service does not take this message. If you stop and send it again, ${who} may get it twice.`,
  has_computers: (who: string) => `${who} has 5 computers. Turn one off first.`,
  bad_key_owner: 'Only owners see this button.',
  offline: 'Offline. Trying again on its own.',
  locked: 'Offline. The key store of your system does not answer, so your messages cannot be read. Unlock it, then try again.',
  full: 'This computer has no more room for messages. Hand over or set aside some, and the others arrive.',
  other_orca: 'Another Orca on this computer already serves your agents. Hand messages over from there.',
  channel_failed: 'Your agents cannot reach Craftar Communication on this computer. Restart Orca.',
  lost_page: 'Some drafts kept on this computer could not be read, and were lost.',
  recovery: 'Keep this recovery code somewhere safe. It is shown only now.',
  ready: (team: string) => `Team ${team} is ready`,
  created: 'Keep it somewhere safe. It stays here until you press I saved it.',
  created_more: 'If every computer of the team is lost, this code and one from the operator open the history again.',
  recovery_removed: (who: string) =>
    `${who} was an owner and may have the recovery code, so your team has a new one. The old one no longer works. Keep this one somewhere safe. It is shown only now.`,
  removed: (who: string) => `${who} was removed`,
  cancelled: (n: number) => (n === 1 ? '1 open invitation stopped working. Invite that person again.' : `${n} open invitations stopped working. Invite those people again.`),
  no_key: 'This computer does not hold the key of this message yet. It opens by itself when the key arrives.',
  orphan: 'The message it answers is no longer kept.',
  alike: (name: string, joined: string) => `Two people in your team have names that look like ${name}. This is the one who joined on ${joined}.`,
} as const

const WHY_REFUSED: Record<Refusal, string> = {
  proof: 'It could not be proved that someone in your team wrote it, so its text is not shown.',
  hidden: 'It depends on a change of the team that the server does not show.',
  unreadable: 'It could not be read.',
  newer: 'It needs a newer version of Craftar Communication.',
}

const clock = (at: number) => {
  const d = new Date(at)
  return [d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':')
}

export const refusedMessage = (at: string, why: Refusal) => `A message was refused at ${clock(Date.parse(at))}. ${WHY_REFUSED[why]}`
export const tooMany = (at: number) => `Too many requests. Try again at ${clock(at)}.`

/** What is still true while a change is not done (Spec 69 section 4.5). `who`: the person it touches; `computer`: its name. */
export function notDone(act: Act | 'join' | 'create' | 'recover', who = '', computer = ''): string {
  const says = {
    remove: `${who} is not removed yet. ${who} is still in the team and can still read new messages.`,
    invite: 'The invitation is not ready yet. Its code shows up here when it works.',
    join: 'You are not in the team yet. You do not need to paste the code again.',
    create: 'Your team is not ready yet. You do not need to paste the code again.',
    recover: 'Your team is not recovered yet. Your lost computers are still on, and the old recovery code still works. Keep it.',
    'delete-message': `This message is not deleted yet. ${who} still has it.`,
    'turn-off': `${computer} of ${who} is not turned off yet. It can still read and send messages.`,
    recovery: 'The recovery code is not changed yet. The old one still works.',
    'delete-team': 'The team is not deleted yet. Everyone still has it.',
  } as Partial<Record<typeof act, string>>
  return (says[act === 'computer' ? 'invite' : act] ?? 'This change is not done yet.') + KEEPS
}

export const leftTeam = (who: string): string => `${who} is no longer in the team, so this was not sent. Copy what you need, then discard it.`

/** The service had it, and lost it: it is not said to be unsent */
export const lostAndLeft = (who: string): string => `${who} is no longer in the team, and the service lost this message in a restore. Copy what you need, then discard it.`

/** Why a text is not sent, in its conversation */
export function cameBack(b: Pick<Back, 'why' | 'code' | 'until'>, who: string): string {
  switch (b.why) {
    case 'conversation_gone':
      return 'That conversation no longer exists on the server. This would start a new one.'
    case 'unconfirmed':
      return `The service cannot confirm that this was sent. Send makes a new message, so ${who} may get it twice.`
    case 'not_delivered':
      return 'Not delivered. The service lost it in a restore. Send it again if you still want to.'
    case 'recipient_left':
      return leftTeam(who)
    default:
      if (b.code === 'limit_reached') return 'Not sent. The service has no more room for your messages. Delete old ones that you wrote, then send it again.'
      return b.code === 'rate_limited' && b.until ? `Not sent. You reached 60 messages in one hour. You can send it again at ${clock(Date.parse(b.until))}.` : b.code === 'too_large' ? SAY.long : SAY.changed
  }
}

/** Why a delivery that nobody read waits for the person again. One whose terminal closed, or whose project changed, says nothing. */
export function notRead(why: Delivery['cancelled'], tab: string, where: string): string | null {
  if (why === 'unread') return `${tab} in ${where} did not read it in 24 hours. Choose again.`
  if (why === 'changed') return `${tab} in ${where} started a new conversation before it read this. Choose again.`
  return null
}

/** As the panel says how long messages stay */
const kept = (days: number) => (days === 365 ? '12 months' : `${days} days`)

/** A record of the team's log, in the words of *Changes*, which does not ask for the invitations: only the list of a computer that was left out tells them.
 * `computer`: the name of the one it touched. `null`: it is told nowhere. */
export function changeWords(c: Pick<Change, 'type' | 'machine' | 'is'>, who: string, by: string, computer: string): { text: string; by: string } | null {
  if (c.type === 'join') return c.is === 'person' ? { text: `${who} joined`, by: `invited by ${by}` } : { text: `${who} has a new computer`, by: `code from ${by}` }
  // It is signed by the computer that came back, with nobody else
  if (c.type === 'recover') return { text: `${who} came back with the recovery code`, by: '' }
  const says: Partial<Record<Change['type'], string>> = {
    role: c.is === 'owner' ? `${who} is now an owner` : `${who} is now a member`,
    remove: c.machine === null ? NOTICE.removed(who) : `${computer} of ${who} was turned off`,
    rekey: c.is === 'recovery' ? 'The team has a new recovery code' : 'The team has a new key',
    invite: 'An invitation was made',
    'invite-revoked': 'An invitation was cancelled',
    settings: typeof c.is === 'number' ? `Messages are now kept for ${kept(c.is)}` : 'Messages are now kept with no limit',
  }
  const text = says[c.type]
  return text === undefined ? null : { text, by: `by ${by}` }
}

export type During = Act | 'join' | 'create' | 'recover' | 'send' | 'preview'
const ENTERS: readonly During[] = ['join', 'create', 'recover']

/** Why a change that waited ended without being done */
export function whyStopped(end: 'changed' | 'owner' | 'lost' | ErrorCode, act: Act, limit: string | null): string | null {
  if (end === 'owner' || end === 'changed') return SAY[end]
  // When it would work again was said to nobody
  return end === 'rate_limited' ? SAY.too_many : why(new ServiceError(end), act, limit)
}

/** What a press that failed says. `limit`: which one was reached, by what the team's log shows. `null`: nothing here names it. */
export function why(e: unknown, during: During, limit: string | null = null, now = Date.now()): string | null {
  if (e instanceof StoreFailed) return SAY.store
  if (e instanceof Stopped) return e.why === 'no_key' ? SAY.no_key : e.why === 'owner' ? SAY.owner : SAY.changed
  if (e instanceof Refused) {
    if (e.where === 'recovery') return SAY.recovery
    if (ENTERS.includes(during)) return e.where === 'name' ? SAY.names : SAY.code
    return e.reason === 'too_large' ? SAY.long : SAY.changed
  }
  // Of this computer, and not of the service
  if (!(e instanceof ServiceError)) return null
  switch (e.code) {
    case 'lost':
    case 'internal':
      return SAY.service
    case 'rate_limited':
      return tooMany(now + (e.retryAfter ?? 60) * 1_000)
    case 'restoring':
      return SAY.restoring
    case 'forbidden':
      // Of one that enters, it is this computer that waits for another entry or is in a team
      return ENTERS.includes(during) ? SAY.entering : SAY.owner
    case 'code_invalid':
    case 'invite_closed':
    case 'unauthenticated':
    case 'not_found':
      if (during === 'recover' && e.code === 'unauthenticated') return SAY.recovery
      return ENTERS.includes(during) ? SAY.code_over : SAY.changed
    case 'too_large':
      return SAY.long
    case 'limit_reached':
      if (during === 'create') return SAY.no_teams
      return limit ?? SAY.limit
    default:
      return SAY.changed
  }
}
