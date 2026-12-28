// The only file that makes elements. A drawing is described whole and laid over the one on the screen: what stays keeps its
// element, and so its scroll, its focus and what is being typed. Text goes in as text, never as markup.

import { around, guard, type Guarded } from './press'

export type Props = {
  /** What makes this one the same as in the drawing before */
  key?: string
  class?: string
  label?: string
  title?: string
  role?: string
  placeholder?: string
  /** Of a field: put in when it is made, and again only when `fresh` changes. What the person typed stays. */
  value?: string
  fresh?: string
  type?: string
  disabled?: boolean
  pressed?: boolean
  /** Of a button that shows or folds what is under it */
  expanded?: boolean
  /** The name of a text that a button waits for: `Guarded.seen` */
  read?: string
  /** What the person's press asks of the worker: only through `guard`, and only with a `key` */
  press?: Omit<Guarded, 'seen'> & { seen?: string }
  /** What only changes the page */
  click?: () => void
  input?: (value: string) => void
  scroll?: () => void
  /** Fixed attributes of a drawing of ours, never a value that came from a person */
  svg?: Record<string, string>
}
export type Node_ = { tag: string; props: Props; kids: (Node_ | string)[] }
export type Kid = Node_ | string | null | false

export const h = (tag: string, props: Props = {}, ...kids: Kid[]): Node_ => ({ tag, props, kids: kids.filter((k): k is Node_ | string => k !== null && k !== false && k !== '') })

const SVG = 'http://www.w3.org/2000/svg'
const TAGS = new Set(['div', 'header', 'nav', 'h1', 'h2', 'p', 'b', 'strong', 'i', 'span', 'small', 'br', 'button', 'label', 'input', 'textarea', 'svg', 'rect', 'path'])

type Its = { id: string; props: Props; now: Props }
const its = new WeakMap<Node, Its>()
const texts = new Map<string, HTMLElement>()
/** On the page now, and still by that name */
function textOf(name: string): HTMLElement | null {
  const e = texts.get(name)
  if (e?.isConnected && its.get(e)?.props.read === name) return e
  texts.delete(name)
  return null
}

/** Whether a text does not fit in its place. `null`: it is not on the screen. */
export const scrolls = (name: string): boolean | null => {
  const e = textOf(name)
  return e && e.clientHeight > 0 ? e.scrollHeight - e.clientHeight > 2 : null
}
/** How far what scrolls is from its start and from its end. `null`: it is not on the screen. */
export const placeIn = (name: string): { top: number; end: number } | null => {
  const e = textOf(name)
  return e && e.clientHeight > 0 ? { top: e.scrollTop, end: e.scrollHeight - e.scrollTop - e.clientHeight } : null
}
/** More comes in above what is on the screen: the first of `among` that is on it stays where it is */
export function above(name: string, among: string[], work: () => void): void {
  const e = textOf(name)
  const from = e?.getBoundingClientRect().top ?? 0
  const held = e && among.map(textOf).find((x) => x !== null && x.getBoundingClientRect().bottom > from)
  const was = held?.getBoundingClientRect().top ?? 0
  work()
  if (e && held?.isConnected && textOf(name) === e) e.scrollTop += held.getBoundingClientRect().top - was
}
export const select = (name: string): void => {
  const e = textOf(name)
  if (e) window.getSelection()?.selectAllChildren(e)
}

/** The older way to copy, which the press itself allows. Whether that text, and not what is selected, went to the clipboard. */
export function copied(text: string): boolean {
  let put = false
  const write = (e: ClipboardEvent) => {
    if (!e.clipboardData) return
    e.clipboardData.setData('text/plain', text)
    e.preventDefault()
    put = true
  }
  document.addEventListener('copy', write)
  try {
    return document.execCommand('copy') && put
  } catch {
    return false
  } finally {
    document.removeEventListener('copy', write)
  }
}

const idOf = (n: Node_ | string, at: Map<string, number>): string => {
  if (typeof n !== 'string' && n.props.press && n.props.key === undefined) throw new Error('key')
  // What it does is part of what it is: a button never keeps an act under other words
  const kind = typeof n === 'string' ? '#' : n.tag + (n.props.press ? '!' : n.props.click ? '?' : '')
  if (typeof n !== 'string' && n.props.key !== undefined) return `${kind} ${n.props.key}`
  const count = at.get(kind) ?? 0
  at.set(kind, count + 1)
  return `${kind} . ${count}`
}

/** Lays `kids` over what `root` holds. A button that moved starts its wait again. */
export function draw(root: HTMLElement, kids: Kid[]): void {
  around(root, () => lay(root, h('div', {}, ...kids).kids))
}

function lay(parent: Element, kids: (Node_ | string)[]): void {
  const had = new Map<string, Node>()
  for (const n of [...parent.childNodes]) had.set(its.get(n)?.id ?? '', n)
  const counts = new Map<string, number>()
  const wanted = kids.map((k) => ({ k, id: idOf(k, counts) }))
  const stay = new Set(wanted.map((w) => w.id))
  if (stay.size !== wanted.length) throw new Error('key')
  for (const [id, n] of had) if (!stay.has(id)) parent.removeChild(n)
  // Only what is out of its place is moved: a move takes the focus and the scroll away
  wanted.forEach(({ k, id }, i) => {
    const old = had.get(id)
    const n = old ?? make(k, id)
    const there = parent.childNodes[i] ?? null
    if (there !== n) parent.insertBefore(n, there)
    fill(n, k)
  })
}

function make(k: Node_ | string, id: string): Node {
  if (typeof k === 'string') {
    const n = document.createTextNode(k)
    its.set(n, { id, props: {}, now: {} })
    return n
  }
  if (!TAGS.has(k.tag)) throw new Error('tag')
  const e = k.props.svg ? document.createElementNS(SVG, k.tag) : document.createElement(k.tag)
  const mine: Its = { id, props: {}, now: k.props }
  its.set(e, mine)
  for (const [name, value] of Object.entries(k.props.svg ?? {})) e.setAttribute(name, value)
  if (k.props.click) e.addEventListener('click', (by) => {
    // Pressed by a pointer it keeps no focus: the next key, whatever it is, would draw the ring around it
    if ((by as MouseEvent).detail > 0) (e as HTMLElement).blur()
    mine.now.click?.()
  })
  if (k.props.scroll) e.addEventListener('scroll', () => mine.now.scroll?.())
  if (k.props.input) e.addEventListener('input', () => mine.now.input?.((e as HTMLInputElement).value))
  return e
}

const ATTRIBUTES = [['class', 'class'], ['label', 'aria-label'], ['title', 'title'], ['role', 'role'], ['placeholder', 'placeholder'], ['type', 'type']] as const

function fill(n: Node, k: Node_ | string): void {
  if (typeof k === 'string') {
    if (n.textContent !== k) n.textContent = k
    return
  }
  const e = n as HTMLElement
  const mine = its.get(e)!
  const { props } = k
  for (const [from, to] of ATTRIBUTES) {
    if (props[from] === mine.props[from]) continue
    if (props[from] === undefined) e.removeAttribute(to)
    else e.setAttribute(to, props[from])
  }
  if (props.pressed !== mine.props.pressed) e.setAttribute('aria-pressed', String(props.pressed ?? false))
  if (props.expanded !== mine.props.expanded) e.setAttribute('aria-expanded', String(props.expanded ?? false))
  if (props.value !== undefined && (mine.props.value === undefined || props.fresh !== mine.props.fresh)) (e as HTMLInputElement).value = props.value
  if (props.read !== undefined) texts.set(props.read, e)
  mine.props = mine.now = props
  lay(e, k.kids)
  if (props.press) {
    const { seen, ...p } = props.press
    guard(e as HTMLButtonElement, { ...p, off: p.off || props.disabled, seen: seen === undefined ? undefined : () => textOf(seen) })
  } else if (k.tag === 'button' || k.tag === 'input' || k.tag === 'textarea') (e as HTMLButtonElement).disabled = props.disabled ?? false
}
