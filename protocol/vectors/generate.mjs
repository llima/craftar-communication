// Independent second implementation using node:crypto only
// Never imports any file from protocol/
// Run twice: same bytes. --check: writes nothing, exits 1 naming the first file that differs.

import { createHash, createHmac, createCipheriv, createDecipheriv, sign, verify, diffieHellman, createPrivateKey, createPublicKey } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const thisDir = dirname(fileURLToPath(import.meta.url))
const checkMode = process.argv.includes('--check')

const PREFIX = 'craftar-communication/v1/'

// base64url encoding/decoding
function toB64(buf) {
  return buf.toString('base64url')
}

function fromB64(s) {
  return Buffer.from(s, 'base64url')
}

// SHA-256
function sha256(data) {
  return createHash('sha256').update(data).digest()
}

// HKDF-SHA256 with 32 byte output
function hkdf(ikm, salt, info) {
  const fullInfo = PREFIX + info
  // Extract
  const prk = createHmac('sha256', salt.length ? salt : Buffer.alloc(32)).update(ikm).digest()
  // Expand (1 round for 32 bytes)
  const t = createHmac('sha256', prk).update(Buffer.concat([Buffer.from(fullInfo), Buffer.from([1])])).digest()
  return t
}

// AES-256-GCM seal
function seal(key, nonce, plain, aad) {
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from(aad))
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([encrypted, tag])
}

// AES-256-GCM open
function open(key, nonce, ct, aad) {
  if (ct.length < 16) return null
  const tag = ct.slice(-16)
  const encrypted = ct.slice(0, -16)
  const decipher = createDecipheriv('aes-256-gcm', key, nonce)
  decipher.setAAD(Buffer.from(aad))
  decipher.setAuthTag(tag)
  try {
    return Buffer.concat([decipher.update(encrypted), decipher.final()])
  } catch {
    return null
  }
}

// Ed25519 key from seed (32 bytes)
function ed25519FromSeed(seed) {
  // PKCS#8 prefix for Ed25519 private key
  const pkcs8Prefix = Buffer.from('302e020100300506032b657004220420', 'hex')
  const pkcs8 = Buffer.concat([pkcs8Prefix, seed])
  const privateKey = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' })
  const publicKey = createPublicKey(privateKey)
  const pubRaw = publicKey.export({ type: 'spki', format: 'der' }).slice(-32)
  return { privateKey, pub: toB64(pubRaw) }
}

// X25519 key from secret (32 bytes)
function x25519FromSecret(secret) {
  const pkcs8Prefix = Buffer.from('302e020100300506032b656e04220420', 'hex')
  const pkcs8 = Buffer.concat([pkcs8Prefix, secret])
  const privateKey = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' })
  const publicKey = createPublicKey(privateKey)
  const pubRaw = publicKey.export({ type: 'spki', format: 'der' }).slice(-32)
  return { privateKey, pub: toB64(pubRaw) }
}

// Ed25519 sign
function ed25519Sign(privateKey, data) {
  return sign(null, data, privateKey)
}

// Ed25519 verify
function ed25519Verify(pubB64, sig, data) {
  const pubRaw = fromB64(pubB64)
  // SPKI prefix for Ed25519 public key
  const spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex')
  const spki = Buffer.concat([spkiPrefix, pubRaw])
  try {
    const publicKey = createPublicKey({ key: spki, format: 'der', type: 'spki' })
    return verify(null, data, publicKey, sig)
  } catch {
    return false
  }
}

// X25519 ECDH
function x25519Agree(ownPrivate, theirPubB64) {
  const theirPubRaw = fromB64(theirPubB64)
  const spkiPrefix = Buffer.from('302a300506032b656e032100', 'hex')
  const spki = Buffer.concat([spkiPrefix, theirPubRaw])
  const theirPublic = createPublicKey({ key: spki, format: 'der', type: 'spki' })
  return diffieHellman({ privateKey: ownPrivate, publicKey: theirPublic })
}

// Fixed seed from label
function seedFrom(label) {
  return sha256(Buffer.from('acme ' + label))
}

// Generate actors
function makeActors() {
  const labels = ['alice', 'bob', 'carol']
  const actors = {}
  for (const label of labels) {
    const id = toB64(sha256(Buffer.from('acme ' + label)).slice(0, 16))
    const signSeed = sha256(Buffer.from('acme ' + label + ' sign'))
    const boxSecret = sha256(Buffer.from('acme ' + label + ' box'))
    actors[label] = { id, sign: toB64(signSeed), box: toB64(boxSecret) }
  }
  return actors
}

// Associated data builders
function aadMachine(team, epoch, machine) {
  return `${PREFIX}machine-wrap\n${team}\n${epoch}\n${machine}`
}

function aadRecovery(team, epoch) {
  return `${PREFIX}recovery-wrap\n${team}\n${epoch}`
}

function aadInvite(team, invite, epoch) {
  return `${PREFIX}invite-wrap\n${team}\n${invite}\n${epoch}`
}

function aadMessage(header) {
  return `${PREFIX}message\n${header.team}\n${header.id}\n${header.conversation}\n${header.from.person}\n${header.from.machine}\n${header.to}\n${header.epoch}`
}

// Key derivations
function keyCheck(k, epoch) {
  const salt = Buffer.from(String(epoch))
  return toB64(hkdf(k, salt, 'key-check'))
}

function messageKey(k, id) {
  const salt = fromB64(id)
  return hkdf(k, salt, 'message')
}

function inviteKeys(secret, team) {
  const salt = fromB64(team)
  const signSeed = hkdf(secret, salt, 'invite-sign')
  const wrapKey = hkdf(secret, salt, 'invite-wrap')
  const { pub } = ed25519FromSeed(signSeed)
  return { sign: pub, signSeed: toB64(signSeed), wrap: toB64(wrapKey) }
}

function recoveryKeys(first20) {
  const signSeed = hkdf(first20, Buffer.alloc(0), 'recovery-sign')
  const boxSecret = hkdf(first20, Buffer.alloc(0), 'recovery-box')
  const { pub: signPub } = ed25519FromSeed(signSeed)
  const { pub: boxPub } = x25519FromSecret(boxSecret)
  return { sign: signPub, signSeed: toB64(signSeed), box: boxPub, boxSecret: toB64(boxSecret) }
}

// Wrap for a public box key
function wrapForBox(to, plain, aad, ephSecret, nonce) {
  const eph = x25519FromSecret(ephSecret)
  const shared = x25519Agree(eph.privateKey, to)
  // Check for all zero shared secret
  if (shared.every(b => b === 0)) {
    return { error: 'zero' }
  }
  const salt = Buffer.concat([fromB64(eph.pub), fromB64(to)])
  const wrapKey = hkdf(shared, salt, 'box-wrap')
  const ct = seal(wrapKey, nonce, plain, aad)
  return { eph: eph.pub, nonce: toB64(nonce), ct: toB64(ct) }
}

// Open a box wrap
function openBox(boxSecret, wrap, aad) {
  const own = x25519FromSecret(fromB64(boxSecret))
  const shared = x25519Agree(own.privateKey, wrap.eph)
  if (shared.every(b => b === 0)) {
    return null
  }
  const salt = Buffer.concat([fromB64(wrap.eph), fromB64(own.pub)])
  const wrapKey = hkdf(shared, salt, 'box-wrap')
  return open(wrapKey, fromB64(wrap.nonce), fromB64(wrap.ct), aad)
}

// Pack keys: K(1..n) with zeros for holes
function packKeys(keys) {
  const parts = []
  for (const k of keys) {
    parts.push(k ? k : Buffer.alloc(32))
  }
  return Buffer.concat(parts)
}

// Unpack keys with check validation
function unpackKeys(buf, checks) {
  const keys = []
  for (let i = 0; i < checks.length; i++) {
    const k = buf.slice(i * 32, (i + 1) * 32)
    if (k.every(b => b === 0)) {
      keys.push(null)
    } else {
      const check = keyCheck(k, i + 1)
      if (check === checks[i]) {
        keys.push(toB64(k))
      } else {
        keys.push(null)
      }
    }
  }
  return keys
}

// Sign a payload
function signPayload(kind, seed, payload) {
  const payloadBytes = Buffer.from(JSON.stringify(payload))
  const payloadB64 = toB64(payloadBytes)
  const data = Buffer.from(`${PREFIX}${kind}\n${payloadBytes}`)
  const { privateKey, pub } = ed25519FromSeed(fromB64(seed))
  const sig = ed25519Sign(privateKey, data)
  return { payload: payloadB64, sig: toB64(sig), pub }
}

// Generate keys.json
function generateKeysJson() {
  const actors = makeActors()
  const cases = []

  // Test values
  const teamKey1 = seedFrom('team-key-1')
  const teamKey2 = seedFrom('team-key-2')
  const teamKey3 = seedFrom('team-key-3')
  const teamId = toB64(sha256(Buffer.from('acme genesis')).slice(0, 32))
  const machineId = actors.alice.id
  const inviteId = toB64(sha256(Buffer.from('acme invite')).slice(0, 16))
  const messageId = toB64(sha256(Buffer.from('acme message')).slice(0, 16))
  const conversationId = toB64(sha256(Buffer.from('acme conversation')).slice(0, 16))
  const inviteSecret = seedFrom('invite-secret')
  const recoveryFirst20 = seedFrom('recovery').slice(0, 20)

  // aad builders
  cases.push({ name: 'aad machine', op: 'aad', in: { kind: 'machine', team: teamId, epoch: 1, machine: machineId }, out: { text: aadMachine(teamId, 1, machineId) } })
  cases.push({ name: 'aad recovery', op: 'aad', in: { kind: 'recovery', team: teamId, epoch: 1 }, out: { text: aadRecovery(teamId, 1) } })
  cases.push({ name: 'aad invite', op: 'aad', in: { kind: 'invite', team: teamId, invite: inviteId, epoch: 1 }, out: { text: aadInvite(teamId, inviteId, 1) } })
  const msgHeader = { team: teamId, id: messageId, conversation: conversationId, from: { person: actors.alice.id, machine: machineId }, to: actors.bob.id, epoch: 1 }
  cases.push({ name: 'aad message', op: 'aad', in: { kind: 'message', ...msgHeader }, out: { text: aadMessage(msgHeader) } })

  // aad with genesis
  cases.push({ name: 'aad machine genesis', op: 'aad', in: { kind: 'machine', team: 'genesis', epoch: 1, machine: machineId }, out: { text: aadMachine('genesis', 1, machineId) } })
  cases.push({ name: 'aad recovery genesis', op: 'aad', in: { kind: 'recovery', team: 'genesis', epoch: 1 }, out: { text: aadRecovery('genesis', 1) } })

  // keyCheck
  cases.push({ name: 'keyCheck epoch 1', op: 'keyCheck', in: { key: toB64(teamKey1), epoch: 1 }, out: { check: keyCheck(teamKey1, 1) } })
  cases.push({ name: 'keyCheck epoch 2', op: 'keyCheck', in: { key: toB64(teamKey2), epoch: 2 }, out: { check: keyCheck(teamKey2, 2) } })

  // messageKey
  cases.push({ name: 'messageKey', op: 'messageKey', in: { key: toB64(teamKey1), id: messageId }, out: { key: toB64(messageKey(teamKey1, messageId)) } })

  // inviteKeys
  const ik = inviteKeys(inviteSecret, teamId)
  cases.push({ name: 'inviteKeys', op: 'inviteKeys', in: { secret: toB64(inviteSecret), team: teamId }, out: { sign: ik.sign, wrap: ik.wrap } })

  // recoveryKeys
  const rk = recoveryKeys(recoveryFirst20)
  cases.push({ name: 'recoveryKeys', op: 'recoveryKeys', in: { first20: toB64(recoveryFirst20) }, out: { sign: rk.sign, box: rk.box } })

  // seal/open
  const plainText = Buffer.from('test plaintext')
  const aad = 'test aad'
  const sealNonce = seedFrom('seal-nonce').slice(0, 12)
  const ct = seal(teamKey1, sealNonce, plainText, aad)
  cases.push({ name: 'seal', op: 'seal', in: { key: toB64(teamKey1), nonce: toB64(sealNonce), plain: toB64(plainText), aad }, out: { ct: toB64(ct) } })
  cases.push({ name: 'open', op: 'open', in: { key: toB64(teamKey1), nonce: toB64(sealNonce), ct: toB64(ct), aad }, out: { plain: toB64(plainText) } })

  // wrapForBox / openBox for machine
  const aliceBox = x25519FromSecret(fromB64(actors.alice.box))
  const ephSecret = seedFrom('eph-secret')
  const wrapNonce = seedFrom('wrap-nonce').slice(0, 12)
  const machineAad = aadMachine(teamId, 1, machineId)
  const machineWrap = wrapForBox(aliceBox.pub, teamKey1, machineAad, ephSecret, wrapNonce)
  cases.push({ name: 'wrapBox machine', op: 'wrapBox', in: { to: aliceBox.pub, plain: toB64(teamKey1), aad: machineAad, eph: toB64(ephSecret), nonce: toB64(wrapNonce) }, out: { wrap: machineWrap } })
  cases.push({ name: 'openBox machine', op: 'openBox', in: { secret: actors.alice.box, wrap: machineWrap, aad: machineAad }, out: { plain: toB64(teamKey1) } })

  // wrapForBox / openBox for recovery
  const recoveryAad = aadRecovery(teamId, 1)
  const recoveryEph = seedFrom('recovery-eph')
  const recoveryNonce = seedFrom('recovery-nonce').slice(0, 12)
  const keyList = packKeys([teamKey1])
  const recoveryWrap = wrapForBox(rk.box, keyList, recoveryAad, recoveryEph, recoveryNonce)
  cases.push({ name: 'wrapBox recovery', op: 'wrapBox', in: { to: rk.box, plain: toB64(keyList), aad: recoveryAad, eph: toB64(recoveryEph), nonce: toB64(recoveryNonce) }, out: { wrap: recoveryWrap } })
  cases.push({ name: 'openBox recovery', op: 'openBox', in: { secret: rk.boxSecret, wrap: recoveryWrap, aad: recoveryAad }, out: { plain: toB64(keyList) } })

  // wrapForBox / openBox for genesis (team = 'genesis')
  const genesisAad = aadMachine('genesis', 1, machineId)
  const genesisEph = seedFrom('genesis-eph')
  const genesisNonce = seedFrom('genesis-nonce').slice(0, 12)
  const genesisWrap = wrapForBox(aliceBox.pub, teamKey1, genesisAad, genesisEph, genesisNonce)
  cases.push({ name: 'wrapBox genesis', op: 'wrapBox', in: { to: aliceBox.pub, plain: toB64(teamKey1), aad: genesisAad, eph: toB64(genesisEph), nonce: toB64(genesisNonce) }, out: { wrap: genesisWrap } })
  cases.push({ name: 'openBox genesis', op: 'openBox', in: { secret: actors.alice.box, wrap: genesisWrap, aad: genesisAad }, out: { plain: toB64(teamKey1) } })

  // unpackKeys: 3 keys with a hole in the middle
  const check1 = keyCheck(teamKey1, 1)
  const check2 = keyCheck(teamKey2, 2)
  const check3 = keyCheck(teamKey3, 3)
  const keyListWithHole = packKeys([teamKey1, null, teamKey3])
  cases.push({ name: 'unpackKeys with hole', op: 'unpackKeys', in: { list: toB64(keyListWithHole), checks: [check1, check2, check3] }, out: { keys: [toB64(teamKey1), null, toB64(teamKey3)] } })

  // unpackKeys: second key fails its check
  const wrongCheck2 = keyCheck(teamKey1, 2) // wrong key for check
  const keyListBadCheck = packKeys([teamKey1, teamKey2, teamKey3])
  cases.push({ name: 'unpackKeys with bad check', op: 'unpackKeys', in: { list: toB64(keyListBadCheck), checks: [check1, wrongCheck2, check3] }, out: { keys: [toB64(teamKey1), null, toB64(teamKey3)] } })

  // signPayload / verifyPayload / readPayload
  const testPayload = { v: 1, test: 'value' }
  const signed = signPayload('log', actors.alice.sign, testPayload)
  cases.push({ name: 'signPayload log', op: 'signPayload', in: { kind: 'log', seed: actors.alice.sign, payload: testPayload }, out: { signed: { payload: signed.payload, sig: signed.sig } } })
  cases.push({ name: 'verifyPayload log', op: 'verifyPayload', in: { kind: 'log', pub: signed.pub, signed: { payload: signed.payload, sig: signed.sig } }, out: {} })
  cases.push({ name: 'readPayload', op: 'readPayload', in: { signed: { payload: signed.payload, sig: signed.sig } }, out: {} })

  // signPayload message kind
  const signedMsg = signPayload('message', actors.alice.sign, testPayload)
  cases.push({ name: 'signPayload message', op: 'signPayload', in: { kind: 'message', seed: actors.alice.sign, payload: testPayload }, out: { signed: { payload: signedMsg.payload, sig: signedMsg.sig } } })

  // signPayload auth kind
  const signedAuth = signPayload('auth', actors.alice.sign, testPayload)
  cases.push({ name: 'signPayload auth', op: 'signPayload', in: { kind: 'auth', seed: actors.alice.sign, payload: testPayload }, out: { signed: { payload: signedAuth.payload, sig: signedAuth.sig } } })

  // --- Refusals ---

  // open: one byte changed in ct
  const badCt = Buffer.from(ct)
  badCt[0] ^= 0x01
  cases.push({ name: 'open bad ct invalid', op: 'open', in: { key: toB64(teamKey1), nonce: toB64(sealNonce), ct: toB64(badCt), aad }, refuse: 'invalid' })

  // open: one byte changed in nonce
  const badNonce = Buffer.from(sealNonce)
  badNonce[0] ^= 0x01
  cases.push({ name: 'open bad nonce invalid', op: 'open', in: { key: toB64(teamKey1), nonce: toB64(badNonce), ct: toB64(ct), aad }, refuse: 'invalid' })

  // openBox: one byte changed in eph
  const badEphWrap = { ...machineWrap, eph: toB64(Buffer.from(fromB64(machineWrap.eph).map((b, i) => i === 0 ? b ^ 1 : b))) }
  cases.push({ name: 'openBox bad eph invalid', op: 'openBox', in: { secret: actors.alice.box, wrap: badEphWrap, aad: machineAad }, refuse: 'invalid' })

  // openBox: bad aad (another team)
  const otherTeam = toB64(sha256(Buffer.from('acme other team')).slice(0, 32))
  const badTeamAad = aadMachine(otherTeam, 1, machineId)
  cases.push({ name: 'openBox bad team invalid', op: 'openBox', in: { secret: actors.alice.box, wrap: machineWrap, aad: badTeamAad }, refuse: 'invalid' })

  // openBox: bad aad (another epoch)
  const badEpochAad = aadMachine(teamId, 2, machineId)
  cases.push({ name: 'openBox bad epoch invalid', op: 'openBox', in: { secret: actors.alice.box, wrap: machineWrap, aad: badEpochAad }, refuse: 'invalid' })

  // openBox: bad aad (another machine)
  const badMachineAad = aadMachine(teamId, 1, actors.bob.id)
  cases.push({ name: 'openBox bad machine invalid', op: 'openBox', in: { secret: actors.alice.box, wrap: machineWrap, aad: badMachineAad }, refuse: 'invalid' })

  // otherInviteId for use below
  const otherInviteId = toB64(sha256(Buffer.from('acme other invite')).slice(0, 16))

  // openBox: machine-wrap opened as recovery-wrap
  cases.push({ name: 'openBox machine as recovery invalid', op: 'openBox', in: { secret: actors.alice.box, wrap: machineWrap, aad: recoveryAad }, refuse: 'invalid' })

  // checkBoxPub: 32 zeros
  cases.push({ name: 'checkBoxPub 32 zeros invalid', op: 'boxPub', in: { pub: toB64(Buffer.alloc(32)) }, refuse: 'invalid' })

  // checkBoxPub: 1 then 31 zeros (another low-order point)
  const oneZeros = Buffer.alloc(32)
  oneZeros[0] = 1
  cases.push({ name: 'checkBoxPub 1 then 31 zeros invalid', op: 'boxPub', in: { pub: toB64(oneZeros) }, refuse: 'invalid' })

  // unpackKeys: wrong length
  const wrongLengthList = Buffer.alloc(31)
  cases.push({ name: 'unpackKeys wrong length invalid', op: 'unpackKeys', in: { list: toB64(wrongLengthList), checks: [check1] }, refuse: 'invalid' })

  // Small order Ed25519 public keys (the five y values)
  // y = 0
  const smallOrder0 = Buffer.alloc(32)
  cases.push({ name: 'signPub small order y=0 invalid', op: 'signPub', in: { pub: toB64(smallOrder0) }, refuse: 'invalid' })
  // y = 1
  const smallOrder1 = Buffer.alloc(32)
  smallOrder1[0] = 1
  cases.push({ name: 'signPub small order y=1 invalid', op: 'signPub', in: { pub: toB64(smallOrder1) }, refuse: 'invalid' })
  // y = p - 1 (p = 2^255 - 19)
  const pMinus1 = Buffer.from('ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f', 'hex')
  cases.push({ name: 'signPub small order y=p-1 invalid', op: 'signPub', in: { pub: toB64(pMinus1) }, refuse: 'invalid' })
  // The two non-trivial small order points
  const smallOrderA = Buffer.from('26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05', 'hex')
  cases.push({ name: 'signPub small order point A invalid', op: 'signPub', in: { pub: toB64(smallOrderA) }, refuse: 'invalid' })
  const smallOrderB = Buffer.from('c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a', 'hex')
  cases.push({ name: 'signPub small order point B invalid', op: 'signPub', in: { pub: toB64(smallOrderB) }, refuse: 'invalid' })

  // Small order with top bit set
  const smallOrder0Top = Buffer.alloc(32)
  smallOrder0Top[31] = 0x80
  cases.push({ name: 'signPub small order y=0 top bit invalid', op: 'signPub', in: { pub: toB64(smallOrder0Top) }, refuse: 'invalid' })
  const smallOrder1Top = Buffer.alloc(32)
  smallOrder1Top[0] = 1
  smallOrder1Top[31] = 0x80
  cases.push({ name: 'signPub small order y=1 top bit invalid', op: 'signPub', in: { pub: toB64(smallOrder1Top) }, refuse: 'invalid' })
  const pMinus1Top = Buffer.from('ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff', 'hex')
  cases.push({ name: 'signPub small order y=p-1 top bit invalid', op: 'signPub', in: { pub: toB64(pMinus1Top) }, refuse: 'invalid' })
  const smallOrderATop = Buffer.from('26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85', 'hex')
  cases.push({ name: 'signPub small order point A top bit invalid', op: 'signPub', in: { pub: toB64(smallOrderATop) }, refuse: 'invalid' })
  const smallOrderBTop = Buffer.from('c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa', 'hex')
  cases.push({ name: 'signPub small order point B top bit invalid', op: 'signPub', in: { pub: toB64(smallOrderBTop) }, refuse: 'invalid' })

  // y = p, p+1, p+2 (not canonical)
  const yP = Buffer.from('edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f', 'hex')
  cases.push({ name: 'signPub y=p not canonical invalid', op: 'signPub', in: { pub: toB64(yP) }, refuse: 'invalid' })
  const yP1 = Buffer.from('eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f', 'hex')
  cases.push({ name: 'signPub y=p+1 not canonical invalid', op: 'signPub', in: { pub: toB64(yP1) }, refuse: 'invalid' })
  // y = p+2 in little endian
  const yP2 = Buffer.from('efffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f', 'hex')
  cases.push({ name: 'signPub y=p+2 not canonical invalid', op: 'signPub', in: { pub: toB64(yP2) }, refuse: 'invalid' })

  // y = 2, 7, 8 (on no point)
  const y2 = Buffer.alloc(32)
  y2[0] = 2
  cases.push({ name: 'signPub y=2 not on curve invalid', op: 'signPub', in: { pub: toB64(y2) }, refuse: 'invalid' })
  const y7 = Buffer.alloc(32)
  y7[0] = 7
  cases.push({ name: 'signPub y=7 not on curve invalid', op: 'signPub', in: { pub: toB64(y7) }, refuse: 'invalid' })
  const y8 = Buffer.alloc(32)
  y8[0] = 8
  cases.push({ name: 'signPub y=8 not on curve invalid', op: 'signPub', in: { pub: toB64(y8) }, refuse: 'invalid' })

  // verifyPayload: kind mismatch (log signed, checked as message)
  cases.push({ name: 'verifyPayload kind mismatch unauthenticated', op: 'verifyPayload', in: { kind: 'message', pub: signed.pub, signed: { payload: signed.payload, sig: signed.sig } }, refuse: 'unauthenticated' })

  // verifyPayload: one byte changed in payload
  const badPayloadB64 = toB64(Buffer.from(fromB64(signed.payload).map((b, i) => i === 0 ? b ^ 1 : b)))
  cases.push({ name: 'verifyPayload bad payload unauthenticated', op: 'verifyPayload', in: { kind: 'log', pub: signed.pub, signed: { payload: badPayloadB64, sig: signed.sig } }, refuse: 'unauthenticated' })

  // verifyPayload: one byte changed in signature
  const badSigB64 = toB64(Buffer.from(fromB64(signed.sig).map((b, i) => i === 0 ? b ^ 1 : b)))
  cases.push({ name: 'verifyPayload bad sig unauthenticated', op: 'verifyPayload', in: { kind: 'log', pub: signed.pub, signed: { payload: signed.payload, sig: badSigB64 } }, refuse: 'unauthenticated' })

  // readPayload: not JSON
  const notJsonPayload = toB64(Buffer.from('not json'))
  cases.push({ name: 'readPayload not JSON invalid', op: 'readPayload', in: { signed: { payload: notJsonPayload, sig: signed.sig } }, refuse: 'invalid' })

  // readPayload: array
  const arrayPayload = toB64(Buffer.from('[1,2,3]'))
  cases.push({ name: 'readPayload array invalid', op: 'readPayload', in: { signed: { payload: arrayPayload, sig: signed.sig } }, refuse: 'invalid' })

  // signPub: valid key accepted
  const { pub: validSignPub } = ed25519FromSeed(fromB64(actors.alice.sign))
  cases.push({ name: 'signPub valid accepted', op: 'signPub', in: { pub: validSignPub }, out: {} })

  // boxPub: valid key accepted
  cases.push({ name: 'boxPub valid accepted', op: 'boxPub', in: { pub: aliceBox.pub }, out: {} })

  // --- A1: Additional refusals for signPub and boxPub ---

  // signPub: valid key with spare bit set in last character
  // The last character of a 32 byte key (43 chars in base64url) encodes 4 bits with 2 spare
  // Find Alice's pub and set a spare bit in the last char
  const validSignPubRaw = fromB64(validSignPub)
  const signPubSpare = toB64(validSignPubRaw).slice(0, -1) + 'B' // B has lower 2 bits set
  cases.push({ name: 'signPub spare bit set invalid', op: 'signPub', in: { pub: signPubSpare }, refuse: 'invalid' })

  // signPub: first character replaced by !
  const signPubBang = '!' + validSignPub.slice(1)
  cases.push({ name: 'signPub first char ! invalid', op: 'signPub', in: { pub: signPubBang }, refuse: 'invalid' })

  // signPub: first character replaced by e (non-ASCII)
  const signPubAccent = '\u00e9' + validSignPub.slice(1)
  cases.push({ name: 'signPub first char e-acute invalid', op: 'signPub', in: { pub: signPubAccent }, refuse: 'invalid' })

  // signPub: with = added (padding)
  const signPubPadded = validSignPub + '='
  cases.push({ name: 'signPub with padding invalid', op: 'signPub', in: { pub: signPubPadded }, refuse: 'invalid' })

  // signPub: 31 bytes
  const signPub31 = toB64(validSignPubRaw.slice(0, 31))
  cases.push({ name: 'signPub 31 bytes invalid', op: 'signPub', in: { pub: signPub31 }, refuse: 'invalid' })

  // signPub: 33 bytes
  const signPub33Raw = Buffer.alloc(33)
  validSignPubRaw.copy(signPub33Raw)
  signPub33Raw[32] = 0
  cases.push({ name: 'signPub 33 bytes invalid', op: 'signPub', in: { pub: toB64(signPub33Raw) }, refuse: 'invalid' })

  // signPub: a number
  cases.push({ name: 'signPub number invalid', op: 'signPub', in: { pub: 123 }, refuse: 'invalid' })

  // signPub: null
  cases.push({ name: 'signPub null invalid', op: 'signPub', in: { pub: null }, refuse: 'invalid' })

  // boxPub: valid key with spare bit set in last character
  const aliceBoxRaw = fromB64(aliceBox.pub)
  const boxPubSpare = toB64(aliceBoxRaw).slice(0, -1) + 'B'
  cases.push({ name: 'boxPub spare bit set invalid', op: 'boxPub', in: { pub: boxPubSpare }, refuse: 'invalid' })

  // boxPub: first character replaced by !
  const boxPubBang = '!' + aliceBox.pub.slice(1)
  cases.push({ name: 'boxPub first char ! invalid', op: 'boxPub', in: { pub: boxPubBang }, refuse: 'invalid' })

  // boxPub: first character replaced by e
  const boxPubAccent = '\u00e9' + aliceBox.pub.slice(1)
  cases.push({ name: 'boxPub first char e-acute invalid', op: 'boxPub', in: { pub: boxPubAccent }, refuse: 'invalid' })

  // boxPub: with = added
  const boxPubPadded = aliceBox.pub + '='
  cases.push({ name: 'boxPub with padding invalid', op: 'boxPub', in: { pub: boxPubPadded }, refuse: 'invalid' })

  // boxPub: 31 bytes
  const boxPub31 = toB64(aliceBoxRaw.slice(0, 31))
  cases.push({ name: 'boxPub 31 bytes invalid', op: 'boxPub', in: { pub: boxPub31 }, refuse: 'invalid' })

  // boxPub: 33 bytes
  const boxPub33Raw = Buffer.alloc(33)
  aliceBoxRaw.copy(boxPub33Raw)
  boxPub33Raw[32] = 0
  cases.push({ name: 'boxPub 33 bytes invalid', op: 'boxPub', in: { pub: toB64(boxPub33Raw) }, refuse: 'invalid' })

  // boxPub: a number
  cases.push({ name: 'boxPub number invalid', op: 'boxPub', in: { pub: 123 }, refuse: 'invalid' })

  // boxPub: null
  cases.push({ name: 'boxPub null invalid', op: 'boxPub', in: { pub: null }, refuse: 'invalid' })

  // --- A1: openBox refusals ---

  // openBox: eph of 32 zeros
  const zeroEph = toB64(Buffer.alloc(32))
  const machineWrapZeroEph = { eph: zeroEph, nonce: machineWrap.nonce, ct: machineWrap.ct }
  cases.push({ name: 'openBox eph 32 zeros invalid', op: 'openBox', in: { secret: actors.alice.box, wrap: machineWrapZeroEph, aad: machineAad }, refuse: 'invalid' })

  // openBox: eph of 31 bytes
  const eph31 = toB64(Buffer.alloc(31))
  const machineWrapEph31 = { eph: eph31, nonce: machineWrap.nonce, ct: machineWrap.ct }
  cases.push({ name: 'openBox eph 31 bytes invalid', op: 'openBox', in: { secret: actors.alice.box, wrap: machineWrapEph31, aad: machineAad }, refuse: 'invalid' })

  // openBox: eph with spare bit set
  const ephRaw = fromB64(machineWrap.eph)
  const ephSpare = toB64(ephRaw).slice(0, -1) + 'B'
  const machineWrapEphSpare = { eph: ephSpare, nonce: machineWrap.nonce, ct: machineWrap.ct }
  cases.push({ name: 'openBox eph spare bit invalid', op: 'openBox', in: { secret: actors.alice.box, wrap: machineWrapEphSpare, aad: machineAad }, refuse: 'invalid' })

  // openBox: nonce of 11 bytes
  const nonce11 = toB64(Buffer.alloc(11))
  const machineWrapNonce11 = { eph: machineWrap.eph, nonce: nonce11, ct: machineWrap.ct }
  cases.push({ name: 'openBox nonce 11 bytes invalid', op: 'openBox', in: { secret: actors.alice.box, wrap: machineWrapNonce11, aad: machineAad }, refuse: 'invalid' })

  // openBox: nonce of 13 bytes
  const nonce13 = toB64(Buffer.alloc(13))
  const machineWrapNonce13 = { eph: machineWrap.eph, nonce: nonce13, ct: machineWrap.ct }
  cases.push({ name: 'openBox nonce 13 bytes invalid', op: 'openBox', in: { secret: actors.alice.box, wrap: machineWrapNonce13, aad: machineAad }, refuse: 'invalid' })

  // openBox: ct of 15 bytes (too short, needs at least 16 for tag)
  const ct15 = toB64(Buffer.alloc(15))
  const machineWrapCt15 = { eph: machineWrap.eph, nonce: machineWrap.nonce, ct: ct15 }
  cases.push({ name: 'openBox ct 15 bytes invalid', op: 'openBox', in: { secret: actors.alice.box, wrap: machineWrapCt15, aad: machineAad }, refuse: 'invalid' })

  // --- A1: wrapBox refusals ---

  // wrapBox: to of 32 zeros
  const toZeros = toB64(Buffer.alloc(32))
  cases.push({ name: 'wrapBox to 32 zeros invalid', op: 'wrapBox', in: { to: toZeros, plain: toB64(teamKey1), aad: machineAad, eph: toB64(ephSecret), nonce: toB64(wrapNonce) }, refuse: 'invalid' })

  // wrapBox: to of 31 bytes
  const to31 = toB64(Buffer.alloc(31))
  cases.push({ name: 'wrapBox to 31 bytes invalid', op: 'wrapBox', in: { to: to31, plain: toB64(teamKey1), aad: machineAad, eph: toB64(ephSecret), nonce: toB64(wrapNonce) }, refuse: 'invalid' })

  // --- A1: INVITATION wrap (symmetric, not a box) ---

  // Replace the old "openBox bad invite invalid" with proper invitation tests
  // Note: Invitation uses seal/open with the wrap key from inviteKeys, not openBox

  const inviteWrapKey = fromB64(ik.wrap)
  const inviteWrapNonce = seedFrom('invite-seal-nonce').slice(0, 12)
  const inviteAadText = aadInvite(teamId, inviteId, 1)
  const inviteSealCt = seal(inviteWrapKey, inviteWrapNonce, keyList, inviteAadText)
  cases.push({ name: 'seal invite wrap', op: 'seal', in: { key: ik.wrap, nonce: toB64(inviteWrapNonce), plain: toB64(keyList), aad: inviteAadText }, out: { ct: toB64(inviteSealCt) } })
  cases.push({ name: 'open invite wrap', op: 'open', in: { key: ik.wrap, nonce: toB64(inviteWrapNonce), ct: toB64(inviteSealCt), aad: inviteAadText }, out: { plain: toB64(keyList) } })

  // open invite with another invitation's associated data
  const otherInviteAad = aadInvite(teamId, otherInviteId, 1)
  cases.push({ name: 'open invite bad invitation aad invalid', op: 'open', in: { key: ik.wrap, nonce: toB64(inviteWrapNonce), ct: toB64(inviteSealCt), aad: otherInviteAad }, refuse: 'invalid' })

  // open invite with another epoch
  const inviteAadEpoch2 = aadInvite(teamId, inviteId, 2)
  cases.push({ name: 'open invite bad epoch aad invalid', op: 'open', in: { key: ik.wrap, nonce: toB64(inviteWrapNonce), ct: toB64(inviteSealCt), aad: inviteAadEpoch2 }, refuse: 'invalid' })

  // --- A1: Recovery wrap with 'genesis' as the team ---

  const recoveryGenesisAad = aadRecovery('genesis', 1)
  const recoveryGenesisEph = seedFrom('recovery-genesis-eph')
  const recoveryGenesisNonce = seedFrom('recovery-genesis-nonce').slice(0, 12)
  const recoveryGenesisWrap = wrapForBox(rk.box, keyList, recoveryGenesisAad, recoveryGenesisEph, recoveryGenesisNonce)
  cases.push({ name: 'wrapBox recovery genesis', op: 'wrapBox', in: { to: rk.box, plain: toB64(keyList), aad: recoveryGenesisAad, eph: toB64(recoveryGenesisEph), nonce: toB64(recoveryGenesisNonce) }, out: { wrap: recoveryGenesisWrap } })
  cases.push({ name: 'openBox recovery genesis', op: 'openBox', in: { secret: rk.boxSecret, wrap: recoveryGenesisWrap, aad: recoveryGenesisAad }, out: { plain: toB64(keyList) } })

  // --- A1: readPayload refusals ---

  // readPayload: null
  cases.push({ name: 'readPayload null invalid', op: 'readPayload', in: { signed: null }, refuse: 'invalid' })

  // readPayload: payload missing
  cases.push({ name: 'readPayload payload missing invalid', op: 'readPayload', in: { signed: { sig: signed.sig } }, refuse: 'invalid' })

  // readPayload: sig missing
  cases.push({ name: 'readPayload sig missing invalid', op: 'readPayload', in: { signed: { payload: signed.payload } }, refuse: 'invalid' })

  // readPayload: sig of 63 bytes
  const sig63 = toB64(Buffer.alloc(63))
  cases.push({ name: 'readPayload sig 63 bytes invalid', op: 'readPayload', in: { signed: { payload: signed.payload, sig: sig63 } }, refuse: 'invalid' })

  // readPayload: unknown_field (third field beside payload and sig)
  cases.push({ name: 'readPayload unknown field', op: 'readPayload', in: { signed: { payload: signed.payload, sig: signed.sig, extra: 'value' } }, refuse: 'unknown_field' })

  return { actors, cases }
}

// base32 encoding for recovery codes
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const B32_TABLE = new Uint8Array(128)
for (let i = 0; i < 128; i++) B32_TABLE[i] = 255
for (let i = 0; i < 32; i++) {
  B32_TABLE[B32.charCodeAt(i)] = i
  B32_TABLE[B32[i].toLowerCase().charCodeAt(0)] = i
}

function toB32(b) {
  let result = ''
  let bits = 0
  let value = 0
  for (let i = 0; i < b.length; i++) {
    value = (value << 8) | b[i]
    bits += 8
    while (bits >= 5) {
      result += B32[(value >> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) {
    result += B32[(value << (5 - bits)) & 31]
  }
  return result
}

// Write a code with its checksum
function writeCode(prefix, body) {
  const prefixBytes = Buffer.from(prefix)
  const toHash = Buffer.concat([prefixBytes, body])
  const hash = sha256(toHash)
  const checksum = hash.slice(0, 4)
  return prefix + toB64(Buffer.concat([body, checksum]))
}

// Generate codes.json
function generateCodesJson() {
  const cases = []

  // Test values
  const teamSecret = seedFrom('code-team')
  const ownerSecret = seedFrom('code-owner')
  const inviteSecret = seedFrom('code-invite')
  const machineSecret = seedFrom('code-machine')
  const recoveryFirst20 = seedFrom('code-recovery').slice(0, 20)
  const teamId = toB64(sha256(Buffer.from('acme genesis')).slice(0, 32))
  const inviteId = toB64(sha256(Buffer.from('acme code-invite')).slice(0, 16))

  // --- writeCode / readCode ---

  // team code (32 bytes secret -> 48 chars after dot)
  const teamCode = writeCode('ccm1-team.', teamSecret)
  cases.push({ name: 'writeCode team', op: 'writeCode', in: { kind: 'team', secret: toB64(teamSecret) }, out: { code: teamCode } })
  cases.push({ name: 'readCode team', op: 'readCode', in: { code: teamCode }, out: { kind: 'team', secret: toB64(teamSecret) } })

  // owner code (32 bytes secret -> 48 chars after dot)
  const ownerCode = writeCode('ccm1-owner.', ownerSecret)
  cases.push({ name: 'writeCode owner', op: 'writeCode', in: { kind: 'owner', secret: toB64(ownerSecret) }, out: { code: ownerCode } })
  cases.push({ name: 'readCode owner', op: 'readCode', in: { code: ownerCode }, out: { kind: 'owner', secret: toB64(ownerSecret) } })

  // invite code (32 team + 16 invite + 32 secret = 80 bytes -> 112 chars after dot)
  const inviteBody = Buffer.concat([fromB64(teamId), fromB64(inviteId), inviteSecret])
  const inviteCode = writeCode('ccm1-invite.', inviteBody)
  cases.push({ name: 'writeCode invite', op: 'writeCode', in: { kind: 'invite', team: teamId, invite: inviteId, secret: toB64(inviteSecret) }, out: { code: inviteCode } })
  cases.push({ name: 'readCode invite', op: 'readCode', in: { code: inviteCode }, out: { kind: 'invite', team: teamId, invite: inviteId, secret: toB64(inviteSecret) } })

  // machine code (32 team + 16 invite + 32 secret = 80 bytes -> 112 chars after dot)
  const machineBody = Buffer.concat([fromB64(teamId), fromB64(inviteId), machineSecret])
  const machineCode = writeCode('ccm1-machine.', machineBody)
  cases.push({ name: 'writeCode machine', op: 'writeCode', in: { kind: 'machine', team: teamId, invite: inviteId, secret: toB64(machineSecret) }, out: { code: machineCode } })
  cases.push({ name: 'readCode machine', op: 'readCode', in: { code: machineCode }, out: { kind: 'machine', team: teamId, invite: inviteId, secret: toB64(machineSecret) } })

  // --- Surrounding spaces and line breaks trimmed ---
  cases.push({ name: 'readCode trimmed spaces', op: 'readCode', in: { code: '  ' + teamCode + '  ' }, out: { kind: 'team', secret: toB64(teamSecret) } })
  cases.push({ name: 'readCode trimmed newlines', op: 'readCode', in: { code: '\n' + teamCode + '\n' }, out: { kind: 'team', secret: toB64(teamSecret) } })

  // --- codeHash ---
  const hashResult = toB64(sha256(teamSecret))
  cases.push({ name: 'codeHash', op: 'codeHash', in: { secret: toB64(teamSecret) }, out: { hash: hashResult } })

  // --- writeRecovery / readRecovery ---
  const teamStart = fromB64(teamId).slice(0, 15)
  const recoveryFull = Buffer.concat([recoveryFirst20, teamStart])
  const recoveryB32 = toB32(recoveryFull)
  // Format with hyphens
  let recoveryCode = ''
  for (let i = 0; i < recoveryB32.length; i += 4) {
    if (i > 0) recoveryCode += '-'
    recoveryCode += recoveryB32.slice(i, i + 4)
  }
  cases.push({ name: 'writeRecovery', op: 'writeRecovery', in: { first20: toB64(recoveryFirst20), team: teamId }, out: { code: recoveryCode } })
  cases.push({ name: 'readRecovery', op: 'readRecovery', in: { code: recoveryCode }, out: { first20: toB64(recoveryFirst20), teamStart: toB64(teamStart) } })

  // readRecovery in lowercase without hyphens
  cases.push({ name: 'readRecovery lowercase no hyphens', op: 'readRecovery', in: { code: recoveryB32.toLowerCase() }, out: { first20: toB64(recoveryFirst20), teamStart: toB64(teamStart) } })

  // --- matchesTeam ---
  cases.push({ name: 'matchesTeam true', op: 'matchesTeam', in: { teamStart: toB64(teamStart), team: teamId }, out: { matches: true } })
  // Different 15th byte
  const teamStartDiff15 = Buffer.from(teamStart)
  teamStartDiff15[14] ^= 0x01
  cases.push({ name: 'matchesTeam false 15th byte', op: 'matchesTeam', in: { teamStart: toB64(teamStartDiff15), team: teamId }, out: { matches: false } })
  // Only 16th byte differs (should still match since we only check first 15)
  const teamFull = fromB64(teamId)
  const teamStartSame = teamFull.slice(0, 15)
  const teamModified = Buffer.from(teamFull)
  teamModified[15] ^= 0x01
  const teamModifiedId = toB64(teamModified)
  cases.push({ name: 'matchesTeam true 16th byte differs', op: 'matchesTeam', in: { teamStart: toB64(teamStartSame), team: teamModifiedId }, out: { matches: true } })

  // --- Refusals ---

  // code_invalid: one character changed
  const badTeamCode = teamCode.slice(0, 15) + (teamCode[15] === 'A' ? 'B' : 'A') + teamCode.slice(16)
  cases.push({ name: 'readCode bad checksum', op: 'readCode', in: { code: badTeamCode }, refuse: 'code_invalid' })

  // code_invalid: invite prefix with machine body (different prefix)
  cases.push({ name: 'readCode wrong prefix', op: 'readCode', in: { code: 'ccm1-invite.' + machineCode.split('.')[1] }, refuse: 'code_invalid' })

  // code_invalid: cut code (too short)
  cases.push({ name: 'readCode truncated', op: 'readCode', in: { code: teamCode.slice(0, -5) }, refuse: 'code_invalid' })

  // code_invalid: unknown prefix
  cases.push({ name: 'readCode unknown prefix', op: 'readCode', in: { code: 'ccm1-unknown.' + teamCode.split('.')[1] }, refuse: 'code_invalid' })

  // recovery: 55 characters
  cases.push({ name: 'readRecovery 55 chars', op: 'readRecovery', in: { code: recoveryB32.slice(0, 55) }, refuse: 'code_invalid' })

  // recovery: with invalid chars 0, 1, 8
  cases.push({ name: 'readRecovery with 0', op: 'readRecovery', in: { code: '0' + recoveryB32.slice(1) }, refuse: 'code_invalid' })
  cases.push({ name: 'readRecovery with 1', op: 'readRecovery', in: { code: '1' + recoveryB32.slice(1) }, refuse: 'code_invalid' })
  cases.push({ name: 'readRecovery with 8', op: 'readRecovery', in: { code: '8' + recoveryB32.slice(1) }, refuse: 'code_invalid' })

  // Codes have no spare bits: team/owner 36 bytes = 288 bits = 48 chars; invite/machine 84 bytes = 672 bits = 112 chars
  const teamCodeWithBang = teamCode.slice(0, 11) + '!' + teamCode.slice(12)
  cases.push({ name: 'readCode invalid base64url char', op: 'readCode', in: { code: teamCodeWithBang }, refuse: 'code_invalid' })

  // matchesTeam with empty teamStart
  cases.push({ name: 'matchesTeam empty teamStart false', op: 'matchesTeam', in: { teamStart: '', team: teamId }, out: { matches: false } })

  // matchesTeam with 14 bytes teamStart
  const teamStart14 = teamFull.slice(0, 14)
  cases.push({ name: 'matchesTeam 14 bytes false', op: 'matchesTeam', in: { teamStart: toB64(teamStart14), team: teamId }, out: { matches: false } })

  // readRecovery with long s (U+017F) instead of S
  const recoveryWithLongS = recoveryB32.replace('S', '\u017f')
  cases.push({ name: 'readRecovery with long s code_invalid', op: 'readRecovery', in: { code: recoveryWithLongS }, refuse: 'code_invalid' })

  // readRecovery with dotless i (U+0131) instead of I
  const recoveryWithDotlessI = recoveryB32.replace('I', '\u0131')
  cases.push({ name: 'readRecovery with dotless i code_invalid', op: 'readRecovery', in: { code: recoveryWithDotlessI }, refuse: 'code_invalid' })

  // writeCode with 31-byte secret
  const shortSecret = teamSecret.slice(0, 31)
  cases.push({ name: 'writeCode 31 byte secret invalid', op: 'writeCode', in: { kind: 'team', secret: toB64(shortSecret) }, refuse: 'invalid' })

  // writeRecovery with 19 bytes
  const short19 = recoveryFirst20.slice(0, 19)
  cases.push({ name: 'writeRecovery 19 bytes invalid', op: 'writeRecovery', in: { first20: toB64(short19), team: teamId }, refuse: 'invalid' })

  return { actors: {}, cases }
}

// Generate log.json with chain test cases
function generateLogJson() {
  const cases = []
  
  // Create actors with proper ids and keys
  const actors = {}
  const names = ['acme', 'alice', 'bob', 'carol', 'mallory']
  for (const name of names) {
    const id = toB64(sha256(Buffer.from('acme ' + name)).slice(0, 16))
    const signSeed = sha256(Buffer.from('acme ' + name + ' sign'))
    const boxSecret = sha256(Buffer.from('acme ' + name + ' box'))
    const { pub: signPub } = ed25519FromSeed(signSeed)
    const { pub: boxPub } = x25519FromSecret(boxSecret)
    actors[name] = { id, sign: toB64(signSeed), box: toB64(boxSecret), signPub, boxPub }
  }
  
  // Helper to create a time string based on seq
  function timeAt(seq) {
    const base = new Date('2026-01-05T10:00:00Z')
    base.setMinutes(base.getMinutes() + seq)
    return base.toISOString().replace('.000Z', 'Z')
  }
  
  // Helper to sign a payload
  function signRecord(kind, seed, payload) {
    const payloadBytes = Buffer.from(JSON.stringify(payload))
    const payloadB64 = toB64(payloadBytes)
    const data = Buffer.from(`${PREFIX}${kind}\n${payloadBytes}`)
    const { privateKey } = ed25519FromSeed(fromB64(seed))
    const sig = ed25519Sign(privateKey, data)
    return { payload: payloadB64, sig: toB64(sig) }
  }
  
  // Create key derivations for epochs
  function makeKeyCheck(key, epochNum) {
    const salt = Buffer.from(String(epochNum))
    return toB64(hkdf(key, salt, 'key-check'))
  }
  
  // Create a wrap for a machine
  function makeMachineWrap(teamOrGenesis, epochNum, machineId, machineBoxPub, teamKey, random) {
    const aad = `${PREFIX}machine-wrap\n${teamOrGenesis}\n${epochNum}\n${machineId}`
    const eph = random(32)
    const nonce = random(12)
    const ephKey = x25519FromSecret(eph)
    const shared = x25519Agree(ephKey.privateKey, machineBoxPub)
    const salt = Buffer.concat([fromB64(ephKey.pub), fromB64(machineBoxPub)])
    const wrapKey = hkdf(shared, salt, 'box-wrap')
    const ct = seal(wrapKey, nonce, teamKey, aad)
    return { machine: machineId, eph: ephKey.pub, nonce: toB64(nonce), ct: toB64(ct) }
  }
  
  // Create a recovery wrap
  function makeRecoveryWrap(teamOrGenesis, epochNum, recoveryBoxPub, keys, random) {
    const aad = `${PREFIX}recovery-wrap\n${teamOrGenesis}\n${epochNum}`
    const keyList = packKeys(keys)
    const eph = random(32)
    const nonce = random(12)
    const ephKey = x25519FromSecret(eph)
    const shared = x25519Agree(ephKey.privateKey, recoveryBoxPub)
    const salt = Buffer.concat([fromB64(ephKey.pub), fromB64(recoveryBoxPub)])
    const wrapKey = hkdf(shared, salt, 'box-wrap')
    const ct = seal(wrapKey, nonce, keyList, aad)
    return { eph: ephKey.pub, nonce: toB64(nonce), ct: toB64(ct) }
  }
  
  // Create a deterministic random function from a seed
  function makeRandom(label) {
    let counter = 0
    return (n) => {
      const result = sha256(Buffer.from(`acme ${label} random ${counter}`)).slice(0, n)
      counter++
      return result
    }
  }
  
  // === ACCEPTED CHAIN: Genesis alone ===
  const chain1Random = makeRandom('chain1')
  const chain1TeamKey = sha256(Buffer.from('acme chain1 key 1'))
  const chain1RecoveryFirst20 = sha256(Buffer.from('acme chain1 recovery')).slice(0, 20)
  const chain1RecoverySignSeed = hkdf(chain1RecoveryFirst20, Buffer.alloc(0), 'recovery-sign')
  const chain1RecoveryBoxSecret = hkdf(chain1RecoveryFirst20, Buffer.alloc(0), 'recovery-box')
  const { pub: chain1RecoverySignPub } = ed25519FromSeed(chain1RecoverySignSeed)
  const { pub: chain1RecoveryBoxPub } = x25519FromSecret(chain1RecoveryBoxSecret)
  
  const chain1Epoch1 = {
    number: 1,
    check: makeKeyCheck(chain1TeamKey, 1),
    wraps: [makeMachineWrap('genesis', 1, actors.alice.id, actors.alice.boxPub, chain1TeamKey, chain1Random)],
    recoveryWrap: makeRecoveryWrap('genesis', 1, chain1RecoveryBoxPub, [chain1TeamKey], chain1Random)
  }
  
  const chain1GenesisPayload = {
    v: 1,
    type: 'genesis',
    seq: 1,
    at: timeAt(1),
    by: actors.alice.id,
    teamName: 'Acme Team',
    person: { id: actors.acme.id, name: 'Acme Owner' },
    machine: { id: actors.alice.id, sign: actors.alice.signPub, box: actors.alice.boxPub, label: 'Computer 1' },
    retentionDays: 365,
    recoveryKeys: { sign: chain1RecoverySignPub, box: chain1RecoveryBoxPub },
    epoch: chain1Epoch1
  }
  
  const chain1GenesisSigned = signRecord('log', actors.alice.sign, chain1GenesisPayload)
  const chain1GenesisHash = toB64(sha256(fromB64(chain1GenesisSigned.payload)))
  
  // Calculate expected state after genesis
  const chain1FinalState = {
    team: chain1GenesisHash,
    teamName: 'Acme Team',
    seq: 1,
    hash: chain1GenesisHash,
    retentionDays: 365,
    deleted: false,
    recoveryKeys: { sign: chain1RecoverySignPub, box: chain1RecoveryBoxPub },
    epochs: [{ number: 1, seq: 1, check: chain1Epoch1.check }],
    persons: [{ id: actors.acme.id, name: 'Acme Owner', role: 'owner', from: 1, to: null }],
    machines: [{ id: actors.alice.id, person: actors.acme.id, label: 'Computer 1', sign: actors.alice.signPub, box: actors.alice.boxPub, invite: null, from: 1, to: null }],
    invites: [],
    usedKeys: [actors.alice.signPub, actors.alice.boxPub, chain1RecoverySignPub, chain1RecoveryBoxPub],
    usedIds: [actors.acme.id, actors.alice.id]
  }
  
  cases.push({
    name: 'genesis alone',
    op: 'chain',
    in: { records: [chain1GenesisSigned] },
    out: { state: chain1FinalState }
  })
  
  // === REFUSED: v 2 ===
  const badVersionPayload = { ...chain1GenesisPayload, v: 2 }
  const badVersionSigned = signRecord('log', actors.alice.sign, badVersionPayload)
  cases.push({
    name: 'unknown version v 2',
    op: 'chain',
    in: { records: [badVersionSigned] },
    refuse: 'unknown_version',
    at: 1
  })
  
  // === REFUSED: unknown type ===
  const unknownTypePayload = { ...chain1GenesisPayload, type: 'unknown' }
  const unknownTypeSigned = signRecord('log', actors.alice.sign, unknownTypePayload)
  cases.push({
    name: 'unknown type',
    op: 'chain',
    in: { records: [unknownTypeSigned] },
    refuse: 'unknown_type',
    at: 1
  })
  
  // === REFUSED: seq skipped ===
  const seqSkippedPayload = { ...chain1GenesisPayload, seq: 2 }
  const seqSkippedSigned = signRecord('log', actors.alice.sign, seqSkippedPayload)
  cases.push({
    name: 'seq skipped',
    op: 'chain',
    in: { records: [seqSkippedSigned] },
    refuse: 'log_conflict',
    at: 1
  })
  
  // === REFUSED: not genesis on null state ===
  const notGenesisPayload = {
    v: 1,
    type: 'settings',
    team: chain1GenesisHash,
    seq: 1,
    prev: chain1GenesisHash,
    at: timeAt(1),
    by: actors.alice.id,
    retentionDays: 30
  }
  const notGenesisSigned = signRecord('log', actors.alice.sign, notGenesisPayload)
  cases.push({
    name: 'not genesis on null state',
    op: 'chain',
    in: { records: [notGenesisSigned] },
    refuse: 'log_conflict',
    at: 1
  })
  
  // === REFUSED: genesis retentionDays not 365 ===
  const badRetentionPayload = { ...chain1GenesisPayload, retentionDays: 30 }
  const badRetentionSigned = signRecord('log', actors.alice.sign, badRetentionPayload)
  cases.push({
    name: 'genesis retentionDays not 365',
    op: 'chain',
    in: { records: [badRetentionSigned] },
    refuse: 'invalid',
    at: 1
  })
  
  // === REFUSED: genesis bad signature ===
  const badSigGenesis = { ...chain1GenesisSigned, sig: toB64(Buffer.alloc(64)) }
  cases.push({
    name: 'genesis bad signature',
    op: 'chain',
    in: { records: [badSigGenesis] },
    refuse: 'unauthenticated',
    at: 1
  })
  
  // === REFUSED: genesis signed by wrong key ===
  const wrongKeySigned = signRecord('log', actors.bob.sign, chain1GenesisPayload)
  cases.push({
    name: 'genesis signed by wrong key',
    op: 'chain',
    in: { records: [wrongKeySigned] },
    refuse: 'unauthenticated',
    at: 1
  })
  
  // === REFUSED: genesis epoch number != 1 ===
  const badEpochNumberPayload = {
    ...chain1GenesisPayload,
    epoch: { ...chain1Epoch1, number: 2 }
  }
  const badEpochNumberSigned = signRecord('log', actors.alice.sign, badEpochNumberPayload)
  cases.push({
    name: 'genesis epoch number not 1',
    op: 'chain',
    in: { records: [badEpochNumberSigned] },
    refuse: 'invalid',
    at: 1
  })
  
  // === REFUSED: genesis person.id == machine.id ===
  const duplicateIdPayload = {
    ...chain1GenesisPayload,
    person: { id: actors.alice.id, name: 'Acme Owner' }
  }
  const duplicateIdSigned = signRecord('log', actors.alice.sign, duplicateIdPayload)
  cases.push({
    name: 'genesis person id equals machine id',
    op: 'chain',
    in: { records: [duplicateIdSigned] },
    refuse: 'invalid',
    at: 1
  })
  
  // === ACCEPTED: genesis then settings ===
  const chain2SettingsPayload = {
    v: 1,
    type: 'settings',
    team: chain1GenesisHash,
    seq: 2,
    prev: chain1GenesisHash,
    at: timeAt(2),
    by: actors.alice.id,
    retentionDays: 30
  }
  const chain2SettingsSigned = signRecord('log', actors.alice.sign, chain2SettingsPayload)
  const chain2SettingsHash = toB64(sha256(fromB64(chain2SettingsSigned.payload)))
  
  const chain2FinalState = {
    ...chain1FinalState,
    seq: 2,
    hash: chain2SettingsHash,
    retentionDays: 30
  }
  
  cases.push({
    name: 'genesis then settings',
    op: 'chain',
    in: { records: [chain1GenesisSigned, chain2SettingsSigned] },
    out: { state: chain2FinalState }
  })
  
  // === REFUSED: settings wrong prev ===
  const wrongPrevPayload = {
    v: 1,
    type: 'settings',
    team: chain1GenesisHash,
    seq: 2,
    prev: toB64(Buffer.alloc(32)),  // Wrong prev
    at: timeAt(2),
    by: actors.alice.id,
    retentionDays: 30
  }
  const wrongPrevSigned = signRecord('log', actors.alice.sign, wrongPrevPayload)
  cases.push({
    name: 'settings wrong prev',
    op: 'chain',
    in: { records: [chain1GenesisSigned, wrongPrevSigned] },
    refuse: 'log_conflict',
    at: 2
  })
  
  // === REFUSED: genesis on existing state ===
  cases.push({
    name: 'genesis on existing state',
    op: 'chain',
    in: { records: [chain1GenesisSigned, chain1GenesisSigned] },
    refuse: 'log_conflict',
    at: 2
  })
  
  // === makeEpoch test ===
  const makeEpochRandom = makeRandom('makeEpoch')
  const makeEpochKey = sha256(Buffer.from('acme makeEpoch key'))
  const makeEpochTeam = 'genesis'
  const makeEpochNumber = 1
  const makeEpochMachines = [{ id: actors.alice.id, box: actors.alice.boxPub }]
  const makeEpochRecoveryBox = chain1RecoveryBoxPub
  
  // We need to collect random bytes to pass to the test
  const makeEpochRandomBytes = []
  // 32 for machine eph, 12 for machine nonce, 32 for recovery eph, 12 for recovery nonce = 88 total
  for (let i = 0; i < 88; i++) {
    makeEpochRandomBytes.push(sha256(Buffer.from(`acme makeEpoch random ${Math.floor(i / 32)}`)).slice(i % 32, (i % 32) + 1)[0])
  }
  const makeEpochRandomBuf = Buffer.from(makeEpochRandomBytes.slice(0, 88))
  
  // Build expected epoch manually
  const meRandom = makeRandom('makeEpoch')
  const meCheck = makeKeyCheck(makeEpochKey, 1)
  const meMachineWrap = makeMachineWrap('genesis', 1, actors.alice.id, actors.alice.boxPub, makeEpochKey, meRandom)
  const meRecoveryWrap = makeRecoveryWrap('genesis', 1, chain1RecoveryBoxPub, [makeEpochKey], meRandom)
  
  cases.push({
    name: 'makeEpoch',
    op: 'makeEpoch',
    in: {
      team: makeEpochTeam,
      number: makeEpochNumber,
      key: toB64(makeEpochKey),
      keys: [toB64(makeEpochKey)],
      machines: makeEpochMachines,
      recoveryBox: makeEpochRecoveryBox,
      random: toB64(Buffer.concat([
        sha256(Buffer.from('acme makeEpoch random 0')).slice(0, 32),
        sha256(Buffer.from('acme makeEpoch random 1')).slice(0, 12),
        sha256(Buffer.from('acme makeEpoch random 2')).slice(0, 32),
        sha256(Buffer.from('acme makeEpoch random 3')).slice(0, 12)
      ]))
    },
    out: {
      epoch: {
        number: 1,
        check: meCheck,
        wraps: [meMachineWrap],
        recoveryWrap: meRecoveryWrap
      }
    }
  })
  
  // === openEpoch test ===
  cases.push({
    name: 'openEpoch',
    op: 'openEpoch',
    in: {
      box: actors.alice.box,
      machine: actors.alice.id,
      team: 'genesis',
      epoch: chain1Epoch1
    },
    out: { key: toB64(chain1TeamKey) }
  })
  
  // === openEpoch for wrong machine (returns null) ===
  cases.push({
    name: 'openEpoch wrong machine',
    op: 'openEpoch',
    in: {
      box: actors.bob.box,
      machine: actors.bob.id,
      team: 'genesis',
      epoch: chain1Epoch1
    },
    out: { key: null }
  })
  
  // === openRecovery test ===
  cases.push({
    name: 'openRecovery',
    op: 'openRecovery',
    in: {
      first20: toB64(chain1RecoveryFirst20),
      team: 'genesis',
      epoch: chain1Epoch1,
      checks: [chain1Epoch1.check]
    },
    out: { keys: [toB64(chain1TeamKey)] }
  })
  
  // === openRecovery with wrong first20 (returns nulls) ===
  const wrongFirst20 = sha256(Buffer.from('acme wrong recovery')).slice(0, 20)
  cases.push({
    name: 'openRecovery wrong key',
    op: 'openRecovery',
    in: {
      first20: toB64(wrongFirst20),
      team: 'genesis',
      epoch: chain1Epoch1,
      checks: [chain1Epoch1.check]
    },
    out: { keys: [null] }
  })
  
  // === openInvites on state with no invites ===
  cases.push({
    name: 'openInvites empty',
    op: 'openInvites',
    in: { state: chain1FinalState },
    out: { invites: [] }
  })

  return { actors, cases }
}

// Write a file, checking in --check mode
function writeFile(name, content) {
  const path = join(thisDir, name)
  const json = JSON.stringify(content, null, 2) + '\n'
  if (checkMode) {
    if (!existsSync(path)) {
      console.error(name)
      process.exit(1)
    }
    const existing = readFileSync(path, 'utf8')
    if (existing !== json) {
      console.error(name)
      process.exit(1)
    }
  } else {
    writeFileSync(path, json)
  }
}

// Main
writeFile('keys.json', generateKeysJson())
writeFile('codes.json', generateCodesJson())
writeFile('log.json', generateLogJson())
