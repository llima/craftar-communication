// Draws every frame of `frames.ts` with the panel's own code in a headless Chrome, at four widths and in two themes, and
// says what a person would trip on: `node test-support/layout.mjs <folder for the pictures>`. The folder is outside the repository.
// Exit 0: nothing found. 1: a sideways scroll, a text that is cut, covered or not shown, a frame that is not the one it names, markup, a page error or a request to a network. 2: not run.
// PLANT=overflow, image, img, markup, cut, button, hidden, covered or disabled puts that fault in the page, which must then exit 1. ONLY=<words> keeps the frames that have them.

import { mkdirSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { CHROME, open, ROOT } from './browser.mjs'

const WIDTHS = [220, 320, 420, 520]
const THEMES = ['light', 'dark']
const HEIGHT = 560

const leave = (code, words) => {
  console.log(words)
  process.exit(code)
}
const out = process.argv[2] ? resolve(process.argv[2]) : null
if (out === null) leave(2, 'not run: name a folder for the pictures')
if ((out + sep).startsWith(ROOT + sep)) leave(2, 'not run: the pictures go outside the repository')
if (CHROME === null) leave(2, 'not run: no Chrome here. Set CHROME to its path.')
mkdirSync(out, { recursive: true })

// The picture's page
const all = (names, width, theme) => `
document.body.style.cssText = 'margin:12px;font:11px sans-serif;display:flex;flex-wrap:wrap;gap:12px;align-content:flex-start;${theme === 'dark' ? 'background:#000;color:#fff' : 'background:#eee;color:#000'}'
for (const n of ${JSON.stringify(names)}) {
  const d = document.createElement('div'), f = document.createElement('iframe')
  f.style.cssText = 'display:block;border:1px solid #888;width:${width}px;height:${HEIGHT}px'
  f.src = '/frame?' + new URLSearchParams({ frame: n, theme: '${theme}', plant: ${JSON.stringify(process.env.PLANT ?? '')} })
  d.append(n, f); document.body.append(d)
}`

const { FRAMES } = await import('./frames.ts')
const names = Object.keys(FRAMES).filter((n) => n.includes(process.env.ONLY ?? ''))
if (names.length === 0) leave(2, 'not run: no frame has those words')
const browser = await open({ '/all.js': (p) => all(names, Number(p.get('width')), p.get('theme')) })
let faults = 0
try {
  for (const width of WIDTHS) for (const theme of THEMES) {
    const across = Math.ceil(names.length / Math.ceil(Math.sqrt(names.length)))
    const size = [across * (width + 14) + 40, Math.ceil(names.length / across) * (HEIGHT + 30) + 40]
    const found = await browser.shot(`/page?${new URLSearchParams({ script: '/all.js', width, theme })}`, size, 1, join(out, `${width}-${theme}.png`))
    const at = `${width} ${theme}`
    if (found === null) {
      faults++
      console.log(`${at}: a frame did not end, or there is no picture`)
    }
    for (const [frame, said] of Object.entries(found ?? {})) for (const f of said) {
      faults++
      console.log(`${at}: ${frame}: ${f}`)
    }
  }
} finally {
  await browser.close()
}
for (const s of browser.strange) console.log(`asked for ${s}`)
if (faults + browser.strange.size > 0) leave(1, `${faults + browser.strange.size} found`)
leave(0, `${names.length} frames, ${WIDTHS.length} widths, ${THEMES.length} themes: nothing found`)
