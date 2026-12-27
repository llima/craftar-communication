// One frame, inside the page that `layout.mjs` serves: the worker's answers, the presses that reach it, and what is measured.

// The same moment in every picture, whatever this computer's clock says. Before the frames, which count from it.
const Real = Date
const [start, NOW] = [Real.now(), new Real(2026, 11, 24, 14, 0).getTime()]
const now = () => NOW + Real.now() - start
globalThis.Date = new Proxy(Real, { construct: (D, a: []) => (a.length === 0 ? new D(now()) : new D(...a)), get: (D, k) => (k === 'now' ? now : Reflect.get(D, k)) })
const { ANSWER, FRAMES, READY } = await import('./frames')

const q = new URLSearchParams(location.search)
const f = FRAMES[q.get('frame') as string]
const root = document.documentElement
const faults: string[] = []
const fault = (s: string) => { if (!faults.includes(s)) faults.push(s) }
window.addEventListener('error', (e) => fault('page error: ' + (e.message || 'something did not load')), true)
window.addEventListener('unhandledrejection', (e) => fault('page error: ' + String(e.reason)))
document.addEventListener('securitypolicyviolation', (e) => fault(`refused by the content policy: ${e.violatedDirective} ${e.blockedURI}`))

root.className = q.get('theme') as string
let view = {
  screen: 'team', teamName: 'acme', count: 0, online: true, say: null, notices: [], enter: null, gone: null, setup: READY,
  projects: { none: [], waitsNone: 0, moreNone: 0, projects: [], other: 0, leaving: [], moreLeaving: 0 },
  team: null as unknown, ...f.view,
}
// The two tabs need the team that is behind them
if (view.screen === 'team' && view.team === null) view.team = FRAMES.team.view.team
const kind = (code: string) => (/CREATE/.test(code) ? 'team' : /MACHINE/.test(code) ? 'machine' : /RECOVER/.test(code) ? 'owner' : /INVITE/.test(code) ? 'invite' : null)
const answers: Record<string, (i: any) => unknown> = {
  'cc.view': () => view,
  'cc.text': (i) => { const body = f.text ?? (i.id === 'm2' ? ANSWER : undefined) ?? (i.kind === 'draft' && i.id === 'd1' ? 'Thanks. Is due_since in UTC, or in the time zone of the shop?' : undefined) ?? 'Hi Ben, which status does the API return for an unpaid invoice older than 30 days?'; return { body, edit: body, counts: { lines: 1, characters: 9, bytes: 9 }, runs: f.runs ?? 0, press: 'h' } },
  'cc.rows': () => f.rows ?? { project: null, rows: [], chosen: null, gone: null, cut: false },
  'cc.projects': () => ({ projects: [], now: null, held: false, cut: false }),
  'cc.talks': () => ({ rows: [], more: 0 }),
  'cc.history': () => ({ items: [], before: null, say: null, here: false, ...f.history }),
  'cc.conversation': () => f.talk,
  'cc.changes': () => ({ items: f.changes ?? [], before: null }),
  'cc.seen': () => ({ a2: new Date().toISOString(), Ben1: new Date(Date.now() - 4 * 86_400_000).toISOString() }),
  'cc.preview': () => ({ count: 41, say: null }),
  'cc.gone': () => ({ ids: [] }),
  'cc.code': (i) => ({ kind: kind(i.code), label: 'Computer 1' }),
  // As the plugin: what is there has changed by the time that it answers
  'cc.setup': () => (view = { ...view, ...f.then } as typeof view, { did: { ok: true }, ruleToDelete: READY.rule, kept: [] }),
}
let changed = () => {}
Object.assign(window, { orca: { plugin: { on: (_: string, run: () => void) => { changed = run }, request: async (n: string, i: unknown) => { const its = answers[n]?.(i); return structuredClone(f.answers?.[n] ?? its ?? { ok: true }) } } } })

const nap = (ms: number) => new Promise((r) => setTimeout(r, ms))
const words = [f.has ?? []].flat()
const there = (w: string) => document.querySelector('.p')!.textContent!.includes(w)
/** Its words were on the page before the last press: they would not tell that it did nothing */
let early = false
const buttons = (at: ParentNode = document) => [...at.querySelectorAll('button')]
async function presses(all: string[]): Promise<true | void> {
  for (const which of all) {
    // A press waits 700 ms on the page
    await nap(800)
    const [row, name] = which.includes('>') && !which.includes('<') ? which.split('>') : [null, which]
    const at = row === null ? document : [...document.querySelectorAll('.row')].find((r) => r.textContent?.startsWith(row))
    const b = at && buttons(at).find((x) => x.textContent === name)
    if (!b) return fault(`no button "${which}"`)
    if (q.get('plant') === 'disabled') b.disabled = true
    if (b.disabled) return fault(`"${which}" is off`)
    early = words.length > 0 && words.every(there)
    if (q.get('plant') !== 'idle') b.click()
  }
  return true
}
async function reach(): Promise<void> {
  await nap(200)
  if (!(await presses(f.press ?? []))) return
  for (const [n, value] of (f.type ?? []).entries()) {
    await nap(150)
    const i = document.querySelectorAll<HTMLInputElement>('.c input')[n]
    if (!i) return fault(`no field ${n}`)
    i.value = value
    i.dispatchEvent(new Event('input'))
  }
  if (!(await presses(f.after ?? []))) return
  if (f.then) {
    await nap(150)
    view = { ...view, ...f.then } as typeof view
    changed()
  }
  await nap(500)
  if (f.end) document.querySelector('.c')!.scrollTop = 1e6
}

function measure(): void {
  const name = (e: Element) => `${e.tagName.toLowerCase()}.${e.className} "${(e.textContent ?? '').slice(0, 40)}"`
  for (const e of [root, document.body, ...document.body.querySelectorAll('.p, .p *')]) {
    if (e instanceof SVGElement || e.tagName === 'INPUT') continue
    // The title of the panel is cut with an ellipsis by the approved pages
    if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && getComputedStyle(e).display !== 'inline' && e.tagName !== 'H1') fault(`${e.tagName === 'BUTTON' ? 'cut inside a button' : 'scrolls sideways'}: ${name(e)}`)
    const r = e.getBoundingClientRect()
    if (r.width > 0 && r.right > innerWidth + 1 && !e.closest('h1')) fault(`past the edge: ${name(e)}`)
  }
  // A background is only asked for once it is painted, so its address is read and not waited for
  for (const e of document.querySelectorAll('*')) {
    const looks = [null, '::before', '::after'].flatMap((part) => { const c = getComputedStyle(e, part); return [c.backgroundImage, c.maskImage, c.listStyleImage, c.content, c.cursor] })
    const has = ['src', 'srcset', 'href', 'poster', 'data', 'action'].map((n) => e.getAttribute(n) ?? '')
    const far = [...looks, ...has].find((v) => /(?:^|[("'\s,])(?:[a-z]+:)?\/\//i.test(v) && !/^url\("data:/.test(v))
    if (far) fault(`an address of a network: ${far}`)
  }
  if (!document.querySelector('.c')?.childElementCount) fault('nothing is drawn')
  const made = document.body.querySelectorAll('img, a, iframe, object, form, .c b b, .m b, .msg b, .row small b')
  if (made.length > 0) fault(`markup made an element: ${name(made[0])}`)
}

/** Every text can be read: it has a place, no box cuts it, and nothing is over it */
function read(): void {
  const walk = document.createTreeWalker(document.querySelector('.p')!, NodeFilter.SHOW_TEXT)
  const texts: Text[] = []
  while (walk.nextNode()) if (walk.currentNode.nodeValue?.trim()) texts.push(walk.currentNode as Text)
  const boxes = [...document.querySelectorAll('.p, .p *')].map((e) => [e, e.scrollTop] as const)
  for (const t of texts) {
    const e = t.parentElement!
    if (e.closest('h1')) continue
    const say = (s: string) => fault(`${s}: "${t.nodeValue!.slice(0, 40)}"`)
    e.scrollIntoView({ block: 'nearest' })
    const range = document.createRange()
    range.selectNodeContents(t)
    const r = range.getClientRects()[0]
    if (!r || r.width === 0 || getComputedStyle(e).visibility !== 'visible') { say('not shown'); continue }
    let cut = false
    for (let up: Element | null = e; up; up = up.parentElement) {
      const b = up.getBoundingClientRect()
      const { overflowY } = getComputedStyle(up)
      // Nobody can scroll that one, though this page can
      if (overflowY === 'hidden' && up.scrollHeight > up.clientHeight + 1) cut = true
      if (overflowY !== 'visible' && (r.top < b.top - 1 || r.bottom > b.bottom + 1)) cut = true
    }
    const over = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    if (cut) say('cut')
    else if (over === null || !(e === over || e.contains(over))) say('covered')
  }
  for (const [e, top] of boxes) if (e.scrollTop !== top) e.scrollTop = top
}

function plant(what: string | null): void {
  const c = document.querySelector('.c')!
  if (what === 'overflow') c.appendChild(document.createElement('div')).style.width = '900px'
  if (what === 'image') c.appendChild(document.createElement('div')).style.backgroundImage = 'url(https://example.invalid/x.png)'
  if (what === 'img') c.appendChild(document.createElement('img')).src = 'https://example.invalid/x.png'
  const css = { cut: '.card{max-height:60px;overflow:hidden}', button: '.b{height:14px;overflow:hidden}', hidden: '.c{display:none!important}', covered: '.c>*{margin-bottom:-24px;background:#fff}' }[what ?? '']
  if (css) document.head.appendChild(document.createElement('style')).textContent = css
  if (what === 'markup') c.appendChild(document.createElement('p')).innerHTML = document.querySelector('.c')!.textContent!
}

await import('../src/panel')
await reach()
plant(q.get('plant'))
await nap(200)
measure()
read()
for (const w of words) if (!there(w)) fault(`"${w}" is not there`)
if (early) fault('its words were there before the last press')
// The last press may do nothing, and only its words tell
if (f.press && f.has === undefined) fault('the frame does not say what it must show')
parent.postMessage({ frame: q.get('frame'), faults }, location.origin)
export {}
