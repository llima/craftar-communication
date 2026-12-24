// Connection authentication

import { type SignKey } from './crypto'
import { type Signed } from './signed'

export type Auth = {
  v: number
  nonce: string
  team: string
  host: string
  role: 'machine' | 'invite' | 'recovery'
  id?: string
  code?: string
}

export async function signAuth(a: Auth, key: SignKey): Promise<Signed> {
  throw new Error('not built')
}

export function readAuth(s: unknown): Auth {
  throw new Error('not built')
}

export function hostOf(url: string): string {
  throw new Error('not built')
}
