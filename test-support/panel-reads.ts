// What waits in the panel, found as the person finds it: the list, each project of it, and each conversation.

import type { Talk } from '../src/requests'
import type { View } from '../src/view'
import type { TalkRow } from '../src/view-projects'

/** `ask`: one request of the panel */
export async function waitsIn(ask: (name: string, input?: object) => Promise<any>) {
  const { projects }: View = await ask('cc.view')
  if (projects === null) return { drafts: [], toHand: [], withAgents: [], leaving: [] }
  const lists: { rows: TalkRow[] }[] = await Promise.all([null, ...projects.projects.map((p) => p.id)].map((project) => ask('cc.talks', { project })))
  const ids = new Set([...projects.none, ...lists.flatMap((l) => l.rows)].map((r) => r.id))
  const talks: Talk[] = await Promise.all([...ids].map((id) => ask('cc.conversation', { id, count: 50, older: 0 })))
  const items = talks.flatMap((t) => t.items.map((i) => ({ ...i, title: t.title })))
  return {
    drafts: talks.flatMap((t) => t.drafts.map((d) => ({ ...d, title: t.title }))),
    toHand: items.flatMap((i) => (i.hand === null ? [] : [{ ...i.hand, id: i.id, title: i.title, counts: i.counts }])),
    withAgents: items.flatMap((i) => (i.waits === null ? [] : [{ id: i.id, where: `${i.waits.by} in ${i.waits.place}` }])),
    leaving: projects.leaving,
  }
}
