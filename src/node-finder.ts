// Which Node the program may run with (Spec 69 section 8.2). Finding one runs nothing.

import { spawn } from 'node:child_process'
import { accessSync, constants, readFileSync, realpathSync, statSync, type Stats } from 'node:fs'
import { dirname, isAbsolute, join, sep } from 'node:path'

export type Node = { path: string; asOrca: boolean }
export type Groups = { passwd: string; group: string }

const OLDEST = 22

export function systemGroups(): Groups | null {
  try {
    return { passwd: readFileSync('/etc/passwd', 'utf8'), group: readFileSync('/etc/group', 'utf8') }
  } catch {
    return null
  }
}

/** The number of the person's own group, when nobody else is in it. Whatever cannot be read means that it is not. */
export function ownGroup(texts: Groups | null, uid: number): number | null {
  if (!texts) return null
  const table = (text: string) => text.split('\n').filter((l) => l !== '' && !l.startsWith('#')).map((l) => l.split(':'))
  const people = table(texts.passwd)
  const me = people.filter((l) => l[2] === String(uid))
  if (me.length !== 1) return null
  const [name, , , gid] = me[0]
  if (!gid || !/^\d+$/.test(gid) || people.some((l) => l !== me[0] && l[3] === gid)) return null
  const lines = table(texts.group).filter((l) => l[2] === gid)
  if (lines.length !== 1 || lines[0].length !== 4) return null
  return lines[0][3].split(',').every((m) => m.trim() === '' || m.trim() === name) ? Number(gid) : null
}

/** True when an account that is not the person nor root can change it */
export function openToOthers(its: Stats, uid: number, group: number | null, root = true): boolean {
  if (its.uid !== uid && !(root && its.uid === 0)) return true
  return (its.mode & 0o002) !== 0 || ((its.mode & 0o020) !== 0 && its.gid !== group)
}

export function inside(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep)
}

/** A file that this account can run */
export function runs(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** Begins with #!: what then runs is chosen by PATH, or by a file nobody checked */
function script(path: string): boolean {
  if (statSync(path).size > 1024 * 1024) return false
  return readFileSync(path).subarray(0, 2).toString('latin1') === '#!'
}

/** Whether only this account and root can change a file, by itself or by any folder above it */
function kept(path: string, uid: number, group: number | null, top: string): boolean {
  try {
    for (let at = path; ; at = dirname(at)) {
      if (openToOthers(statSync(at), uid, group)) return false
      if (at === top) return true
      if (at === dirname(at)) return false
    }
  } catch {
    return false
  }
}

/** Whether a Node that was recorded can still be used as it was */
export function still(node: Node, groups: Groups | null, uid: number, top: string = sep): boolean {
  return resolved(node.path) === node.path && runs(node.path) && kept(node.path, uid, ownGroup(groups, uid), top)
}

function resolved(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

export async function candidates(p: {
  groups: () => Groups | null
  pathEnv: string
  execPath: string
  execVersion: string
  uid: number
  tmp: string[]
  workspaces: string[]
  /** The folder whose own parents are trusted. The root of the disk, except in a test. */
  top?: string
}): Promise<Node[]> {
  const group = ownGroup(p.groups(), p.uid)
  const away = [...p.tmp, ...p.workspaces].filter((f) => f !== '').flatMap((f) => [f, resolved(f) ?? f])
  const top = p.top ?? sep

  const found: Node[] = []
  const take = (path: string, asOrca: boolean) => {
    const real = resolved(path)
    // One line of text is what the launcher reads
    if (real === null || /\p{C}/u.test(real) || found.some((n) => n.path === real)) return
    if (runs(real) && kept(real, p.uid, group, top) && !away.some((f) => inside(real, f)) && !script(real)) found.push({ path: real, asOrca })
  }
  for (const folder of p.pathEnv.split(':')) if (isAbsolute(folder)) take(join(folder, 'node'), false)
  if (Number(/^v?(\d+)\./.exec(p.execVersion)?.[1] ?? 0) >= OLDEST) take(p.execPath, true)
  return found
}

/** The one time a Node runs before it is recorded, on a click. Orca's own is known: the worker runs in it. */
export function passes(node: Node, wait = 5_000): Promise<boolean> {
  if (node.asOrca) return Promise.resolve(true)
  return new Promise((resolve) => {
    let said = ''
    const child = spawn(node.path, ['--version'], { shell: false, env: {}, cwd: '/', stdio: ['ignore', 'pipe', 'ignore'] })
    const end = (ok: boolean) => {
      clearTimeout(timer)
      child.kill('SIGKILL')
      child.stdout.destroy()
      resolve(ok)
    }
    const timer = setTimeout(() => end(false), wait)
    child.on('error', () => end(false))
    child.stdout.on('data', (chunk: Buffer) => {
      said += chunk.toString('latin1')
      if (said.length > 1024) end(false)
    })
    child.on('close', (code) => {
      const version = /^v(\d+)\.\d+\.\d+$/.exec(said.replace(/\r?\n$/, ''))
      end(code === 0 && version !== null && Number(version[1]) >= OLDEST)
    })
  })
}
