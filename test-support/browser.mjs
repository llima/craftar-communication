// The panel's frames in a headless Chrome, for `layout.mjs` and `store.mjs`: a server on loopback alone, and one page at a time.
//
// One thing differs from what Orca loads: a press needs a real hand, which a headless page has not, so that check is taken out
// of the copy of `press.ts` here. The tests hold that rule.

import { spawn } from 'node:child_process'
import { accessSync, constants, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const ROOT = realpathSync(join(import.meta.dirname, '..'))
const chrome = process.env.CHROME ?? '/usr/bin/google-chrome'
/** Null when there is none here */
export const CHROME = runs(chrome) ? chrome : null
function runs(path) {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}
const POLICY = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'none'; img-src data:; frame-src 'self'; base-uri 'none'; form-action 'none'"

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
// What each frame of a page says once it is drawn. The page is done when all of them have.
const LISTEN = `
const found = {}
let said = 0
addEventListener('message', (e) => {
  if (e.data.faults.length) found[e.data.frame] = e.data.faults
  if (++said < document.querySelectorAll('iframe').length) return
  const p = document.createElement('pre')
  p.id = 'said'
  p.hidden = true
  p.textContent = encodeURIComponent(JSON.stringify(found))
  document.body.append(p)
})`

/** `scripts`: each page's own, by its path */
export async function open(scripts) {
  const strange = new Set()
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    const p = url.searchParams
    const send = (type, text) => res.writeHead(200, { 'content-type': type, 'content-security-policy': POLICY, 'cache-control': 'no-store' }).end(text)
    if (url.pathname === '/listen.js') return send('text/javascript', LISTEN)
    if (url.pathname === '/page' && scripts[p.get('script')]) return send('text/html', `<!doctype html><meta charset="utf-8"><body><script type="module" src="/listen.js"></script><script type="module" src="${p.get('script')}?${p.toString().replaceAll('&', '&amp;')}"></script>`)
    if (url.pathname === '/frame') return send('text/html', `<!doctype html><html class="${p.get('theme') === 'dark' ? 'dark' : 'light'}"><head><meta charset="utf-8"></head><body><script type="module" src="/test-support/layout-page.js"></script></body></html>`)
    const text = scripts[url.pathname]?.(p) ?? script(url.pathname)
    if (text !== null) return send('text/javascript', text)
    if (url.pathname !== '/favicon.ico') strange.add(url.pathname)
    res.writeHead(404).end()
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const home = mkdtempSync(join(tmpdir(), 'craftar-layout-'))
  let child = null
  let over = false
  // It starts others: all of its group
  const end = () => { try { process.kill(-child.pid, 'SIGKILL') } catch { /* it ended */ } }
  const clean = () => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  const cut = () => {
    over = true
    if (child) end()
    // What is killed may still write for a moment
    setTimeout(() => {
      clean()
      process.exit(2)
    }, 300)
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, cut)
  return {
    /** Erased with all that is in it, however this ends */
    home,
    /** Every address asked for that is not one of these */
    strange,
    /** What each frame that has a fault says, by its name. Null when one of them did not end, or there is no picture. */
    async shot(path, [width, height], scale, file) {
      rmSync(file, { force: true })
      child = spawn(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--disable-background-networking',
        // The browser itself would call its maker
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', `--user-data-dir=${home}`,
        '--virtual-time-budget=20000', `--window-size=${width},${height}`, `--force-device-scale-factor=${scale}`, '--dump-dom', `--screenshot=${file}`,
        `http://127.0.0.1:${server.address().port}${path}`], { stdio: ['ignore', 'pipe', 'ignore'], detached: true })
      const late = setTimeout(end, 60_000)
      let text = ''
      child.stdout.on('data', (d) => { text += d })
      await new Promise((r) => child.on('close', r).on('error', r))
      clearTimeout(late)
      // Nothing else begins while it ends
      if (over) await new Promise(() => {})
      child = null
      if (!existsSync(file)) return null
      const said = /<pre id="said"[^>]*>([^<]*)</.exec(text)
      return said && JSON.parse(decodeURIComponent(said[1]))
    },
    async close() {
      server.close()
      server.closeAllConnections()
      clean()
    },
  }
}
