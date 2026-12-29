// Entering a team, and what is left of one: the code and what goes with it, a computer with no key store, and the copy of a
// team that this computer is no longer in. No code typed here is kept once it is in a team, or out of the page.

import { h, type Kid, type Node_ } from './dom'
import { asks, erase, eraseCard, notices } from './panel-cards'
import { book, historyPlace } from './panel-history'
import type { Did } from './requests'
import { agentFiles } from './panel-team'
import { changeRows, day, hour, line, note, quiet, row, sec, turn, who, type Ui } from './ui'
import type { GoneView, View, Who } from './view'

type Kind = 'team' | 'owner' | 'invite' | 'machine'
type Typed = { code: string; teamName: string; name: string; label: string; recovery: string }
const NOTHING: Typed = { code: '', teamName: '', name: '', label: '', recovery: '' }

let typed = { ...NOTHING }
/** With no team: the two choices, or the page of one. An entry that waits has its own. */
let page: 'first' | 'create' | 'join' = 'first'
/** What the last code that was answered about is for. Until the next answer its fields stay, and nothing leaves. */
let known: { code: string; kind: Kind | null; label: string } = { code: '', kind: null, label: '' }
/** Why an entry stopped, as it stood when another code was typed: it is no answer to this one */
let old: string | null = null
/** Of a team with more than one owner: who comes back is asked, for the code that was pressed */
type Pressed = { code: string; label: string; recovery: string }
let owners: { team: string; people: Who[]; sent: Pressed } | null = null
/** One stay on a form: what a press of the one before Back asks is dropped */
let stay = {}
/** One of them was chosen: what comes of it is said over the form */
let chosen = false
/** The history of a team that is gone is read, and whether its copy is to be deleted is asked */
let [reading, deleting] = [false, false]

export const readsGone = (): boolean => reading
export const gonePlace = (ui: Ui): string => (deleting ? 'erase' : historyPlace(ui))

/** In a team, or in none that is left: nothing of the screen before stays */
export function entryLeft(screen: View['screen']): void {
  if (screen !== 'gone') [reading, deleting] = [false, false]
  // Not when one is gone: a view of before its erasure may come after the press that asked for a code
  if (screen === 'team') page = 'first'
  if (screen !== 'team' && screen !== 'gone') return
  typed = { ...NOTHING }
  known = { code: '', kind: null, label: '' }
  old = owners = null
}

const again = (ui: Ui): Node_ => asks(ui, 'Try again', { at: 'try', name: 'cc.try', input: {}, target: 'try', kind: 'b go' })

export const locked = (ui: Ui, say: string): Kid[] => [note(say, true), ui.said('try'), again(ui)]

export const noStore = (ui: Ui): Kid[] => [
  sec('Your computer has no key store'),
  quiet('Craftar Communication locks your keys with the key store of your system, and never writes them in a plain file. Orca could not find one.'),
  note('On Linux, install and turn on a keyring, such as GNOME Keyring or KWallet, and restart Orca.'),
  ui.said('try'), again(ui),
]

// Entering

type Words = { title: string; press: string; code: string | null; fields: Exclude<keyof Typed, 'code'>[]; more: string | null }
const LABELS = { teamName: 'Name of the team', name: 'Your name, as the team sees it', label: 'Name of this computer', recovery: 'Recovery code of your team' } as const
const JOIN: Words = {
  title: 'Join a team', press: 'Join', code: 'Your code', fields: ['name'],
  more: 'No code? Ask the owner of your team for an invitation.',
}
const WORDS: Record<Kind, Words> = {
  invite: JOIN,
  machine: { title: 'Add this computer', press: 'Join', code: 'Your code', fields: ['label'], more: 'This computer joins as you, and reads your history.' },
  team: { title: 'Create your team', press: 'Create', code: 'Your code', fields: ['teamName', 'name'], more: null },
  owner: {
    title: 'Recover your team', press: 'Recover', code: 'Code from the operator', fields: ['recovery'],
    more: 'Your lost computers are turned off, and you get a new recovery code.',
  },
}
const NEW: Words = {
  title: 'Create your team', press: 'Create', code: null, fields: ['teamName', 'name'],
  more: 'The service can read these two names. It cannot read your messages.',
}
const WAITS = { create: 'team', join: 'invite', recover: 'owner' } as const

function write(ui: Ui, code: string): void {
  // What was said is of another code
  old = ui.view.enter?.stopped ?? null
  typed.code = code
  ui.say('enter', null)
  void look(ui)
}

/** The names stay */
function back(ui: Ui): void {
  page = 'first'
  stay = {}
  typed.code = ''
  known = { code: '', kind: null, label: '' }
  old = ui.view.enter?.stopped ?? null
  ui.say('enter', null)
}

/** At each view, for a code that nobody answered about */
export const entryRead = (ui: Ui): void => { if (typed.code !== known.code) void look(ui) }

async function look(ui: Ui): Promise<void> {
  const { code } = typed
  const is = await ui.ask<{ kind: Kind | null; label: string }>('cc.code', { code }).catch(() => null)
  if (is === null || typed.code !== code) return
  known = { code, ...is }
  if (typed.label === '') typed.label = is.label
  ui.redraw()
}

/** Another press than the first answers it: whatever that says is over the form again */
const asksWhich = (ui: Ui, sent: () => Pressed) => {
  const mine = stay
  return (did: Did): void => {
    chosen = false
    owners = did.ok || !did.owners || stay !== mine ? null : { ...did.owners, sent: sent() }
    ui.redraw()
  }
}

function which(ui: Ui, { team, people, sent }: NonNullable<typeof owners>): Kid[] {
  return [
    sec('Recover your team'),
    quiet(`${team} has more than one owner. Which one are you? The computers of the one you choose are turned off.`),
    h('div', { class: 'card rows', key: 'owners' }, ...people.map((p) => row(p.id, who(p), 'owner', asks(ui, 'This is me', {
      at: 'enter', name: 'cc.enter', target: `owner ${p.id}`, label: `This is me: ${who(p)}`, then: asksWhich(ui, () => sent),
      input: () => { chosen = true; return { ...sent, teamName: null, name: null, person: p.id } },
    })))),
  ]
}

export function entry(ui: Ui): Kid[] {
  const { waiting = null, text = null, stopped = null } = ui.view.enter ?? {}
  if (waiting !== null || stopped === null) old = null
  if (waiting !== null && chosen) owners = null
  // The newest reason, and one
  const why = waiting === null && (ui.said('enter') ?? (stopped !== null && stopped !== old && note(stopped, true, 'stopped')))
  const to = (where: typeof page) => () => { page = where; ui.redraw() }
  if (waiting === null && page === 'first') return [
    sec('Start here'),
    h('div', { class: 'pick' }, turn('Create a team', to('create'), 'b go big'), quiet('You start it, and invite the others.')),
    h('div', { class: 'pick' }, turn('Join a team', to('join'), 'b big'), quiet('You have a code from someone in the team.')),
    quiet('Your messages are encrypted on this computer before they leave it.'),
    why,
    ...agentFiles(ui),
  ]
  // A view that was read before the answer may still wait
  if (owners !== null && waiting === null) return which(ui, owners)
  const kind = waiting === null || (waiting === 'join' && known.kind === 'machine') ? known.kind : WAITS[waiting]
  // One made with a code, typed here, keeps its form
  const fresh = waiting === null ? page === 'create' : waiting === 'create' && typed.code === ''
  const words = fresh ? NEW : kind === null ? JOIN : WORDS[kind]
  // One that waits goes on without what was typed, which is here only until the page closes
  const shown = waiting === null || (waiting !== 'recover' && (typed.code !== '' || (fresh && typed.teamName !== '')))
  const field = (name: keyof Typed, label: string, input: (v: string) => void, placeholder?: string) =>
    h('label', { key: name }, label, h('input', { value: typed[name], placeholder, disabled: waiting !== null, input }))
  // The fields may say something else by the time it is answered
  let pressed: Pressed = { code: '', label: '', recovery: '' }
  const lacks = [...(words.code === null ? [] : [typed.code]), ...words.fields.map((f) => typed[f])].some((v) => v.trim() === '')
  return [
    waiting === null && h('button', { class: 'lk', key: 'back', disabled: ui.acting('enter'), click: () => back(ui) }, 'Back'),
    sec(words.title),
    text !== null && note(text, true, 'waits'),
    shown && words.code !== null && field('code', words.code, (v) => write(ui, v), kind === 'owner' ? undefined : 'Paste the code you received'),
    ...(shown ? words.fields : []).map((f) => field(f, LABELS[f], (v) => { typed[f] = v; ui.redraw() }, f === 'recovery' ? 'The code you saved' : undefined)),
    why,
    asks(ui, words.press, {
      at: 'enter', name: 'cc.enter', target: `enter ${fresh ? 'new' : kind}`, kind: 'b go', off: waiting !== null || lacks || known.code !== typed.code,
      // Only what is on the page: a name of the computer that is not there is the one it had
      input: () => {
        const only = (f: (typeof words.fields)[number]) => (words.fields.includes(f) ? typed[f] : null)
        pressed = { code: typed.code, label: known.label, recovery: typed.recovery }
        return { code: fresh ? null : typed.code, teamName: only('teamName'), name: only('name'), label: fresh || kind === 'team' ? null : only('label') ?? known.label, recovery: only('recovery'), person: null }
      },
      then: asksWhich(ui, () => pressed),
    }),
    waiting === null && words.more !== null && quiet(words.more),
    ...agentFiles(ui),
  ]
}

// A team that is gone

const ends: Record<Exclude<GoneView['how'], 'not_known'>, (team: string) => string> = {
  left_out: (team) => `This computer is out of step with ${team}`,
  removed: (team) => `This computer left ${team}`, unknown: (team) => `${team} no longer exists on the server`, deleted: (team) => `${team} was deleted`,
}

export function gone(ui: Ui, g: GoneView): Kid[] {
  const team = ui.view.teamName
  const at = g.at === null ? '' : ` on ${day(g.at)}, ${hour(g.at)}`
  const title = team !== null && g.how !== 'not_known' && sec(ends[g.how](team))
  // Nothing here can end it but what it says
  if (g.copy === 'going' && g.stopped !== null) return [...notices(ui, ui.view.notices), note(g.stopped, true, 'stopped')]
  if (g.how === 'deleted') return [
    title,
    quiet(g.by !== null && `${g.by}, an owner, deleted the team${at}.`, g.copy === 'gone' && `${g.by === null ? '' : ' '}Its messages and keys were deleted from this computer.`),
    ui.said('erase'), erase(ui, 'erase', 'Paste a code', g.press, (did) => { if (did.ok) { page = 'join'; ui.redraw() } }),
    ...(g.copy === 'gone' ? agentFiles(ui) : []),
  ]
  const turnTo = (d: boolean) => () => { deleting = d; ui.say('erase', null) }
  const code = notices(ui, ui.view.notices)
  // Nothing stands out beside a recovery code that was not saved
  const go = code.length > 0 ? 'b' : 'b go'
  const left = g.how === 'removed'
  const out = g.how === 'left_out'
  const why = left ? (g.mine && g.recovered ? `It was turned off${at}, when ${g.by} came back with the recovery code. If that was not you, tell your team.` : g.mine ? `You turned it off${at}.` : g.by !== null && `${g.by} removed it${at}.`) : g.how === 'unknown' && 'The server says it does not know this team. It may have been deleted.'
  // The person asked for that already, and nothing of it is here to be read
  if (g.copy !== 'here') {
    [reading, deleting] = [false, false]
    return [title, why !== false && quiet(why), ...code, ui.said('erase'), erase(ui, 'erase', 'Delete this copy', g.press, undefined, go)]
  }
  if (deleting) return [...code, eraseCard(ui, 'erase', g.press, turnTo(false), go)]
  const read = (words: string, kind?: string) => !reading && turn(words, () => { reading = true; ui.go('History') }, kind)
  if (out) return [
    title,
    quiet('The team went on without these changes, which this computer has. It no longer sends or receives. What it had stays here.'),
    changeRows('lost', g.lost ?? []),
    g.owner ? note(g.owner, true, 'owner') : quiet('Show this list to an owner. To come back, delete this copy and ask for a new code.'),
    line(read('Read the history', 'b go'), turn('Delete this copy', turnTo(true))),
    ...(reading ? book(ui) : []),
    ...agentFiles(ui),
  ]
  return [
    title,
    quiet(why, why && ' ', left ? 'What it had received stays here.' : 'Your copy is still on this computer.', left && !g.recovered && (g.mine ? ' To come back, make a code on another of your computers.' : g.by !== null && ` To come back, ask ${g.by} for a code.`)),
    ...code,
    line(left && read('Read the history', 'b go'), turn('Delete this copy', turnTo(true), left ? 'b' : go), !left && read('Keep it')),
    ...(reading ? book(ui) : []),
    ...agentFiles(ui),
  ]
}
