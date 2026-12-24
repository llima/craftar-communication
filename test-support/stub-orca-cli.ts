// A stub of Orca's CLI for tests: a /bin/sh script that records arguments and returns canned
// JSON responses. No test reaches the real Orca.
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './tmp'

export interface OrcaCliStub {
  bin: string
  calls(): string[][]
  env(): Record<string, string>[]
}

export interface StubOptions {
  /** The answer to the send command (orchestration send). */
  send?: unknown
  /** Exit code (default 0). */
  exit?: number
  /** Delay in milliseconds before responding. */
  delayMs?: number
}

const defaultSend = { id: 'x', ok: true, result: {} }

/**
 * Creates a stub orca-ide script.
 * For call number k it writes args-k with printf '%s\0' "$#" "$@"
 * and env-k with /usr/bin/env -0, so an argument with a newline or none stays whole.
 */
export function stubOrcaCli(opts: StubOptions = {}): OrcaCliStub {
  const dir = tempDir('craftar-communication-cli-')
  const send = opts.send ?? defaultSend
  const exitCode = opts.exit ?? 0
  const delay = opts.delayMs ?? 0

  writeFileSync(join(dir, 'send.json'), JSON.stringify(send))

  const q = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`
  const script = [
    '#!/bin/sh',
    // Increment call counter
    `counter_file=${q(join(dir, 'counter'))}`,
    'if [ -f "$counter_file" ]; then',
    '  k=$(cat "$counter_file")',
    'else',
    '  k=0',
    'fi',
    'k=$((k + 1))',
    'echo "$k" > "$counter_file"',
    // Record args: printf '%s\0' "$#" "$@"
    `printf '%s\\0' "$#" "$@" > ${q(join(dir, 'args-'))}$k`,
    // Record env: /usr/bin/env -0
    `/usr/bin/env -0 > ${q(join(dir, 'env-'))}$k`,
    // Delay if requested
    delay > 0 ? `sleep ${(delay / 1000).toFixed(3)}` : '',
    // Return the canned response
    `if [ $exitCode -ne 0 ]; then`,
    `  exit ${exitCode}`,
    'fi',
    `/bin/cat ${q(join(dir, 'send.json'))}`,
    '',
  ].filter(Boolean).join('\n').replace('$exitCode', String(exitCode))

  const bin = join(dir, 'orca-ide')
  writeFileSync(bin, script)
  chmodSync(bin, 0o755)

  return {
    bin,
    calls: () => {
      const result: string[][] = []
      let k = 1
      while (existsSync(join(dir, `args-${k}`))) {
        const data = readFileSync(join(dir, `args-${k}`))
        // Split by null bytes, first element is argc, rest are args
        const parts = data.toString('utf8').split('\0')
        // Remove trailing empty string from final null byte
        if (parts.length > 0 && parts[parts.length - 1] === '') {
          parts.pop()
        }
        // Skip the argc (first element)
        result.push(parts.slice(1))
        k++
      }
      return result
    },
    env: () => {
      const result: Record<string, string>[] = []
      let k = 1
      while (existsSync(join(dir, `env-${k}`))) {
        const data = readFileSync(join(dir, `env-${k}`), 'utf8')
        const env: Record<string, string> = {}
        // Split by null bytes, each entry is KEY=value
        for (const entry of data.split('\0')) {
          if (!entry) continue
          const eq = entry.indexOf('=')
          if (eq > 0) {
            env[entry.slice(0, eq)] = entry.slice(eq + 1)
          }
        }
        result.push(env)
        k++
      }
      return result
    },
  }
}
