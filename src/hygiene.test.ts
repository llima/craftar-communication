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

/**
 * A module door is any quoted literal of the module name, whatever stands around it.
 * No space after from: 'mod' or "mod" or `mod`, with or without node: prefix.
 */
function moduleDoorPattern(name: string): RegExp {
  // Match 'name', "name", `name`, 'node:name', "node:name", `node:name`
  return new RegExp(`['"\`](?:node:)?${name}['"\`]`)
}

/** Finds files that use a module door outside the allowed files. */
export function findModuleDoorOutsideAllowed(
  files: { path: string; text: string }[],
  moduleName: string,
  allowed: string[]
): string[] {
  const pattern = moduleDoorPattern(moduleName)
  const allowedSet = new Set(allowed)
  return files
    .filter((f) => !allowedSet.has(f.path))
    .filter((f) => pattern.test(f.text))
    .map((f) => f.path)
}

/** Finds files that use any of the forbidden network modules: http, https, http2, tls, dgram, cluster, worker_threads */
export function findForbiddenNetworkModules(files: { path: string; text: string }[]): string[] {
  // These modules are forbidden in any file that ships
  // Only the quoted literal counts, so a URL like 'https://...' must not match
  // Pattern matches 'module' or "module" or `module` with or without node: prefix
  // but not when followed by :// (URL scheme)
  const modules = ['http', 'https', 'http2', 'tls', 'dgram', 'cluster', 'worker_threads']
  const offenders: string[] = []
  for (const f of files) {
    for (const mod of modules) {
      // Match quoted module name, with optional node: prefix
      // For http/https, avoid matching URLs: 'https://...' should be allowed
      let pattern: RegExp
      if (mod === 'http' || mod === 'https') {
        // Match 'http' or 'node:http' but not 'http://' or 'https://'
        pattern = new RegExp(`['"\`](?:node:)?${mod}['"\`](?!:)`)
      } else {
        pattern = moduleDoorPattern(mod)
      }
      if (pattern.test(f.text)) {
        if (!offenders.includes(f.path)) {
          offenders.push(f.path)
        }
        break
      }
    }
  }
  return offenders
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
  // Match relative paths with .j\u0073 or .t\u0073 extension
  const pattern = /(?:from|import)\s*\(?\s*['"](\.\.?\/[^'"]+)\.(js|ts)['"]/
  return files.filter((f) => pattern.test(f.text)).map((f) => f.path)
}

/** Finds production files that use WebSocket outside the allowed file. */
export function findWebSocketOutsideAllowed(
  files: { path: string; text: string }[],
  allowed: string[]
): string[] {
  const pattern = /\bWebSocket\b/
  const allowedSet = new Set(allowed)
  return files
    .filter((f) => !allowedSet.has(f.path))
    .filter((f) => pattern.test(f.text))
    .map((f) => f.path)
}

/** Finds production files that use fetch( outside the allowed file. */
export function findFetchOutsideAllowed(
  files: { path: string; text: string }[],
  allowed: string[]
): string[] {
  const pattern = /\bfetch\(/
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

/**
 * Finds files with write operations from node:fs or node:fs/promises outside allowed files.
 * Covers: writeFileSync, writeFile, appendFileSync, appendFile, copyFileSync, copyFile,
 * rename, renameSync, link, linkSync, symlink, symlinkSync, rmdir, rmdirSync, chmod, chmodSync,
 * chown, chownSync, cp, cpSync, open, openSync (but not method calls like obj.open()
 * when obj is not fs or a namespace import of fs).
 */
export function findWritesOutsideAllowed(
  files: { path: string; text: string }[],
  allowed: string[]
): string[] {
  // Functions that are unambiguously write operations (match standalone or fs.*)
  const unambiguousWriteFunctions = [
    'writeFileSync', 'writeFile',
    'appendFileSync', 'appendFile',
    'copyFileSync', 'copyFile',
    'renameSync',
    'linkSync',
    'symlinkSync',
    'rmdirSync',
    'chmodSync',
    'chownSync',
    'cpSync',
    'openSync',
    'createWriteStream',
    'unlinkSync', 'unlink',
    'rmSync',
    'mkdirSync',
    'truncateSync', 'truncate',
    'utimesSync',
    'mkdtempSync',
    'writeSync',
  ]
  
  // Functions that are ambiguous and should only be matched via fs namespace (fs.rename etc)
  // or as standalone function call not preceded by a dot
  const ambiguousFunctions = ['rename', 'link', 'symlink', 'rmdir', 'chmod', 'chown', 'cp', 'rm', 'mkdir', 'open']
  
  // Also match flags that indicate write mode
  const writeFlagPattern = /,\s*['"]w['"]\s*[,)]|,\s*['"]a['"]\s*[,)]|flag:\s*['"]w['"]/
  
  const allowedSet = new Set(allowed)
  const offenders: string[] = []
  
  for (const f of files) {
    if (allowedSet.has(f.path)) continue
    
    // Check write flags
    if (writeFlagPattern.test(f.text)) {
      offenders.push(f.path)
      continue
    }
    
    let found = false
    
    // Check unambiguous functions (standalone or via fs namespace)
    for (const fn of unambiguousWriteFunctions) {
      const standalonePattern = new RegExp(`(?<![.\\w])${fn}\\(`)
      const fsNamespacePattern = new RegExp(`\\b(?:fs|fsPromises|fsp|nodeFs)\\s*\\.\\s*${fn}\\(`)
      if (standalonePattern.test(f.text) || fsNamespacePattern.test(f.text)) {
        found = true
        break
      }
    }
    
    if (!found) {
      // Check ambiguous functions - only via fs namespace calls
      // This prevents matching things like `open(` from crypto or `rename(` from other modules
      for (const fn of ambiguousFunctions) {
        const fsNamespacePattern = new RegExp(`\\b(?:fs|fsPromises|fsp|nodeFs)\\s*\\.\\s*${fn}\\(`)
        if (fsNamespacePattern.test(f.text)) {
          found = true
          break
        }
      }
    }
    
    if (found) {
      offenders.push(f.path)
    }
  }
  
  return offenders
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

// Files that ship: src/ *.ts (not tests), program/ *.mjs, protocol/ *.ts (not vectors/)
function shippingFiles(): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = []
  
  // src/**/*.ts but not tests
  const srcDir = join(ROOT, 'src')
  if (existsSync(srcDir)) {
    out.push(...loadFiles(srcDir, (p) => /\.ts$/.test(p) && !/\.test\.ts$/.test(p)))
  }
  
  // program/**/*.mjs
  const programDir = join(ROOT, 'program')
  if (existsSync(programDir)) {
    out.push(...loadFiles(programDir, (p) => /\.mjs$/.test(p)))
  }
  
  // protocol/**/*.ts but not protocol/vectors/
  const protocolDir = join(ROOT, 'protocol')
  if (existsSync(protocolDir)) {
    out.push(
      ...loadFiles(protocolDir, (p) => /\.ts$/.test(p) && !p.includes('/vectors/'))
    )
  }
  
  return out
}

// Protocol files only: protocol/ *.ts but not protocol/vectors/
function protocolFiles(): { path: string; text: string }[] {
  const protocolDir = join(ROOT, 'protocol')
  if (!existsSync(protocolDir)) return []
  return loadFiles(protocolDir, (p) => /\.ts$/.test(p) && !p.includes('/vectors/'))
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
    .filter((f) => /\.(ts|json|md|yml|svg|mjs|html)$/.test(f) || f.endsWith('LICENSE'))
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

test('findDashes rejects em dash in .mjs file', () => {
  const files = [{ path: 'x.mjs', text: 'const x = "hello \u2014 world"' }]
  assert.deepEqual(findDashes(files), ['x.mjs'])
})

test('findDashes rejects en dash in .html file', () => {
  const files = [{ path: 'x.html', text: '<p>hello \u2013 world</p>' }]
  assert.deepEqual(findDashes(files), ['x.html'])
})

// (a) Module door tests - any quoted literal of the module name

test('findModuleDoorOutsideAllowed rejects single-quoted module door', () => {
  const files = [{ path: 'x.ts', text: "import x from 'child_process'" }]
  assert.deepEqual(findModuleDoorOutsideAllowed(files, 'child_process', []), ['x.ts'])
})

test('findModuleDoorOutsideAllowed rejects double-quoted module door', () => {
  const files = [{ path: 'x.ts', text: 'import x from "node:child_process"' }]
  assert.deepEqual(findModuleDoorOutsideAllowed(files, 'child_process', []), ['x.ts'])
})

test('findModuleDoorOutsideAllowed rejects backtick module door', () => {
  const files = [{ path: 'x.ts', text: 'import x from `node:net`' }]
  assert.deepEqual(findModuleDoorOutsideAllowed(files, 'net', []), ['x.ts'])
})

test('findModuleDoorOutsideAllowed allows file in allowed list', () => {
  const files = [{ path: 'src/orca-cli.ts', text: "import { execFile } from 'node:child_process'" }]
  assert.deepEqual(findModuleDoorOutsideAllowed(files, 'child_process', ['src/orca-cli.ts']), [])
})

test('findModuleDoorOutsideAllowed rejects require call', () => {
  const files = [{ path: 'x.ts', text: "const x = require('child_process')" }]
  assert.deepEqual(findModuleDoorOutsideAllowed(files, 'child_process', []), ['x.ts'])
})

test('findModuleDoorOutsideAllowed rejects dynamic import', () => {
  const files = [{ path: 'x.ts', text: "const x = await import('net')" }]
  assert.deepEqual(findModuleDoorOutsideAllowed(files, 'net', []), ['x.ts'])
})

test('findModuleDoorOutsideAllowed rejects getBuiltinModule', () => {
  const files = [{ path: 'x.ts', text: "process.getBuiltinModule('child_process')" }]
  assert.deepEqual(findModuleDoorOutsideAllowed(files, 'child_process', []), ['x.ts'])
})

// (b) Forbidden network modules

test('findForbiddenNetworkModules rejects http module', () => {
  const files = [{ path: 'x.ts', text: "import http from 'http'" }]
  assert.deepEqual(findForbiddenNetworkModules(files), ['x.ts'])
})

test('findForbiddenNetworkModules rejects https module', () => {
  const files = [{ path: 'x.ts', text: "import https from 'node:https'" }]
  assert.deepEqual(findForbiddenNetworkModules(files), ['x.ts'])
})

test('findForbiddenNetworkModules rejects http2 module', () => {
  const files = [{ path: 'x.ts', text: "const h2 = require('http2')" }]
  assert.deepEqual(findForbiddenNetworkModules(files), ['x.ts'])
})

test('findForbiddenNetworkModules rejects tls module', () => {
  const files = [{ path: 'x.ts', text: "import tls from 'tls'" }]
  assert.deepEqual(findForbiddenNetworkModules(files), ['x.ts'])
})

test('findForbiddenNetworkModules rejects dgram module', () => {
  const files = [{ path: 'x.ts', text: "import dgram from 'node:dgram'" }]
  assert.deepEqual(findForbiddenNetworkModules(files), ['x.ts'])
})

test('findForbiddenNetworkModules rejects cluster module', () => {
  const files = [{ path: 'x.ts', text: "import cluster from 'cluster'" }]
  assert.deepEqual(findForbiddenNetworkModules(files), ['x.ts'])
})

test('findForbiddenNetworkModules rejects worker_threads module', () => {
  const files = [{ path: 'x.ts', text: "import { Worker } from 'worker_threads'" }]
  assert.deepEqual(findForbiddenNetworkModules(files), ['x.ts'])
})

test('findForbiddenNetworkModules allows https:// URL', () => {
  const files = [{ path: 'x.ts', text: "const url = 'https://example.com'" }]
  assert.deepEqual(findForbiddenNetworkModules(files), [])
})

test('findForbiddenNetworkModules allows http:// URL', () => {
  const files = [{ path: 'x.ts', text: "const url = 'http://localhost:3000'" }]
  assert.deepEqual(findForbiddenNetworkModules(files), [])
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
  const text = "import { foo } from './bar\u002ejs'"
  const files = [{ path: 'x.ts', text }]
  assert.deepEqual(findBadImportExtensions(files), ['x.ts'])
})

test('findBadImportExtensions rejects import ending in .ts', () => {
  const text = "import { foo } from './bar\u002ets'"
  const files = [{ path: 'x.ts', text }]
  assert.deepEqual(findBadImportExtensions(files), ['x.ts'])
})

test('findBadImportExtensions rejects dynamic import ending in .ts', () => {
  const text = "const m = await import('./mod\u002ets')"
  const files = [{ path: 'x.ts', text }]
  assert.deepEqual(findBadImportExtensions(files), ['x.ts'])
})

test('findBadImportExtensions rejects bare import ending in .js', () => {
  const text = "import './side\u002ejs'"
  const files = [{ path: 'x.ts', text }]
  assert.deepEqual(findBadImportExtensions(files), ['x.ts'])
})

test('findWebSocketOutsideAllowed rejects WebSocket outside allowed', () => {
  const files = [
    { path: 'src/connection.ts', text: 'new WebSocket(url)' },
    { path: 'src/other.ts', text: 'new WebSocket(url)' },
  ]
  assert.deepEqual(findWebSocketOutsideAllowed(files, ['src/connection.ts']), ['src/other.ts'])
})

test('findFetchOutsideAllowed rejects fetch( outside allowed', () => {
  const files = [
    { path: 'src/connection.ts', text: 'fetch(url)' },
    { path: 'src/other.ts', text: 'fetch(url)' },
  ]
  assert.deepEqual(findFetchOutsideAllowed(files, ['src/connection.ts']), ['src/other.ts'])
})

test('findImportMetaOutsideAllowed rejects import.meta outside allowed', () => {
  const files = [
    { path: 'src/worker.ts', text: 'import.meta.url' },
    { path: 'src/other.ts', text: 'import.meta.url' },
  ]
  assert.deepEqual(findImportMetaOutsideAllowed(files, ['src/worker.ts', 'program/craftar-message.mjs']), ['src/other.ts'])
})

test('findImportMetaOutsideAllowed allows import.meta in program/craftar-message.mjs', () => {
  const files = [
    { path: 'src/worker.ts', text: 'import.meta.url' },
    { path: 'program/craftar-message.mjs', text: 'import.meta.url' },
  ]
  assert.deepEqual(findImportMetaOutsideAllowed(files, ['src/worker.ts', 'program/craftar-message.mjs']), [])
})

// (d) Write operations tests

test('findWritesOutsideAllowed rejects writeFileSync outside allowed', () => {
  const files = [
    { path: 'src/setup.ts', text: 'writeFileSync(path, data)' },
    { path: 'src/other.ts', text: 'writeFileSync(path, data)' },
  ]
  assert.deepEqual(findWritesOutsideAllowed(files, ['src/setup.ts', 'src/channel.ts']), ['src/other.ts'])
})

test('findWritesOutsideAllowed rejects appendFileSync outside allowed', () => {
  const files = [{ path: 'x.ts', text: 'appendFileSync(path, data)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects copyFileSync outside allowed', () => {
  const files = [{ path: 'x.ts', text: 'copyFileSync(src, dst)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects renameSync outside allowed', () => {
  const files = [{ path: 'x.ts', text: 'renameSync(old, newPath)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects fs.rename namespace call', () => {
  const files = [{ path: 'x.ts', text: 'fs.rename(old, newPath)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects linkSync outside allowed', () => {
  const files = [{ path: 'x.ts', text: 'linkSync(src, dst)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects fs.link namespace call', () => {
  const files = [{ path: 'x.ts', text: 'fs.link(src, dst)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects symlinkSync outside allowed', () => {
  const files = [{ path: 'x.ts', text: 'symlinkSync(target, path)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects fs.symlink namespace call', () => {
  const files = [{ path: 'x.ts', text: 'fs.symlink(target, path)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects rmdirSync outside allowed', () => {
  const files = [{ path: 'x.ts', text: 'rmdirSync(path)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects fs.rmdir namespace call', () => {
  const files = [{ path: 'x.ts', text: 'fs.rmdir(path)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects chmodSync outside allowed', () => {
  const files = [{ path: 'x.ts', text: 'chmodSync(path, mode)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects fs.chmod namespace call', () => {
  const files = [{ path: 'x.ts', text: 'fs.chmod(path, mode)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects chownSync outside allowed', () => {
  const files = [{ path: 'x.ts', text: 'chownSync(path, uid, gid)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects fs.chown namespace call', () => {
  const files = [{ path: 'x.ts', text: 'fs.chown(path, uid, gid)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects cpSync outside allowed', () => {
  const files = [{ path: 'x.ts', text: 'cpSync(src, dst)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects fs.cp namespace call', () => {
  const files = [{ path: 'x.ts', text: 'fs.cp(src, dst)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects open via fs namespace', () => {
  const files = [{ path: 'x.ts', text: "fs.open(path, 'w')" }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects fsPromises.open namespace call', () => {
  const files = [{ path: 'x.ts', text: 'fsPromises.open(path)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects fs.writeFileSync namespace call', () => {
  const files = [{ path: 'x.ts', text: 'fs.writeFileSync(path, data)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed rejects fsPromises.writeFile namespace call', () => {
  const files = [{ path: 'x.ts', text: 'fsPromises.writeFile(path, data)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), ['x.ts'])
})

test('findWritesOutsideAllowed allows open function in non-fs context', () => {
  // A function named open that is not from node:fs should be allowed
  const files = [{ path: 'x.ts', text: 'return open(wrapKey, nonceRaw, ctRaw, aad)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), [])
})

test('findWritesOutsideAllowed allows orca.panels.open method call', () => {
  const files = [{ path: 'x.ts', text: 'orca.panels.open(panelId)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), [])
})

test('findWritesOutsideAllowed allows other.object.open method call', () => {
  const files = [{ path: 'x.ts', text: 'database.connection.open(config)' }]
  assert.deepEqual(findWritesOutsideAllowed(files, []), [])
})

// ----- Tests that run rules over the repository -----

test('no U+2013 or U+2014 in any .ts, .json, .md, .yml, .svg file or LICENSE of the repository (except protocol/)', () => {
  const offenders = findDashes(repoTextFiles())
  assert.deepEqual(offenders, [])
})

test('child_process module door only in src/orca-cli.ts and src/node-finder.ts', () => {
  const files = shippingFiles()
  const offenders = findModuleDoorOutsideAllowed(files, 'child_process', ['src/orca-cli.ts', 'src/node-finder.ts'])
  assert.deepEqual(offenders, [])
})

test('net module door only in src/channel.ts', () => {
  const files = shippingFiles()
  const offenders = findModuleDoorOutsideAllowed(files, 'net', ['src/channel.ts'])
  assert.deepEqual(offenders, [])
})

test('no http, https, http2, tls, dgram, cluster or worker_threads module in files that ship', () => {
  const files = shippingFiles()
  const offenders = findForbiddenNetworkModules(files)
  assert.deepEqual(offenders, [])
})

test('no forbidden patterns (sendText, workspace.open, editor.open, shell: true, exec(, execSync) in files that ship', () => {
  const files = shippingFiles()
  const offenders = findForbiddenPatterns(files)
  assert.deepEqual(offenders, [])
})

test('no innerHTML, outerHTML, insertAdjacentHTML or document.write in files that ship', () => {
  const files = shippingFiles()
  const offenders = findDomUnsafe(files)
  assert.deepEqual(offenders, [])
})

test('no console. in files that ship (except protocol/)', () => {
  const files = shippingFiles().filter((f) => !f.path.startsWith('protocol/'))
  const offenders = findConsole(files)
  assert.deepEqual(offenders, [])
})

test('orca.log only in src/worker.ts', () => {
  const files = shippingFiles().filter((f) => !f.path.startsWith('protocol/'))
  const offenders = findOrcaLogOutsideWorker(files)
  assert.deepEqual(offenders, [])
})

test('no relative import ending in .js or .ts in src/ or test-support/', () => {
  const offenders = findBadImportExtensions(allSrcAndTestSupportFiles())
  assert.deepEqual(offenders, [])
})

test('WebSocket only in src/connection.ts', () => {
  const files = shippingFiles()
  const offenders = findWebSocketOutsideAllowed(files, ['src/connection.ts'])
  assert.deepEqual(offenders, [])
})

test('fetch( only in src/connection.ts', () => {
  const files = shippingFiles()
  const offenders = findFetchOutsideAllowed(files, ['src/connection.ts'])
  assert.deepEqual(offenders, [])
})

test('import.meta only in src/worker.ts and program/**/*.mjs', () => {
  const files = shippingFiles()
  // Allow import.meta in src/worker.ts and any program/*.mjs file
  const allowed = ['src/worker.ts', ...files.filter((f) => f.path.startsWith('program/')).map((f) => f.path)]
  const offenders = findImportMetaOutsideAllowed(files, allowed)
  assert.deepEqual(offenders, [])
})

test('write operations by node:fs only in src/setup.ts and src/channel.ts', () => {
  const files = shippingFiles().filter((f) => !f.path.startsWith('protocol/'))
  const offenders = findWritesOutsideAllowed(files, ['src/setup.ts', 'src/channel.ts'])
  assert.deepEqual(offenders, [])
})

// (c) Protocol files must use none of the doors

test('protocol/ uses no child_process door', () => {
  const files = protocolFiles()
  const offenders = findModuleDoorOutsideAllowed(files, 'child_process', [])
  assert.deepEqual(offenders, [])
})

test('protocol/ uses no net door', () => {
  const files = protocolFiles()
  const offenders = findModuleDoorOutsideAllowed(files, 'net', [])
  assert.deepEqual(offenders, [])
})

test('protocol/ uses no WebSocket', () => {
  const files = protocolFiles()
  const offenders = findWebSocketOutsideAllowed(files, [])
  assert.deepEqual(offenders, [])
})

test('protocol/ uses no fetch(', () => {
  const files = protocolFiles()
  const offenders = findFetchOutsideAllowed(files, [])
  assert.deepEqual(offenders, [])
})

test('protocol/ uses no node:fs write operations', () => {
  const files = protocolFiles()
  const offenders = findWritesOutsideAllowed(files, [])
  assert.deepEqual(offenders, [])
})

test('protocol/ uses no import.meta', () => {
  const files = protocolFiles()
  const offenders = findImportMetaOutsideAllowed(files, [])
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
  // The three folders per spec 8.1: ~/.claude/skills/craftar-communication/, ~/.agents/skills/craftar-communication/, ~/.local/share/craftar/communication/
  assert.match(first12, /~\/\.claude\/skills\/craftar-communication\//, 'first 12 lines should mention ~/.claude/skills/craftar-communication/')
  assert.match(first12, /~\/\.agents\/skills\/craftar-communication\//, 'first 12 lines should mention ~/.agents/skills/craftar-communication/')
  assert.match(first12, /~\/\.local\/share\/craftar\/communication\//, 'first 12 lines should mention ~/.local/share/craftar/communication/')
  assert.match(first12, /reach further than its capabilities/, 'first 12 lines should contain "reach further than its capabilities"')
})

test('README does not name wrong folders', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  assert.doesNotMatch(readme, /~\/\.craftar\/skills\//, 'README should not mention ~/.craftar/skills/')
  assert.doesNotMatch(readme, /~\/\.config\/craftar\//, 'README should not mention ~/.config/craftar/')
})
