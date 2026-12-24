// What every part of the panel draws with, and the page they share.

import { h, type Kid, type Node_ } from './dom'
import type { Did } from './requests'
import type { View } from './view'

export type Tab = 'Inbox' | 'History' | 'Team'
export type Input = Record<string, string | number | null>
export type Ui = {
  readonly view: View
  /** Asks the worker, and draws nothing */
  ask<T>(name: string, input?: Input): Promise<T>
  /** A press: what failed is said beside `at`, and the worker is read again. `ok` is that it was taken: whether it is done, the view says. */
  act(at: string, name: string, input: Input): Promise<Did>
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
