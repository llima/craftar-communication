// A page for the tests, no more than the panel uses. Its trusted events are made here, so that production has no exception.

type Listener = (e: any) => void
export class FakeNode {
  parent: FakeElement | null = null
  nodeType: number
  constructor(nodeType: number) { this.nodeType = nodeType }
  get parentNode() { return this.parent }
  get isConnected(): boolean { return this.parent !== null && (this.parent.tagName === 'BODY' || this.parent.isConnected) }
  get textContent(): string { return '' }
  set textContent(_: string) {}
}
class FakeText extends FakeNode {
  data: string
  constructor(data: string) { super(3); this.data = data }
  get textContent() { return this.data }
  set textContent(v: string) { this.data = v }
}
export class FakeElement extends FakeNode {
  childNodes: FakeNode[] = []
  attributes = new Map<string, string>()
  value = ''
  disabled = false
  scrollTop = 0
  private own: number | null = null
  /** A text of more than 300 characters does not fit */
  get scrollHeight() { return this.own ?? (this.textContent.length > 300 ? this.clientHeight + 300 : this.clientHeight) }
  set scrollHeight(n: number) { this.own = n }
  /** A real page gives 0 to what is not drawn: a panel that is hidden, or an element that left */
  clientHeight = 20
  top = 0
  selected = false
  /** How often it was put somewhere: a move loses the focus and the scroll in a real page */
  placed = 0
  private listeners = new Map<string, Listener[]>()
  tagName: string
  constructor(tag: string) { super(1); this.tagName = tag.toUpperCase() }
  get className() { return this.attributes.get('class') ?? '' }
  get textContent(): string { return this.childNodes.map((c) => c.textContent).join('') }
  set textContent(v: string) { this.childNodes = []; if (v) this.append(v) }
  append(...kids: (FakeNode | string)[]) { for (const k of kids) this.insertBefore(typeof k === 'string' ? new FakeText(k) : k, null) }
  appendChild<T extends FakeNode>(k: T): T { this.append(k); return k }
  insertBefore(n: FakeNode, at: FakeNode | null) {
    n.parent?.removeChild(n)
    const i = at === null ? this.childNodes.length : this.childNodes.indexOf(at)
    if (i < 0) throw new Error('not here')
    this.childNodes.splice(i, 0, n)
    n.parent = this
    if (n instanceof FakeElement) n.placed++
  }
  removeChild(n: FakeNode) {
    const i = this.childNodes.indexOf(n)
    if (i < 0) throw new Error('not here')
    this.childNodes.splice(i, 1)
    n.parent = null
  }
  setAttribute(k: string, v: string) { this.attributes.set(k, String(v)) }
  getAttribute(k: string) { return this.attributes.get(k) ?? null }
  removeAttribute(k: string) { this.attributes.delete(k) }
  addEventListener(name: string, f: Listener) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), f]) }
  /** The page's own script sends events too, and those are never trusted */
  dispatch(name: string, trusted = false, detail = 0) { for (const f of this.listeners.get(name) ?? []) f({ isTrusted: trusted, detail, target: this, preventDefault() {} }) }
  getBoundingClientRect() { return { left: 0, top: this.top, bottom: this.top + this.clientHeight } }
  select() { this.selected = true }
  focus() {}
  /** How often the panel took the focus off it */
  blurred = 0
  blur() { this.blurred++ }
  get all(): FakeElement[] { return this.childNodes.flatMap((c) => (c instanceof FakeElement ? [c, ...c.all] : [])) }
  querySelectorAll(tag: string) { return this.all.filter((e) => e.tagName === tag.toUpperCase()) }
}

export function fakePage() {
  const listeners = new Map<string, Listener[]>()
  const on = (name: string, f: Listener) => void listeners.set(name, [...(listeners.get(name) ?? []), f])
    const selected: FakeElement[] = []
  const off = (name: string, f: Listener) => void listeners.set(name, (listeners.get(name) ?? []).filter((x) => x !== f))
  const [head, body, root] = [new FakeElement('head'), new FakeElement('body'), new FakeElement('html')]
  const document = {
    head, body, documentElement: root, visibilityState: 'visible', addEventListener: on, removeEventListener: off,
    /** The older way to copy, refused as a page that nobody pressed is */
    execCommand: (_: string): boolean => false,
    createElement: (tag: string) => new FakeElement(tag), createElementNS: (_: string, tag: string) => new FakeElement(tag), createTextNode: (t: string) => new FakeText(t),
  }
  return { document, body, window: { addEventListener: on, getSelection: () => ({ selectAllChildren: (e: FakeElement) => { selected.push(e) } }) }, selected, event: (name: string, e: object = {}) => { for (const f of listeners.get(name) ?? []) f(e) } }
}

/** As a person's hand does it: nothing for a button that is off. A page counts the clicks of a pointer, and gives 0 to a key. */
export function press(e: FakeElement, o: { trusted?: boolean; key?: boolean } = {}): void {
  if (!e.disabled) e.dispatch('click', o.trusted ?? true, o.key ? 0 : 1)
}
export function type(e: FakeElement, value: string): void {
  e.value = value
  e.dispatch('input', true)
}
export const button = (root: FakeElement, words: string): FakeElement => {
  const found = root.all.filter((e) => e.tagName === 'BUTTON' && (e.textContent === words || e.getAttribute('aria-label') === words))
  if (found.length !== 1) throw new Error(`${found.length} buttons "${words}" in: ${root.textContent}`)
  return found[0]
}
