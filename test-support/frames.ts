// What the worker answers in each frame of the panel, `acme` data only, and what the person presses to reach it.
// `layout.mjs` draws them in a real Chrome. Loaded by a page: it imports types only.

import type { Choice, Choices, Rows, RowView, Talk } from '../src/requests'
import type { Counts, DraftView, FoundView, GoneView, HandView, Notice, NoticeKind, Sent, SetupView, TeamView, View, Who } from '../src/view'
import type { Projects, ProjectView, TalkRow } from '../src/view-projects'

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

const draft = (o: Partial<DraftView> = {}): DraftView => ({ id: 'd1', to: P('Ben'), counts: counts(), why: null, canSend: true, until: null, agent: 'COORDINATOR', place: 'main', at: at(10, 44), ...o })
const hand = (o: Partial<HandView> = {}): HandView => ({ orphan: null, alike: null, failed: null, ...o })
const agent = (where: string, o: Partial<RowView> = {}): RowView => ({ terminal: 't ' + where + (o.state ?? ''), name: 'COORDINATOR', where, state: 'idle', since: null, coordinator: true, off: null, press: 'p', ...o })
const list = (...rows: RowView[]): Rows => ({ project: 'acme-shop', title: T, rows, chosen: null, gone: null, cut: false })
const sent = (id: string, o: Partial<Sent> = {}): Sent => ({ conversation: id, person: P('Ben'), title: T, state: 'delivered', at: at(10, 42), ...o })
const found = (id: string, o: Partial<Sent> = {}): FoundView => ({ ...sent(id, o), id, receivedAt: at(10, 42), event: 1 })
const notice = (kind: NoticeKind, text: string, o: Partial<Notice> = {}): Notice => ({ id: kind, kind, title: null, text, more: null, act: null, press: null, code: null, ...o })

export const READY: SetupView = { state: 'ready', hand: true, ours: true, node: '/usr/bin/node', folders: FOLDERS, notes: [], rule: RULE, card: null, press: 'x' }
export const NOT_SET: SetupView = { ...READY, state: 'none', hand: false, ours: false, rule: null }
const EMPTY: Projects = { none: [], waitsNone: 0, moreNone: 0, projects: [], other: 0, leaving: [], moreLeaving: 0 }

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
const TALK: Talk = { title: T, told: T, person: P('Ben'), project: 'acme-shop', drafts: [], leaving: [], more: false, say: null, items: [item(), item({ id: 'm2', mine: false, from: P('Ben'), at: day(12, 24, 11), read: { by: 'COORDINATOR', place: 'main', at: day(12, 24, 11) }, canHand: true, press: null })] }

/** With what only that frame has */
const shows = (f: Frame, ...has: string[]): Frame => ({ ...f, has })
const no = (say: string) => ({ ok: false, say, marked: null })
const OWNED = [{ seq: 9, at: day(12, 24, 9), type: 'x', text: 'Ben is now an owner', by: 'by Ana' }]

const told = (n: Notice, view: Partial<View> = {}): Frame => ({ view: { notices: [n], ...view } })
const setup = (s: Partial<SetupView>): Frame => ({ view: { setup: { ...READY, ...s } } })
const choice = (name: string, agents: number, o: Partial<Choice> = {}): Choice => ({ id: name, name, folder: null, agents, press: 'c', ...o })
const choices = (projects: Choice[], o: Partial<Choices> = {}) => ({ 'cc.projects': { projects, now: null, held: false, cut: false, ...o } satisfies Choices })
const row = (title: string | null, what: TalkRow['what'], time: string, o: Partial<TalkRow> = {}): TalkRow => ({
  id: title ?? 'none', title, person: P('Ben'), what, agent: what === 'handed' ? 'COORDINATOR' : null, at: time, ...o,
  state: o.state ?? ({ new: 'hand over', 'answered you': 'hand over', wrote: 'send', asked: 'waiting', with: 'answered', handed: 'waiting' } as const)[what],
})
const project = (name: string, waits: number, talks: number, rows: TalkRow[] = [], o: Partial<ProjectView> = {}): ProjectView => ({ id: name, name, folder: null, waits, talks, rows, ...o })
/** The list. Its number is that of what waits in it. */
const projects = (p: Partial<Projects>, o: Partial<Frame> = {}): Frame => ({
  ...o, view: { projects: { ...EMPTY, ...p }, count: (p.waitsNone ?? 0) + (p.projects ?? []).reduce((n, x) => n + x.waits, 0), ...o.view },
})
const past = (press: string[] = [], o: Partial<Frame> = {}): Frame => ({ view: {}, history: FOUND, talk: TALK, ...o, press: ['History', ...press] })
/** One conversation, opened from its project */
const conversation = (items: Talk['items'], t: Partial<Talk> = {}, o: Partial<Frame> = {}): Frame =>
  projects({ projects: [project('acme-shop', 1, 1, [row(T, 'answered you', at(10, 42))])] }, { ...o, talk: { ...TALK, items, ...t }, press: [T, ...(o.press ?? [])] })
const mine = (o: Partial<Talk['items'][number]> = {}) => item({ at: at(10, 20), by: { agent: 'COORDINATOR', place: null }, ...o })
const theirs = (o: Partial<Talk['items'][number]> = {}) => item({ id: 'm2', mine: false, from: P('Ben'), at: at(10, 42), press: null, canHand: true, ...o })
const waits = (o: Partial<Talk['items'][number]> = {}) => theirs({ hand: hand(), ...o })
const was = (place = 'main') => theirs({ canHand: false, read: { by: 'COORDINATOR', place, at: at(10, 43) } })
const LEAVES = { id: 'l1', to: P('Ben'), title: T, pressedAt: at(10, 51), canCancel: true, stuck: null }
const SHOP = [choice('acme-shop', 2), choice('acme-billing', 1), choice('acme-docs', 1), choice('acme-mobile', 0)]
const team = (t: Partial<TeamView> = {}, press: string[] = [], o: Partial<Frame> = {}): Frame => ({ changes: CHANGES, ...o, press: ['Team', ...press], view: { team: { ...TEAM, ...t }, ...o.view } })
const out = (screen: View['screen'], o: Partial<View> = {}): Partial<View> => ({ screen, teamName: null, online: false, projects: null, team: null, ...o })
const enter = (o: Partial<NonNullable<View['enter']>> = {}) => out('enter', { enter: { waiting: null, text: null, stopped: null, ...o } })
const gone = (o: Partial<GoneView> = {}) => out('gone', { teamName: 'acme', gone: { how: 'removed', by: 'Ana', at: day(12, 24, 14), copy: 'here', stopped: null, press: 'g', ...o } })
const LEFT_OUT: Partial<GoneView> = { how: 'left_out', by: null, at: null, owner: null, lost: [
  { seq: 13, at: at(14, 10), type: 'x', text: 'Cora was removed', by: 'by Ana' }, { seq: 14, at: at(14, 22), type: 'x', text: 'Dan joined', by: 'invited by Ana' }] }
const LOST_INVITES: Partial<GoneView> = { ...LEFT_OUT, lost: [
  { seq: 13, at: at(14, 10), type: 'x', text: 'An invitation was made', by: 'by Ana' }, { seq: 14, at: at(14, 22), type: 'x', text: 'An invitation was cancelled', by: 'by Ana' }] }
const CODE_FIRST = notice('recovery_code', 'Keep it somewhere safe. It stays here until you press I saved it.', { title: 'Team acme is ready', act: 'saved', code: 'EXAMPLE-0000-0000-0000-0000', more: 'If every computer of the team is lost, this code and one from the operator open the history again.' })
const CODE_LEFT = { ...CODE_FIRST, title: null, text: 'Keep this recovery code somewhere safe. It is shown only now.' }
/** Ana, alone in the team that she just made */
const ALONE = { people: [someone('Ana', { me: true, role: 'owner', computers: [computer('a1')] })], computers: [{ ...computer('a1'), here: true }] }
const NO_KEYS = notice('no_keys', 'This computer is in the team, but the team key did not come with the code. It cannot read or send. Ask an owner to remove it and invite you again.', { act: 'erase', press: 'p' })
const JOINING = { waiting: 'join' as const, text: 'You are not in the team yet. You do not need to paste the code again.' + KEEPS }

const LIST: Partial<Projects> = {
  none: [row('Colours of the new shop', 'new', at(10, 31), { state: 'choose a project' })], waitsNone: 1,
  projects: [
    project('acme-shop', 1, 3, [row(T, 'answered you', at(10, 42)), row('Price with tax in the cart', 'asked', at(9, 50), { person: P('Cora') }), row('Names of the sizes', 'with', day(12, 22))]),
    project('acme-billing', 1, 1, [row('Dates in the invoice file', 'wrote', at(10, 44))]), project('acme-docs', 0, 2),
  ],
}
const MANY: Partial<Projects> = {
  ...LIST, other: 12,
  projects: [
    project('acme-shop', 2, 9, [row(T, 'answered you', at(10, 42)), row('Sizes in the reminder', 'wrote', at(10, 12), { person: P('Cora') }), row('Price with tax in the cart', 'asked', at(9, 50), { person: P('Cora') })]),
    ...([['acme-billing', 4], ['acme-docs', 2], ['acme-mobile', 5], ['acme-warehouse-integration', 1], ['acme-support', 3], ['acme-site', 1]] as const).map(([n, talks]) => project(n, 0, talks)),
  ],
}

/** What Ben answered in `TALK` */
export const ANSWER = A

/** In every place where a person, or another computer, chooses the words */
const BAD = '<img src=x onerror=alert(1)><b>x</b>'
const bad = P(BAD, '7kq2')

export const FRAMES: Record<string, Frame> = {
  '79 empty': shows(projects({}), 'No conversations yet.'),
  '73 the list': shows(projects(LIST), 'choose a project', '1 for you', 'waiting for Cora', '2 conversations'),
  '78 many projects': shows(projects(MANY), 'and 6 more in acme-shop', '12 older conversations'),
  '80 in the list': shows(projects({ projects: [project('acme-shop', 0, 2)] }, { press: ['acme-shop2 conversations'], answers: { 'cc.talks': { rows: [row(T, 'handed', at(10, 45)), row('Names of the sizes', 'with', day(12, 22))], more: 0 } } }), 'Handed over to COORDINATOR \u00b7 10:45', 'waiting for COORDINATOR'),
  '81 received': shows(projects({ projects: [project('acme-shop', 1, 2, [row(T, 'answered you', at(10, 42)), row('Colours of the new shop', 'with', day(12, 22), { state: 'received' })])] }), 'received'),
  '84 a draft with no project': shows(projects({ none: [row('Dates in the invoice file', 'wrote', at(10, 44))], waitsNone: 1, projects: [project('acme-shop', 0, 3)] }), 'No project yet', 'Your agent wrote to Ben'),
  'list all of a project': shows(projects(MANY, { press: ['and 6 more in acme-shop'], answers: { 'cc.talks': { rows: Array.from({ length: 9 }, (_, n) => row(`Conversation ${n}`, 'with', day(12, 20 - n))), more: 12 } } }), 'Conversation 8', 'and 12 more'),
  'list other': shows(projects(MANY, { press: ['No project12 older conversations'], answers: { 'cc.talks': { rows: [row('An older one', 'with', day(11, 3))], more: 0 } } }), 'An older one'),
  'list two of one name': shows(projects({ projects: [project('acme-shop', 1, 1, [row(T, 'answered you', at(10, 42))], { folder: '~/work/first/acme-shop' }), project('acme-shop', 0, 2, [], { id: 'b', folder: '~/work/second/acme-shop' })] }), '~/work/second/acme-shop'),
  'list long names': shows(projects({ projects: [project('acme-warehouse-integration-of-the-second-shop-in-the-north', 2, 9, [
    row('Invoices with no status, and what the reminder should say to somebody who paid twice', 'handed', at(10, 45), { agent: 'COORDINATOR of the reminders and the invoices' }), row(null, 'asked', at(10, 2), { person: P('Somebody with quite a long name', '7kq2') })])] }), 'waiting for Somebody'),
  'talk choose an agent': shows(conversation([waits()], {}, { rows: list(agent('main'), agent('docs', { state: 'working' }), agent('tests', { state: 'none', off: 'Orca cannot notify it. Turn on agent status in Orca\'s settings.' })) }), 'Orca cannot notify it.'),
  'talk agents alike': shows(conversation([waits()], {}, { rows: { ...list(agent('main', { terminal: 'a', since: at(9, 12) }), agent('main', { terminal: 'b', since: at(10, 5) })), cut: true } }), 'since 09:12', 'Some agents are not in this list'),
  'talk long draft': shows(conversation([], { title: 'Invoices with no status', drafts: [draft({ counts: counts(LONG) })] }, { text: LONG }), 'Scroll to the end to send.'),
  'talk edit': shows(conversation([mine()], { drafts: [draft()] }, { press: ['Edit'] }), 'Cancel'),
  'list offline': shows(projects({ ...LIST, leaving: [{ ...LEAVES, title: 'Sizes in the reminder' }] }, { view: { online: false, notices: [notice('offline', 'Offline. Trying again on its own.')] } }), 'Offline.', 'you pressed Send at 10:51'),
  'talk coordinator closed': shows(conversation([mine(), waits()], {}, { rows: { ...list(agent('main'), agent('docs', { state: 'working' })), gone: 'acme-shop' } }), 'is closed. Choose another one'),
  'talk delivered, not read': shows(conversation([mine(), theirs({ waits: { by: 'COORDINATOR', place: 'main', note: 'That terminal has text you typed and did not send. The message goes in once you send or clear it.' } })]), 'has not read it yet.'),
  'refused': told(notice('refused', 'A message was refused at 11:31. It could not be proved that someone in your team wrote it, so its text is not shown.', { act: 'dismiss' })),
  'talk no key': shows(conversation([waits({ closed: 'This computer does not hold the key of this message yet. It opens by itself when the key arrives.' })]), 'It opens by itself'),
  'talk names alike': shows(conversation([waits({ from: P('Ben', '7kq2'), hand: hand({ alike: 'Two people in your team have names that look like Ben. This is the one who joined on 24 Dec.' }) })], {}, { rows: list(agent('main')) }), 'names that look like Ben'),
  'talk agent waits': shows(conversation([waits()], {}, { rows: list(agent('main'), agent('docs', { state: 'waits', off: 'Answer its question first.' })) }), 'Answer its question first.'),
  'talk not set up': shows(conversation([waits()], {}, { view: { setup: NOT_SET }, rows: list(agent('main', { off: 'Your agents cannot read messages yet.' })) }), 'Your agents cannot read messages yet.'),
  'talk not read in 24 hours': shows(conversation([waits({ hand: hand({ failed: 'COORDINATOR in acme-shop \u00b7 main did not read it in 24 hours. Choose again.' }) })], {}, { rows: list(agent('main')) }), 'Choose again.'),
  'card set up': setup({ state: 'none', card: 'setup' }),
  'card rule': setup({ card: 'rule' }),
  'card update': setup({ state: 'update', card: 'update' }),
  'card nothing written': setup({ state: 'broken', card: 'setup', notes: [{ path: FOLDERS[0], why: 'Another program put a folder there.', folder: true }] }),
  'two Orcas': told(notice('other_orca', 'Another Orca on this computer already serves your agents. Hand messages over from there.')),

  'history': shows(past(), 'Search'),
  'history no title, names alike': shows(past([], { history: { ...FOUND, items: [...FOUND.items, found('c4', { person: P('Ben', '7kq2'), title: null, state: 'sent', at: day(11, 2) })] } }), 'Ben · 7kq2'),
  'history, not delivered': shows(past([], { history: { ...FOUND, items: [found('c2', { title: 'Colours of the new shop', state: 'not delivered', at: day(12, 24) }), ...FOUND.items] } }), 'not delivered'),
  'history empty': shows(past([], { history: { items: [], before: null, say: null } }), 'No conversations yet.', 'Search'),
  'history nothing found': shows(past([], { history: { items: [], before: null, say: null }, type: ['refund'] }), 'Nothing found.'),
  'history searched offline': shows(past([], { history: { ...FOUND, here: true }, type: ['invoice'], view: { online: false, notices: [notice('offline', 'Offline. Trying again on its own.')] } }), 'Only the messages kept on this computer were searched.'),
  'history, deleted here only': shows(past([], { view: { notices: [notice('missed', 'This message was deleted here. The service had gone back to an earlier moment and no longer had it, so Ben may still have it until it expires.', { act: 'dismiss' })] } }), 'may still have it until it expires.', 'Search'),
  'history too many requests': shows(past([], { history: { items: [], before: null, say: 'Too many requests. Try again at 11:20.' } }), 'Too many requests'),
  'conversation': shows(past([T]), 'Back to History'),
  'conversation hand over again': shows(past([T, 'Hand over again'], { rows: list(agent('main'), agent('docs', { state: 'working' })) }), 'It reads after this turn.'),
  // The approved figures, by their numbers
  '74 the one that asked': shows(conversation([mine(), waits()], {}, { rows: { ...list(agent('main')), chosen: 't main' } }), 'It asked the question, in main', 'Change project'),
  '75 which project': shows(conversation([waits()], { project: null, title: 'Colours of the new shop' }, { answers: choices(SHOP), text: 'Hi, which of the two colours did you choose for the new shop? The buttons need it.' }), 'Only you see it. Nothing is handed over yet.', 'no agent open'),
  '76 another agent': shows(conversation([mine(), waits()], {}, { rows: list(agent('main', { state: 'working' }), agent('main', { terminal: 't2', name: 'Buttons and colours' })) }), 'Hand over to an agent of acme-shop', 'Is it about another project?'),
  '77 a draft': shows(conversation([mine(), was()], { drafts: [draft()] }), 'Not sent yet', 'Read by your agent COORDINATOR, in main'),
  '80 not read yet': shows(conversation([mine(), theirs({ waits: { by: 'COORDINATOR', place: 'main', note: 'It reads after this turn.' } })]), 'has not read it yet.', 'Hand over again'),
  '82 of another project': shows(conversation([mine({ by: { agent: 'COORDINATOR', place: 'acme-billing \u00b7 main' } }), was('acme-billing \u00b7 main')]), 'in acme-billing \u00b7 main, sent by you'),
  '83 nobody knows which': shows(conversation([mine({ by: null }), was()]), 'Sent by you \u00b7 answered'),
  '85 a draft that begins one': shows(conversation([], { title: 'Dates in the invoice file', project: 'acme-billing', drafts: [draft()] }), 'acme-billing \u00b7 with Ben', 'Not sent yet'),
  '86 no agent open': shows(conversation([mine(), waits()], {}, { rows: list() }), 'No agent of acme-shop is open.'),
  '87 no other project': shows(conversation([mine(), waits()], {}, { rows: list(), answers: choices([]), press: ['Change project'] }), 'No other project is in Orca.', 'Keep acme-shop'),
  '87 cut short': shows(conversation([mine(), waits()], {}, { rows: list(), answers: choices([choice('acme-billing', 1), choice('acme-docs', 0)], { cut: true }), press: ['Change project'] }), 'Some projects are not in this list.'),
  '88 leaves when connected': shows(conversation([mine(), was()], { leaving: [LEAVES] }, { view: { online: false } }), 'you pressed Send at 10:51'),
  '90 an agent has it': shows(conversation([was('acme-shop \u00b7 main')], { project: null, title: 'Colours of the new shop' }, { answers: choices(SHOP, { held: true }) }), 'can no longer read or answer it.'),
  'conversation, two of one name': shows(conversation([waits()], { project: null }, { answers: choices([choice('acme-shop', 1, { folder: '~/work/first/acme-shop' }), choice('acme-shop', 0, { id: 'b', folder: '~/work/second/acme-shop' })]) }), '~/work/second/acme-shop'),
  'conversation, everything at once': shows(conversation([mine({ press: 'd' }), waits({ hand: hand({ orphan: 'The message it answers is no longer kept.', failed: 'COORDINATOR in acme-shop \u00b7 main did not read it in 24 hours. Choose again.' }) })],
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
  'enter create': shows({ view: enter(), press: ['Create a team'], type: ['acme', 'Ana'] }, 'The service can read these two names.'),
  'enter no teams': shows({ view: enter(), press: ['Create a team'], type: ['acme', 'Ana'], after: ['Create'], answers: { 'cc.enter': no('No new teams can be created now. You can still join a team with a code.') } }, 'No new teams can be created now.'),
  'enter join': shows({ view: enter(), press: ['Join a team'], type: ['EXAMPLE-INVITE-0000', 'Ben'] }, 'No code?'),
  'enter operator code': shows({ view: enter(), press: ['Join a team'], type: ['EXAMPLE-CREATE-0000', 'acme', 'Ana'] }, 'Create your team'),
  'enter second computer': shows({ view: enter(), press: ['Join a team'], type: ['EXAMPLE-MACHINE-0000'] }, 'Add this computer'),
  'enter recover': shows({ view: enter(), press: ['Join a team'], type: ['EXAMPLE-RECOVER-0000'] }, 'Recover your team'),
  'enter waits': { view: enter(JOINING) },
  'enter waits, typed': shows({ view: enter(), press: ['Join a team'], type: ['EXAMPLE-INVITE-0000', 'Ben'], then: enter(JOINING) }, 'You are not in the team yet.'),
  'enter recover waits': { view: enter({ waiting: 'recover', text: 'Your team is not recovered yet. Your lost computers are still on, and the old recovery code still works. Keep it.' + KEEPS }) },
  'enter stopped': { view: enter({ stopped: 'This code no longer works. Ask for a new one.' }) },
  'enter join, stopped': shows({ view: enter({ stopped: 'This code no longer works. Ask for a new one.' }), press: ['Join a team'] }, 'This code no longer works.', 'No code?'),
  'no key store': { view: out('no_store') },
  'key store locked': { view: out('locked', { say: 'Offline. The key store of your system does not answer, so your messages cannot be read. Unlock it, then try again.' }) },
  'service closed': { view: out('closed', { say: 'The service is not open yet. Update Craftar Communication when it is.' }) },
  'team ready': shows(team(ALONE, [], { view: { notices: [CODE_FIRST] } }), 'Invite the first person'),
  'team ready, invited': shows(team({ ...ALONE, invites: [invite()] }, [], { view: { notices: [CODE_FIRST] } }), 'EXAMPLE-INVITE', 'Save your recovery code'),
  'team ready, code open': shows(team({ ...ALONE, invites: [invite()] }, ['Show the code'], { view: { notices: [CODE_FIRST] } }), 'It stays here until you press I saved it.', 'EXAMPLE-0000'),
  'team ready, on Projects': told(CODE_FIRST, { team: { ...TEAM, ...ALONE } }),
  'left': { view: gone() },
  'left, by the same person': { view: gone({ mine: true }) },
  'left, after recovery': { view: gone({ mine: true, recovered: true }) },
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
  'which owner': shows({ view: enter(), press: ['Join a team'], type: ['EXAMPLE-RECOVER-0000', 'EXAMPLE-RECOVERY'], after: ['Recover'], answers: { 'cc.enter': { ok: false, say: null, marked: null, owners: { team: 'acme', people: [P('Ana'), P('Ben')] } } } }, 'This is me'),
  'list stop trying': shows(projects({ leaving: [{ ...LEAVES, canCancel: false, stuck: 'The service does not take this message. If you stop and send it again, Ben may get it twice.' }, { ...LEAVES, id: 'l2', to: P('Cora'), title: 'Colours of the new shop' }] }), 'Stop trying'),
  'talk recipient left': shows(conversation([mine()], { drafts: [draft({ canSend: false, why: 'Ben is no longer in the team, so this was not sent. Copy what you need, then discard it.' })] }), 'Copy what you need'),
  'talk no room': shows(conversation([mine()], { drafts: [draft({ why: 'Not sent. The service has no more room for your messages. Delete old ones that you wrote, then send it again.' })] }), 'no more room'),
  'talk edit, long runs': shows(conversation([], { drafts: [draft()] }, { runs: 1, text: 'The total is' + ' '.repeat(30) + '12.', press: ['Edit'] }), 'They are shown whole here.'),
  'talk long to hand over': shows(conversation([waits({ counts: counts(LONG) })], {}, { text: LONG, rows: list(agent('main')) }), 'Scroll to the end to hand over.'),
  'left out': { view: gone(LEFT_OUT) },
  'left out, invitations': { view: gone(LOST_INVITES) },
  'left out, files removed': shows({ view: gone(LEFT_OUT), press: ['Skill and program>Remove'], then: { setup: NOT_SET } }, 'The skill and the program were removed.'),
  'enter, files removed': shows({ view: enter(), press: ['Skill and program>Remove'], then: { setup: NOT_SET } }, 'The skill and the program were removed.'),
  'enter, no files': { view: { ...enter(), setup: NOT_SET } },
  'talk lost, recipient left': shows(conversation([], { drafts: [draft({ canSend: false, why: 'Ben is no longer in the team, and the service lost this message in a restore. Copy what you need, then discard it.' })] }), 'in a restore'),
  'left out, an owner': { view: gone({ ...LEFT_OUT, owner: 'Cora is in the team again. From a computer that still follows the team, make these changes again, and remove Cora first. If no owner has one, ask the operator for a code, and use it with your recovery code from before.' }) },
  'left out, a computer too': { view: gone({ ...LEFT_OUT, owner: 'Cora and Laptop of Ben are in the team again. From a computer that still follows the team, make these changes again. Remove Cora and turn off Laptop of Ben first. If no owner has one, ask the operator for a code, and use it with your recovery code from before.' }) },
  'left out, its history': shows({ view: gone(LEFT_OUT), press: ['Read the history'], history: FOUND }, 'Search'),

  'markup list': projects({
    none: [row(BAD, 'new', at(10, 31), { person: bad })], waitsNone: 1, projects: [project(BAD, 1, 9, [row(BAD + '2', 'handed', at(10, 45), { agent: BAD, person: bad })], { folder: BAD })], leaving: [{ ...LEAVES, to: bad, title: BAD }],
  }, { view: { teamName: BAD, notices: [notice('refused', BAD, { title: BAD, more: BAD })], setup: { ...READY, card: 'setup', folders: [BAD], node: BAD, notes: [{ path: BAD, why: BAD, folder: true }] } } }),
  'markup to hand over': shows(conversation([mine({ by: { agent: BAD, place: BAD } }), waits({ from: bad, hand: hand({ alike: BAD, orphan: BAD, failed: BAD }) }), theirs({ id: 'm3', waits: { by: BAD, place: BAD, note: BAD } })], { project: BAD, drafts: [draft({ to: bad, agent: BAD, place: BAD, why: BAD })], leaving: [{ ...LEAVES, to: bad, title: BAD }] },
    { text: BAD, rows: { ...list(agent(BAD, { name: BAD, off: BAD })), project: BAD, gone: BAD } }), '<b>x</b>', 'Not sent yet'),
  'markup which project': shows(conversation([waits()], { project: null }, { answers: choices([choice(BAD, 1, { folder: BAD })]) }), '<b>x</b>', 'Which project'),
  'markup history': shows(past([], { history: { items: [found('c1', { person: bad, title: BAD })], before: null, say: null } }), '<b>x</b>'),
  'markup which owner': shows({ view: enter(), press: ['Join a team'], type: ['EXAMPLE-RECOVER-0000', 'EXAMPLE-RECOVERY'], after: ['Recover'], answers: { 'cc.enter': { ok: false, say: null, marked: null, owners: { team: BAD, people: [bad, P('Ana')] } } } }, '<b>x</b>', 'This is me'),
  'markup conversation': shows(past([BAD], { text: BAD, history: { items: [found('c1', { person: bad, title: BAD })], before: null, say: null }, talk: { ...TALK, title: BAD, person: bad, say: BAD, items: [item({ mine: false, from: bad, read: { by: BAD, place: BAD, at: day(12, 24, 11) }, closed: BAD }), item({ id: 'm2' })] } }), '<b>x</b>', 'Back to History'),
  'markup team': shows(team({ people: [ana, someone(BAD, { who: bad, computers: [computer('b', BAD)], pending: BAD })], computers: [{ ...computer('a1', BAD), here: true }], invites: [invite({ person: bad, kind: 'machine', code: BAD, until: hours(0.1) })] }, [], { changes: [{ seq: 1, at: day(12, 24), type: 'x', text: BAD, by: BAD }], view: { teamName: BAD } }), '<b>x</b>', 'Your agents'),
  'markup left': { view: { ...gone({ by: BAD }), teamName: BAD } },

  'talk came back': shows(conversation([mine()], { drafts: [draft({ why: 'That conversation no longer exists on the server. This would start a new one.' }), draft({ id: 'd2', canSend: false, why: 'Not sent. You reached 60 messages in one hour. You can send it again at 11:20.', until: hours(1) })] }), 'This would start a new one.'),
  'talk not sent': shows(conversation([], { drafts: [draft()] }, { press: ['Send'], answers: { 'cc.send': no('The service did not answer. Try again when you are connected.') } }), 'The service did not answer.'),
  'talk hidden characters': shows(conversation([], { drafts: [draft()] }, { press: ['Edit', 'Send'], answers: { 'cc.send': { ok: false, say: 'This text has hidden characters. They are now shown as codes. Read it again, then send.', marked: Q + ' [U+200B]' } } }), 'This text has hidden characters.'),
  'list full': shows(projects({ ...LIST, moreNone: 3, leaving: [{ ...LEAVES, title: null, canCancel: false }], moreLeaving: 12 }), 'and 12 more', 'and 3 more'),
  'talk another agent': shows(conversation([waits()], {}, { rows: { ...list(agent('main'), agent('docs')), chosen: 't main' }, press: ['Choose another agent of acme-shop'] }), 'Hand over to an agent of acme-shop'),
  'talk set up inside': shows(conversation([waits()], {}, { view: { setup: NOT_SET }, rows: list(agent('main', { off: 'Your agents cannot read messages yet.' })), press: ['Set up'] }), 'Let your agents write to your team'),
  'talk other Orca': shows(conversation([waits()], {}, { rows: list(agent('main', { off: 'Another Orca on this computer already serves your agents.' })), view: { notices: [notice('other_orca', 'Another Orca on this computer already serves your agents. Hand messages over from there.')] } }), 'idleAnother Orca on this computer already serves your agents.'),
  'talk Windows': shows(conversation([waits()], {}, { view: { setup: { ...READY, state: 'unsupported', hand: false, ours: false, rule: null } }, rows: list(agent('main', { off: 'Your agents cannot read messages yet.' })) }), 'on Windows yet'),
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
  'enter bad name': shows({ view: enter(), press: ['Join a team'], type: ['EXAMPLE-INVITE-0000', 'Ben'], after: ['Join'], answers: { 'cc.enter': no('Each name needs 1 to 60 characters, on one line.') } }, 'Each name needs 1 to 60 characters'),
  'team own codes': shows(team({}, ['Add a computer'], { answers: { 'cc.act': no('Too many codes for new computers are open. Wait 15 minutes, or cancel one of yours.') } }), 'Too many codes'),
  'team not changed': shows(team({}, ['Invite someone'], { answers: { 'cc.act': no('The service did not answer. Try again when you are connected.') } }), 'The service did not answer.'),
  'team files, one stays': shows(team({}, ['Skill and program>Remove'], { end: true, then: { setup: NOT_SET }, answers: { 'cc.setup': { did: { ok: true }, ruleToDelete: RULE, kept: ['~/.claude/skills/craftar-communication/SKILL.md'] } } }), 'This file was changed by hand, so it stays:'),
  'team Windows': shows(team({}, [], { end: true, view: { setup: { ...READY, state: 'unsupported', hand: false, ours: false, rule: null } } }), 'Agents cannot use Craftar Communication on Windows yet.'),
  'enter create waits': { view: enter({ waiting: 'create', text: 'Your team is not ready yet. You do not need to paste the code again.' + KEEPS }) },
  'enter refused': shows({ view: enter(), press: ['Join a team'], type: ['EXAMPLE-INVITE-0000', 'Ben'], after: ['Join'], answers: { 'cc.enter': no('This code no longer works. Ask for a new one.') } }, 'This code no longer works.'),
  'markup person': shows(team({ people: [ana, someone(BAD, { who: bad, computers: [computer('b', BAD)] })] }, [BAD + ' \u00b7 7kq2']), 'Make owner'),
  'markup question': shows(team({ people: [ana, someone(BAD, { who: bad, computers: [computer('b', BAD)] })] }, ['Remove']), '<b>x</b>', 'from acme?'),
  'markup edit': shows(conversation([], { drafts: [draft({ to: bad })] }, { text: BAD, press: ['Edit'] }), '<b>x</b>', 'Cancel'),
}
