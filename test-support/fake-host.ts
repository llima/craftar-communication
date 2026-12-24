// Orca's storage and key store, in memory: with their limits, and with failures and stops where a test wants them.
import type { SecretsApi, StorageApi } from 'orca'

export const VALUE_BYTES = 262_144
export const TOTAL_BYTES = 5 * 1024 * 1024

export class HostSays extends Error {
  code: string
  retryAfterMs?: number
  constructor(code: string, retryAfterMs?: number) {
    super('MARKER of the host')
    this.code = code
    this.retryAfterMs = retryAfterMs
  }
}

export function fakeStorage(data = new Map<string, string>()) {
  const w = {
    data,
    /** Each write and delete, by key, in order */
    writes: [] as string[],
    /** Writes and deletes still allowed before the computer stops */
    left: Infinity,
    /** What a call does instead, when it gives something */
    instead: (_: 'get' | 'set' | 'delete' | 'keys', _key: string): Error | null => null,
    /** An error that comes after the write took effect */
    although: (_: 'set' | 'delete', _key: string): Error | null => null,
    /** What a write waits for before it takes effect */
    late: (_: 'set' | 'delete', _key: string): Promise<void> | null => null,
    largest: 0,
    peak: 0,
    most: () => w.peak,
    used: () => [...data].reduce((n, [k, v]) => n + k.length + Buffer.byteLength(v), 0),
  }
  const may = async (method: 'get' | 'set' | 'delete' | 'keys', key = '') => {
    await Promise.resolve()
    const error = w.instead(method, key)
    if (error) throw error
    if (method === 'get' || method === 'keys') return
    if (w.left <= 0) return new Promise<never>(() => {})
    w.left--
    w.writes.push(key)
    await w.late(method, key)
  }
  const then = (method: 'set' | 'delete', key: string) => {
    const error = w.although(method, key)
    if (error) throw error
  }
  const api: StorageApi = {
    async get(key) {
      await may('get', key)
      return data.has(key) ? JSON.parse(data.get(key)!) : null
    },
    async set(key, value) {
      await may('set', key)
      const text = JSON.stringify(value)
      w.largest = Math.max(w.largest, Buffer.byteLength(text))
      if (Buffer.byteLength(text) > VALUE_BYTES) throw new HostSays('invalid_params')
      if (w.used() - Buffer.byteLength(data.get(key) ?? '') + Buffer.byteLength(text) > TOTAL_BYTES) throw new HostSays('action_failed')
      data.set(key, text)
      w.peak = Math.max(w.peak, w.used())
      then('set', key)
    },
    async delete(key) {
      await may('delete', key)
      data.delete(key)
      then('delete', key)
    },
    async keys() {
      await may('keys')
      return [...data.keys()]
    },
    onDidChange: () => ({ dispose() {} }),
  }
  return { ...w, w, api }
}

export function fakeSecrets(data = new Map<string, string>()) {
  const w = {
    data,
    writes: 0,
    deletes: 0,
    protection: 'os-keyring' as 'os-keyring' | 'unavailable',
    fails: false,
    /** What a read gives in place of what is there */
    reads: undefined as string | null | undefined,
    /** What the next write or delete waits for before it takes effect */
    late: null as Promise<void> | null,
    /** What a write keeps in place of what it was given */
    keeps: (value: string) => value,
    /** How many of the next reads fail */
    unread: 0,
    /** How many more writes are taken */
    writesLeft: Infinity,
  }
  const wait = async () => {
    const late = w.late
    w.late = null
    await late
  }
  const api: SecretsApi = {
    async get(key) {
      if (w.fails || w.unread-- > 0) throw new HostSays('action_failed')
      return w.reads !== undefined ? w.reads : (data.get(key) ?? null)
    },
    async set(key, value) {
      w.writes++
      if (w.fails || w.writesLeft-- <= 0) throw new HostSays('action_failed')
      if (value.length > 65_536) throw new HostSays('invalid_params')
      await wait()
      data.set(key, w.keeps(value))
    },
    async delete(key) {
      w.deletes++
      if (w.fails) throw new HostSays('action_failed')
      await wait()
      data.delete(key)
    },
  }
  return { w, api, protection: async () => w.protection }
}
