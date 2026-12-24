// Vector test runner

import { Refused, type Reason } from '../refused'
import { toB64, fromB64, utf8, fromUtf8, readJson, same } from '../bytes'
import { checkName, checkTitle, checkText, checkTime, checkFields } from '../text'
import { seal, open, signKey, boxKey, checkSignPub, checkBoxPub } from '../crypto'
import {
  keyCheck,
  messageKey,
  inviteKeys,
  recoveryKeys,
  wrapForBox,
  openBox,
  aad,
  packKeys,
  unpackKeys
} from '../keys'
import { signPayload, verifyPayload, readPayload } from '../signed'
import {
  writeCode,
  readCode,
  codeHash,
  writeRecovery,
  readRecovery,
  matchesTeam
} from '../codes'
import {
  applyRecord,
  readRecord,
  openInvites,
  type LogState
} from '../log'
import {
  makeEpoch,
  openEpoch,
  openRecovery
} from '../epoch'
import { writeContent, sealMessage, readMessage, checkSent, checkReceived, openMessage, type Content, type MessagePayload } from '../message'
import { readTeamRequest, readOwnerRequest, readClientFrame, readServerFrame, writeFrame, type ClientFrame } from '../frames'
import { signAuth, readAuth, checkAuth, hostOf, type Auth } from '../auth'
import { FRAME_BYTES } from '../limits'

export type Case = { file: string; name: string; run(): Promise<void> }

type VectorCase = {
  name: string
  op: string
  in: Record<string, unknown>
  out?: Record<string, unknown>
  refuse?: Reason
  at?: number      // chain: the place of the record refused
  n?: number       // frames: the n that the refusal carries
  where?: string   // head_ahead: signed or unsigned
}

type VectorFile = {
  actors?: Record<string, unknown>
  states?: Record<string, unknown>   // message.json, frames.json: a name in `state` is one of these
  records?: unknown[]   // log.json: a number in a chain is a place here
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
    const bytes = utf8(part)
    return toB64(bytes)
  }

  const result: Record<string, unknown> = {}
  for (const [k, val] of Object.entries(obj)) {
    result[k] = expandValue(val)
  }
  return result
}

// the place in its chain of a record that was refused
const refusedAt = new WeakMap<Refused, number>()

function deepFreeze<T>(v: T): T {
  if (v !== null && typeof v === 'object') {
    Object.freeze(v)
    Object.values(v).forEach(deepFreeze)
  }
  return v
}

// the same JSON whatever the order of the fields
function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted)
  if (v === null || typeof v !== 'object') return v
  return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)]))
}

async function largeEpoch(persons: number, machines: number, epochs: number): Promise<unknown> {
  const bytes = (kind: number, n: number, length: number) => {
    const b = new Uint8Array(length)
    b.set([kind, n >> 8, n & 255])
    return b
  }
  const id = (kind: number, n: number) => toB64(bytes(kind, n, 16))
  const signer = await signKey(bytes(9, 0, 32))
  const rows: LogState['machines'] = []
  for (let n = 0; n < machines; n++) {
    const box = await boxKey(bytes(3, n, 32))
    rows.push({ id: id(2, n), person: id(1, n % persons), label: 'Computer', sign: n === 0 ? signer.pub : `key ${n}`, box: box.pub, invite: null, from: 1, to: null })
  }
  const recovery = await boxKey(bytes(4, 0, 32))
  const zeros = toB64(new Uint8Array(32))
  const state: LogState = {
    team: zeros, teamName: 'Acme', seq: epochs, hash: zeros, retentionDays: 365, deleted: false,
    recoveryKeys: { sign: 'recovery sign', box: recovery.pub },
    epochs: Array.from({ length: epochs }, (_, i) => ({ number: i + 1, seq: i + 1, check: zeros })),
    persons: Array.from({ length: persons }, (_, n) => ({ id: id(1, n), name: 'Acme', role: 'owner' as const, from: 1, to: null })),
    machines: rows, invites: [], usedKeys: []
  }
  let drawn = 0
  const epoch = await makeEpoch({
    team: zeros, number: epochs + 1, key: bytes(5, 0, 32), keys: Array.from({ length: epochs }, () => null),
    machines: rows, recoveryBox: recovery.pub, random: n => bytes(6, drawn++, n)
  })
  const record = await signPayload('log', signer, { v: 1, type: 'rekey', team: zeros, seq: epochs + 1, prev: zeros, at: '2026-01-05T10:00:00Z', by: id(2, 0), epoch })
  const after = await applyRecord(state, record)
  const frame = JSON.stringify({ type: 'append', ref: 'x'.repeat(64), record })
  return { accepted: after.state.epochs.length === epochs + 1, fits: utf8(frame).length < FRAME_BYTES }
}

async function runOp(op: string, input: Record<string, unknown>): Promise<unknown> {
  switch (op) {
    case 'b64': {
      const text = input['text'] as string
      const length = input['length'] as number | undefined
      const bytes = fromB64(text, length)
      return Promise.resolve({ text: toB64(bytes) })
    }
    case 'same':
      return { same: same(fromB64(input['one']), fromB64(input['other'])) }
    case 'name': {
      const value = input['value']
      return Promise.resolve({ value: checkName(value) })
    }
    case 'title': {
      const value = input['value']
      return Promise.resolve({ value: checkTitle(value) })
    }
    case 'text': {
      const value = input['value']
      return Promise.resolve({ value: checkText(value) })
    }
    case 'time': {
      const value = input['value']
      return Promise.resolve({ value: checkTime(value) })
    }
    case 'fields': {
      const value = input['value']
      const required = input['required'] as string[]
      const optional = input['optional'] as string[]
      checkFields(value, required, optional)
      return Promise.resolve({})
    }
    case 'utf8': {
      const bytes = fromB64(input['bytes'])
      const text = fromUtf8(bytes)
      return Promise.resolve({ text })
    }
    case 'json': {
      const text = input['text'] as string
      const bytes = utf8(text)
      readJson(bytes)
      return Promise.resolve({})
    }
    case 'aad': {
      const kind = input['kind'] as string
      let text: string
      if (kind === 'machine') {
        text = aad.machine(
          input['team'] as string,
          input['epoch'] as number,
          input['machine'] as string
        )
      } else if (kind === 'recovery') {
        text = aad.recovery(input['team'] as string, input['epoch'] as number)
      } else if (kind === 'invite') {
        text = aad.invite(
          input['team'] as string,
          input['invite'] as string,
          input['epoch'] as number
        )
      } else if (kind === 'message') {
        text = aad.message({
          team: input['team'] as string,
          id: input['id'] as string,
          conversation: input['conversation'] as string,
          from: input['from'] as { person: string; machine: string },
          to: input['to'] as string,
          epoch: input['epoch'] as number
        })
      } else {
        throw new Error(`unknown aad kind: ${kind}`)
      }
      return Promise.resolve({ text })
    }
    case 'keyCheck': {
      const key = fromB64(input['key'] as string)
      const epoch = input['epoch'] as number
      return keyCheck(key, epoch).then(check => ({ check }))
    }
    case 'messageKey': {
      const key = fromB64(input['key'] as string)
      const id = input['id'] as string
      return messageKey(key, id).then(k => ({ key: toB64(k) }))
    }
    case 'inviteKeys': {
      const secret = fromB64(input['secret'] as string)
      const team = input['team'] as string
      return inviteKeys(secret, team).then(ik => ({
        sign: ik.sign.pub,
        wrap: toB64(ik.wrap)
      }))
    }
    case 'recoveryKeys': {
      const first20 = fromB64(input['first20'] as string)
      return recoveryKeys(first20).then(rk => ({
        sign: rk.sign.pub,
        box: rk.box.pub
      }))
    }
    case 'seal': {
      const key = fromB64(input['key'] as string)
      const nonce = fromB64(input['nonce'] as string)
      const plain = fromB64(input['plain'] as string)
      const aadStr = input['aad'] as string
      return seal(key, nonce, plain, aadStr).then(ct => ({ ct: toB64(ct) }))
    }
    case 'open': {
      const key = fromB64(input['key'] as string)
      const nonce = fromB64(input['nonce'] as string)
      const ct = fromB64(input['ct'] as string)
      const aadStr = input['aad'] as string
      return open(key, nonce, ct, aadStr).then(plain => ({ plain: toB64(plain) }))
    }
    case 'wrapBox': {
      const to = input['to'] as string
      const plain = fromB64(input['plain'] as string)
      const aadStr = input['aad'] as string
      const eph = fromB64(input['eph'] as string)
      const nonce = fromB64(input['nonce'] as string)
      return wrapForBox(to, plain, aadStr, eph, nonce).then(wrap => ({ wrap }))
    }
    case 'openBox': {
      const secret = fromB64(input['secret'] as string)
      const wrap = input['wrap'] as { eph: string; nonce: string; ct: string }
      const aadStr = input['aad'] as string
      return boxKey(secret).then(bk => openBox(bk, wrap, aadStr)).then(plain => ({
        plain: toB64(plain)
      }))
    }
    case 'unpackKeys': {
      const list = fromB64(input['list'] as string)
      const checks = input['checks'] as string[]
      return unpackKeys(list, checks).then(keys => ({
        keys: keys.map(k => (k ? toB64(k) : null))
      }))
    }
    case 'signPayload': {
      const kind = input['kind'] as 'log' | 'message' | 'auth'
      const seed = fromB64(input['seed'] as string)
      const payload = input['payload']
      return signKey(seed).then(sk => signPayload(kind, sk, payload)).then(signed => ({
        signed
      }))
    }
    case 'verifyPayload': {
      const kind = input['kind'] as 'log' | 'message' | 'auth'
      const pub = input['pub'] as string
      const signed = input['signed'] as { payload: string; sig: string }
      return verifyPayload(kind, pub, signed).then(() => ({}))
    }
    case 'readPayload': {
      const signed = input['signed']
      readPayload(signed)
      return Promise.resolve({})
    }
    case 'signPub': {
      const pub = input['pub'] as string
      checkSignPub(pub)
      return Promise.resolve({})
    }
    case 'boxPub': {
      const pub = input['pub'] as string
      return checkBoxPub(pub).then(() => ({}))
    }
    case 'writeCode': {
      const kind = input['kind'] as 'team' | 'owner' | 'invite' | 'machine'
      const secret = fromB64(input['secret'] as string)
      if (kind === 'team' || kind === 'owner') {
        return writeCode({ kind, secret }).then(code => ({ code }))
      } else {
        const team = input['team'] as string
        const invite = input['invite'] as string
        return writeCode({ kind, team, invite, secret }).then(code => ({ code }))
      }
    }
    case 'readCode': {
      const code = input['code'] as string
      return readCode(code).then(c => {
        if (c.kind === 'team' || c.kind === 'owner') {
          return { kind: c.kind, secret: toB64(c.secret) }
        } else {
          const cc = c as { kind: 'invite' | 'machine'; team: string; invite: string; secret: import('../bytes').Bytes }
          return { kind: cc.kind, team: cc.team, invite: cc.invite, secret: toB64(cc.secret) }
        }
      })
    }
    case 'codeHash': {
      const secret = fromB64(input['secret'] as string)
      return codeHash(secret).then(hash => ({ hash }))
    }
    case 'writeRecovery': {
      const first20 = fromB64(input['first20'] as string)
      const team = input['team'] as string
      return Promise.resolve({ code: writeRecovery(first20, team) })
    }
    case 'readRecovery': {
      const code = input['code'] as string
      const result = readRecovery(code)
      return Promise.resolve({ first20: toB64(result.first20), teamStart: toB64(result.teamStart) })
    }
    case 'matchesTeam': {
      const teamStart = fromB64(input['teamStart'] as string)
      const team = input['team'] as string
      return Promise.resolve({ matches: matchesTeam(teamStart, team) })
    }
    case 'chain': {
      const records = input['records'] as unknown[]
      let state: LogState | null = null
      for (const [i, r] of records.entries()) {
        try {
          const before: LogState | null = state && deepFreeze(state)   // applyRecord never changes the state it is given
          state = (await applyRecord(before, r)).state
        } catch (e) {
          if (e instanceof Refused) refusedAt.set(e, i + 1)
          throw e
        }
      }
      return { state }
    }
    case 'readRecord': {
      const { record, hash, bytes } = await readRecord(input['record'])
      return { record, hash, bytes: toB64(bytes) }
    }
    case 'makeEpoch': {
      const team = input['team'] as string
      const number = input['number'] as number
      const key = fromB64(input['key'] as string)
      const keys = (input['keys'] as (string | null)[]).map(k => k ? fromB64(k) : null)
      const machines = input['machines'] as { id: string; box: string }[]
      const recoveryBox = input['recoveryBox'] as string
      const randomBytes = fromB64(input['random'] as string)
      let offset = 0
      const random = (n: number) => {
        const result = randomBytes.slice(offset, offset + n)
        offset += n
        return result
      }
      const epoch = await makeEpoch({ team, number, key, keys, machines, recoveryBox, random })
      return Promise.resolve({ epoch })
    }
    case 'openEpoch': {
      const boxSecret = fromB64(input['box'] as string)
      const machine = input['machine'] as string
      const team = input['team'] as string
      const epoch = input['epoch'] as Parameters<typeof openEpoch>[3]
      const own = await boxKey(boxSecret)
      const result = await openEpoch(own, machine, team, epoch)
      return Promise.resolve({ key: result ? toB64(result) : null })
    }
    case 'openRecovery': {
      const first20 = fromB64(input['first20'] as string)
      const team = input['team'] as string
      const epoch = input['epoch'] as Parameters<typeof openRecovery>[2]
      const checks = input['checks'] as string[]
      const keys = await openRecovery(first20, team, epoch, checks)
      return Promise.resolve({ keys: keys.map(k => k ? toB64(k) : null) })
    }
    case 'openInvites': {
      const state = input['state'] as LogState
      const invites = openInvites(state)
      return Promise.resolve({ invites })
    }
    case 'largeEpoch':
      return largeEpoch(input['persons'] as number, input['machines'] as number, input['epochs'] as number)
    case 'writeContent':
      return { text: fromUtf8(writeContent(input['content'] as Content)) }
    case 'sealMessage': {
      const key = await signKey(fromB64(input['seed'], 32))
      const header = input['header'] as Omit<MessagePayload, 'v' | 'nonce' | 'ct'>
      return { signed: await sealMessage(header, input['content'] as Content, fromB64(input['key'], 32), key, fromB64(input['nonce'], 12)) }
    }
    case 'largestMessage': {
      const key = await signKey(fromB64(input['seed'], 32))
      const team = fromB64(input['key'], 32)
      const ct: number[] = []
      const opened: boolean[] = []
      for (const content of input['contents'] as Content[]) {
        const signed = await sealMessage(input['header'] as Omit<MessagePayload, 'v' | 'nonce' | 'ct'>, content, team, key, fromB64(input['nonce'], 12))
        const message = readMessage(signed)
        ct.push(fromB64(message.ct).length)
        const back = await openMessage(message, team)
        opened.push(back.text === content.text && back.title === content.title)
      }
      return { ct, opened }
    }
    case 'checkSent':
    case 'checkReceived': {
      const { state, hashes } = input['state'] as { state: LogState; hashes: string[] }
      const hashAt = (seq: number) => hashes[seq - 1]
      const message = op === 'checkSent'
        ? await checkSent(deepFreeze(state), input['message'], hashAt)
        : await checkReceived(deepFreeze(state), input['me'] as string, input['message'], hashAt)
      return { message }
    }
    case 'openMessage':
      return { content: await openMessage(input['message'] as MessagePayload, input['key'] === null ? null : fromB64(input['key'], 32)) }
    case 'readClientFrame':
      return { frame: readClientFrame(input['text'] as string) }
    case 'readServerFrame':
      return { frame: readServerFrame(input['text'] as string) }
    case 'readTeamRequest':
      return { body: readTeamRequest(input['text'] as string) }
    case 'readOwnerRequest':
      return { body: readOwnerRequest(input['text'] as string) }
    case 'writeFrame':
      return { text: writeFrame(input['frame'] as ClientFrame) }
    case 'signAuth':
      return { signed: await signAuth(input['auth'] as Auth, await signKey(fromB64(input['seed'], 32))) }
    case 'readAuth':
      return { auth: readAuth(input['signed']) }
    case 'checkAuth':
      return checkAuth(deepFreeze(input['state'] as LogState), input['signed'])
    case 'hostOf':
      return { host: hostOf(input['url'] as string) }
    default:
      throw new Error(`unknown op: ${op}`)
  }
}

export function cases(load: (file: string) => unknown): Case[] {
  const result: Case[] = []

  const files = ['encoding.json', 'keys.json', 'codes.json', 'log.json', 'message.json', 'frames.json']
  for (const file of files) {
    const data = load(file) as VectorFile
    for (const c of data.cases) {
      result.push({
        file,
        name: c.name,
        async run() {
          const input = expandValue(c.in) as Record<string, unknown>
          if (typeof input['state'] === 'string') input['state'] = structuredClone(data.states![input['state']])
          if (c.op === 'chain') {
            input['records'] = (input['records'] as unknown[]).map(r => (typeof r === 'number' ? data.records![r] : r))
          }
          if (c.refuse !== undefined) {
            try {
              await runOp(c.op, input)
              throw new Error(`expected Refused with reason ${c.refuse}`)
            } catch (e) {
              if (e instanceof Refused) {
                if (e.reason !== c.refuse) {
                  throw new Error(`expected ${c.refuse}, got ${e.reason}`)
                }
                if (e.n !== c.n) throw new Error(`expected n ${c.n}, got ${e.n}`)
                if (c.where !== undefined && e.where !== c.where) throw new Error(`expected where ${c.where}, got ${e.where}`)
                if (refusedAt.get(e) !== c.at) {
                  throw new Error(`expected the refusal at ${c.at}, got ${refusedAt.get(e)}`)
                }
              } else {
                throw e
              }
            }
          } else {
            const got = await runOp(c.op, input)
            const expected = expandValue(c.out) as Record<string, unknown>
            // a message too long to write twice in the file: what was sent is what must come back
            if (expected?.['message'] === null) expected['message'] = JSON.parse(fromUtf8(fromB64((input['message'] as { payload: string }).payload)))
            if (JSON.stringify(sorted(got)) !== JSON.stringify(sorted(expected))) {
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
