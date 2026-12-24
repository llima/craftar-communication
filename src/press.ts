// The one way a press on the page reaches the worker (Spec 69 section 6.4): a trusted event, 700 ms after the button showed
// up, moved or got another target, and once the end of a text that scrolls was on the screen. A page that is hidden shows
// nothing: there a text has no size, and is not read.

export const WAIT = 700

export type Guarded = {
  /** What it acts on, as it is shown: another one is a new button */
  target: string
  /** The text above it. `null`: not drawn yet, and the button is off. */
  seen?: () => HTMLElement | null
  off?: boolean
  act(): Promise<unknown>
}
type State = Guarded & { since: number; read: boolean; busy: boolean; watched: HTMLElement | null }

const held = new WeakMap<HTMLButtonElement, State>()
let now = (): number => performance.now()
export const setClockForTests = (clock: () => number): void => { now = clock }

const NEAR = 2
const atEnd = (e: HTMLElement) => e.isConnected && e.clientHeight > 0 && e.scrollHeight - e.scrollTop - e.clientHeight <= NEAR

/** Only within `around`, which decides once the whole drawing is there */
export function guard(button: HTMLButtonElement, p: Guarded): void {
  const was = held.get(button)
  if (was) {
    const other = was.target !== p.target
    Object.assign(was, { off: undefined, seen: undefined }, p)
    if (other) Object.assign(was, { since: now(), read: false })
  } else {
    held.set(button, { ...p, since: now(), read: false, busy: false, watched: null })
    button.addEventListener('click', (e) => void pressed(button, e))
  }
  button.disabled = true
}

function look(button: HTMLButtonElement): void {
  const s = held.get(button)!
  const text = s.seen ? s.seen() : null
  if (text && s.watched !== text) {
    s.watched = text
    text.addEventListener('scroll', () => look(button))
    // What is typed or pasted is read too
    text.addEventListener('input', () => {
      if (s.watched !== text) return
      s.read = false
      look(button)
    })
  }
  if (!s.read) s.read = s.seen === undefined || (text !== null && atEnd(text))
  button.disabled = s.off === true || s.busy || !s.read
}

async function pressed(button: HTMLButtonElement, e: Event): Promise<void> {
  const s = held.get(button)!
  if (!e.isTrusted || button.disabled || s.busy || now() - s.since < WAIT) return
  s.busy = true
  look(button)
  try {
    await s.act()
  } catch {
    // The page reads the worker again after each press, and what it shows then is what is true
  } finally {
    s.busy = false
    s.since = now()
    look(button)
  }
}

/** The page was hidden, or has another size: what is on it now was not seen there */
export function restart(root: HTMLElement): void {
  for (const b of root.querySelectorAll('button')) {
    const s = held.get(b)
    if (!s) continue
    s.since = now()
    look(b)
  }
}

/** Every button that `work` left in another place starts its wait again */
export function around(root: HTMLElement, work: () => void): void {
  const place = (b: Element) => { const r = b.getBoundingClientRect(); return `${Math.round(r.left)} ${Math.round(r.top)}` }
  const before = new Map([...root.querySelectorAll('button')].map((b) => [b, place(b)]))
  work()
  for (const b of root.querySelectorAll('button')) {
    const s = held.get(b)
    if (!s) continue
    if (before.has(b) && before.get(b) !== place(b)) s.since = now()
    // The text may have come, or be another
    look(b)
  }
}
