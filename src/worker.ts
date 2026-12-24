// Craftar Communication's worker. Part 1 registers the command only.
import type { OrcaWorkerApi } from 'orca/worker'
import { makeLog } from './log'

export default function activate(orca: OrcaWorkerApi): void {
  // Set up logging through orca.log
  const log = makeLog((line) => orca.log(line))
  log('started')

  // Command: craftar-communication.open
  orca.commands.register('craftar-communication.open', async () => {
    return 'Not ready yet.'
  })
}

export function deactivate(): void {
  // Nothing to clean up: state is in memory only
}
