import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Table } from './deliveries'

// Tests for deliveries.ts - written before implementation to show failing first

// ----- Helper: in-memory table -----

function memoryTable<T>(): Table<T> & { data: Map<string, T> } {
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

// ----- Deliveries.make tests -----

test('Deliveries.make creates a delivery with a 32 hex id', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: false }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })

  assert.match(d.id, /^[0-9a-f]{32}$/, 'id should be 32 hex characters')
  assert.equal(d.message, 'msg1')
  assert.equal(d.terminal, 'term1')
  assert.equal(d.sent, 'sending')
  assert.equal(d.reason, null)
  assert.equal(d.at, 1000000)
  assert.equal(d.readAt, null)
  assert.equal(d.cancelled, null)
})

test('Deliveries.make cancels an earlier delivery of the same message as replaced', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: false }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)

  const d1 = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d1.id, true, null)

  const d2 = await deliveries.make({
    message: 'msg1',
    terminal: 'term2',
    agent: 'agent2',
    session: 'sess2',
    workspace: 'ws2',
    tab: 'tab2',
    where: 'Other Workspace',
  })

  const updated = table.get(d1.id)
  assert.equal(updated?.cancelled, 'replaced', 'earlier delivery should be cancelled as replaced')
  assert.notEqual(d2.id, d1.id, 'new delivery should have different id')
})

test('Deliveries.make reuses id if same terminal, session, unread, not cancelled', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  let time = 1000000
  const now = () => time
  const look = async () => ({ answered: false }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)

  const d1 = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d1.id, true, null)

  time = 2000000
  const d2 = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })

  assert.equal(d2.id, d1.id, 'should reuse the same id')
  assert.equal(d2.at, 2000000, 'at should be renewed')
})

// ----- Deliveries.outcome tests -----

test('Deliveries.outcome marks delivery as sent on ok', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: false }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })

  await deliveries.outcome(d.id, true, null)

  const updated = table.get(d.id)
  assert.equal(updated?.sent, 'sent')
})

test('Deliveries.outcome marks delivery as failed with reason', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: false }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })

  await deliveries.outcome(d.id, false, 'terminal not found')

  const updated = table.get(d.id)
  assert.equal(updated?.sent, 'failed')
  assert.equal(updated?.reason, 'terminal not found')
})

test('a failed send leaves nothing waiting', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: false }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })

  await deliveries.outcome(d.id, false, 'terminal not found')

  assert.equal(deliveries.waiting('msg1'), null, 'nothing should be waiting after failed send')
})

test('a failed send then second press creates new delivery with new id', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: false }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d1 = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })

  await deliveries.outcome(d1.id, false, 'terminal not found')

  const d2 = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })

  assert.notEqual(d2.id, d1.id, 'new delivery should have different id after failed send')
})

// ----- Deliveries.waiting tests -----

test('Deliveries.waiting returns null for cancelled delivery', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: true, open: false, agent: null, session: null }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  // Cancel via use (terminal not open)
  await deliveries.use(d.id, 'term1', 'read')

  assert.equal(deliveries.waiting('msg1'), null, 'cancelled delivery should not be waiting')
})

// ----- Deliveries.use tests -----

test('Deliveries.use returns refused for another terminal', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: false }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  const result = await deliveries.use(d.id, 'term2', 'read')
  assert.equal(result, 'refused', 'should refuse for different terminal')
})

test('Deliveries.use returns refused for null terminal', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: false }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  const result = await deliveries.use(d.id, null, 'read')
  assert.equal(result, 'refused', 'should refuse for null terminal')
})

test('Deliveries.use returns refused for cancelled delivery', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: true, open: false, agent: null, session: null }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  // First use cancels it (terminal not open)
  await deliveries.use(d.id, 'term1', 'read')

  // Second use should be refused
  const result = await deliveries.use(d.id, 'term1', 'read')
  assert.equal(result, 'refused', 'should refuse for cancelled delivery')
})

test('Deliveries.use returns refused for unknown delivery', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: false }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)

  const result = await deliveries.use('nonexistent', 'term1', 'read')
  assert.equal(result, 'refused', 'should refuse for unknown delivery')
})

test('Deliveries.use allows read for 24 hours after first reading', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  let time = 1000000
  const now = () => time
  const look = async () => ({ answered: true, open: true, agent: 'agent1', session: 'sess1' }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  // First read
  await deliveries.use(d.id, 'term1', 'read')

  // 24 hours minus 1 second
  time = 1000000 + 24 * 60 * 60 * 1000 - 1
  const result1 = await deliveries.use(d.id, 'term1', 'read')
  assert.ok(result1 !== 'refused', 'should allow read 1 second before 24 hours')

  // 24 hours plus 1 second
  time = 1000000 + 24 * 60 * 60 * 1000 + 1
  const result2 = await deliveries.use(d.id, 'term1', 'read')
  assert.equal(result2, 'refused', 'should refuse read 1 second after 24 hours')
})

test('Deliveries.use allows reply for 7 days after first reading', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  let time = 1000000
  const now = () => time
  const look = async () => ({ answered: true, open: true, agent: 'agent1', session: 'sess1' }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  // First read
  await deliveries.use(d.id, 'term1', 'read')

  // 7 days minus 1 second
  time = 1000000 + 7 * 24 * 60 * 60 * 1000 - 1
  const result1 = await deliveries.use(d.id, 'term1', 'reply')
  assert.ok(result1 !== 'refused', 'should allow reply 1 second before 7 days')

  // 7 days plus 1 second
  time = 1000000 + 7 * 24 * 60 * 60 * 1000 + 1
  const result2 = await deliveries.use(d.id, 'term1', 'reply')
  assert.equal(result2, 'refused', 'should refuse reply 1 second after 7 days')
})

test('Deliveries.use returns read_first for reply before read', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: true, open: true, agent: 'agent1', session: 'sess1' }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  const result = await deliveries.use(d.id, 'term1', 'reply')
  assert.equal(result, 'read_first', 'should return read_first for reply before read')
})

// ----- Deliveries.use table: Orca says -> result -----

test('Deliveries.use returns unsure when Orca gives no answer', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: false }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  const result = await deliveries.use(d.id, 'term1', 'read')
  assert.equal(result, 'unsure', 'should return unsure when Orca gives no answer')

  // Nothing should be cancelled
  const updated = table.get(d.id)
  assert.equal(updated?.cancelled, null, 'nothing should be cancelled on unsure')
})

test('Deliveries.use cancels as closed when terminal is not open', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: true, open: false, agent: null, session: null }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  const result = await deliveries.use(d.id, 'term1', 'read')

  const updated = table.get(d.id)
  assert.equal(updated?.cancelled, 'closed', 'should cancel as closed when terminal not open')
  assert.equal(result, 'refused', 'should refuse after cancelling')
})

test('Deliveries.use cancels as changed when agent kind differs', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: true, open: true, agent: 'different_agent', session: 'sess1' }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  const result = await deliveries.use(d.id, 'term1', 'read')

  const updated = table.get(d.id)
  assert.equal(updated?.cancelled, 'changed', 'should cancel as changed when agent differs')
  assert.equal(result, 'refused', 'should refuse after cancelling')
})

test('Deliveries.use records session when null then session appears', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: true, open: true, agent: 'agent1', session: 'new_session' }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: null,
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  const result = await deliveries.use(d.id, 'term1', 'read')

  const updated = table.get(d.id)
  assert.equal(updated?.session, 'new_session', 'session should be recorded')
  assert.ok(result !== 'refused' && result !== 'unsure', 'should proceed')
})

test('Deliveries.use cancels as changed when session differs', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: true, open: true, agent: 'agent1', session: 'different_session' }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  const result = await deliveries.use(d.id, 'term1', 'read')

  const updated = table.get(d.id)
  assert.equal(updated?.cancelled, 'changed', 'should cancel as changed when session differs')
  assert.equal(result, 'refused', 'should refuse after cancelling')
})

test('Deliveries.use returns unsure when session was recorded but now null', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: true, open: true, agent: 'agent1', session: null }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  const result = await deliveries.use(d.id, 'term1', 'read')
  assert.equal(result, 'unsure', 'should return unsure when session was recorded but now null')

  const updated = table.get(d.id)
  assert.equal(updated?.cancelled, null, 'nothing should be cancelled')
})

test('Deliveries.use returns unsure when agent was recorded but now null', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: true, open: true, agent: null, session: null }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  const result = await deliveries.use(d.id, 'term1', 'read')
  assert.equal(result, 'unsure', 'should return unsure when agent was recorded but now null')

  const updated = table.get(d.id)
  assert.equal(updated?.cancelled, null, 'nothing should be cancelled')
})

// ----- Deliveries.use calls read at first reading -----

test('Deliveries.use calls read exactly once at the first reading', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: true, open: true, agent: 'agent1', session: 'sess1' }) as const
  let readCalls = 0
  let lastMessage: string | null = null
  const read = async (message: string) => {
    readCalls++
    lastMessage = message
  }

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  // First read
  await deliveries.use(d.id, 'term1', 'read')
  assert.equal(readCalls, 1, 'read should be called once at first reading')
  assert.equal(lastMessage, 'msg1', 'read should receive the message id')

  // Second read
  await deliveries.use(d.id, 'term1', 'read')
  assert.equal(readCalls, 1, 'read should not be called again')
})

// ----- Deliveries.sweep tests -----

test('Deliveries.sweep cancels unread deliveries after 24 hours', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  let time = 1000000
  const now = () => time
  const look = async () => ({ answered: true, open: true, agent: 'agent1', session: 'sess1' }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  // 24 hours plus 1 second
  time = 1000000 + 24 * 60 * 60 * 1000 + 1
  await deliveries.sweep()

  const updated = table.get(d.id)
  assert.equal(updated?.cancelled, 'unread', 'should cancel as unread after 24 hours')
})

// ----- Deliveries.forget tests -----

test('Deliveries.forget cancels delivery as gone', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: true, open: true, agent: 'agent1', session: 'sess1' }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)
  const d = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d.id, true, null)

  await deliveries.forget('msg1')

  const updated = table.get(d.id)
  assert.equal(updated?.cancelled, 'gone', 'should cancel as gone')
})

// ----- Deliveries.of tests -----

test('Deliveries.of returns the newest delivery for a message', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  let time = 1000000
  const now = () => time
  const look = async () => ({ answered: false }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)

  const d1 = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })

  time = 2000000
  const d2 = await deliveries.make({
    message: 'msg1',
    terminal: 'term2',
    agent: 'agent2',
    session: 'sess2',
    workspace: 'ws2',
    tab: 'tab2',
    where: 'Other Workspace',
  })

  const newest = deliveries.of('msg1')
  assert.equal(newest?.id, d2.id, 'should return the newest delivery')
})

// ----- Cancelled delivery pressed again creates new id -----

test('a cancelled delivery pressed again creates a new delivery with new id', async () => {
  const { Deliveries } = await import('./deliveries')
  type Delivery = Awaited<ReturnType<InstanceType<typeof Deliveries>['make']>>

  const table = memoryTable<Delivery>()
  const now = () => 1000000
  const look = async () => ({ answered: true, open: false, agent: null, session: null }) as const
  const read = async () => {}

  const deliveries = new Deliveries(table, now, look, read)

  const d1 = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })
  await deliveries.outcome(d1.id, true, null)

  // Cancel via use
  await deliveries.use(d1.id, 'term1', 'read')

  // Press again
  const d2 = await deliveries.make({
    message: 'msg1',
    terminal: 'term1',
    agent: 'agent1',
    session: 'sess1',
    workspace: 'ws1',
    tab: 'tab1',
    where: 'My Workspace',
  })

  assert.notEqual(d2.id, d1.id, 'new delivery should have different id after cancelled')
})
