// Vector test runner

import { Refused, type Reason } from '../refused'
import { toB64, fromB64, fromUtf8, readJson } from '../bytes'
import { checkName, checkTitle, checkText, checkTime, checkFields } from '../text'

export type Case = { file: string; name: string; run(): Promise<void> }

type VectorCase = {
  name: string
  op: string
  in: Record<string, unknown>
  out?: Record<string, unknown>
  refuse?: Reason
}

type VectorFile = {
  actors?: Record<string, unknown>
  cases: VectorCase[]
}

function expandValue(v: unknown): unknown {
  if (v === null || typeof v !== 'object') return v
  if (Array.isArray(v)) return v.map(expandValue)

  const obj = v as Record<string, unknown>
  if ('$repeat' in obj) {
    const [text, count] = obj['$repeat'] as [unknown, number]
    const expanded = expandValue(text) as string
    return expanded.repeat(count)
  }
  if ('$concat' in obj) {
    const parts = obj['$concat'] as unknown[]
    return parts.map(expandValue).join('')
  }
  if ('$b64' in obj) {
    const part = expandValue(obj['$b64']) as string
    const bytes = new TextEncoder().encode(part)
    return toB64(bytes)
  }

  const result: Record<string, unknown> = {}
  for (const [k, val] of Object.entries(obj)) {
    result[k] = expandValue(val)
  }
  return result
}

function runOp(op: string, input: Record<string, unknown>): unknown {
  switch (op) {
    case 'b64': {
      const text = input['text'] as string
      const length = input['length'] as number | undefined
      const bytes = fromB64(text, length)
      return { text: toB64(bytes) }
    }
    case 'name': {
      const value = input['value']
      return { value: checkName(value) }
    }
    case 'title': {
      const value = input['value']
      return { value: checkTitle(value) }
    }
    case 'text': {
      const value = input['value']
      return { value: checkText(value) }
    }
    case 'time': {
      const value = input['value']
      return { value: checkTime(value) }
    }
    case 'fields': {
      const value = input['value']
      const required = input['required'] as string[]
      const optional = input['optional'] as string[]
      checkFields(value, required, optional)
      return {}
    }
    case 'utf8': {
      const bytes = fromB64(input['bytes'])
      const text = fromUtf8(bytes)
      return { text }
    }
    case 'json': {
      const text = input['text'] as string
      const bytes = new TextEncoder().encode(text)
      readJson(bytes)
      return {}
    }
    default:
      throw new Error(`unknown op: ${op}`)
  }
}

export function cases(load: (file: string) => unknown): Case[] {
  const result: Case[] = []

  const files = ['encoding.json']
  for (const file of files) {
    const data = load(file) as VectorFile
    for (const c of data.cases) {
      result.push({
        file,
        name: c.name,
        async run() {
          const input = expandValue(c.in) as Record<string, unknown>
          if (c.refuse !== undefined) {
            try {
              runOp(c.op, input)
              throw new Error(`expected Refused with reason ${c.refuse}`)
            } catch (e) {
              if (e instanceof Refused) {
                if (e.reason !== c.refuse) {
                  throw new Error(`expected ${c.refuse}, got ${e.reason}`)
                }
              } else {
                throw e
              }
            }
          } else {
            const got = runOp(c.op, input)
            const expected = expandValue(c.out)
            if (JSON.stringify(got) !== JSON.stringify(expected)) {
              throw new Error(
                `mismatch:\n  got: ${JSON.stringify(got)}\n  expected: ${JSON.stringify(expected)}`
              )
            }
          }
        },
      })
    }
  }

  return result
}
