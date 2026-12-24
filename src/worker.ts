// Craftar Communication's worker: it only starts the plugin and stops it. No failure of a part ends it.
import { homedir } from 'node:os'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import { makeLog } from './log'
import { ownPluginKey } from './orca-cli'
import { Plugin, type World } from './plugin'
import { Requests } from './requests'

const REAL: World = {
  home: homedir(),
  after(ms, run) {
    const t = setTimeout(run, ms)
    return () => clearTimeout(t)
  },
  count: () => performance.now(),
}
let world = REAL
let plugin: Plugin | null = null

/** A test never reaches the person's home */
export function setWorldForTests(w: World | null): void {
  world = w ?? REAL
}
export function pluginForTests(): Plugin | null {
  return plugin
}

export default function activate(orca: OrcaWorkerApi): void {
  const log = makeLog((line) => orca.log(line))
  log('started')
  const its = new Plugin(orca, world, fileURLToPath(new URL('..', import.meta.url)), log)
  plugin = its
  new Requests(its).register(orca)
  orca.commands.register('craftar-communication.open', async () => {
    const ran = await its.run({ kind: 'open', key: ownPluginKey(fileURLToPath(import.meta.url)) }).catch(() => null)
    return ran?.ok ? 'Opened.' : (ran?.reason ?? 'Orca did not answer. Try again.')
  })
  its.start().catch(() => log('internal'))
}

export async function deactivate(): Promise<void> {
  await plugin?.stop()
}
