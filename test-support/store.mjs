// The pictures of the plugin's page in Orca, from the panel's own code on `acme` data: `node test-support/store.mjs`.
// It writes `assets/cover.png` and `assets/screenshots/`, and exits 1 when a frame has a fault, 2 with no Chrome.

import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { CHROME, open, ROOT } from './browser.mjs'

const SHOTS = {
  '1-send': ['inbox send', 'inbox long draft', 'inbox sent'],
  '2-hand-over': ['inbox choose an agent', 'inbox delivered, not read', 'inbox coordinator closed'],
  '3-history': ['history', 'conversation', 'conversation hand over again'],
  '4-team': ['team', 'team invitation', 'team, its end'],
}
const PILLS = ['Read it whole, then send it', 'You choose the agent', 'Encrypted end to end']
const icon = 'data:image/png;base64,' + readFileSync(join(ROOT, 'assets/icon.png')).toString('base64')

const common = `
const el = (tag, css, ...kids) => { const e = document.createElement(tag); e.style.cssText = css; e.append(...kids); return e }
const panel = (name, w, h) => { const f = el('iframe', 'display:block;flex:none;border:1px solid #333;border-radius:12px;background:#0a0a0a;width:' + w + 'px;height:' + h + 'px'); f.src = '/frame?' + new URLSearchParams({ frame: name, theme: 'dark' }); return f }
document.documentElement.style.colorScheme = 'dark'
const body = (css) => { document.body.style.cssText = 'margin:0;overflow:hidden;background:#111113;color:#fafafa;font-family:system-ui,sans-serif;' + css }`
const scripts = {
  '/shot.js': (p) => `${common}
body('width:1280px;height:800px;display:flex;gap:28px;align-items:center;justify-content:center')
document.body.append(...${JSON.stringify(SHOTS[p.get('name')] ?? [])}.map((n) => panel(n, 384, 720)))`,
  '/cover.js': () => `${common}
body('width:1600px;height:1000px;position:relative')
const logo = el('img', 'width:96px;height:96px;border-radius:18px')
logo.src = ${JSON.stringify(icon)}
document.body.append(
  el('div', 'position:absolute;left:84px;top:0;height:1000px;width:640px;display:flex;flex-direction:column;justify-content:center;gap:34px',
    logo, el('div', 'font-size:56px;font-weight:700;letter-spacing:-.02em;line-height:1.1;white-space:nowrap', 'Craftar Communication'),
    el('div', 'font-size:32px;line-height:1.5;color:#b0b0b5', 'Messages between people whose agents work on the same project. Nothing leaves or reaches an agent without your click.'),
    el('div', 'display:flex;flex-wrap:wrap;gap:14px', ...${JSON.stringify(PILLS)}.map((t) => el('span', 'font-size:25px;padding:12px 24px;border:1px solid #3a3a3e;border-radius:99px', t)))),
  el('div', 'position:absolute;left:800px;top:130px;display:flex;gap:28px', panel('inbox send', 352, 740), panel('inbox choose an agent', 352, 740)))`,
}

if (CHROME === null) {
  console.log('not run: no Chrome here. Set CHROME to its path.')
  process.exit(2)
}
mkdirSync(join(ROOT, 'assets/screenshots'), { recursive: true })
const browser = await open(scripts)
const folder = mkdtempSync(join(tmpdir(), 'craftar-store-'))
const good = []
let bad = false
/** Chrome may take it before all of it is painted: the same picture twice, and then it counts */
async function same(path, size, file) {
  let last = null
  for (let n = 0; n < 6; n++) {
    const found = await browser.shot(path, size, 2, file)
    if (found === null || Object.keys(found).length > 0) return found
    const now = readFileSync(file)
    if (last?.equals(now)) return found
    last = now
  }
  return { picture: ['no two were the same'] }
}
try {
  for (const [path, size, file] of [
    ['script=/cover.js', [1600, 1000], 'assets/cover.png'],
    ...Object.keys(SHOTS).map((n) => [`script=/shot.js&name=${n}`, [1280, 800], `assets/screenshots/${n}.png`]),
  ]) {
    const made = join(folder, basename(file))
    const found = await same('/page?' + path, size, made)
    const bytes = found === null ? 0 : readFileSync(made).length
    if (found === null || Object.keys(found).length > 0 || bytes > 1024 * 1024) bad = true
    good.push([made, join(ROOT, file)])
    console.log(file, bytes, found === null ? 'a frame did not end' : JSON.stringify(found))
  }
  for (const s of browser.strange) console.log(`asked for ${s}`)
  // All of them, or none
  if (bad || browser.strange.size > 0) process.exitCode = 1
  else for (const [from, to] of good) copyFileSync(from, to)
} finally {
  await browser.close()
  rmSync(folder, { recursive: true, force: true })
}
