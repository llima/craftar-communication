// The plugin against the real server, on this machine. two-sided.md says how. It is no part of `plugin test`.
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
const local = resolve(process.argv[2] ?? '', 'scripts/local.mjs')
if (!process.argv[2] || !existsSync(local)) {
  console.error('Usage: node test-support/two-sided.mjs <folder of craftar-communication-server>')
  process.exit(2)
}

// Orca's runner takes the tests of a plugin's folder: a copy with this one only
const copy = mkdtempSync(join(tmpdir(), 'acme-two-sided-'))
let server = null
let run = null
/** The runner starts others: all of its group */
const end = () => { try { process.kill(-run.pid, 'SIGKILL') } catch { /* it ended */ } }
// The end of the runner ends the rest below
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => end())
let status = 1
try {
  for (const name of ['orca-plugin.json', 'package.json', 'tsconfig.json', 'assets', 'program', 'protocol', 'skill', 'src', 'test-support', '.orca']) {
    if (existsSync(join(repo, name))) cpSync(join(repo, name), join(copy, name), { recursive: true })
  }
  for (const folder of ['src', 'protocol']) for (const name of readdirSync(join(copy, folder))) if (name.endsWith('.test.ts')) rmSync(join(copy, folder, name))
  renameSync(join(copy, 'test-support/two-sided.ts'), join(copy, 'src/two-sided.test.ts'))

  server = spawn(process.execPath, [local], { stdio: ['pipe', 'pipe', 'inherit'] })
  const ended = new Promise((done) => server.once('exit', done))
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]()
  const first = JSON.parse((await lines.next()).value ?? '{}')
  if (!first.url) throw new Error('the server did not start')
  const given = async (line) => {
    server.stdin.write(line + '\n')
    return JSON.parse((await lines.next()).value)
  }
  // The scenario asks for a code over loopback, since the runner owns its input and output
  const desk = createServer(async (q, a) => a.end(JSON.stringify(await given(decodeURIComponent(q.url.slice(1))).catch(() => ({})))))
  await new Promise((done) => desk.listen(0, '127.0.0.1', done))
  const orca = process.platform === 'linux' ? 'orca-ide' : 'orca'
  run = spawn(orca, ['plugin', 'test', copy], {
    stdio: ['ignore', 'pipe', 'inherit'], detached: true,
    env: { ...process.env, ACME_SERVER: first.url, ACME_CODE: first.code, ACME_DESK: `http://127.0.0.1:${desk.address().port}/` },
  })
  let said = ''
  run.stdout.on('data', (part) => {
    said += part
    if (process.env.ACME_TALK) process.stdout.write(part)
  })
  const late = setTimeout(end, 60_000)
  const code = await new Promise((done) => run.once('exit', done).once('error', () => done(1)))
  clearTimeout(late)
  desk.close()
  server.stdin.write('stop\n')
  await ended
  const steps = said.split('\n').filter((l) => l.includes('agreed: ')).map((l) => l.replace(/^.*agreed: /, 'agreed: '))
  console.log(steps.join('\n'))
  if (code === 0 && steps.length) status = 0
  else console.log(said.slice(said.indexOf('not ok')).slice(0, 6_000))
  console.log(status === 0 ? 'two sides agree' : 'two sides differ')
} finally {
  if (run?.pid) end()
  server?.kill('SIGTERM')
  rmSync(copy, { recursive: true, force: true })
}
process.exit(status)
