// No test reaches the service by the plugin's two ways out, WebSocket and fetch: src/hygiene.test.ts holds what ships to them.
// Every test file that reaches src/connection.ts imports this one before anything else, and src/no-network.test.ts sees to it. While a test names no server of this computer there is no address. If one forgets, what would dial any other
// host throws here before a name is looked up, and the file fails at its end, since the plugin takes that error for a lost
// connection and goes on.

import { setServiceForTests } from '../src/service'

setServiceForTests('none')

const refused: string[] = []
function only(url: string | URL): void {
  const { hostname, host } = new URL(url)
  if (hostname === '127.0.0.1') return
  refused.push(host)
  throw new Error('a test dialled ' + host)
}

const [Socket, call] = [globalThis.WebSocket, globalThis.fetch]
globalThis.WebSocket = class extends Socket {
  constructor(url: string | URL, protocols?: string | string[]) {
    only(url)
    super(url, protocols)
  }
}
globalThis.fetch = async (input, init) => {
  only(input instanceof Request ? input.url : input)
  return call(input, init)
}

process.on('exit', () => {
  if (!refused.length) return
  console.error('dialled by a test, and refused: ' + refused.join(', '))
  process.exitCode = 1
})
