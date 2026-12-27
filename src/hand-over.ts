// One press of Hand over (Spec 69 section 5.2)

import type { Row } from './coordinators'
import { titleMark, type Deliveries } from './deliveries'
import { NO_ANSWER, type Ran, type SendForm } from './orca-cli'

const TYPED = 'That terminal has text you typed and did not send. The message goes in once you send or clear it.'

/** The one warning a person can act on. Orca always adds others, about its mailbox. */
function warned(result: unknown): string | null {
  const warnings = (result as { warnings?: unknown } | null)?.warnings
  const typed = Array.isArray(warnings) && warnings.some((w) => typeof w === 'string' && w.includes('typed text that is not sent'))
  return typed ? TYPED : null
}

type Press = {
  message: string
  conversation: string
  /** When the service received the message */
  received: string | null
  /** As it was on the screen */
  title: string | null
  row: Row
  deliveries: Deliveries
  program: string
  /** Whether the message is still here, and its conversation still of the row's project: both may change while the delivery is stored */
  there(): boolean
  send(form: SendForm): Promise<Ran>
}
/** `delivery`: empty when none was made */
type Handed = { state: 'waiting' | 'failed'; delivery: string; reason: string | null }

/** The last press of each message, while Orca has not answered it */
const running = new WeakMap<Deliveries, Map<string, { row: string; done: Promise<Handed> }>>()

/** Pressed twice for the same agent before Orca answers, it is sent once */
export function handOver(p: Press): Promise<Handed> {
  const its = running.get(p.deliveries) ?? new Map<string, { row: string; done: Promise<Handed> }>()
  running.set(p.deliveries, its)
  const row = JSON.stringify([p.row.terminal, p.row.workspace.id, p.row.agent, p.row.session])
  const now = its.get(p.message)
  if (now?.row === row) return now.done
  const mine = { row, done: press(p) }
  its.set(p.message, mine)
  const end = () => void (its.get(p.message) === mine && its.delete(p.message))
  mine.done.then(end, end)
  return mine.done
}

async function press(p: Press): Promise<Handed> {
  const { terminal, agent, session, workspace, title } = p.row
  const before = p.deliveries.waiting(p.message)
  const d = await p.deliveries.make({
    message: p.message, terminal, agent, session, workspace: workspace.id, tab: title, where: workspace.name, title: titleMark(p.title),
    place: workspace.alone, project: workspace.project.id, conversation: p.conversation, ...(p.received !== null && { received: p.received }),
  }, p.there)
  if (!d) return { state: 'failed', delivery: '', reason: null }
  const end = async (ok: boolean, reason: string | null): Promise<Handed> => {
    // Orca already answered: a disk that refuses this does not change what happened
    await p.deliveries.outcome(d.id, d.at, ok, reason).catch(() => {})
    return { state: ok ? 'waiting' : 'failed', delivery: d.id, reason }
  }
  // An earlier notice for this same delivery is already there, whatever happens to this one
  const arrived = before?.id === d.id && before.sent === 'sent'
  // Another press or a deletion may have come while it was stored
  if (!p.deliveries.holds(d.id) || !p.there()) return end(false, null)
  let ran: Ran
  try {
    ran = await p.send({ kind: 'send', terminal, program: p.program, delivery: d.id })
  } catch {
    return end(arrived, NO_ANSWER)
  }
  // Orca took it, and that agent can not read it any more
  if (p.deliveries.moved(d.id)) return end(false, null)
  return ran.ok ? end(true, warned(ran.result)) : end(arrived, ran.reason)
}
