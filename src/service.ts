// The one address the plugin reaches (Spec 69 section 9), the user's choice of 2026-12-28. It is no setting, and no code changes it.

export const SERVICE: string = 'wss://relay.craftar.dev'

let forTests: string | null = null

/** `null` while there is no address: nothing is ever dialled. Only a test has none. */
export function service(): string | null {
  return forTests === 'none' ? null : forTests ?? SERVICE
}

/** A server of the same computer, or `'none'` for no address, and no other. `null` is the real one. */
export function setServiceForTests(url: string | null): void {
  if (url !== null && url !== 'none' && !/^ws:\/\/127\.0\.0\.1:\d{1,5}$/.test(url)) throw new Error('not an address for tests')
  forTests = url
}
