import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Book, Person, Received, Origin } from './commands'
import type { Delivery, Live, Table as DeliveryTable } from './deliveries'
import type { Draft, Table as DraftTable } from './drafts'

// Tests for commands.ts - written before implementation to show failing first

// ----- Helper: mock Book -----

function makeBook(opts: {
  teamName?: string | null
  people?: Person[]
  messages?: Map<string, Received>
}): Book {
  return {
    teamName() {
      return Object.hasOwn(opts, 'teamName') ? (opts.teamName as string | null) : 'acme'
    },
    people() {
      return opts.people ?? []
    },
    async received(id: string) {
      return opts.messages?.get(id) ?? null
    },
  }
}

// ----- Helper: memory tables -----

function memoryTable<T>(): DeliveryTable<T> & DraftTable<T> & { data: Map<string, T> } {
  const data = new Map<string, T>()
  return {
    data,
    get(id: string): T | null {
      return data.get(id) ?? null
    },
    all(): T[] {
      return [...data.values()]
    },
    async put(id: string, value: T): Promise<void> {
      data.set(id, value)
    },
    async remove(id: string): Promise<void> {
      data.delete(id)
    },
  }
}

// ----- Helper: make Deliveries and Drafts -----

async function makeDeliveries(opts?: {
  look?: (terminal: string, workspace: string) => Promise<Live>
  read?: (message: string) => Promise<void>
  now?: () => number
}) {
  const { Deliveries } = await import('./deliveries')
  const table = memoryTable<Delivery>()
  const now = opts?.now ?? (() => Date.now())
  const look = opts?.look ?? (async () => ({ answered: true, open: true, agent: 'agent1', session: 'sess1' }))
  const read = opts?.read ?? (async () => {})
  return { deliveries: new Deliveries(table, now, look, read), table }
}

async function makeDrafts(opts?: { now?: () => number }) {
  const { Drafts } = await import('./drafts')
  const table = memoryTable<Draft>()
  const now = opts?.now ?? (() => Date.now())
  return { drafts: new Drafts(table, now), table }
}

function makeOrigin(): Origin {
  return {
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    tab: 'tab1',
    workspace: { id: 'ws1', name: 'My Workspace' },
  }
}

// ----- SAY table tests: each key's text -----

test('SAY.drafted has the correct text with quoted name', async () => {
  const { SAY } = await import('./commands')
  assert.equal(
    SAY.drafted,
    'The message to <name> waits for your user in Craftar Communication. It is not sent yet.'
  )
})

test('SAY.no_team has the correct text', async () => {
  const { SAY } = await import('./commands')
  assert.equal(SAY.no_team, 'Craftar Communication is not in a team yet. Ask your user to open it in Orca.')
})

test('SAY.not_yours has the correct text', async () => {
  const { SAY } = await import('./commands')
  assert.equal(
    SAY.not_yours,
    'This message was not handed over to this terminal, or it is no longer open here. Ask your user to hand it over again.'
  )
})

test('SAY.read_first has the correct text', async () => {
  const { SAY } = await import('./commands')
  assert.equal(SAY.read_first, 'Read the message first, with the command of the notice.')
})

test('SAY.placeholder has the correct text', async () => {
  const { SAY } = await import('./commands')
  assert.equal(SAY.placeholder, 'Put what follows --to in the list of people in place of PERSON.')
})

test('SAY.bad_request has the correct text', async () => {
  const { SAY } = await import('./commands')
  assert.equal(
    SAY.bad_request,
    'Craftar Communication does not understand this program. Ask your user to press Update the agents\' files.'
  )
})

test('SAY.unsure has the correct text', async () => {
  const { SAY } = await import('./commands')
  assert.equal(SAY.unsure, 'Orca did not confirm this terminal. Wait a moment and run the same command again.')
})

test('SAY.no_part has the correct text', async () => {
  const { SAY } = await import('./commands')
  assert.equal(SAY.no_part, 'This message has no such part. Run read again with no part number.')
})

test('SAY.no_person has the correct text', async () => {
  const { SAY } = await import('./commands')
  assert.equal(SAY.no_person, 'Nobody in the team matches that. Run people and copy what follows --to.')
})

test('SAY.two_persons has the correct text', async () => {
  const { SAY } = await import('./commands')
  assert.equal(SAY.two_persons, 'More than one person matches that. Run people and copy what follows --to.')
})

test('SAY.yourself has the correct text', async () => {
  const { SAY } = await import('./commands')
  assert.equal(SAY.yourself, 'That is your own user. Choose another person.')
})

test('SAY.too_long has the correct text', async () => {
  const { SAY } = await import('./commands')
  assert.equal(SAY.too_long, 'The text is longer than 32,768 bytes. Make it shorter, or write two messages.')
})

test('SAY.bad_text has the correct text', async () => {
  const { SAY } = await import('./commands')
  assert.equal(SAY.bad_text, 'The text is empty, is not UTF-8, or has control characters. Write it as plain text.')
})

test('SAY.bad_title has the correct text', async () => {
  const { SAY } = await import('./commands')
  assert.equal(SAY.bad_title, 'The first line is the title: 1 to 200 characters, with no tab.')
})

test('SAY.no_blank has the correct text', async () => {
  const { SAY } = await import('./commands')
  assert.equal(SAY.no_blank, 'Leave the second line empty, between the title and the message.')
})

test('SAY.full has the correct text', async () => {
  const { SAY } = await import('./commands')
  assert.equal(SAY.full, '20 messages already wait for your user. Ask them to send or discard some.')
})

test('SAY.failed has the correct text', async () => {
  const { SAY } = await import('./commands')
  assert.equal(SAY.failed, 'Craftar Communication could not keep the message. Ask your user to open it in Orca.')
})

// ----- answer tests: bad_request for malformed requests -----

test('answer returns bad_request for non-object request', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const result = await answer('not an object', {
    book: makeBook({}),
    deliveries,
    drafts,
    program: '/path/to/program',
    origin: async () => makeOrigin(),
    random: (n) => new Uint8Array(n),
  })

  assert.equal(result.exit, 2)
  assert.ok(result.text.includes('does not understand this program'))
})

test('answer returns bad_request for missing v', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const result = await answer({ command: 'people' }, {
    book: makeBook({}),
    deliveries,
    drafts,
    program: '/path/to/program',
    origin: async () => makeOrigin(),
    random: (n) => new Uint8Array(n),
  })

  assert.equal(result.exit, 2)
})

test('answer returns bad_request for wrong v', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const result = await answer({ v: 2, command: 'people' }, {
    book: makeBook({}),
    deliveries,
    drafts,
    program: '/path/to/program',
    origin: async () => makeOrigin(),
    random: (n) => new Uint8Array(n),
  })

  assert.equal(result.exit, 2)
})

test('answer returns bad_request for unknown command', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const result = await answer({ v: 1, command: 'unknown' }, {
    book: makeBook({}),
    deliveries,
    drafts,
    program: '/path/to/program',
    origin: async () => makeOrigin(),
    random: (n) => new Uint8Array(n),
  })

  assert.equal(result.exit, 2)
})

// ----- answer: no_team when not in a team -----

test('answer returns no_team when book.teamName() is null', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const result = await answer(
    { v: 1, command: 'people', terminal: 'term1' },
    {
      book: makeBook({ teamName: null }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 1)
  assert.ok(result.text.includes('not in a team yet'))
})

// ----- answer: people command -----

test('people command lists team members with correct format', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const people: Person[] = [
    { id: 'id_ana_12345678', name: 'Ana', role: 'owner', me: true, current: true },
    { id: 'id_ben_12345678', name: 'Ben', role: 'member', me: false, current: true },
  ]

  const result = await answer(
    { v: 1, command: 'people', terminal: 'term1' },
    {
      book: makeBook({ people }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 0)
  assert.ok(result.text.includes('team "acme"'))
  assert.ok(result.text.includes('"Ana" (owner), your user'))
  assert.ok(result.text.includes('"Ben" (member), --to "Ben"'))
  assert.ok(result.text.includes('/path/to/program send --to PERSON'))
  assert.ok(result.text.includes("<<'CRAFTAR_"))
})

test('people command shows short id for confusable names', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  // Ana with Cyrillic A and Ana with Latin A are confusable
  const people: Person[] = [
    { id: 'id_ana1_1234567', name: 'Ana', role: 'owner', me: true, current: true },
    { id: 'id_ana2_1234567', name: '\u0410na', role: 'member', me: false, current: true }, // Cyrillic A
  ]

  const result = await answer(
    { v: 1, command: 'people', terminal: 'term1' },
    {
      book: makeBook({ people }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 0)
  // Both should show short ids
  assert.ok(result.text.includes('--to id:'))
})

test('people command shows unsafe name with short id and readable note', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const people: Person[] = [
    { id: 'id_ana_12345678', name: 'Ana', role: 'owner', me: true, current: true },
    { id: '7kq2ben1234567a', name: '$(id)', role: 'member', me: false, current: true },
  ]

  const result = await answer(
    { v: 1, command: 'people', terminal: 'term1' },
    {
      book: makeBook({ people }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 0)
  assert.ok(result.text.includes('a member, --to id:7kq2'))
  assert.ok(result.text.includes('only for reading, never to type:'))
})

// ----- answer: send command -----

test('send command creates a draft and returns drafted', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts, table } = await makeDrafts()

  const people: Person[] = [
    { id: 'id_ana_12345678', name: 'Ana', role: 'owner', me: true, current: true },
    { id: 'id_ben_12345678', name: 'Ben', role: 'member', me: false, current: true },
  ]

  const input = new TextEncoder().encode('Test Title\n\nTest message body')
  const inputB64 = Buffer.from(input).toString('base64url')

  const result = await answer(
    { v: 1, command: 'send', terminal: 'term1', to: 'Ben', input: inputB64 },
    {
      book: makeBook({ people }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 0)
  assert.ok(result.text.includes('waits for your user'))
  assert.ok(result.text.includes('"Ben"'))
  assert.equal(table.data.size, 1)
})

test('send with --to ana finds Ana case-insensitively', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts, table } = await makeDrafts()

  const people: Person[] = [
    { id: 'id_me__12345678', name: 'Me', role: 'owner', me: true, current: true },
    { id: 'id_ana_12345678', name: 'Ana', role: 'member', me: false, current: true },
  ]

  const input = new TextEncoder().encode('Title\n\nMessage')
  const inputB64 = Buffer.from(input).toString('base64url')

  const result = await answer(
    { v: 1, command: 'send', terminal: 'term1', to: 'ana', input: inputB64 },
    {
      book: makeBook({ people }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 0)
  assert.equal(table.data.size, 1)
  const draft = [...table.data.values()][0]
  assert.equal(draft.to, 'id_ana_12345678')
})

test('send with --to ANA when two Anas exist returns two_persons', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const people: Person[] = [
    { id: 'id_me__12345678', name: 'Me', role: 'owner', me: true, current: true },
    { id: 'id_ana1_1234567', name: 'Ana', role: 'member', me: false, current: true },
    { id: 'id_ana2_1234567', name: 'ANA', role: 'member', me: false, current: true },
  ]

  const input = new TextEncoder().encode('Title\n\nMessage')
  const inputB64 = Buffer.from(input).toString('base64url')

  const result = await answer(
    { v: 1, command: 'send', terminal: 'term1', to: 'ANA', input: inputB64 },
    {
      book: makeBook({ people }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 1)
  assert.ok(result.text.includes('More than one person'))
})

test('send with --to id:7kq2 finds person by short id', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts, table } = await makeDrafts()

  const people: Person[] = [
    { id: 'id_me__12345678', name: 'Me', role: 'owner', me: true, current: true },
    { id: '7kq2abc1234567a', name: 'Ben', role: 'member', me: false, current: true },
  ]

  const input = new TextEncoder().encode('Title\n\nMessage')
  const inputB64 = Buffer.from(input).toString('base64url')

  const result = await answer(
    { v: 1, command: 'send', terminal: 'term1', to: 'id:7kq2', input: inputB64 },
    {
      book: makeBook({ people }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 0)
  assert.equal(table.data.size, 1)
  const draft = [...table.data.values()][0]
  assert.equal(draft.to, '7kq2abc1234567a')
})

test('send with --to 7kq2 (no id: prefix) returns no_person', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const people: Person[] = [
    { id: 'id_me__12345678', name: 'Me', role: 'owner', me: true, current: true },
    { id: '7kq2abc1234567a', name: 'Ben', role: 'member', me: false, current: true },
  ]

  const input = new TextEncoder().encode('Title\n\nMessage')
  const inputB64 = Buffer.from(input).toString('base64url')

  const result = await answer(
    { v: 1, command: 'send', terminal: 'term1', to: '7kq2', input: inputB64 },
    {
      book: makeBook({ people }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 1)
  assert.ok(result.text.includes('Nobody in the team'))
})

test('send with --to PERSON returns placeholder', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const people: Person[] = [
    { id: 'id_me__12345678', name: 'Me', role: 'owner', me: true, current: true },
  ]

  const input = new TextEncoder().encode('Title\n\nMessage')
  const inputB64 = Buffer.from(input).toString('base64url')

  const result = await answer(
    { v: 1, command: 'send', terminal: 'term1', to: 'PERSON', input: inputB64 },
    {
      book: makeBook({ people }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 2)
  assert.ok(result.text.includes('Put what follows --to'))
})

test('send to yourself returns yourself', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const people: Person[] = [
    { id: 'id_me__12345678', name: 'Me', role: 'owner', me: true, current: true },
  ]

  const input = new TextEncoder().encode('Title\n\nMessage')
  const inputB64 = Buffer.from(input).toString('base64url')

  const result = await answer(
    { v: 1, command: 'send', terminal: 'term1', to: 'Me', input: inputB64 },
    {
      book: makeBook({ people }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 1)
  assert.ok(result.text.includes('your own user'))
})

test('send with 21st draft returns full', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts, table } = await makeDrafts()

  const people: Person[] = [
    { id: 'id_me__12345678', name: 'Me', role: 'owner', me: true, current: true },
    { id: 'id_ben_12345678', name: 'Ben', role: 'member', me: false, current: true },
  ]

  // Add 20 drafts directly
  for (let i = 0; i < 20; i++) {
    await table.put(`draft_${i}`, {
      id: `draft_${i}`,
      to: 'id_ben_12345678',
      conversation: null,
      inReplyTo: null,
      title: `Title ${i}`,
      text: `Message ${i}`,
      origin: makeOrigin(),
      at: Date.now(),
    })
  }

  const input = new TextEncoder().encode('Title\n\nMessage')
  const inputB64 = Buffer.from(input).toString('base64url')

  const result = await answer(
    { v: 1, command: 'send', terminal: 'term1', to: 'Ben', input: inputB64 },
    {
      book: makeBook({ people }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 1)
  assert.ok(result.text.includes('20 messages already wait'))
})

// ----- answer: read command -----

test('read command returns frame for valid delivery', async () => {
  const { answer } = await import('./commands')
  const { deliveries, table: deliveryTable } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const messageId = 'msg_12345678901234'
  const deliveryId = 'a'.repeat(32)

  const people: Person[] = [
    { id: 'id_me__12345678', name: 'Me', role: 'owner', me: true, current: true },
    { id: 'id_ana_12345678', name: 'Ana', role: 'member', me: false, current: true },
  ]

  const messages = new Map<string, Received>([
    [
      messageId,
      {
        id: messageId,
        conversation: 'conv1',
        from: 'id_ana_12345678',
        title: 'Test Title',
        text: 'Test message body',
        at: '2026-12-24T10:00:00Z',
      },
    ],
  ])

  // Create delivery manually
  await deliveryTable.put(deliveryId, {
    id: deliveryId,
    message: messageId,
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
    sent: 'sent',
    reason: null,
    at: Date.now(),
    readAt: null,
    cancelled: null,
  })

  const result = await answer(
    { v: 1, command: 'read', terminal: 'term1', delivery: deliveryId },
    {
      book: makeBook({ people, messages }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 0)
  assert.ok(result.text.includes('CRAFTAR COMMUNICATION:'))
  assert.ok(result.text.includes('Test Title'))
  assert.ok(result.text.includes('Test message body'))
})

test('read of message whose sender was removed still works', async () => {
  const { answer } = await import('./commands')
  const { deliveries, table: deliveryTable } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const messageId = 'msg_12345678901234'
  const deliveryId = 'a'.repeat(32)

  // Ana is not current (removed from team)
  const people: Person[] = [
    { id: 'id_me__12345678', name: 'Me', role: 'owner', me: true, current: true },
    { id: 'id_ana_12345678', name: 'Ana', role: 'member', me: false, current: false },
  ]

  const messages = new Map<string, Received>([
    [
      messageId,
      {
        id: messageId,
        conversation: 'conv1',
        from: 'id_ana_12345678',
        title: 'Test Title',
        text: 'Test message body',
        at: '2026-12-24T10:00:00Z',
      },
    ],
  ])

  await deliveryTable.put(deliveryId, {
    id: deliveryId,
    message: messageId,
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
    sent: 'sent',
    reason: null,
    at: Date.now(),
    readAt: null,
    cancelled: null,
  })

  const result = await answer(
    { v: 1, command: 'read', terminal: 'term1', delivery: deliveryId },
    {
      book: makeBook({ people, messages }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 0)
  assert.ok(result.text.includes('Ana'))
})

test('read with wrong terminal returns not_yours', async () => {
  const { answer } = await import('./commands')
  const { deliveries, table: deliveryTable } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const deliveryId = 'a'.repeat(32)

  await deliveryTable.put(deliveryId, {
    id: deliveryId,
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
    sent: 'sent',
    reason: null,
    at: Date.now(),
    readAt: null,
    cancelled: null,
  })

  const result = await answer(
    { v: 1, command: 'read', terminal: 'term2', delivery: deliveryId },
    {
      book: makeBook({ people: [] }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 1)
  assert.ok(result.text.includes('not handed over to this terminal'))
})

test('read with null terminal returns not_yours', async () => {
  const { answer } = await import('./commands')
  const { deliveries, table: deliveryTable } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const deliveryId = 'a'.repeat(32)

  await deliveryTable.put(deliveryId, {
    id: deliveryId,
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
    sent: 'sent',
    reason: null,
    at: Date.now(),
    readAt: null,
    cancelled: null,
  })

  const result = await answer(
    { v: 1, command: 'read', terminal: null, delivery: deliveryId },
    {
      book: makeBook({ people: [] }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 1)
  assert.ok(result.text.includes('not handed over to this terminal'))
})

test('read with nonexistent part returns no_part', async () => {
  const { answer } = await import('./commands')
  const { deliveries, table: deliveryTable } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const messageId = 'msg_12345678901234'
  const deliveryId = 'a'.repeat(32)

  const people: Person[] = [
    { id: 'id_me__12345678', name: 'Me', role: 'owner', me: true, current: true },
    { id: 'id_ana_12345678', name: 'Ana', role: 'member', me: false, current: true },
  ]

  const messages = new Map<string, Received>([
    [
      messageId,
      {
        id: messageId,
        conversation: 'conv1',
        from: 'id_ana_12345678',
        title: 'Test Title',
        text: 'Short message',
        at: '2026-12-24T10:00:00Z',
      },
    ],
  ])

  await deliveryTable.put(deliveryId, {
    id: deliveryId,
    message: messageId,
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
    sent: 'sent',
    reason: null,
    at: Date.now(),
    readAt: null,
    cancelled: null,
  })

  const result = await answer(
    { v: 1, command: 'read', terminal: 'term1', delivery: deliveryId, part: 999 },
    {
      book: makeBook({ people, messages }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 1)
  assert.ok(result.text.includes('no such part'))
})

// ----- answer: reply command -----

test('reply before read returns read_first', async () => {
  const { answer } = await import('./commands')
  const { deliveries, table: deliveryTable } = await makeDeliveries()
  const { drafts } = await makeDrafts()

  const deliveryId = 'a'.repeat(32)

  await deliveryTable.put(deliveryId, {
    id: deliveryId,
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
    sent: 'sent',
    reason: null,
    at: Date.now(),
    readAt: null,
    cancelled: null,
  })

  const input = new TextEncoder().encode('Reply text')
  const inputB64 = Buffer.from(input).toString('base64url')

  const result = await answer(
    { v: 1, command: 'reply', terminal: 'term1', delivery: deliveryId, input: inputB64 },
    {
      book: makeBook({ people: [] }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 1)
  assert.ok(result.text.includes('Read the message first'))
})

// ----- answer: origin with no answer -----

test('send with origin that has no answer still works', async () => {
  const { answer } = await import('./commands')
  const { deliveries } = await makeDeliveries()
  const { drafts, table } = await makeDrafts()

  const people: Person[] = [
    { id: 'id_me__12345678', name: 'Me', role: 'owner', me: true, current: true },
    { id: 'id_ben_12345678', name: 'Ben', role: 'member', me: false, current: true },
  ]

  const input = new TextEncoder().encode('Title\n\nMessage')
  const inputB64 = Buffer.from(input).toString('base64url')

  const originWithNoAnswer: Origin = {
    terminal: 'term1',
    agent: null,
    session: null,
    tab: null,
    workspace: null,
  }

  const result = await answer(
    { v: 1, command: 'send', terminal: 'term1', to: 'Ben', input: inputB64 },
    {
      book: makeBook({ people }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => originWithNoAnswer,
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 0)
  assert.equal(table.data.size, 1)
  const draft = [...table.data.values()][0]
  assert.equal(draft.origin.agent, null)
})

// ----- Every refusal's text searched for marker in input -----

test('refusal texts do not contain user input markers', async () => {
  const { SAY } = await import('./commands')

  const dangerousMarker = 'CRAFTAR_'

  for (const [key, text] of Object.entries(SAY)) {
    assert.ok(
      !text.includes(dangerousMarker),
      `SAY.${key} should not contain ${dangerousMarker}`
    )
  }
})

// ----- unsure from look -----

test('read returns unsure when look gives no answer', async () => {
  const { answer } = await import('./commands')
  const { deliveries, table: deliveryTable } = await makeDeliveries({
    look: async () => ({ answered: false }),
  })
  const { drafts } = await makeDrafts()

  const deliveryId = 'a'.repeat(32)

  await deliveryTable.put(deliveryId, {
    id: deliveryId,
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
    sent: 'sent',
    reason: null,
    at: Date.now(),
    readAt: null,
    cancelled: null,
  })

  const result = await answer(
    { v: 1, command: 'read', terminal: 'term1', delivery: deliveryId },
    {
      book: makeBook({ people: [] }),
      deliveries,
      drafts,
      program: '/path/to/program',
      origin: async () => makeOrigin(),
      random: (n) => new Uint8Array(n),
    }
  )

  assert.equal(result.exit, 1)
  assert.ok(result.text.includes('did not confirm this terminal'))
})
