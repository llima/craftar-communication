// The two Orca commands this plugin may run (Spec 69 sections 5.2 and 9). A caller names a form, never arguments.

import { spawn } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { shown } from './shown-text'

/** `program` is the path of Set up, as a command carries it */
export type SendForm = { kind: 'send'; terminal: string; program: string; delivery: string }
export type OpenForm = { kind: 'open'; key: string }
export type Ran = { ok: true; result: unknown } | { ok: false; unclear: boolean; reason: string }

const NOT_FOUND = "Orca\u2019s command was not found. Set its path in the settings of Craftar Communication."
export const NO_ANSWER = 'Orca did not answer. Try again.'
const MAX_ANSWER = 1024 * 1024
// Nothing else of the worker reaches the child: another variable could name another Orca
const ENVIRONMENT = ['HOME', 'PATH', 'USER', 'LANG', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'ORCA_USER_DATA_PATH']

/** Orca's CLI is `orca-ide` on Linux, where `orca` is GNOME's screen reader */
export function orcaCliName(platform: string = process.platform): string {
  return platform === 'linux' ? 'orca-ide' : platform === 'win32' ? 'orca.exe' : 'orca'
}

/** The path in the settings, or the first in an absolute entry of PATH. A path set and wrong is not guessed around. */
export function findOrcaCli(configured: string, pathEnv: string, platform: string = process.platform): string | null {
  if (configured !== '') return isAbsolute(configured) && isFile(configured) ? configured : null
  return findOnPath(orcaCliName(platform), pathEnv, platform)
}

export function findOnPath(name: string, pathEnv: string, platform: string = process.platform): string | null {
  const folders = pathEnv.split(platform === 'win32' ? ';' : ':').filter((f) => isAbsolute(f))
  return folders.map((f) => join(f, name)).find(isFile) ?? null
}

function isFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** What Orca calls this plugin: from the folder it is installed in, or the name it has while being developed */
export function ownPluginKey(workerPath: string): string {
  const found = /[\\/]plugins[\\/]([a-z0-9-]+\.craftar-communication)[\\/][a-f0-9]{64}[\\/]/.exec(workerPath)
  return found ? found[1] : 'local.craftar-communication'
}

/** All an agent is told before it reads: no name, no title, no text (section 5.2) */
export function notice(program: string, delivery: string): string {
  return `A message from your user's team was handed over to you. Read it with:\n${program} read ${delivery}`
}

function argumentsOf(form: SendForm | OpenForm): string[] {
  if (form.kind === 'send') {
    if (!/^[A-Za-z0-9][\x21-\x7e]{0,199}$/.test(form.terminal)) throw new Error('terminal')
    if (!/^[0-9a-f]{32}$/.test(form.delivery) || /[\p{C}]/u.test(form.program)) throw new Error('notice')
    return [
      'orchestration', 'send', '--environment', 'local', '--from', 'craftar-communication', '--to', form.terminal,
      '--type', 'question', '--subject', 'Craftar Communication', '--body', notice(form.program, form.delivery), '--json',
    ]
  }
  if (form.kind === 'open') {
    if (!/^[a-z0-9][a-z0-9-]*\.craftar-communication$/.test(form.key)) throw new Error('key')
    return ['plugin', 'open', form.key, '--panel', 'communication', '--json']
  }
  throw new Error('form')
}

/** Runs one of the two. It rejects only for a form that is not one of them, and then no child starts. */
export async function runOrca(
  path: string | null,
  form: SendForm | OpenForm,
  env: Record<string, string | undefined> = process.env,
  wait = 10_000
): Promise<Ran> {
  const args = argumentsOf(form)
  if (path === null) return { ok: false, unclear: false, reason: NOT_FOUND }
  const only = Object.fromEntries(ENVIRONMENT.flatMap((k) => (env[k] === undefined ? [] : [[k, env[k] as string]])))
  // Orca's command is a script that finds its shell by PATH
  if (only.PATH !== undefined) only.PATH = only.PATH.split(delimiter).filter((f) => isAbsolute(f)).join(delimiter)
  const unclear: Ran = { ok: false, unclear: true, reason: NO_ANSWER }
  return new Promise((resolve) => {
    let child: ReturnType<typeof start>
    try {
      child = start(path, args, only)
    } catch {
      return resolve({ ok: false, unclear: false, reason: NO_ANSWER })
    }
    const said: Buffer[] = []
    let size = 0
    let over = false
    const end = (ran: Ran, running = false) => {
      if (over) return
      over = true
      clearTimeout(timer)
      child.stdout.destroy()
      // One that answered is left alone, with whatever it started
      if (running) stop(child)
      resolve(ran)
    }
    const finish = () => end(readAnswer(Buffer.concat(said).toString('utf8')) ?? unclear)
    const timer = setTimeout(() => end(unclear, true), wait)
    child.on('error', () => end({ ok: false, unclear: false, reason: NOT_FOUND }))
    child.stdout.on('data', (chunk: Buffer) => {
      said.push(chunk)
      if ((size += chunk.length) > MAX_ANSWER) end(unclear, true)
    })
    // Something it left running may hold its output open: what it said is read a moment after it ends
    child.on('exit', () => setTimeout(finish, 200))
    child.on('close', finish)
  })
}

/** In a group of its own, so that whatever it starts stops with it */
function start(path: string, args: string[], env: Record<string, string>) {
  const detached = process.platform !== 'win32'
  return spawn(path, args, { env, cwd: detached ? '/' : undefined, shell: false, detached, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
}

function stop(child: ReturnType<typeof start>): void {
  try {
    if (child.pid !== undefined && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL')
    else child.kill('SIGKILL')
  } catch {
    // Nothing of it is left
  }
}

/** Orca says `ok: false` with its reason, and then ends with another exit code: only what it says counts */
function readAnswer(text: string): Ran | null {
  let o: { ok?: unknown; result?: unknown; error?: { message?: unknown } } | null
  try {
    o = JSON.parse(text)
  } catch {
    return null
  }
  if (o?.ok === true) return { ok: true, result: o.result }
  const reason = o?.error?.message
  if (o?.ok !== false || typeof reason !== 'string' || reason.trim() === '') return null
  return { ok: false, unclear: false, reason: Array.from(shown(reason)).slice(0, 200).join('') }
}
