// Craftar Communication worker. Writes nothing but backlog items and priority.md.
import type { OrcaWorkerApi, Disposable } from 'orca/worker'
import { makeLog, type LogEvent } from './log'

export default function activate(orca: OrcaWorkerApi): void {
  const disposables: Disposable[] = []

  // Set up logging through orca.log
  const log = makeLog((line) => orca.log(line))
  log('started')

  // Command: craftar-communication.open
  disposables.push(
    orca.commands.register('craftar-communication.open', async () => {
      return 'Not ready yet.'
    })
  )
}

export function deactivate(): void {
  // Nothing to clean up: state is in memory only
}
