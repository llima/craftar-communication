import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = join(import.meta.dirname, '..')

// ----- Hygiene rule functions over { path, text }[] -----

/** Finds files with U+2013 (en dash) or U+2014 (em dash). Returns offending relative paths. */
export function findDashes(files: { path: string; text: string }[]): string[] {
  const pattern = /[\u2013\u2014]/
  return files.filter((f) => pattern.test(f.text)).map((f) => f.path)
}

/** Finds production files that import child_process from outside the allowed files. */
export function findChildProcessOutsideAllowed(
  files: { path: string; text: string }[],
  allowed: string[]
): string[] {
  const pattern = /from ['"](?:node:)?child_process['"]/
  const allowedSet = new Set(allowed)
  return files
    .filter((f) => !allowedSet.has(f.path))
    .filter((f) => pattern.test(f.text))
    .map((f) => f.path)
}

/** Finds production files that import node:net from outside the allowed files. */
export function findNetOutsideAllowed(
  files: { path: string; text: string }[],
  allowed: string[]
): string[] {
  const pattern = /from ['"]node:net['"]/
  const allowedSet = new Set(allowed)
  return files
    .filter((f) => !allowedSet.has(f.path))
    .filter((f) => pattern.test(f.text))
    .map((f) => f.path)
}

/** Finds production files with forbidden patterns: sendText, workspace.open, editor.open, shell: true, exec(, execSync */
export function findForbiddenPatterns(files: { path: string; text: string }[]): string[] {
  const forbidden = /\bsendText\b|'workspace\.open'|'editor\.open'|shell:\s*true|\bexecSync\b/
  // exec( but not .exec( (for RegExp)
  const execCall = /(?<![.\w])exec\(/
  return files
    .filter((f) => forbidden.test(f.text) || execCall.test(f.text))
    .map((f) => f.path)
}

/** Finds files with innerHTML, outerHTML, insertAdjacentHTML or document.write. */
export function findDomUnsafe(files: { path: string; text: string }[]): string[] {
  const pattern = /\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b|\bdocument\.write\b/
  return files.filter((f) => pattern.test(f.text)).map((f) => f.path)
}

/** Finds files with console. calls. */
export function findConsole(files: { path: string; text: string }[]): string[] {
  const pattern = /\bconsole\./
  return files.filter((f) => pattern.test(f.text)).map((f) => f.path)
}

/** Finds files that use orca.log but are not src/worker.ts. */
export function findOrcaLogOutsideWorker(files: { path: string; text: string }[]): string[] {
  const pattern = /\borca\.log\b/
  return files
    .filter((f) => f.path !== 'src/worker.ts')
    .filter((f) => pattern.test(f.text))
    .map((f) => f.path)
}

/** Finds files with relative imports ending in .js or .ts. */
export function findBadImportExtensions(files: { path: string; text: string }[]): string[] {
  const pattern = /from\s+['"](\.\.?\/[^'"]+)\.(js|ts)['"]/
  return files.filter((f) => pattern.test(f.text)).map((f) => f.path)
}

/** Finds production files that use WebSocket or fetch( outside the allowed file. */
export function findNetworkOutsideAllowed(
  files: { path: string; text: string }[],
  allowed: string[]
): string[] {
  const pattern = /\bWebSocket\b|\bfetch\(/
  const allowedSet = new Set(allowed)
  return files
    .filter((f) => !allowedSet.has(f.path))
    .filter((f) => pattern.test(f.text))
    .map((f) => f.path)
}

/** Finds production files that use import.meta outside the allowed files. */
export function findImportMetaOutsideAllowed(
  files: { path: string; text: string }[],
  allowed: string[]
): string[] {
  const pattern = /\bimport\.meta\b/
  const allowedSet = new Set(allowed)
  return files
    .filter((f) => !allowedSet.has(f.path))
    .filter((f) => pattern.test(f.text))
    .map((f) => f.path)
}

/** Finds production src files with write operations outside allowed files. */
export function findWritesOutsideAllowed(
  files: { path: string; text: string }[],
  allowed: string[]
): string[] {
  // Patterns that indicate disk writes
  const writePatterns =
    /writeFileSync\(|writeFile\(|appendFile\(|createWriteStream\(|linkSync\(|renameSync\(|unlinkSync\(|unlink\(|rmSync\(|\brm\(|rmdirSync\(|mkdirSync\(|\bmkdir\(|copyFile\(|cpSync\(|symlinkSync\(|truncateSync\(|truncate\(|chmodSync\(|utimesSync\(|mkdtempSync\(|openSync\(|writeSync\(|,\s*['"]w['"]\s*[,)]|,\s*['"]a['"]\s*[,)]|flag:\s*['"]w['"]/
  const allowedSet = new Set(allowed)
  return files
    .filter((f) => !allowedSet.has(f.path))
    .filter((f) => writePatterns.test(f.text))
    .map((f) => f.path)
}

// ----- Helpers -----

function collectFiles(dir: string): string[] {
  const out: string[] = []
  for (const n of readdirSync(dir)) {
    if (n === 'node_modules' || n === '.orca' || n === '.git') continue
    const p = join(dir, n)
    if (statSync(p).isDirectory()) out.push(...collectFiles(p))
    else out.push(p)
  }
  return out
}

function loadFiles(dir: string, filter: (p: string) => boolean): { path: string; text: string }[] {
  return collectFiles(dir)
    .filter(filter)
    .map((p) => ({ path: relative(ROOT, p), text: readFileSync(p, 'utf8') }))
}

function productionSrcFiles(): { path: string; text: string }[] {
  const srcDir = join(ROOT, 'src')
  if (!existsSync(srcDir)) return []
  return loadFiles(srcDir, (p) => /\.ts$/.test(p) && !/\.test\.ts$/.test(p))
}

function allSrcAndTestSupportFiles(): { path: string; text: string }[] {
  const srcDir = join(ROOT, 'src')
  const testSupportDir = join(ROOT, 'test-support')
  const out: { path: string; text: string }[] = []
  if (existsSync(srcDir)) out.push(...loadFiles(srcDir, (p) => /\.ts$/.test(p)))
  if (existsSync(testSupportDir)) out.push(...loadFiles(testSupportDir, (p) => /\.ts$/.test(p)))
  return out
}

function repoTextFiles(): { path: string; text: string }[] {
  return collectFiles(ROOT)
    .filter((f) => /\.(ts|json|md|yml|svg)$/.test(f) || f.endsWith('LICENSE'))
    .filter((f) => !f.endsWith('package-lock.json'))
    .filter((f) => !f.includes('/protocol/'))
    .map((p) => ({ path: relative(ROOT, p), text: readFileSync(p, 'utf8') }))
}

// ----- Tests that show rules failing on planted text -----

test('findDashes rejects a planted em dash', () => {
  const files = [{ path: 'x.ts', text: 'hello \u2014 world' }]
  assert.deepEqual(findDashes(files), ['x.ts'])
})

test('findDashes rejects a planted en dash', () => {
  const files = [{ path: 'x.ts', text: 'hello \u2013 world' }]
  assert.deepEqual(findDashes(files), ['x.ts'])
})

test('findChildProcessOutsideAllowed rejects a file not in the allowed list', () => {
  const files = [
    { path: 'src/orca-cli.ts', text: "import { execFile } from 'node:child_process'" },
    { path: 'src/other.ts', text: "import { execFile } from 'node:child_process'" },
  ]
  assert.deepEqual(findChildProcessOutsideAllowed(files, ['src/orca-cli.ts', 'src/node-finder.ts']), ['src/other.ts'])
})

test('findNetOutsideAllowed rejects a file not in the allowed list', () => {
  const files = [
    { path: 'src/channel.ts', text: "import { createServer } from 'node:net'" },
    { path: 'src/other.ts', text: "import { createServer } from 'node:net'" },
  ]
  assert.deepEqual(findNetOutsideAllowed(files, ['src/channel.ts', 'program/craftar-message.mjs']), ['src/other.ts'])
})

test('findForbiddenPatterns rejects sendText', () => {
  const files = [{ path: 'x.ts', text: 'orca.terminal.sendText(x)' }]
  assert.deepEqual(findForbiddenPatterns(files), ['x.ts'])
})

test('findForbiddenPatterns rejects workspace.open', () => {
  const files = [{ path: 'x.ts', text: "orca.host.call('workspace.open', x)" }]
  assert.deepEqual(findForbiddenPatterns(files), ['x.ts'])
})

test('findForbiddenPatterns rejects editor.open', () => {
  const files = [{ path: 'x.ts', text: "orca.host.call('editor.open', x)" }]
  assert.deepEqual(findForbiddenPatterns(files), ['x.ts'])
})

test('findForbiddenPatterns rejects shell: true', () => {
  const files = [{ path: 'x.ts', text: 'spawn("cmd", [], { shell: true })' }]
  assert.deepEqual(findForbiddenPatterns(files), ['x.ts'])
})

test('findForbiddenPatterns rejects exec( that is not a method', () => {
  const files = [{ path: 'x.ts', text: 'exec("ls")' }]
  assert.deepEqual(findForbiddenPatterns(files), ['x.ts'])
})

test('findForbiddenPatterns allows .exec( for RegExp', () => {
  const files = [{ path: 'x.ts', text: '/pattern/.exec(str)' }]
  assert.deepEqual(findForbiddenPatterns(files), [])
})

test('findForbiddenPatterns rejects execSync', () => {
  const files = [{ path: 'x.ts', text: 'execSync("ls")' }]
  assert.deepEqual(findForbiddenPatterns(files), ['x.ts'])
})

test('findDomUnsafe rejects innerHTML', () => {
  const files = [{ path: 'x.ts', text: 'el.innerHTML = "<div>"' }]
  assert.deepEqual(findDomUnsafe(files), ['x.ts'])
})

test('findDomUnsafe rejects outerHTML', () => {
  const files = [{ path: 'x.ts', text: 'el.outerHTML = "<div>"' }]
  assert.deepEqual(findDomUnsafe(files), ['x.ts'])
})

test('findDomUnsafe rejects insertAdjacentHTML', () => {
  const files = [{ path: 'x.ts', text: 'el.insertAdjacentHTML("beforeend", "<div>")' }]
  assert.deepEqual(findDomUnsafe(files), ['x.ts'])
})

test('findDomUnsafe rejects document.write', () => {
  const files = [{ path: 'x.ts', text: 'document.write("<div>")' }]
  assert.deepEqual(findDomUnsafe(files), ['x.ts'])
})

test('findConsole rejects console.log', () => {
  const files = [{ path: 'x.ts', text: 'console.log("hi")' }]
  assert.deepEqual(findConsole(files), ['x.ts'])
})

test('findOrcaLogOutsideWorker rejects orca.log in a file other than src/worker.ts', () => {
  const files = [{ path: 'src/other.ts', text: 'orca.log("event", {})' }]
  assert.deepEqual(findOrcaLogOutsideWorker(files), ['src/other.ts'])
})

test('findOrcaLogOutsideWorker allows orca.log in src/worker.ts', () => {
  const files = [{ path: 'src/worker.ts', text: 'orca.log("event", {})' }]
  assert.deepEqual(findOrcaLogOutsideWorker(files), [])
})

test('findBadImportExtensions rejects import ending in .js', () => {
  const ext = '.j' + 's'
  const files = [{ path: 'x.ts', text: `import { foo } from './bar${ext}'` }]
  assert.deepEqual(findBadImportExtensions(files), ['x.ts'])
})

test('findBadImportExtensions rejects import ending in .ts', () => {
  const ext = '.t' + 's'
  const files = [{ path: 'x.ts', text: `import { foo } from './bar${ext}'` }]
  assert.deepEqual(findBadImportExtensions(files), ['x.ts'])
})

test('findNetworkOutsideAllowed rejects WebSocket outside allowed', () => {
  const files = [
    { path: 'src/connection.ts', text: 'new WebSocket(url)' },
    { path: 'src/other.ts', text: 'new WebSocket(url)' },
  ]
  assert.deepEqual(findNetworkOutsideAllowed(files, ['src/connection.ts']), ['src/other.ts'])
})

test('findNetworkOutsideAllowed rejects fetch( outside allowed', () => {
  const files = [
    { path: 'src/connection.ts', text: 'fetch(url)' },
    { path: 'src/other.ts', text: 'fetch(url)' },
  ]
  assert.deepEqual(findNetworkOutsideAllowed(files, ['src/connection.ts']), ['src/other.ts'])
})

test('findImportMetaOutsideAllowed rejects import.meta outside allowed', () => {
  const files = [
    { path: 'src/worker.ts', text: 'import.meta.url' },
    { path: 'src/other.ts', text: 'import.meta.url' },
  ]
  assert.deepEqual(findImportMetaOutsideAllowed(files, ['src/worker.ts', 'program/craftar-message.mjs']), ['src/other.ts'])
})

test('findWritesOutsideAllowed rejects writeFileSync outside allowed', () => {
  const files = [
    { path: 'src/setup.ts', text: 'writeFileSync(path, data)' },
    { path: 'src/other.ts', text: 'writeFileSync(path, data)' },
  ]
  assert.deepEqual(findWritesOutsideAllowed(files, ['src/setup.ts', 'src/channel.ts']), ['src/other.ts'])
})

// ----- Tests that run rules over the repository -----

test('no U+2013 or U+2014 in any .ts, .json, .md, .yml, .svg file or LICENSE of the repository (except protocol/)', () => {
  const offenders = findDashes(repoTextFiles())
  assert.deepEqual(offenders, [])
})

test('child_process is imported only by src/orca-cli.ts and src/node-finder.ts', () => {
  const files = productionSrcFiles()
  const offenders = findChildProcessOutsideAllowed(files, ['src/orca-cli.ts', 'src/node-finder.ts'])
  assert.deepEqual(offenders, [])
})

test('node:net is imported only by src/channel.ts', () => {
  const files = productionSrcFiles()
  const offenders = findNetOutsideAllowed(files, ['src/channel.ts'])
  assert.deepEqual(offenders, [])
})

test('no forbidden patterns (sendText, workspace.open, editor.open, shell: true, exec(, execSync) in production src files', () => {
  const offenders = findForbiddenPatterns(productionSrcFiles())
  assert.deepEqual(offenders, [])
})

test('no innerHTML, outerHTML, insertAdjacentHTML or document.write in production src files', () => {
  const offenders = findDomUnsafe(productionSrcFiles())
  assert.deepEqual(offenders, [])
})

test('no console. in production src files', () => {
  const offenders = findConsole(productionSrcFiles())
  assert.deepEqual(offenders, [])
})

test('orca.log only in src/worker.ts', () => {
  const files = productionSrcFiles()
  const offenders = findOrcaLogOutsideWorker(files)
  assert.deepEqual(offenders, [])
})

test('no relative import ending in .js or .ts in src/ or test-support/', () => {
  const offenders = findBadImportExtensions(allSrcAndTestSupportFiles())
  assert.deepEqual(offenders, [])
})

test('WebSocket and fetch( only in src/connection.ts', () => {
  const files = productionSrcFiles()
  const offenders = findNetworkOutsideAllowed(files, ['src/connection.ts'])
  assert.deepEqual(offenders, [])
})

test('import.meta only in src/worker.ts', () => {
  const files = productionSrcFiles()
  const offenders = findImportMetaOutsideAllowed(files, ['src/worker.ts'])
  assert.deepEqual(offenders, [])
})

test('write operations by node:fs only in src/setup.ts and src/channel.ts', () => {
  const files = productionSrcFiles()
  const offenders = findWritesOutsideAllowed(files, ['src/setup.ts', 'src/channel.ts'])
  assert.deepEqual(offenders, [])
})

test('LICENSE contains correct copyright and no purp1le', () => {
  const license = readFileSync(join(ROOT, 'LICENSE'), 'utf8')
  assert.match(license, /MIT License/, 'LICENSE should contain "MIT License"')
  assert.match(license, /Copyright \(c\) 2026 Luiz Lima/, 'LICENSE should contain "Copyright (c) 2026 Luiz Lima"')
  assert.doesNotMatch(license, /purp1le/, 'LICENSE should not contain "purp1le"')
})

test('README first 12 lines contain trusted-worker, full rights of a Node process, the three folders and reach further than its capabilities', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  const first12 = readme.split('\n').slice(0, 12).join('\n')
  assert.match(first12, /trusted-worker/, 'first 12 lines should contain "trusted-worker"')
  assert.match(first12, /full rights of a Node process/, 'first 12 lines should contain "full rights of a Node process"')
  // The three folders: ~/.local/share/craftar/communication/, ~/.config/craftar/, ~/.craftar/skills/ or similar
  assert.match(first12, /\.local\/share\/craftar/, 'first 12 lines should mention ~/.local/share/craftar/')
  assert.match(first12, /\.config\/craftar/, 'first 12 lines should mention ~/.config/craftar/')
  assert.match(first12, /\.craftar\/skills/, 'first 12 lines should mention ~/.craftar/skills/')
  assert.match(first12, /reach further than its capabilities/, 'first 12 lines should contain "reach further than its capabilities"')
})
