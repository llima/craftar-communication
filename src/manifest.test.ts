import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const manifest = JSON.parse(readFileSync(join(ROOT, 'orca-plugin.json'), 'utf8'))

test('manifestVersion, id, name, version, license, execution, pluginApi, main', () => {
  assert.equal(manifest.manifestVersion, 2)
  assert.equal(manifest.id, 'craftar-communication')
  assert.equal(manifest.name, 'Craftar Communication')
  assert.equal(manifest.version, '0.1.0')
  assert.equal(manifest.license, 'MIT')
  assert.equal(manifest.execution, 'trusted-worker')
  assert.equal(manifest.pluginApi, 1)
  assert.equal(manifest.main, 'src/worker.ts')
})

test('engines deep equal { orca: ">=1.4.324" }', () => {
  assert.deepEqual(manifest.engines, { orca: '>=1.4.324' })
})

test('repository and homepage', () => {
  assert.equal(manifest.repository, 'https://github.com/llima/craftar-communication')
  assert.equal(manifest.homepage, 'https://github.com/llima/craftar-communication')
})

test('author', () => {
  assert.deepEqual(manifest.author, { name: 'Luiz Lima' })
})

test('capabilities deep equal the six required ones in order', () => {
  assert.deepEqual(manifest.capabilities, [
    { kind: 'workspace:read' },
    { kind: 'agent:read' },
    { kind: 'storage:own' },
    { kind: 'secrets:own' },
    { kind: 'settings:own' },
    { kind: 'notifications:show' }
  ])
})

// The panel icon, of one colour: the three balloons of assets/icon.svg scaled by 0.375 to Orca's 24 unit box
const PANEL_ICON_PATH = 'M9 1.5h6a1.875 1.875 0 0 1 1.875 1.875v3.75a1.875 1.875 0 0 1 -1.875 1.875h-1.688l-1.312 2.25 -1.312 -2.25h-1.688a1.875 1.875 0 0 1 -1.875 -1.875V3.375a1.875 1.875 0 0 1 1.875 -1.875zM3.375 12h6a1.875 1.875 0 0 1 1.875 1.875v3.75a1.875 1.875 0 0 1 -1.875 1.875h-3l-2.625 2.625v-2.625h-0.375a1.875 1.875 0 0 1 -1.875 -1.875V13.875a1.875 1.875 0 0 1 1.875 -1.875zM14.625 12h6a1.875 1.875 0 0 1 1.875 1.875v3.75a1.875 1.875 0 0 1 -1.875 1.875h-0.375v2.625l-2.625 -2.625h-3a1.875 1.875 0 0 1 -1.875 -1.875V13.875a1.875 1.875 0 0 1 1.875 -1.875z'

test('contributes.panels deep equal one panel with the three balloons as its icon', () => {
  assert.equal(manifest.contributes.panels.length, 1)
  const panel = manifest.contributes.panels[0]
  assert.deepEqual(panel.icon, { path: PANEL_ICON_PATH, mode: 'fill' })
  assert.equal(panel.id, 'communication')
  assert.equal(panel.title, 'Craftar Communication')
  assert.equal(panel.entry, 'src/panel.ts')
  assert.equal(panel.ui, 'html')
})

test('contributes.commands deep equal the one command', () => {
  assert.deepEqual(manifest.contributes.commands, [
    { id: 'craftar-communication.open', title: 'Craftar Communication: open the panel' }
  ])
})

test('contributes.statusBarItems deep equal the one status bar item', () => {
  assert.deepEqual(manifest.contributes.statusBarItems, [
    { id: 'inbox', icon: 'bell', text: 'Messages', tooltip: 'Craftar Communication', command: 'craftar-communication.open' }
  ])
})

test('contributes has no customEditors, keybindings, events, hooks, newFiles or components panel', () => {
  assert.equal(manifest.contributes.customEditors, undefined)
  assert.equal(manifest.contributes.keybindings, undefined)
  assert.equal(manifest.contributes.events, undefined)
  assert.equal(manifest.contributes.hooks, undefined)
  assert.equal(manifest.contributes.newFiles, undefined)
})

test('contributes keys are exactly panels, commands, statusBarItems, settings', () => {
  const keys = Object.keys(manifest.contributes).sort()
  assert.deepEqual(keys, ['commands', 'panels', 'settings', 'statusBarItems'])
})

test('contributes.settings deep equal the three settings', () => {
  assert.deepEqual(manifest.contributes.settings, [
    {
      key: 'orcaCli',
      title: 'Path to the orca CLI',
      description: 'Empty to find it automatically.',
      type: 'string',
      default: ''
    },
    {
      key: 'coordinatorNames',
      title: 'Names of your coordinators',
      description: 'Agents whose tab name begins with one of these come first in the list. Separate them with commas.',
      type: 'string',
      default: 'COORDINATOR, COORDENADOR'
    },
    {
      key: 'notify',
      title: 'Notify me of new messages',
      description: 'The notification says who wrote, never the title or the text.',
      type: 'boolean',
      default: true
    }
  ])
})

const DESCRIPTION = "Messages between people whose agents work on the same project, encrypted end to end. No message leaves or reaches an agent without your click. Know before you install: it keeps a connection to its service, and Set up writes a skill and a small program into three folders of yours."

test('description is the one agreed, within 300 characters', () => {
  assert.equal(manifest.description, DESCRIPTION)
  assert.ok(manifest.description.length <= 300, `description is ${manifest.description.length} characters, expected at most 300`)
})

test('manifest.icon is assets/icon.png, the PNG exists and is 256x256', () => {
  assert.equal(manifest.icon, 'assets/icon.png')

  // Read the PNG file and verify signature and dimensions
  const pngPath = join(ROOT, 'assets/icon.png')
  const pngData = readFileSync(pngPath)

  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  const pngSignature = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
  for (let i = 0; i < 8; i++) {
    assert.equal(pngData[i], pngSignature[i], `PNG signature byte ${i} matches`)
  }

  assert.equal(pngData.subarray(12, 16).toString('latin1'), 'IHDR', 'first chunk is IHDR')
  assert.equal(pngData[24], 8, 'bit depth is 8')
  assert.equal(pngData[25], 6, 'colour type is 6 (RGBA)')

  // IHDR width at byte offset 16, height at byte offset 20 (big endian uint32)
  const width = pngData.readUInt32BE(16)
  const height = pngData.readUInt32BE(20)
  assert.equal(width, 256, 'PNG width is 256')
  assert.equal(height, 256, 'PNG height is 256')
})

test('assets/icon.svg has three balloons, each of its colour, and the panel draws the same', () => {
  const balloon = (text: string) => [...text.matchAll(/ d(?:="|: ')([^"']+)['"],? fill(?:="|: ')(#(?:E7ECF1|E9915A|B7A1E8))['"]/g)].map((m) => [m[1], m[2]])
  const svg = balloon(readFileSync(join(ROOT, 'assets/icon.svg'), 'utf8'))
  assert.deepEqual(svg.map((b) => b[1]), ['#E7ECF1', '#E9915A', '#B7A1E8'])
  assert.deepEqual(balloon(readFileSync(join(ROOT, 'src/panel.ts'), 'utf8')), svg)
  const drawn = readFileSync(join(ROOT, 'src/panel.ts'), 'utf8').split('const logo = ')[1]!.split('\n\n')[0]!
  assert.deepEqual([...drawn.matchAll(/h\('(\w+)'/g)].map((m) => m[1]), ['svg', 'rect', 'path', 'path', 'path'], 'nothing inside the balloons')
  // In these paths no number touches the next one, but for the sign of a negative one
  const numbers = (d: string) => (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
  const letters = (d: string) => d.replace(/[^A-Za-z]/g, '')
  const whole = svg.map((b) => b[0]).join('')
  assert.equal(letters(PANEL_ICON_PATH), letters(whole))
  // The three numbers in the middle of an arc are its turn and its flags, which have no size
  const sizes = (d: string, by: number) => [...d.matchAll(/([A-Za-z])([^A-Za-z]*)/g)].flatMap((m) => numbers(m[2]!).map((n, i) => (m[1] === 'a' && [2, 3, 4].includes(i % 7) ? n : n * by)))
  const [scaled, icon] = [sizes(whole, 0.375), sizes(PANEL_ICON_PATH, 1)]
  assert.equal(icon.length, scaled.length)
  icon.forEach((n, i) => assert.ok(Math.abs(n - scaled[i]!) <= 0.00051, `${i}: ${n} for ${scaled[i]}`))
})

const size = (path: string) => {
  const png = readFileSync(join(ROOT, path))
  assert.equal(png.subarray(1, 4).toString(), 'PNG', path)
  assert.ok(png.length <= 1024 * 1024, `${path} is ${png.length} bytes`)
  return [png.readUInt32BE(16), png.readUInt32BE(20)]
}
const described = (alt: string) => assert.ok(alt.includes('made-up acme data') && alt.length <= 160, `${alt.length}: ${alt}`)

test('the cover, 3200 x 2000 and at most 1024 KB, on made-up data', () => {
  assert.equal(manifest.cover?.path, 'assets/cover.png')
  assert.deepEqual(size('assets/cover.png'), [3200, 2000])
  described(manifest.cover.alt)
})

test('four screenshots, 2560 x 1600, with what each shows', () => {
  const shots = (manifest.screenshots ?? []) as { path: string; alt: string; caption: string }[]
  assert.deepEqual(shots.map((s) => [s.path, s.caption]), [
    ['assets/screenshots/1-send.png', 'Read it whole, then send it'],
    ['assets/screenshots/2-hand-over.png', 'You choose which agent receives it'],
    ['assets/screenshots/3-history.png', 'Every conversation, searched on your computer'],
    ['assets/screenshots/4-team.png', 'Who is in, and what changed'],
  ])
  for (const s of shots) {
    assert.deepEqual(size(s.path), [2560, 1600])
    described(s.alt)
  }
})
