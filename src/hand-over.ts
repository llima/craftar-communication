// One press of Hand over (Spec 69 section 5.2)

import type { Row } from './coordinators'
import type { Deliveries } from './deliveries'
import type { Ran, SendForm } from './orca-cli'

const TYPED = 'That terminal has text you typed and did not send. The message goes in once you send or clear it.'

/** The one warning a person can act on. Orca always adds others, about its mailbox. */
function warned(result: unknown): string | null {
  const warnings = (result as { warnings?: unknown } | null)?.warnings
  const typed = Array.isArray(warnings) && warnings.some((w) => typeof w === 'string' && w.includes('typed text that is not sent'))
  return typed ? TYPED : null
}

export async function handOver(p: {
  message: string
  row: Row
  deliveries: Deliveries
  program: string
  /** Whether the message is still here: it may be deleted while the delivery is stored */
  there(): boolean
  send(form: SendForm): Promise<Ran>
}): Promise<{ state: 'waiting' | 'failed'; delivery: string; reason: string | null }> {
  const { terminal, agent, session, workspace, title } = p.row
  const d = await p.deliveries.make({ message: p.message, terminal, agent, session, workspace: workspace.id, tab: title, where: workspace.name })
  const end = async (ok: boolean, reason: string | null) => {
    // Orca already answered: a disk that refuses this does not change what happened
    await p.deliveries.outcome(d.id, d.at, ok, reason).catch(() => {})
    return { state: ok ? ('waiting' as const) : ('failed' as const), delivery: d.id, reason }
  }
  // Another press or a deletion may have come while it was stored
  if (!p.deliveries.holds(d.id) || !p.there()) return end(false, null)
  const ran = await p.send({ kind: 'send', terminal, program: p.program, delivery: d.id })
  return ran.ok ? end(true, warned(ran.result)) : end(false, ran.reason)
}
