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
  inbox: { drafts: [], leaving: [], toHand: [], withAgents: [], waiting: [], today: [], more: { drafts: 0, leaving: 0, toHand: 0, withAgents: 0, waiting: 0, today: 0 } },
  team: null as unknown, ...f.view,
}
// The two tabs need the team that is behind them
if (view.screen === 'team' && view.team === null) view.team = FRAMES.team.view.team
const kind = (code: string) => (/CREATE/.test(code) ? 'team' : /MACHINE/.test(code) ? 'machine' : /RECOVER/.test(code) ? 'owner' : /INVITE/.test(code) ? 'invite' : null)
const answers: Record<string, (i: any) => unknown> = {
  'cc.view': () => view,
  'cc.text': (i) => { const body = f.text ?? (i.id === 'm2' ? ANSWER : undefined) ?? 'Hi Ben, which status does the API return for an unpaid invoice older than 30 days?'; return { body, edit: body, counts: { lines: 1, characters: 9, bytes: 9 }, runs: 0, press: 'h' } },
  'cc.rows': () => f.rows ?? { rows: [], chosen: null, gone: null, cut: false },
  'cc.history': () => f.history ?? { items: [], before: null, say: null },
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
Object.assign(window, { orca: { plugin: { on: (_: string, run: () => void) => { changed = run }, request: async (n: string, i: unknown) => structuredClone(answers[n]?.(i) ?? { ok: true }) } } })

const nap = (ms: number) => new Promise((r) => setTimeout(r, ms))
const buttons = (at: ParentNode = document) => [...at.querySelectorAll('button')]
async function reach(): Promise<void> {
  await nap(200)
  for (const words of f.press ?? []) {
    // A press waits 700 ms on the page
    await nap(800)
    const [row, name] = words.includes('>') && !words.includes('<') ? words.split('>') : [null, words]
    const at = row === null ? document : [...document.querySelectorAll('.row')].find((r) => r.textContent?.startsWith(row))
    const b = at && buttons(at).find((x) => x.textContent === name)
    if (!b) return fault(`no button "${words}"`)
    b.click()
  }
  for (const [n, value] of (f.type ?? []).entries()) {
    await nap(150)
    const i = document.querySelectorAll<HTMLInputElement>('.c input')[n]
    if (!i) return fault(`no field ${n}`)
    i.value = value
    i.dispatchEvent(new Event('input'))
  }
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

function plant(what: string | null): void {
  const c = document.querySelector('.c')!
  if (what === 'overflow') c.appendChild(document.createElement('div')).style.width = '900px'
  if (what === 'image') c.appendChild(document.createElement('div')).style.backgroundImage = 'url(https://example.invalid/x.png)'
  if (what === 'img') c.appendChild(document.createElement('img')).src = 'https://example.invalid/x.png'
  if (what === 'markup') c.appendChild(document.createElement('p')).innerHTML = document.querySelector('.c')!.textContent!
}

await import('../src/panel')
await reach()
plant(q.get('plant'))
await nap(200)
measure()
parent.postMessage({ frame: q.get('frame'), faults }, location.origin)
export {}
