// The team (Spec 69 sections 4.1 to 4.5): its people, the computers, the agents' files, how long messages stay, and what
// changed. What only an owner may do is drawn for owners, and the worker refuses it too.

import { h, placeIn, type Kid, type Node_ } from './dom'
import { WINDOWS, asks, changesOnly, copy, firstCode, notices, recoveryCard, repairCard, setupAct, toCopy, type Ask } from './panel-cards'
import { kept } from './panel-history'
import type { ChangeView } from './requests'
import { changeRows, line, note, oneAtATime, quiet, row, sec, turn, when, who, type Ui } from './ui'
import type { Notice, TeamView } from './view'

/** As `RETENTION_MIN` and `RETENTION_MAX` of the protocol, which a page does not load */
export const DAYS = [30, 36_500] as const
const TYPED = 300
const SEEN = 60_000
const HOUR = 3_600_000

type Person = TeamView['people'][number]
type Question = { act: 'remove' | 'owner' | 'member' | 'turn-off' | 'recovery' | 'delete-team' | 'retention'; target: string | null }
let page: string | null = null
let question: Question | null = null
/** The name of the team, or the days */
let field = ''
let counted: { days: number; count: number | null; say: string | null } | null = null
let counting: ReturnType<typeof setTimeout> | undefined
let seen: Record<string, string | null> = {}
let seenAt = -Infinity
let changes: { items: ChangeView[]; before: number | null } = { items: [], before: null }
let removed: { rule: string | null; kept: string[] } | null = null
let settingUp = false
/** They were removed out of a team: the next one says nothing of it */
let outside = false
const told = new Set<string>()
/** The invitations whose code is on the page */
const drawn = new Set<string>()
/** One stay in a team: an answer to the one before is dropped */
let stay = {}
let later: ReturnType<typeof setTimeout> | undefined

export const teamPlace = (): string => `${page ?? ''} ${question ? question.act + question.target : ''}`

/** What was removed is told until another tab is opened */
export const teamHidden = (): void => { removed = null }

/** Out of the team */
export function teamLeft(): void {
  clearTimeout(counting)
  clearTimeout(later)
  stay = {}
  ;[page, question, field, counted, seen, seenAt, removed, settingUp] = [null, null, '', null, {}, -Infinity, null, false]
  changes = { items: [], before: null }
}

export const teamRead = oneAtATime(async (ui: Ui): Promise<void> => {
  const { team, setup } = ui.view
  if (!team) return
  if (page !== null && !team.people.some((x) => x.who.id === page && !x.me)) page = null
  if (question !== null && !stands(team, question)) question = null
  if (setup.hand) settingUp = false
  if (setup.state !== 'none' || outside) removed = null
  outside = false
  const mine = stay
  // As many as are on the page, and one page at least
  const had = changes.items.length
  let all = await ui.ask<typeof changes>('cc.changes', { before: null }).catch(() => null)
  while (all && all.before !== null && all.items.length < had) {
    const next: typeof changes | null = await ui.ask<typeof changes>('cc.changes', { before: all.before }).catch(() => null)
    if (next === null) break
    all = { items: [...all.items, ...next.items], before: next.before }
  }
  if (stay !== mine) return
  if (all) changes = all
  ui.redraw()
  teamScroll(ui)
  // There may be a connection now
  if (question?.act === 'retention' && counted !== null && counted.count === null) count(ui, team, field)
  if (Date.now() - seenAt >= SEEN) {
    seenAt = Date.now()
    const now = await ui.ask<typeof seen>('cc.seen').catch(() => ({}))
    if (stay !== mine) return
    seen = now
    ui.redraw()
  }
  tell(ui)
  clearTimeout(later)
  // The time that is left of each one
  if (team.invites.length > 0) later = setTimeout(() => { if (ui.tab === 'Team' && document.visibilityState === 'visible') void ui.read() }, SEEN)
})

/** Once a code was on the screen, only this run keeps it */
function tell(ui: Ui): void {
  if (document.visibilityState !== 'visible' || ui.tab !== 'Team') return
  for (const id of drawn) {
    if (told.has(id)) continue
    told.add(id)
    void ui.ask('cc.shown', { id }).catch(() => told.delete(id))
  }
}

export function teamScroll(ui: Ui): void {
  const at = placeIn('page')
  const list = changes
  const { before } = list
  if (at === null || ui.tab !== 'Team' || at.end > 200 || before === null || page !== null || question !== null) return
  list.before = null
  void ui.ask<typeof changes>('cc.changes', { before }).then((next) => {
    // Read whole meanwhile
    if (changes !== list) return
    changes = { items: [...changes.items, ...next.items], before: next.before }
    ui.redraw()
    teamScroll(ui)
  }, () => { list.before = before })
}

function stands(t: TeamView, q: Question): boolean {
  if (q.act === 'turn-off') return t.owner && t.people.some((x) => x.computers.some((c) => c.id === q.target))
  const p = t.people.find((x) => x.who.id === q.target)
  if (q.act === 'owner' || q.act === 'member') return t.owner && p !== undefined && p.role !== q.act
  return t.owner && (q.act !== 'remove' || p !== undefined)
}
function put(ui: Ui, q: Question | null, value = ''): void {
  clearTimeout(counting)
  ;[question, field, counted] = [q, value, null]
  ui.redraw()
}

export function team(ui: Ui, t: TeamView): Kid[] {
  drawn.clear()
  const first = firstCode(ui.view)
  // A team that was just made opens here, so all that Projects tells is told here too
  const top = notices(ui, first ? ui.view.notices.filter((n) => n !== first) : changesOnly(ui.view.notices))
  const over = first ? [...top, recoveryCard(ui, first)] : top
  const person = t.people.find((x) => x.who.id === page && !x.me)
  // What it was asked about may have changed since the last reading
  if (question !== null && stands(t, question)) return [...over, ask(ui, t, question)]
  if (person && t.owner) return [...over, ...personPage(ui, t, person)]
  return [...top, ...whole(ui, t, first)]
}

// Presses

const plus = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
/** While a change is not done the others are off */
const change = (ui: Ui, t: TeamView, words: string, act: string, target: string | null, press: string, o: Partial<Ask> & { typed?: boolean; days?: number | null } = {}): Node_ => {
  const { typed = false, days = null, off = false, ...more } = o
  return asks(ui, words, { at: `${act} ${target ?? ''}`, name: 'cc.act', input: { act, target, press, typed: typed ? field : null, days }, target: press, off: t.busy || off, ...more })
}
/** Opens a question: off too while a change is not done */
const opens = (ui: Ui, t: TeamView, words: string, act: Question['act'], target: string | null, o: { label?: string; value?: string } = {}): Node_ =>
  h('button', { class: 'b', key: `${act} ${target}`, label: o.label, disabled: t.busy, click: () => put(ui, { act, target }, o.value) }, words)
const saidOf = (ui: Ui, act: string, target: string | null = null): Kid => ui.said(`${act} ${target ?? ''}`)
const invites = (t: TeamView, target: string | null) => t.invites.filter((i) => i.code !== null && (target === null ? i.kind === 'member' : i.person?.id === target))

/** The codes that were just made, each with its two buttons */
const codes = (ui: Ui, t: TeamView, of: TeamView['invites'], cancel: string): Kid[] => of.flatMap((i) => {
  drawn.add(i.id)
  const [at, code] = ['code ' + i.id, i.code as string]
  return [
    toCopy(at, code, 'code'), ui.said(at),
    h('div', { class: 'fr', key: at }, turn('Copy code', () => void copy(ui, at, code), 'b go'), change(ui, t, cancel, 'cancel', i.id, i.press)),
  ]
})

// The tab

function whole(ui: Ui, t: TeamView, first: Notice | undefined): Kid[] {
  const me = t.people.find((x) => x.me)
  const [invited, added] = [invites(t, null), me ? invites(t, me.who.id) : []]
  const rows = (key: string, ...all: Kid[]) => h('div', { class: 'card rows', key }, ...all)
  const alone = first !== undefined && t.people.length === 1 && t.invites.length === 0
  return [
    alone && first.title !== null && sec(first.title),
    t.owner && t.oneOwner && t.people.length > 1 && note('Your team has one owner. If you lose your computers and the recovery code, nobody can invite or remove people again. Make someone else an owner too.', false, 'one owner'),
    t.owner && change(ui, t, 'Invite someone', 'invite', null, t.press.invite, { kind: 'b go' }), saidOf(ui, 'invite'),
    alone && quiet('You are its owner. Invite the first person, or do it later.'),
    ...(invited.length === 0 ? [] : [sec('Invitation'), ...codes(ui, t, invited, 'Cancel invitation'),
      h('p', { class: 'm', key: 'how invited' }, 'Send it to one person. It works once, for 48 hours. They paste it in Craftar Communication, in their Orca.')]),
    first ? recoveryCard(ui, first) : null,
    ...(t.invites.length === 0 ? [] : [sec('Open invitations'), rows('invites', ...t.invites.map((i) => invitation(ui, t, i)))]),
    sec('People'), rows('people', ...t.people.map((x) => personRow(ui, t, x))),
    sec('Your computers'), rows('computers', ...t.computers.map((c) => row(c.id, c.label, c.pending ?? (c.here ? 'this computer' : lastSeen(c.id)),
      !c.here && change(ui, t, 'Turn off', 'turn-off', c.id, c.press), saidOf(ui, 'turn-off', c.id)))),
    ...(added.length > 0 ? [sec('Add a computer'), ...codes(ui, t, added, 'Cancel'),
      h('p', { class: 'm', key: 'how added' }, 'Paste it in Craftar Communication on your other computer. It works once, for 15 minutes.')]
      : me ? [change(ui, t, 'Add a computer', 'computer', me.who.id, t.press.addComputer), saidOf(ui, 'computer', me.who.id)] : []),
    sec('History'), rows('retention', row('keep', 'Keep messages', `${t.retentionDays === null ? 'no limit' : kept(t.retentionDays)}, for the whole team`,
      t.owner && opens(ui, t, 'Change', 'retention', null, { value: String(t.retentionDays ?? '') }))),
    sec('Your agents'), ...yourAgents(ui),
    ...listed(),
    t.owner && h('div', { class: 'fr', key: 'owner' },
      opens(ui, t, 'Change the recovery code', 'recovery', null), opens(ui, t, 'Delete team', 'delete-team', null)),
  ]
}

const lastSeen = (id: string): string => { const at = seen[id]; return at ? `last seen ${when(at)}` : '' }

function personRow(ui: Ui, t: TeamView, x: Person): Node_ {
  const name = x.me ? `${who(x.who)} (you)` : who(x.who)
  const n = x.computers.length
  return row(x.who.id, t.owner && !x.me ? h('button', { class: 'nm', key: 'open', click: () => { page = x.who.id; ui.redraw(); tell(ui) } }, name) : name,
    `${x.role} \u00b7 ${x.pending ?? (n === 0 ? 'no computer' : plus(n, 'computer'))}`,
    t.owner && !x.me && opens(ui, t, 'Remove', 'remove', x.who.id, { label: `Remove ${who(x.who)}` }))
}

function invitation(ui: Ui, t: TeamView, i: TeamView['invites'][number]): Node_ {
  // One that a person makes for another computer of theirs is short. An owner makes one only for who has none (Spec 68 section 6.1).
  const lives = i.kind === 'machine' && t.people.some((x) => x.who.id === i.person?.id && x.computers.length > 0) ? HOUR / 4 : 48 * HOUR
  const left = Math.max(0, Date.parse(i.until) - Date.now())
  const ends = left > HOUR ? plus(Math.round(left / HOUR), 'hour') : plus(Math.ceil(left / 60_000), 'minute')
  return h('div', { class: 'row', key: i.id },
    h('div', {}, `Created ${when(new Date(Date.parse(i.until) - lives).toISOString())}`, h('small', {}, `${i.person ? who(i.person) + ' \u00b7 ' : ''}ends in ${ends}`),
      i.code === null && h('small', {}, 'Its code cannot be shown again. Cancel it and invite again.'), saidOf(ui, 'cancel', i.id)),
    change(ui, t, 'Cancel', 'cancel', i.id, i.press))
}

function listed(): Kid[] {
  const rows = changeRows('changes', changes.items)
  return rows === null ? [] : [sec('Changes'), rows]
}

const wereRemoved = (ui: Ui, { rule, kept: files }: NonNullable<typeof removed>): Kid[] => {
  return [
    files.length > 0 && quiet(files.length > 1 ? 'These files were changed by hand, so they stay:' : 'This file was changed by hand, so it stays:'),
    ...files.map((f) => h('p', { class: 'msg', key: 'kept ' + f }, f)),
    (rule !== null || files.length === 0) && quiet(files.length === 0 && 'The skill and the program were removed. ', 'If you copied the permission rule, delete it from your settings too:'),
    rule !== null && toCopy('team rule', rule), ui.said('team rule'), rule !== null && turn('Copy rule', () => void copy(ui, 'team rule', rule)),
  ]
}

const filesRow = (ui: Ui): Node_ => row('files', 'Skill and program', ui.view.setup.hand ? 'ready' : '', setupAct(ui, 'remove', 'Remove', (answer) => {
  const { did, ruleToDelete, kept: files } = answer as { did: { ok: boolean }; ruleToDelete: string | null; kept: string[] }
  if (!did.ok) return
  removed = { rule: ruleToDelete, kept: files }
  // Of the row that is gone
  ui.say('team rule', null)
}))

/** Also those that no agent can use: one that could not be removed is removed again */
const oursOf = (ui: Ui): Kid[] => (ui.view.setup.ours ? [h('div', { class: 'card rows', key: 'agents' }, filesRow(ui)), ui.said('setup')] : [])

/** Out of the team the tab is not there, and the files are. Nothing is set up from here. */
export function agentFiles(ui: Ui): Kid[] {
  outside = true
  const files = removed ? wereRemoved(ui, removed) : oursOf(ui)
  return files.length === 0 ? [] : [sec('Your agents'), ...files]
}

function yourAgents(ui: Ui): Kid[] {
  const { setup } = ui.view
  if (setup.state === 'unsupported') return [note(WINDOWS, false, 'agents off')]
  if (removed) return wereRemoved(ui, removed)
  if (!setup.hand || settingUp) {
    return settingUp ? [h('div', { class: 'card', key: 'set up' }, ...repairCard(ui, () => { settingUp = false; ui.redraw() }))]
      : [note('Your agents cannot read messages yet.', false, 'agents off'), turn('Set up', () => { settingUp = true; ui.redraw() }, 'b go'), ...oursOf(ui)]
  }
  const { rule } = setup
  const refused = ui.said('team rule')
  return [
    h('div', { class: 'card rows', key: 'agents' },
      filesRow(ui),
      rule !== null && row('rule', 'Permission rules', 'Claude Code', turn('Copy', () => void copy(ui, 'team rule', rule)))),
    ui.said('setup'),
    // Only then: what the sentence says is selected has to be there
    refused && rule !== null && toCopy('team rule', rule), refused,
  ]
}

// A person

function personPage(ui: Ui, t: TeamView, x: Person): Kid[] {
  const [id, name, none] = [x.who.id, who(x.who), x.computers.length === 0]
  const role = x.role === 'owner' ? 'member' : 'owner'
  const code = invites(t, id)
  return [
    turn('Back to Team', () => { page = null; ui.redraw() }, 'lk'),
    h('div', { class: 't', key: 'name' }, h('b', {}, name), h('span', { class: 'chip' }, x.pending ?? (none ? 'no computer' : x.role))),
    !none && h('div', { class: 'card rows', key: 'computers' }, ...x.computers.map((c) => row(c.id, c.label, c.pending ?? lastSeen(c.id), opens(ui, t, 'Turn off', 'turn-off', c.id)))),
    none && code.length === 0 && quiet(`A code lets whoever pastes it enter as ${name}, read ${name}\u2019s conversations and write as ${name}. Send it only to ${name}. Once it is used, Changes shows everyone that you made it.`),
    ...codes(ui, t, code, 'Cancel'),
    code.length > 0 && h('p', { class: 'm', key: 'how entered' }, `Send it only to ${name}. It works once, for 48 hours.`),
    ...code.map((i) => saidOf(ui, 'cancel', i.id)),
    h('div', { class: 'fr', key: 'acts' },
      none ? x.press !== null && code.length === 0 && change(ui, t, 'Code for a new computer', 'computer', id, x.press.code, { kind: 'b go' })
        : opens(ui, t, role === 'owner' ? 'Make owner' : 'Make member', role, id),
      opens(ui, t, 'Remove', 'remove', id)),
    saidOf(ui, 'computer', id),
    !none && role === 'owner' && quiet('An owner can invite and remove people, other owners included, and can delete the team.'),
  ]
}

// What asks first

const same = (a: string, b: string) => a.normalize('NFC').trim() === b.normalize('NFC').trim()

function ask(ui: Ui, t: TeamView, q: Question): Node_ {
  const name = ui.view.teamName ?? ''
  const x = t.people.find((p) => (q.act === 'turn-off' ? p.computers.some((c) => c.id === q.target) : p.who.id === q.target))
  const p = x ? who(x.who) : ''
  const card = (title: string, text: string[], words: string, press: string, keep: string, typed = false): Node_ =>
    h('div', { class: 'card', key: `ask ${q.act} ${q.target}` },
      h('b', {}, title), ...text.map((s) => quiet(s)),
      typed && h('label', { key: 'typed' }, `Type ${name} to confirm`, h('input', { value: field, input: (v) => { field = v; ui.redraw() } })),
      saidOf(ui, q.act, q.target),
      line(change(ui, t, words, q.act, q.target, press, { kind: 'b go', typed, off: typed && !same(field, name), then: (did) => { if (did.ok && question === q) put(ui, null) } }),
        turn(keep, () => { put(ui, null); ui.say(`${q.act} ${q.target ?? ''}`, null) })))

  if (q.act === 'retention') return retention(ui, t, q)
  if (q.act === 'recovery') {
    return card('Change the recovery code?', ['The team gets a new code and a new key, and the old code stops working. Open invitations stop working too.'], 'Change it', t.press.recovery, 'Keep it')
  }
  if (q.act === 'delete-team') {
    return card(`Delete the team ${name}?`,
      ['Every message is deleted on the server now, and on each computer that connects in the next 30 days. A computer that connects later, or that was removed before, can still have its copy. Nobody can use this team again. For up to 30 days the operator could still restore it, encrypted.'],
      `Delete ${name}`, t.press.deleteTeam, 'Keep it', true)
  }
  const press = x!.press!
  if (q.act === 'owner') return card(`Make ${p} an owner?`, ['An owner can invite and remove people, you included, and can delete the team.'], 'Make owner', press.role, 'Keep as member')
  if (q.act === 'member') return card(`Make ${p} a member?`, [`${p} stays in the team, and can no longer invite, remove or change it. The team gets a new recovery code.`], 'Make member', press.role, 'Keep as owner')
  if (q.act === 'turn-off') {
    const c = x!.computers.find((m) => m.id === q.target)!
    const last = `${p} cannot use the team until someone makes a code for a new one.`
    return card(`Turn off ${c.label} of ${p}?`, c.typed ? [`${p} is an owner and this is ${p}\u2019s last computer. ${last}`] : [x!.computers.length === 1 ? last : `It is disconnected, and the team gets a new key. ${p} keeps the other ${x!.computers.length === 2 ? 'computer' : 'computers'}.`], 'Turn off', c.press, 'Keep it on', c.typed)
  }
  const removed = x!.computers.length === 0 ? 'The team gets a new key' : x!.computers.length === 1 ? `${p}\u2019s computer is disconnected, and the team gets a new key` : `All of ${p}\u2019s computers are disconnected, and the team gets a new key`
  return x!.removeTyped
    ? card(`Remove ${p}, an owner, from ${name}?`, [`${removed} and a new recovery code. ${p} keeps what was already received.`], `Remove ${p}`, press.remove, `Keep ${p}`, true)
    : card(`Remove ${p} from ${name}?`, [`${removed}. ${p} keeps what was already received. To come back, ${p} needs a new invitation.`], `Remove ${p}`, press.remove, `Keep ${p}`)
}

/** `null`: no limit. `undefined`: not a number of days that the team can have. */
function daysOf(value: string): number | null | undefined {
  const v = value.trim()
  if (v === '') return null
  return /^[0-9]{1,5}$/.test(v) && Number(v) >= DAYS[0] && Number(v) <= DAYS[1] ? Number(v) : undefined
}

function retention(ui: Ui, t: TeamView, q: Question): Node_ {
  const days = daysOf(field)
  const known = days === null || (counted !== null && counted.days === days && counted.count !== null)
  const n = (known && counted?.count) || 0
  return h('div', { class: 'card', key: 'ask retention' },
    h('b', {}, days ? `Keep messages for ${kept(days)}?` : days === null ? 'Keep messages with no limit?' : 'Keep messages'),
    h('label', { key: 'days' }, 'Days, from 30, or empty for no limit', h('input', { value: field, input: (v) => count(ui, t, v) })),
    n > 0 && note(`This deletes ${plus(n, 'message')} for the whole team. A computer that is off deletes them when it connects.`, true, 'count'),
    counted !== null && counted.say !== null && note(counted.say, true, 'why'), ui.said('retention ', counted?.say),
    line(change(ui, t, n > 0 ? 'Change and delete' : 'Change', 'retention', null, t.press.retention, {
      // How many it deletes is part of what is pressed
      kind: 'b go', days: days ?? null, target: `${t.press.retention} ${days} ${n}`, off: days === undefined || days === t.retentionDays || !known,
      then: (did) => {
        if (question !== q) return
        // The worker takes each count once
        if (did.ok) put(ui, null)
        else count(ui, t, field)
      },
    }), turn(t.retentionDays === null ? 'Keep it' : `Keep ${kept(t.retentionDays)}`, () => { put(ui, null); ui.say('retention ', null) })))
}

/** Asked once typing stops, and dropped when the field says something else by then */
function count(ui: Ui, t: TeamView, value: string): void {
  clearTimeout(counting)
  ;[field, counted] = [value, null]
  const days = daysOf(value)
  if (typeof days === 'number' && days !== t.retentionDays) {
    counting = setTimeout(() => void ui.ask<{ count: number | null; say: string | null }>('cc.preview', { days }).then((c) => {
      if (question?.act !== 'retention' || daysOf(field) !== days) return
      counted = { days, ...c }
      ui.redraw()
    }, () => { if (daysOf(field) === days) counted = { days, count: null, say: null } }), TYPED)
  }
  ui.redraw()
}
