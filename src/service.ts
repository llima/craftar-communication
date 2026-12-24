// The one address the plugin reaches (Spec 69 section 9). The user has not chosen it yet, so this one can never exist.

export const SERVICE: string = 'wss://craftar-communication.invalid'

let forTests: string | null = null

/** `null` while there is no address: nothing is ever dialled */
export function service(): string | null {
  return forTests ?? (/\.invalid\.?$/.test(SERVICE) ? null : SERVICE)
}

/** A server of the same computer, for a test, and no other */
export function setServiceForTests(url: string | null): void {
  if (url !== null && !/^ws:\/\/127\.0\.0\.1:\d{1,5}$/.test(url)) throw new Error('not an address for tests')
  forTests = url
}
