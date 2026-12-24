// What Orca shows of the plugin outside its panel: the status bar item and the notifications (Spec 69 sections 5.5 and 9).

import { addresses, type Named } from './shown-text'

export type Item = { text: string; tone: 'neutral' | 'accent' | 'warning'; tooltip: string }

/** Counts only: no name and no title */
export function item(p: { toSend: number; toHand: number; offline: boolean; trying?: boolean }): Item {
  const n = p.toSend + p.toHand
  const waits = [p.toSend && `${p.toSend} to send`, p.toHand && `${p.toHand} to hand over`].filter(Boolean).join(', ')
  return {
    text: n ? String(n) : 'Messages',
    tone: p.offline ? 'warning' : n ? 'accent' : 'neutral',
    tooltip: `Craftar Communication${waits && `: ${waits}`}${p.offline ? `. Offline.${p.trying === false ? '' : ' Trying again on its own.'}` : ''}`,
  }
}

const TITLE = 'Craftar Communication'
const TOGETHER = 5_000

/** The system may read a notification as markup */
const plain = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The first at once, and those of the 5 seconds after each one together */
export class Notices {
  private readonly show: (n: { title: string; body: string }) => void
  private readonly after: (ms: number, run: () => void) => void
  private waiting: string[] | null = null

  constructor(show: (n: { title: string; body: string }) => void, after: (ms: number, run: () => void) => void) {
    this.show = show
    this.after = after
  }

  /** `person`: the id of who wrote, among everyone of the team */
  came(person: string, people: Named[]): void {
    const its = addresses(people).get(person)
    if (!its) return
    const body = plain(`${its.name}${its.short === null ? '' : ` \u00b7 ${its.short}`} sent you a message`)
    if (this.waiting) return void this.waiting.push(body)
    this.tell(body)
  }

  private tell(body: string): void {
    this.waiting = []
    this.show({ title: TITLE, body })
    this.after(TOGETHER, () => {
      const more = this.waiting ?? []
      this.waiting = null
      if (more.length) this.tell(more.length === 1 ? more[0] : `${more.length} new messages`)
    })
  }
}
