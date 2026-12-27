// What the worker answers in each frame of the panel, `acme` data only, and what the person presses to reach it.
// `layout.mjs` draws them in a real Chrome. Loaded by a page: it imports types only.

import type { Choice, Choices, Rows, RowView, Talk } from '../src/requests'
import type { Counts, DraftView, FoundView, GoneView, HandView, Inbox, Notice, NoticeKind, Sent, SetupView, TeamView, View, Who } from '../src/view'

export type Frame = {
  view: Partial<View>
  /** The text of every message, and the agents of every list */
  text?: string
  /** Long runs of spaces in it */
  runs?: number
  rows?: Rows
  history?: { items: FoundView[]; before: number | null; say: string | null; here?: boolean }
  talk?: Talk
  changes?: { seq: number; at: string; type: string; text: string | null; by: string | null }[]
  /** Pressed in turn, by the words on them. `>` : inside the row that begins with the words before it. */
  press?: string[]
  /** What a request answers in place of what it would, by its name */
  answers?: Record<string, unknown>
  /** Put in the fields, in their order */
  type?: string[]
  /** Pressed once they are */
  after?: string[]
  /** What the view turns into after that */
  then?: Partial<View>
  /** Scrolled to its end */
  end?: true
  /** Words that are on the page at the end. A frame with a press names some that only it has. */
  has?: string | string[]
}

const Q = 'Hi Ben, which status does the API return for an unpaid invoice older than 30 days? We need it for the shop\u2019s reminder.'
const A = 'It returns "overdue". The field due_since holds the date it became overdue.'
const T = 'Status of an unpaid invoice'
const LONG = 'The reminder job of acme-shop fails for some invoices. This is what we see:\n\n1. The job reads every invoice older than 30 days.\n2. It asks the API for the status of each one.\n3. For 12 of them the API answers with no status.\n\nInvoices of the test account:\nacme-0101\nacme-0102\nacme-0107\nacme-0110\nacme-0113\n\nCan you check whether the API skips invoices with two payments?'
const KEEPS = ' Craftar Communication keeps trying.'
const RULE = 'Bash(/home/ana/.local/share/craftar/communication/craftar-message read *)'
const FOLDERS = ['~/.claude/skills/craftar-communication', '~/.agents/skills/craftar-communication', '~/.local/share/craftar/communication']

const at = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString() }
const day = (month: number, d: number, h = 10) => new Date(new Date().getFullYear(), month - 1, d, h, 42).toISOString()
const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString()
const P = (name: string, short: string | null = null): Who => ({ id: name, name, short })
const counts = (text = Q): Counts => ({ lines: text.split('\n').length, characters: [...text].length, bytes: text.length })
const none = { drafts: 0, leaving: 0, toHand: 0, withAgents: 0, waiting: 0, today: 0 }

const draft = (o: Partial<DraftView> = {}): DraftView => ({ id: 'd1', to: P('Ben'), reply: false, title: T, by: 'COORDINATOR in acme-shop \u00b7 main', counts: counts(), why: null, canSend: true, until: null, agent: 'COORDINATOR', place: 'main', at: at(10, 44), ...o })
const hand = (o: Partial<HandView> = {}): HandView => ({ id: 'm1', from: P('Ana'), title: T, at: at(10, 42), counts: counts(), closed: null, orphan: null, alike: null, reply: false, failed: null, ...o })
const agent = (where: string, o: Partial<RowView> = {}): RowView => ({ terminal: 't ' + where + (o.state ?? ''), name: 'COORDINATOR', where, state: 'idle', since: null, coordinator: true, off: null, press: 'p', ...o })
const list = (...rows: RowView[]): Rows => ({ project: 'acme-shop', rows, chosen: null, gone: null, cut: false })
const sent = (id: string, o: Partial<Sent> = {}): Sent => ({ conversation: id, person: P('Ben'), title: T, state: 'delivered', at: at(10, 42), ...o })
const found = (id: string, o: Partial<Sent> = {}): FoundView => ({ ...sent(id, o), id, receivedAt: at(10, 42), event: 1 })
const notice = (kind: NoticeKind, text: string, o: Partial<Notice> = {}): Notice => ({ id: kind, kind, title: null, text, more: null, act: null, press: null, code: null, ...o })

export const READY: SetupView = { state: 'ready', hand: true, ours: true, node: '/usr/bin/node', folders: FOLDERS, notes: [], rule: RULE, card: null, press: 'x' }
export const NOT_SET: SetupView = { ...READY, state: 'none', hand: false, ours: false, rule: null }
const EMPTY: Inbox = { drafts: [], leaving: [], toHand: [], withAgents: [], waiting: [], today: [], more: none }

type Person = TeamView['people'][number]
const computer = (id: string, label = 'Computer 1') => ({ id, label, press: 'p', typed: false, pending: null })
const someone = (name: string, o: Partial<Person> = {}): Person => ({ who: P(name), me: false, role: 'member', since: null, pending: null, computers: [computer(name + '1')], press: { role: 'r', remove: 'x', code: 'c' }, removeTyped: false, ...o })
const ana = someone('Ana', { me: true, role: 'owner', computers: [computer('a1', 'Office'), computer('a2', 'Laptop')] })
const TEAM: TeamView = {
  owner: true, oneOwner: false, retentionDays: 365, busy: false, people: [ana, someone('Ben'), someone('Cora', { computers: [] })],
  computers: [{ ...computer('a1', 'Office'), here: true }, { ...computer('a2', 'Laptop'), here: false }], invites: [],
  press: { invite: 'i', addComputer: 'a', recovery: 'r', retention: 't', deleteTeam: 'd' },
}
const invite = (o: Partial<TeamView['invites'][number]> = {}): TeamView['invites'][number] => ({ id: 'i1', kind: 'member', person: null, until: hours(48), code: 'EXAMPLE-INVITE-0000-0000-0000', press: 'p', ...o })
const CHANGES = [['Cora joined', 'invited by Ana'], ['Ben has a new computer', 'code from Ben'], ['Messages are now kept for 12 months', 'by Ana'], ['Laptop of Ben was turned off', 'by Ben'], ['Ana came back with the recovery code', ''], ['The team has a new key', 'by Ana'], ['Ben joined', 'invited by Ana']].map(([text, by], i) => ({ seq: 9 - i, at: day(12, 24 - i, 9), type: 'x', text, by }))
const FOUND: NonNullable<Frame['history']> = {
  items: [
    found('c1', { state: 'answered', at: day(12, 24) }), found('c2', { title: 'Colours of the new shop', person: P('Cora'), at: day(12, 20) }),
    found('c3', { title: 'Invoices with no status, and what the reminder should say', state: 'received', at: day(11, 8) }),
  ],
  before: null, say: null,
}
const item = (o: Partial<Talk['items'][number]> = {}): Talk['items'][number] => ({ id: 'm1', mine: true, from: P('Ana'), at: day(12, 24), counts: counts(), closed: null, read: null, canHand: false, press: 'd', state: 'answered', by: null, waits: null, hand: null, ...o })
const TALK: Talk = { title: T, person: P('Ben'), project: 'acme-shop', drafts: [], leaving: [], state: 'answered', more: false, say: null, items: [item(), item({ id: 'm2', mine: false, from: P('Ben'), at: day(12, 24, 11), read: { by: 'COORDINATOR', place: 'acme-shop \u00b7 main', at: day(12, 24, 11) }, canHand: true, press: null })] }

/** With what only that frame has */
const shows = (f: Frame, ...has: string[]): Frame => ({ ...f, has })
const no = (say: string) => ({ ok: false, say, marked: null })
const OWNED = [{ seq: 9, at: day(12, 24, 9), type: 'x', text: 'Ben is now an owner', by: 'by Ana' }]

const inbox = (i: Partial<Inbox>, o: Partial<Frame> = {}): Frame => ({ ...o, view: { inbox: { ...EMPTY, ...i }, count: (i.drafts?.length ?? 0) + (i.toHand?.length ?? 0), ...o.view } })
const told = (n: Notice, view: Partial<View> = {}): Frame => ({ view: { notices: [n], ...view } })
const setup = (s: Partial<SetupView>): Frame => ({ view: { setup: { ...READY, ...s } } })
const choice = (name: string, agents: number, o: Partial<Choice> = {}): Choice => ({ id: name, name, folder: null, agents, press: 'c', ...o })
const choices = (projects: Choice[], o: Partial<Choices> = {}) => ({ 'cc.projects': { projects, now: null, held: false, cut: false, ...o } satisfies Choices })
const past = (press: string[] = [], o: Partial<Frame> = {}): Frame => ({ view: {}, history: FOUND, talk: TALK, ...o, press: ['History', ...press] })
/** One conversation, opened from its list */
const conversation = (items: Talk['items'], t: Partial<Talk> = {}, o: Partial<Frame> = {}): Frame => past([T, ...(o.press ?? [])], { ...o, talk: { ...TALK, items, ...t } })
const mine = (o: Partial<Talk['items'][number]> = {}) => item({ at: at(10, 20), by: { agent: 'COORDINATOR', place: null }, ...o })
const theirs = (o: Partial<Talk['items'][number]> = {}) => item({ id: 'm2', mine: false, from: P('Ben'), at: at(10, 42), press: null, canHand: true, ...o })
const waits = (o: Partial<Talk['items'][number]> = {}) => theirs({ hand: hand({ id: 'm2', from: P('Ben'), reply: true }), ...o })
const was = (place = 'main') => theirs({ canHand: false, read: { by: 'COORDINATOR', place, at: at(10, 43) } })
const LEAVES = { id: 'l1', to: P('Ben'), title: T, pressedAt: at(10, 51), canCancel: true, stuck: null }
const SHOP = [choice('acme-shop', 2), choice('acme-billing', 1), choice('acme-docs', 1), choice('acme-mobile', 0)]
const team = (t: Partial<TeamView> = {}, press: string[] = [], o: Partial<Frame> = {}): Frame => ({ changes: CHANGES, ...o, press: ['Team', ...press], view: { team: { ...TEAM, ...t }, ...o.view } })
const out = (screen: View['screen'], o: Partial<View> = {}): Partial<View> => ({ screen, teamName: null, online: false, inbox: null, team: null, ...o })
const enter = (o: Partial<NonNullable<View['enter']>> = {}) => out('enter', { enter: { waiting: null, text: null, stopped: null, ...o } })
const gone = (o: Partial<GoneView> = {}) => out('gone', { teamName: 'acme', gone: { how: 'removed', by: 'Ana', at: day(12, 24, 14), copy: 'here', stopped: null, press: 'g', ...o } })
const LEFT_OUT: Partial<GoneView> = { how: 'left_out', by: null, at: null, owner: null, lost: [
  { seq: 13, at: at(14, 10), type: 'x', text: 'Cora was removed', by: 'by Ana' }, { seq: 14, at: at(14, 22), type: 'x', text: 'Dan joined', by: 'invited by Ana' }] }
const LOST_INVITES: Partial<GoneView> = { ...LEFT_OUT, lost: [
  { seq: 13, at: at(14, 10), type: 'x', text: 'An invitation was made', by: 'by Ana' }, { seq: 14, at: at(14, 22), type: 'x', text: 'An invitation was cancelled', by: 'by Ana' }] }
const CODE_FIRST = notice('recovery_code', 'You are its owner. Keep this recovery code somewhere safe. It is shown only now.', { title: 'Team acme is ready', act: 'saved', code: 'EXAMPLE-0000-0000-0000-0000', more: 'If every computer of the team is lost, this code and one from the operator open the history again.' })
const CODE_LEFT = { ...CODE_FIRST, title: null }
const NO_KEYS = notice('no_keys', 'This computer is in the team, but the team key did not come with the code. It cannot read or send. Ask an owner to remove it and invite you again.', { act: 'erase', press: 'p' })
const JOINING = { waiting: 'join' as const, text: 'You are not in the team yet. You do not need to paste the code again.' + KEEPS }

/** What Ben answered in `TALK` */
export const ANSWER = A

/** In every place where a person, or another computer, chooses the words */
const BAD = '<img src=x onerror=alert(1)><b>x</b>'
const bad = P(BAD, '7kq2')

export const FRAMES: Record<string, Frame> = {
  'inbox empty': inbox({}),
  'inbox send': inbox({ drafts: [draft()] }),
  'inbox choose an agent': inbox({ toHand: [hand()] }, { rows: list(agent('acme-api'), agent('acme-docs', { state: 'working' }), agent('acme-shop', { state: 'none', off: 'Orca cannot notify it. Turn on agent status in Orca\'s settings.' })) }),
  'inbox agents of three projects': shows(inbox({ toHand: [hand()] }, { rows: list(agent('acme-shop \u00b7 main', { since: at(9, 12) }), agent('acme-billing \u00b7 main', { since: at(10, 5) }), agent('acme-docs', { state: 'working' })) }), 'acme-billing \u00b7 main', 'since 10:05'),
  'inbox agents alike': inbox({ toHand: [hand()] }, { rows: { ...list(agent('acme-api', { terminal: 'a', since: at(9, 12) }), agent('acme-api', { terminal: 'b', since: at(10, 5) })), cut: true }, has: ['since 09:12', 'Some agents are not in this list'] }),
  'inbox long draft': inbox({ drafts: [draft({ title: 'Invoices with no status', counts: counts(LONG) })] }, { text: LONG }),
  'inbox edit': shows(inbox({ drafts: [draft()] }, { press: ['Edit'] }), 'Cancel'),
  'inbox offline': inbox({ leaving: [{ id: 'l', to: P('Ben'), title: T, pressedAt: at(10, 42), canCancel: true, stuck: null }], toHand: [hand({ from: P('Ben'), at: at(10, 31) })] },
    { text: A, rows: { ...list(agent('acme-shop \u00b7 main')), chosen: 't acme-shop \u00b7 main' }, view: { online: false, notices: [notice('offline', 'Offline. Trying again on its own.')] } }),
  'inbox coordinator closed': inbox({ toHand: [hand({ from: P('Ben'), at: at(10, 44) })] }, { text: A, rows: { ...list(agent('acme-api'), agent('acme-docs', { state: 'working' })), gone: 'acme-shop' } }),
  'inbox delivered, not read': inbox({ withAgents: [{ id: 'a', from: P('Ana'), title: T, where: 'COORDINATOR in acme-api', note: 'That terminal has text you typed and did not send. The message goes in once you send or clear it.' }] }),
  'inbox sent': inbox({ waiting: [sent('1', { title: 'Invoices with no status', state: 'sent', at: at(11, 20) }), sent('2', { person: P('Cora'), title: 'Colours of the new shop', at: at(11, 2) })], today: [sent('3', { state: 'answered', at: at(10, 44) })] }),
  'inbox refused': told(notice('refused', 'A message was refused at 11:31. It could not be proved that someone in your team wrote it, so its text is not shown.', { act: 'dismiss' })),
  'inbox no key': inbox({ toHand: [hand({ closed: 'This computer does not hold the key of this message yet. It opens by itself when the key arrives.' })] }),
  'inbox names alike': inbox({ toHand: [hand({ from: P('Ana', '7kq2'), alike: 'Two people in your team have names that look like Ana. This is the one who joined on 24 Dec.' })] }, { rows: list(agent('acme-api')) }),
  'inbox agent waits': inbox({ toHand: [hand()] }, { rows: list(agent('acme-api'), agent('acme-docs', { state: 'waits', off: 'Answer its question first.' })) }),
  'inbox not set up': inbox({ toHand: [hand()] }, { view: { setup: NOT_SET }, rows: list(agent('acme-api', { off: 'Your agents cannot read messages yet.' })) }),
  'inbox not read in 24 hours': inbox({ toHand: [hand({ failed: 'COORDINATOR in acme-api did not read it in 24 hours. Choose again.' })] }, { rows: list(agent('acme-api')) }),
  'card set up': setup({ state: 'none', card: 'setup' }),
  'card rule': setup({ card: 'rule' }),
  'card update': setup({ state: 'update', card: 'update' }),
  'card nothing written': setup({ state: 'broken', card: 'setup', notes: [{ path: FOLDERS[0], why: 'Another program put a folder there.', folder: true }] }),
  'two Orcas': told(notice('other_orca', 'Another Orca on this computer already serves your agents. Hand messages over from there.')),

  'history': shows(past(), 'Search'),
  'history no title, names alike': shows(past([], { history: { ...FOUND, items: [...FOUND.items, found('c4', { person: P('Ben', '7kq2'), title: null, state: 'sent', at: day(11, 2) })] } }), 'Ben · 7kq2'),
  'history, not delivered': shows(past([], { history: { ...FOUND, items: [found('c2', { title: 'Colours of the new shop', state: 'not delivered', at: day(12, 24) }), ...FOUND.items] } }), 'not delivered'),
  'history empty': shows(past([], { history: { items: [], before: null, say: null } }), 'No conversations yet.'),
  'history nothing found': shows(past([], { history: { items: [], before: null, say: null }, type: ['refund'] }), 'Nothing found.'),
  'history searched offline': shows(past([], { history: { ...FOUND, here: true }, type: ['invoice'], view: { online: false, notices: [notice('offline', 'Offline. Trying again on its own.')] } }), 'Only the messages kept on this computer were searched.'),
  'history, deleted here only': shows(past([], { view: { notices: [notice('missed', 'This message was deleted here. The service had gone back to an earlier moment and no longer had it, so Ben may still have it until it expires.', { act: 'dismiss' })] } }), 'may still have it until it expires.', 'Search'),
  'history too many requests': shows(past([], { history: { items: [], before: null, say: 'Too many requests. Try again at 11:20.' } }), 'Too many requests'),
  'conversation': shows(past([T]), 'Back to History'),
  'conversation hand over again': shows(past([T, 'Hand over again'], { rows: list(agent('main'), agent('docs', { state: 'working' })) }), 'It reads after this turn.'),
  // The approved figures, by their numbers
  '74 the one that asked': shows(conversation([mine(), waits()], {}, { rows: { ...list(agent('main')), chosen: 't main' } }), 'It asked the question, in main', 'Change project'),
  '75 which project': shows(conversation([waits()], { project: null, title: 'Colours of the new shop' }, { answers: choices(SHOP) }), 'Only you see it. Nothing is handed over yet.', 'no agent open'),
  '76 another agent': shows(conversation([mine(), waits()], {}, { rows: list(agent('main', { state: 'working' }), agent('main', { terminal: 't2', name: 'Buttons and colours' })) }), 'Hand over to an agent of acme-shop', 'Is it about another project?'),
  '77 a draft': shows(conversation([mine(), was()], { drafts: [draft()] }), 'Not sent yet', 'Read by your agent COORDINATOR, in main'),
  '80 not read yet': shows(conversation([mine(), theirs({ waits: { by: 'COORDINATOR', place: 'main', note: 'It reads after this turn.' } })]), 'has not read it yet.', 'Hand over again'),
  '82 of another project': shows(conversation([mine({ by: { agent: 'COORDINATOR', place: 'acme-billing \u00b7 main' } }), was('acme-billing \u00b7 main')]), 'in acme-billing \u00b7 main, sent by you'),
  '83 nobody knows which': shows(conversation([mine({ by: null }), was()]), 'Sent by you \u00b7 answered'),
  '85 a draft that begins one': shows(conversation([], { title: 'Dates in the invoice file', project: 'acme-billing', drafts: [draft({ reply: false })] }), 'acme-billing \u00b7 with Ben', 'Not sent yet'),
  '86 no agent open': shows(conversation([mine(), waits()], {}, { rows: list() }), 'No agent of acme-shop is open.'),
  '87 no other project': shows(conversation([mine(), waits()], {}, { rows: list(), answers: choices([]), press: ['Change project'] }), 'No other project is in Orca.', 'Keep acme-shop'),
  '87 cut short': shows(conversation([mine(), waits()], {}, { rows: list(), answers: choices([choice('acme-billing', 1), choice('acme-docs', 1)], { cut: true }), press: ['Change project'] }), 'Some projects are not in this list.'),
  '88 leaves when connected': shows(conversation([mine(), was()], { leaving: [LEAVES] }, { view: { online: false } }), 'you pressed Send at 10:51'),
  '90 an agent has it': shows(conversation([was('acme-shop \u00b7 main')], { project: null, title: 'Colours of the new shop' }, { answers: choices(SHOP, { held: true }) }), 'can no longer read or answer it.'),
  'conversation, two of one name': shows(conversation([waits()], { project: null }, { answers: choices([choice('acme-shop', 1, { folder: '~/work/first/acme-shop' }), choice('acme-shop', 0, { id: 'b', folder: '~/work/second/acme-shop' })]) }), '~/work/second/acme-shop'),
  'conversation, everything at once': shows(conversation([mine({ press: 'd' }), waits({ hand: hand({ id: 'm2', from: P('Ben'), orphan: 'The message it answers is no longer kept.', failed: 'COORDINATOR in acme-shop \u00b7 main did not read it in 24 hours. Choose again.' }) })],
    { leaving: [{ ...LEAVES, canCancel: false, stuck: 'The service does not take this message. If you stop and send it again, Ben may get it twice.' }], drafts: [draft({ why: 'Not sent. You reached 60 messages in one hour. You can send it again at 11:20.', canSend: false })] }, { rows: list(agent('main')) }), 'Stop trying', 'did not read it in 24 hours'),
  'conversation delete': shows(past([T, 'Delete for both']), 'Delete this message for both?'),
  'conversation delete, long': shows(past([T, 'Delete for both'], { text: LONG }), 'Scroll to the end to delete.', 'Delete this message for both?'),
  'conversation delete, not done': shows(past([T, 'Delete for both'], { view: { team: { ...TEAM, busy: true }, notices: [notice('pending', 'This message is not deleted yet. Ben still has it.' + KEEPS)] } }), 'This message is not deleted yet.', 'Delete this message for both?'),

  'team': shows(team(), 'Add a computer'),
  'team, its end': shows(team({}, [], { end: true }), 'Delete team'),
  'team one owner': shows(team({ oneOwner: true }), 'Your team has one owner.'),
  'team member': shows(team({ owner: false, people: [someone('Ben', { role: 'owner', press: null }), someone('Ana', { me: true, press: null })] }, [], { changes: OWNED }), 'Ben is now an owner'),
  'team invitation': shows(team({ invites: [invite()] }), 'EXAMPLE-INVITE'),
  'team invitation, restarted': shows(team({ invites: [invite({ code: null, until: hours(30) })] }), 'Its code cannot be shown again.'),
  'team own computer': shows(team({ invites: [invite({ kind: 'machine', person: P('Ana'), until: hours(0.2) })] }), 'for 15 minutes'),
  'person': shows(team({}, ['Ben']), 'Make owner'),
  'person with no computer': shows(team({}, ['Cora']), 'Code for a new computer'),
  'person with a code': shows(team({ invites: [invite({ kind: 'machine', person: P('Cora'), until: hours(47) })] }, ['Cora']), 'Send it only to Cora. It works once, for 48 hours.'),
  'ask remove': shows(team({ people: [ana, someone('Ben')] }, ['Remove']), 'Remove Ben from acme?'),
  'ask remove an owner': shows(team({ people: [ana, someone('Ben', { role: 'owner', removeTyped: true })] }, ['Remove']), 'Remove Ben, an owner, from acme?'),
  'ask make owner': shows(team({}, ['Ben', 'Make owner']), 'Make Ben an owner?'),
  'ask retention': shows(team({}, ['Change'], { type: ['90'] }), 'Keep messages for 90 days?'),
  'ask recovery code': shows(team({}, ['Change the recovery code']), 'Change the recovery code?'),
  'ask delete team': shows(team({}, ['Delete team']), 'Delete the team acme?'),
  'team not done': shows(team({ busy: true, people: [ana, someone('Ben', { pending: 'still in the team' })] }, [], { view: { notices: [notice('pending', 'Ben is not removed yet. Ben is still in the team and can still read new messages.' + KEEPS)] } }), 'still in the team', 'Add a computer'),
  'team new recovery code': shows(team({}, [], { view: { notices: [
    notice('recovery_code', 'Ben was an owner and may have the recovery code, so your team has a new one. The old one no longer works. Keep this one somewhere safe. It is shown only now.', { title: 'Ben was removed', act: 'saved', code: 'EXAMPLE-RECOVERY-0000-0000-0000' }),
    notice('invites_cancelled', '1 open invitation stopped working. Invite that person again.', { act: 'dismiss' })] } }), 'EXAMPLE-RECOVERY', 'Add a computer'),
  'team no agents\u2019 files': shows(team({}, [], { end: true, view: { setup: NOT_SET } }), 'Set up'),
  'team files, half removed': shows(team({}, [], { end: true, view: { setup: { ...READY, state: 'broken', hand: false, rule: null } } }), 'Your agents cannot read messages yet.', 'Skill and program'),
  'team files removed': shows(team({}, ['Skill and program>Remove'], { end: true, then: { setup: NOT_SET } }), 'The skill and the program were removed.'),

  'enter': { view: enter() },
  'enter create': { view: enter(), type: ['EXAMPLE-CREATE-0000', 'acme', 'Ana'] },
  'enter second computer': { view: enter(), type: ['EXAMPLE-MACHINE-0000'] },
  'enter recover': { view: enter(), type: ['EXAMPLE-RECOVER-0000'] },
  'enter waits': { view: enter(JOINING) },
  'enter waits, typed': { view: enter(), type: ['EXAMPLE-INVITE-0000', 'Ben'], then: enter(JOINING) },
  'enter recover waits': { view: enter({ waiting: 'recover', text: 'Your team is not recovered yet. Your lost computers are still on, and the old recovery code still works. Keep it.' + KEEPS }) },
  'enter stopped': { view: enter({ stopped: 'This code no longer works. Ask for a new one.' }) },
  'no key store': { view: out('no_store') },
  'key store locked': { view: out('locked', { say: 'Offline. The key store of your system does not answer, so your messages cannot be read. Unlock it, then try again.' }) },
  'service closed': { view: out('closed', { say: 'The service is not open yet. Update Craftar Communication when it is.' }) },
  'team ready': told(CODE_FIRST),
  'left': { view: gone() },
  'left, by the same person': { view: gone({ mine: true }) },
  'left, no files': { view: { ...gone(), setup: NOT_SET } },
  'left, files removed': shows({ view: gone(), press: ['Skill and program>Remove'], then: { setup: NOT_SET } }, 'The skill and the program were removed.'),
  'left, its history': shows({ view: gone(), press: ['Read the history'], history: FOUND }, 'Search'),
  'left, ask': shows({ view: gone(), press: ['Delete this copy'] }, 'Delete the copy on this computer?'),
  'not known': { view: gone({ how: 'unknown', by: null, at: null }) },
  'not known, code not saved': { view: { ...gone({ how: 'unknown', by: null, at: null }), notices: [CODE_LEFT] } },
  'not known, code not saved, ask': shows({ view: { ...gone({ how: 'unknown', by: null, at: null }), notices: [CODE_LEFT] }, press: ['Delete this copy'] }, 'Delete the copy on this computer?'),
  'not known, its history': shows({ view: gone({ how: 'unknown', by: null, at: null }), press: ['Keep it'], history: FOUND }, 'Search'),
  'deleting not done': { view: gone({ how: 'deleted', copy: 'going' }) },
  'left, deleting not done': { view: gone({ copy: 'going' }) },
  'not known, deleting not done': { view: gone({ how: 'unknown', by: null, at: null, copy: 'going' }) },
  'team ready, with a warning': { view: { notices: [CODE_FIRST, notice('hidden_change', 'Someone in your team knows a change that the server does not show you. A person may have been removed. Ask your team before you send something private.', { act: 'check' })] } },
  'deleted': { view: gone({ how: 'deleted', copy: 'gone' }) },
  'update needed': told(notice('update', 'Your team uses something this version does not know. Update Craftar Communication in Orca\u2019s plugins to connect again. Nothing is lost.'), { online: false }),
  'hidden change': told(notice('hidden_change', 'Someone in your team knows a change that the server does not show you. A person may have been removed. Ask your team before you send something private.', { act: 'check' })),
  'two logs': told(notice('two_logs', 'Ben\u2019s computer and yours have two different histories of who belongs to the team. That message was refused. Compare with Ben, outside this app, before you send something private.')),
  'bad key': told(notice('bad_key', 'The new team key that Ben made does not open here. You cannot read or send until an owner repairs it. Some messages written meanwhile may stay closed.', { act: 'repair', press: 'p', more: 'Only owners see this button.' })),
  'restoring': told(notice('restoring', 'The service is restoring your team. You can read what is here. Messages you send leave when it is ready.', { more: 'For the operator, if asked: this computer has record 12, EXAMPLE-HASH' }), { online: false }),

  'restoring, not handed over': told(notice('offer_stopped', 'This computer knows changes of the team that the service lost, and could not hand them over. Tell whoever runs the service, before they open the team again.', { more: 'For the operator: this computer has record 14, EXAMPLE-HASH' }), { online: false }),
  'restored, not known': told(notice('not_known', 'The service went back to an earlier moment and does not know this computer yet. It keeps what it has and keeps trying. If your team goes on without it, ask an owner for a new code.', { act: 'erase', press: 'p' }), { online: false }),
  'restored, not known, ask': shows({ ...told(notice('not_known', 'The service went back to an earlier moment and does not know this computer yet.', { act: 'erase', press: 'p' }), { online: false }), press: ['Delete this copy'] }, 'Delete the copy on this computer?'),
  'bad log': told(notice('bad_log', 'The service shows a history of your team that this computer cannot confirm. Nothing new was accepted. Ask your team before you send something private.', { act: 'check' })),
  'no proof': told(notice('unproved', 'The service says this computer is no longer in the team, but shows no proof. Nothing was erased.', { act: 'check' }), { online: false }),
  'Orca stopped saving': told(notice('not_saving', 'Orca stopped saving on this computer. Nothing new is kept until you restart Orca.')),
  'bad key, repaired': told(notice('bad_key_repaired', 'A team key that Ben made did not open here. An owner repaired it. Some messages written meanwhile may stay closed.', { act: 'dismiss' })),
  'no keys': told(NO_KEYS, { online: false }),
  'no keys, ask': shows({ ...told(NO_KEYS, { online: false }), press: ['Delete this copy'] }, 'Delete the copy on this computer?'),
  'not erased, restart': { view: gone({ copy: 'going', stopped: 'This copy is not fully erased yet. Restart Orca to finish.' }) },
  'not erased, locked': { view: gone({ copy: 'going', stopped: 'This copy is not fully erased yet, because the key store of your system does not answer. Unlock it and keep Orca open. Craftar Communication keeps trying.' }) },
  'which owner': shows({ view: enter(), type: ['EXAMPLE-RECOVER-0000', 'EXAMPLE-RECOVERY'], after: ['Recover'], answers: { 'cc.enter': { ok: false, say: null, marked: null, owners: { team: 'acme', people: [P('Ana'), P('Ben')] } } } }, 'This is me'),
  'inbox stop trying': shows(inbox({ leaving: [{ id: 'l', to: P('Ben'), title: T, pressedAt: at(10, 42), canCancel: false, stuck: 'The service does not take this message. If you stop and send it again, Ben may get it twice.' }, { id: 'l2', to: P('Cora'), title: 'Colours of the new shop', pressedAt: at(10, 50), canCancel: true, stuck: null }] }), 'Stop trying'),
  'inbox recipient left': inbox({ drafts: [draft({ canSend: false, why: 'Ben is no longer in the team, so this was not sent. Copy what you need, then discard it.' })] }),
  'inbox no room': inbox({ drafts: [draft({ why: 'Not sent. The service has no more room for your messages. Delete old ones that you wrote, then send it again.' })] }),
  'inbox edit, long runs': shows(inbox({ drafts: [draft()] }, { runs: 1, text: 'The total is' + ' '.repeat(30) + '12.', press: ['Edit'] }), 'They are shown whole here.'),
  'inbox no agent open': shows(inbox({ toHand: [hand()] }, { rows: list() }), 'No agent of acme-shop is open.'),
  'inbox long to hand over': shows(inbox({ toHand: [hand({ counts: counts(LONG) })] }, { text: LONG, rows: list(agent('acme-api')) }), 'Scroll to the end to hand over.'),
  'left out': { view: gone(LEFT_OUT) },
  'left out, invitations': { view: gone(LOST_INVITES) },
  'left out, files removed': shows({ view: gone(LEFT_OUT), press: ['Skill and program>Remove'], then: { setup: NOT_SET } }, 'The skill and the program were removed.'),
  'enter, files removed': shows({ view: enter(), press: ['Skill and program>Remove'], then: { setup: NOT_SET } }, 'The skill and the program were removed.'),
  'enter, no files': { view: { ...enter(), setup: NOT_SET } },
  'inbox lost, recipient left': inbox({ drafts: [draft({ canSend: false, why: 'Ben is no longer in the team, and the service lost this message in a restore. Copy what you need, then discard it.' })] }),
  'left out, an owner': { view: gone({ ...LEFT_OUT, owner: 'Cora is in the team again. From a computer that still follows the team, make these changes again, and remove Cora first. If no owner has one, ask the operator for a code, and use it with your recovery code from before.' }) },
  'left out, a computer too': { view: gone({ ...LEFT_OUT, owner: 'Cora and Laptop of Ben are in the team again. From a computer that still follows the team, make these changes again. Remove Cora and turn off Laptop of Ben first. If no owner has one, ask the operator for a code, and use it with your recovery code from before.' }) },
  'left out, its history': shows({ view: gone(LEFT_OUT), press: ['Read the history'], history: FOUND }, 'Search'),

  'markup inbox': inbox({
    drafts: [draft({ to: bad, title: BAD, by: BAD, why: BAD })], leaving: [{ id: 'l', to: bad, title: BAD, pressedAt: at(10, 42), canCancel: true, stuck: null }], toHand: [hand({ from: bad, title: BAD, alike: BAD, orphan: BAD, failed: BAD })],
    withAgents: [{ id: 'a', from: bad, title: BAD, where: BAD, note: BAD }], waiting: [sent('1', { person: bad, title: BAD })], today: [sent('2', { person: bad, title: BAD })],
  }, { text: BAD, rows: { ...list(agent(BAD, { name: BAD, off: BAD })), gone: BAD }, view: { teamName: BAD, notices: [notice('refused', BAD, { title: BAD, more: BAD })], setup: { ...READY, card: 'setup', folders: [BAD], node: BAD, notes: [{ path: BAD, why: BAD, folder: true }] } } }),
  'markup history': shows(past([], { history: { items: [found('c1', { person: bad, title: BAD })], before: null, say: null } }), '<b>x</b>'),
  'markup which owner': shows({ view: enter(), type: ['EXAMPLE-RECOVER-0000', 'EXAMPLE-RECOVERY'], after: ['Recover'], answers: { 'cc.enter': { ok: false, say: null, marked: null, owners: { team: BAD, people: [bad, P('Ana')] } } } }, '<b>x</b>', 'This is me'),
  'markup conversation': shows(past([BAD], { text: BAD, history: { items: [found('c1', { person: bad, title: BAD })], before: null, say: null }, talk: { ...TALK, title: BAD, person: bad, say: BAD, items: [item({ mine: false, from: bad, read: { by: BAD, place: BAD, at: day(12, 24, 11) }, closed: BAD }), item({ id: 'm2' })] } }), '<b>x</b>', 'Back to History'),
  'markup team': shows(team({ people: [ana, someone(BAD, { who: bad, computers: [computer('b', BAD)], pending: BAD })], computers: [{ ...computer('a1', BAD), here: true }], invites: [invite({ person: bad, kind: 'machine', code: BAD, until: hours(0.1) })] }, [], { changes: [{ seq: 1, at: day(12, 24), type: 'x', text: BAD, by: BAD }], view: { teamName: BAD } }), '<b>x</b>', 'Your agents'),
  'markup left': { view: { ...gone({ by: BAD }), teamName: BAD } },

  'inbox came back': inbox({ drafts: [draft({ why: 'That conversation no longer exists on the server. This would start a new one.' }), draft({ id: 'd2', reply: true, title: null, canSend: false, why: 'Not sent. You reached 60 messages in one hour. You can send it again at 11:20.', until: hours(1) })] }),
  'inbox not sent': shows(inbox({ drafts: [draft()] }, { press: ['Send'], answers: { 'cc.send': no('The service did not answer. Try again when you are connected.') } }), 'The service did not answer.'),
  'inbox hidden characters': shows(inbox({ drafts: [draft()] }, { press: ['Edit', 'Send'], answers: { 'cc.send': { ok: false, say: 'This text has hidden characters. They are now shown as codes. Read it again, then send.', marked: Q + ' [U+200B]' } } }), 'This text has hidden characters.'),
  'inbox full lists': inbox({ leaving: [{ id: 'l', to: P('Ben'), title: null, pressedAt: at(10, 42), canCancel: false, stuck: null }], waiting: [sent('1')], more: { drafts: 3, leaving: 12, toHand: 4, withAgents: 0, waiting: 60, today: 0 } }),
  'inbox orphan': inbox({ toHand: [hand({ orphan: 'The message it answers is no longer kept.' })] }, { rows: list(agent('acme-api')) }),
  'inbox another coordinator': shows(inbox({ toHand: [hand()] }, { rows: { ...list(agent('acme-shop'), agent('acme-api')), chosen: 't acme-shop' }, press: ['Choose another agent of acme-shop'] }), 'acme-api'),
  'inbox set up inside': shows(inbox({ toHand: [hand()] }, { view: { setup: NOT_SET }, rows: list(agent('acme-api', { off: 'Your agents cannot read messages yet.' })), press: ['Set up'] }), 'Let your agents write to your team'),
  'inbox other Orca': inbox({ toHand: [hand()] }, { rows: list(agent('acme-api', { off: 'Another Orca on this computer already serves your agents.' })), view: { notices: [notice('other_orca', 'Another Orca on this computer already serves your agents. Hand messages over from there.')] } }),
  'inbox Windows': inbox({ toHand: [hand()] }, { view: { setup: { ...READY, state: 'unsupported', hand: false, ours: false, rule: null } }, rows: list(agent('acme-api', { off: 'Your agents cannot read messages yet.' })) }),
  'card no Node': setup({ state: 'no_node', card: 'update', node: null, notes: [{ path: '', why: 'No Node of version 22 or later was found.', folder: false }] }),
  'card another Node': setup({ state: 'none', card: 'setup', notes: [{ path: '/opt/node', why: 'That Node did not answer as version 22 or later. This one is next.', folder: false }] }),
  'storage full': told(notice('full', 'This computer has no more room for messages. Hand over or set aside some, and the others arrive.')),
  'channel failed': told(notice('channel_failed', 'Your agents cannot reach Craftar Communication on this computer. Restart Orca.')),
  'lost page': told(notice('lost_page', 'Some drafts kept on this computer could not be read, and were lost.', { act: 'dismiss' })),
  'stopped': told(notice('stopped', 'This changed while you were looking. Read it again.', { act: 'dismiss' })),
  'new recovery code': told(notice('recovery_code', 'Keep this recovery code somewhere safe. It is shown only now.', { act: 'saved', code: 'EXAMPLE-0000-0000-0000-0000' })),
  'could not copy': shows({ ...told(notice('recovery_code', 'Keep this recovery code somewhere safe. It is shown only now.', { act: 'saved', code: 'EXAMPLE-0000-0000-0000-0000' })), press: ['Copy code'] }, 'Could not copy.'),
  'rule could not be copied': shows(team({ people: [ana] }, ['Permission rules>Copy'], { end: true, changes: [] }), 'craftar-message read *)', 'Could not copy.'),
  'bad key, a member': told(notice('bad_key', 'The new team key that Ben made does not open here. You cannot read or send until an owner repairs it. Some messages written meanwhile may stay closed.')),
  'history of another year': shows(past([], { history: { items: [found('c1', { at: new Date(new Date().getFullYear() - 1, 10, 8).toISOString() })], before: null, say: null } }), 'November 2025'),
  'conversation closed': shows(past([T], { talk: { ...TALK, items: [item(), item({ id: 'm2', mine: false, from: P('Ben'), closed: 'This computer does not hold the key of this message yet. It opens by itself when the key arrives.', press: null })] } }), 'It opens by itself'),
  'person, an owner': shows(team({ people: [ana, someone('Ben', { role: 'owner' })] }, ['Ben']), 'Make member'),
  'ask make member': shows(team({ people: [ana, someone('Ben', { role: 'owner' })] }, ['Ben', 'Make member']), 'Make Ben a member?'),
  'ask turn off': shows(team({ people: [ana, someone('Ben', { computers: [computer('b1'), computer('b2', 'Laptop')] })] }, ['Ben', 'Computer 1>Turn off']), 'Turn off Computer 1 of Ben?'),
  'ask turn off the last': shows(team({}, ['Ben', 'Turn off']), 'Ben cannot use the team until'),
  'ask turn off the last of an owner': shows(team({ people: [ana, someone('Ben', { role: 'owner', computers: [{ ...computer('b1'), typed: true }] })] }, ['Ben', 'Turn off']), 'last computer.'),
  'computer not off': shows(team({ busy: true, people: [ana, someone('Ben', { computers: [{ ...computer('b1'), pending: 'still on' }] })] }, ['Ben']), 'still on'),
  'team no limit': shows(team({ retentionDays: null }), 'no limit, for the whole team'),
  'ask no limit': shows(team({}, ['Change'], { type: [''] }), 'Keep messages with no limit?'),
  'team limit of the service': shows(team({}, ['Invite someone'], { answers: { 'cc.act': no('Your team reached a limit of the service. Nothing was changed. Try again later.') } }), 'Your team reached a limit'),
  'person, too many turned off': shows(team({}, ['Ben', 'Turn off', 'Turn off'], { answers: { 'cc.act': no('You turned off too many computers this month. Ask an owner to turn this one off.') } }), 'You turned off too many computers this month.'),
  'person, no key yet': shows(team({}, ['Cora', 'Code for a new computer'], { answers: { 'cc.act': no('This computer does not hold the current team key yet. Nothing was changed. Try again later.') } }), 'does not hold the current team key yet.'),
  'team last change refused': shows(team({}, [], { view: { notices: [notice('stopped', 'Your last change was not made: the service had too many requests. Do it again in a few minutes.', { act: 'dismiss' })] } }), 'Your last change was not made', 'Add a computer'),
  'team files not removed': shows(team({}, ['Skill and program>Remove'], { end: true, answers: { 'cc.setup': { did: no('Some files for your agents could not be removed. Try again.'), ruleToDelete: null, kept: [] } } }), 'Some files for your agents could not be removed.'),
  'enter bad name': shows({ view: enter(), type: ['EXAMPLE-INVITE-0000', 'Ben'], after: ['Join'], answers: { 'cc.enter': no('Each name needs 1 to 60 characters, on one line.') } }, 'Each name needs 1 to 60 characters'),
  'team own codes': shows(team({}, ['Add a computer'], { answers: { 'cc.act': no('Too many codes for new computers are open. Wait 15 minutes, or cancel one of yours.') } }), 'Too many codes'),
  'team not changed': shows(team({}, ['Invite someone'], { answers: { 'cc.act': no('The service did not answer. Try again when you are connected.') } }), 'The service did not answer.'),
  'team files, one stays': shows(team({}, ['Skill and program>Remove'], { end: true, then: { setup: NOT_SET }, answers: { 'cc.setup': { did: { ok: true }, ruleToDelete: RULE, kept: ['~/.claude/skills/craftar-communication/SKILL.md'] } } }), 'This file was changed by hand, so it stays:'),
  'team Windows': shows(team({}, [], { end: true, view: { setup: { ...READY, state: 'unsupported', hand: false, ours: false, rule: null } } }), 'Agents cannot use Craftar Communication on Windows yet.'),
  'enter create waits': { view: enter({ waiting: 'create', text: 'Your team is not ready yet. You do not need to paste the code again.' + KEEPS }) },
  'enter refused': shows({ view: enter(), type: ['EXAMPLE-INVITE-0000', 'Ben'], after: ['Join'], answers: { 'cc.enter': no('This code no longer works. Ask for a new one.') } }, 'This code no longer works.'),
  'markup person': shows(team({ people: [ana, someone(BAD, { who: bad, computers: [computer('b', BAD)] })] }, [BAD + ' \u00b7 7kq2']), 'Make owner'),
  'markup question': shows(team({ people: [ana, someone(BAD, { who: bad, computers: [computer('b', BAD)] })] }, ['Remove']), '<b>x</b>', 'from acme?'),
  'markup edit': shows(inbox({ drafts: [draft({ to: bad, title: BAD })] }, { text: BAD, press: ['Edit'] }), '<b>x</b>', 'Cancel'),
}
