// What every part of the panel draws with, and the page they share.

import { h, type Kid, type Node_ } from './dom'
import type { Did } from './requests'
import type { ChangeView, SentState, View, Who } from './view'

export type Tab = 'Projects' | 'History' | 'Team'
export type Input = Record<string, string | number | null>
export type Ui = {
  readonly view: View
  readonly tab: Tab
  /** Asks the worker, and draws nothing */
  ask<T>(name: string, input?: Input): Promise<T>
  /** A press (`whole` gets the answer as it came): what failed is said beside `at`, and the worker is read again. `ok` is that it was taken: whether it is done, the view says. */
  act(at: string, name: string, input: Input, whole?: (answer: unknown) => void): Promise<Did>
  /** Whether the last press at `at` has no answer yet */
  acting(at: string): boolean
  /** What the last press at `at` said. `known`: what is said there already. */
  said(at: string, known?: string | null): Node_ | null
  say(at: string, text: string | null): void
  /** Forgets what was said where `stays` says no */
  keep(stays: (at: string) => boolean): void
  redraw(): void
  /** Asks the worker for the view again */
  read(): Promise<void>
  go(tab: Tab): void
}
export type { Did }

export const sec = (title: string, n = 0): Node_ => h('h2', { class: 'sec', key: 'sec ' + title }, title, n > 0 && h('i', {}, String(n)))
export const note = (text: string, attn = false, key?: string): Node_ => h('p', { class: attn ? 'note attn' : 'note', ...(key !== undefined && { key }) }, text)
export const quiet = (...kids: Kid[]): Node_ => h('p', { class: 'm' }, ...kids)
export const line = (...kids: Kid[]): Node_ => h('div', { class: 'fr' }, ...kids)
/** Changes the page only */
export const turn = (words: string, click: () => void, kind = 'b'): Node_ => h('button', { class: kind, key: words, click }, words)
export const state = (words: string, kind = ''): Node_ => h('span', { class: `st ${kind}`.trim() }, words)
export const KINDS: Record<SentState, string> = { sent: '', delivered: 'run', answered: 'ok', 'answer delivered': 'run', received: '', 'not delivered': 'attn' }
export const row = (key: string, title: Kid, small: string, ...end: Kid[]): Node_ =>
  h('div', { class: 'row', key }, h('div', {}, title, small !== '' && h('small', {}, small)), ...end)

export const who = (w: Who): string => (w.short === null ? w.name : `${w.name} \u00b7 ${w.short}`)
const two = (n: number) => String(n).padStart(2, '0')
const isToday = (d: Date) => d.toDateString() === new Date().toDateString()
export const day = (at: string): string => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
export const hour = (at: string): string => { const d = new Date(at); return `${two(d.getHours())}:${two(d.getMinutes())}` }
/** The hour, and the day before it when it is not today */
export const time = (at: string): string => (isToday(new Date(at)) ? hour(at) : `${day(at)}, ${hour(at)}`)
/** In a list: the hour, or the day alone when it is not today */
export const brief = (at: string): string => (isToday(new Date(at)) ? hour(at) : day(at))
/** Inside a sentence: "today, 08:10" */
export const when = (at: string): string => `${isToday(new Date(at)) ? 'today' : day(at)}, ${hour(at)}`

/** Of the team's log. One with no words is not told. */
export function changeRows(key: string, all: ChangeView[]): Node_ | null {
  const known = all.filter((c) => c.text !== null)
  return known.length === 0 ? null : h('div', { class: 'card rows', key }, ...known.map((c, n) => row(`${c.seq} ${n}`, c.text, (c.by ? `${c.by} \u00b7 ` : '') + time(c.at))))
}

/** One at a time: one that is asked for meanwhile runs once more after it */
export function oneAtATime(work: (ui: Ui) => Promise<void>): (ui: Ui) => Promise<void> {
  let [busy, again] = [false, false]
  return async (ui) => {
    if (busy) {
      again = true
      return
    }
    busy = true
    try {
      do {
        again = false
        await work(ui)
      } while (again)
    } finally {
      busy = false
    }
  }
}
