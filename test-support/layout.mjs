// Draws every frame of `frames.ts` with the panel's own code in a headless Chrome, at four widths and in two themes, and
// says what a person would trip on: `node test-support/layout.mjs <folder for the pictures>`. The folder is outside the repository.
// Exit 0: nothing found. 1: a sideways scroll, text cut in a button, markup, a page error or a request to a network. 2: not run.
// PLANT=overflow, image, img or markup puts that fault in the page, which must then exit 1. ONLY=<words> keeps the frames that have them.
//
// One thing differs from what Orca loads: a press needs a real hand, which a headless page has not, so that check is taken out
// of the copy of `press.ts` here. `src/press.test.ts`'s rules are the tests' to hold.

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'

const ROOT = realpathSync(join(import.meta.dirname, '..'))
const WIDTHS = [220, 320, 420, 520]
const THEMES = ['light', 'dark']
const HEIGHT = 560
const POLICY = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'none'; img-src data:; frame-src 'self'; base-uri 'none'; form-action 'none'"

const leave = (code, words) => {
  console.log(words)
  process.exit(code)
}
const out = process.argv[2] ? resolve(process.argv[2]) : null
if (out === null) leave(2, 'not run: name a folder for the pictures')
if ((out + sep).startsWith(ROOT + sep)) leave(2, 'not run: the pictures go outside the repository')
const chrome = process.env.CHROME ?? '/usr/bin/google-chrome'
if (!existsSync(chrome)) leave(2, 'not run: no Chrome here. Set CHROME to its path.')
mkdirSync(out, { recursive: true })

function script(path) {
  const file = join(ROOT, path.replace(/\.js$/, '.ts'))
  if (!/^\/(src|test-support)\/[a-z0-9-]+\.js$/.test(path) || !existsSync(file)) return null
  let text = stripTypeScriptTypes(readFileSync(file, 'utf8'), { mode: 'strip' }).replace(/((?:from|import)\s*\(?\s*')(\.\.?\/[^']+)'/g, "$1$2.js'")
  if (path === '/src/press.js') {
    const hand = '!e.isTrusted || '
    if (!text.includes(hand)) throw new Error('press.ts changed: its check of a real hand was not found')
    text = text.replace(hand, '')
  }
  return text
}
// The picture's page holds the frames, and collects what each of them says
const all = (names, width, theme) => `
const names = ${JSON.stringify(names)}, left = new Set(names), found = {}
document.body.style.cssText = 'margin:12px;font:11px sans-serif;display:flex;flex-wrap:wrap;gap:12px;align-content:flex-start;${theme === 'dark' ? 'background:#000;color:#fff' : 'background:#eee;color:#000'}'
addEventListener('message', (e) => {
  left.delete(e.data.frame)
  if (e.data.faults.length) found[e.data.frame] = e.data.faults
  if (left.size === 0) { const p = document.createElement('pre'); p.id = 'said'; p.hidden = true; p.textContent = encodeURIComponent(JSON.stringify(found)); document.body.append(p) }
})
for (const n of names) {
  const d = document.createElement('div'), f = document.createElement('iframe')
  f.style.cssText = 'display:block;border:1px solid #888;width:${width}px;height:${HEIGHT}px'
  f.src = '/frame?' + new URLSearchParams({ frame: n, theme: '${theme}', plant: '${process.env.PLANT ?? ''}' })
  d.append(n, f); document.body.append(d)
}`

const strange = new Set()
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  const send = (type, text) => res.writeHead(200, { 'content-type': type, 'content-security-policy': POLICY, 'cache-control': 'no-store' }).end(text)
  const p = url.searchParams
  if (url.pathname === '/all') return send('text/html', `<!doctype html><meta charset="utf-8"><body><script type="module" src="/all.js?${p}"></script>`)
  if (url.pathname === '/all.js') return send('text/javascript', all(names, Number(p.get('width')), p.get('theme') === 'dark' ? 'dark' : 'light'))
  if (url.pathname === '/frame') return send('text/html', `<!doctype html><html class="${p.get('theme') === 'dark' ? 'dark' : 'light'}"><head><meta charset="utf-8"></head><body><script type="module" src="/test-support/layout-page.js"></script></body></html>`)
  const text = script(url.pathname)
  if (text !== null) return send('text/javascript', text)
  if (url.pathname !== '/favicon.ico') strange.add(url.pathname)
  res.writeHead(404).end()
})

const { FRAMES } = await import('./frames.ts')
const names = Object.keys(FRAMES).filter((n) => n.includes(process.env.ONLY ?? ''))
if (names.length === 0) leave(2, 'not run: no frame has those words')
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const home = mkdtempSync(join(tmpdir(), 'craftar-layout-'))
let faults = 0
try {
  for (const width of WIDTHS) for (const theme of THEMES) {
    const page = `http://127.0.0.1:${server.address().port}/all?width=${width}&theme=${theme}`
    const across = Math.ceil(names.length / Math.ceil(Math.sqrt(names.length)))
    const size = `${across * (width + 14) + 40},${Math.ceil(names.length / across) * (HEIGHT + 30) + 40}`
    const run = (...more) => new Promise((done) => {
      const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--disable-background-networking', `--user-data-dir=${home}`, '--virtual-time-budget=20000', `--window-size=${size}`, ...more, page], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 })
      let said = ''
      child.stdout.on('data', (d) => { said += d })
      child.on('close', () => done(said))
    })
    const said = /<pre id="said"[^>]*>([^<]*)</.exec(await run('--dump-dom', `--screenshot=${join(out, `${width}-${theme}.png`)}`))
    const at = `${width} ${theme}`
    if (!said) {
      faults++
      console.log(`${at}: a frame did not end`)
      continue
    }
    for (const [frame, all] of Object.entries(JSON.parse(decodeURIComponent(said[1])))) for (const f of all) {
      faults++
      console.log(`${at}: ${frame}: ${f}`)
    }
  }
} finally {
  server.close()
  server.closeAllConnections()
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
for (const s of strange) console.log(`asked for ${s}`)
if (faults + strange.size > 0) leave(1, `${faults + strange.size} found`)
leave(0, `${names.length} frames, ${WIDTHS.length} widths, ${THEMES.length} themes: nothing found`)
