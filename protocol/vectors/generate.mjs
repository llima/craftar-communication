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

// The team log: every chain is built here, from what each record says, never by running protocol/
function generateLogJson() {
  const cases = []
  const names = new Set()
  const addCase = c => {
    if (names.has(c.name)) throw new Error(`two cases named ${c.name}`)
    names.add(c.name)
    cases.push(c)
  }
  const digest = label => sha256(Buffer.from('acme ' + label))
  const idOf = label => toB64(digest(label).slice(0, 16))
  const seedOf = label => toB64(digest(label + ' sign'))
  const signPub = seed => ed25519FromSeed(fromB64(seed)).pub
  const b64Text = text => toB64(Buffer.from(text))

  // actors: machines by label, invitations as `invite <label>`, recovery codes as `recovery <n>`
  const actors = {}
  const publics = {}
  const machine = label => {
    if (!actors[label]) {
      const box = toB64(digest(label + ' box'))
      actors[label] = { id: idOf(label), sign: seedOf(label), box }
      publics[label] = { id: idOf(label), sign: signPub(seedOf(label)), box: x25519FromSecret(fromB64(box)).pub }
    }
    return publics[label]
  }
  const boxOfId = id => Object.values(publics).find(m => m.id === id).box
  const inviteOf = label => {
    const name = `invite ${label}`
    if (!actors[name]) actors[name] = { id: idOf(name), sign: seedOf(name), box: null }
    return { id: idOf(name), key: signPub(seedOf(name)), seed: seedOf(name) }
  }
  const recoveryOf = n => {
    const first20 = digest(`recovery ${n}`).slice(0, 20)
    const r = recoveryKeys(first20)
    actors[`recovery ${n}`] = { id: null, sign: r.signSeed, box: r.boxSecret }
    return { first20, seed: r.signSeed, pub: { sign: r.sign, box: r.box } }
  }
  const person = label => ({ id: idOf('person ' + label), name: label[0].toUpperCase() + label.slice(1) + ' Acme' })
  const labelled = label => ({ ...machine(label), label: 'Computer ' + label.slice(-1) })
  const teamKey = n => digest(`team key ${n}`)
  const timeAt = seq => new Date(Date.UTC(2026, 0, 5, 10, seq)).toISOString().replace('.000Z', 'Z')

  function randomFrom(label) {
    let n = 0
    const drawn = []
    const next = size => {
      const part = digest(`${label} random ${n++}`).slice(0, size)
      drawn.push(part)
      return part
    }
    next.all = () => toB64(Buffer.concat(drawn))
    return next
  }

  // keys: K(1) to K(number), null for one not held
  function epochOf({ team, number, machines, recovery, keys, random }) {
    const key = keys[number - 1]
    const wraps = machines.map(m => {
      const eph = random(32)
      return { machine: m.id, ...wrapForBox(m.box, key, aadMachine(team, number, m.id), eph, random(12)) }
    })
    const eph = random(32)
    const recoveryWrap = wrapForBox(recovery, packKeys(keys), aadRecovery(team, number), eph, random(12))
    return { number, check: keyCheck(key, number), wraps, recoveryWrap }
  }

  const copy = v => JSON.parse(JSON.stringify(v))
  const current = t => t.st.machines.filter(m => m.to === null)
  const upTo = n => Array.from({ length: n }, (_, i) => teamKey(i + 1))

  // the next epoch of a team, for the machines given
  function nextEpoch(t, machines, recovery) {
    const number = t.st.epochs.length + 1
    return epochOf({ team: t.st.team, number, machines, recovery, keys: upTo(number), random: randomFrom(`epoch ${number} of ${t.st.seq + 1}`) })
  }
  const enterEpoch = (st, epoch, seq) => st.epochs.push({ number: epoch.number, seq, check: epoch.check })
  const enterRecovery = (st, keys) => { st.recoveryKeys = keys; st.usedKeys.push(keys.sign, keys.box) }

  // a draft: the payload, who signs it, and what an accepted one changes in the state
  function draft(t, type, by, fields, change, signers = {}) {
    const head = { v: 1, type, team: t.st.team, seq: t.st.seq + 1, prev: t.st.hash, at: timeAt(t.st.seq + 1), by: machine(by).id }
    return { payload: { ...head, ...fields }, seed: actors[by].sign, ...signers, change }
  }
  function signed(d) {
    const { payload, sig } = signPayload('log', d.seed, d.payload)
    const out = { payload, sig }
    if (d.machineSeed) out.machineSig = signPayload('log', d.machineSeed, d.payload).sig
    return out
  }
  function add(t, d) {
    const record = signed(d)
    const st = copy(t.st)
    st.seq += 1
    st.hash = toB64(sha256(fromB64(record.payload)))
    d.change(st, st.seq)
    return { st, records: [...t.records, record], recovery: d.recovery ?? t.recovery }
  }
  // each accepted record is written once, in `records`; a chain names it by its place there
  const pool = []
  const place = record => {
    const text = JSON.stringify(record)
    const at = pool.findIndex(r => JSON.stringify(r) === text)
    return at === -1 ? pool.push(record) - 1 : at
  }
  const accept = (name, t) => addCase({ name, op: 'chain', in: { records: t.records.map(place) }, out: { state: t.st } })
  // tweak edits the payload before it is signed, wire edits the signed record
  function refuse(name, reason, t, d, tweak, wire) {
    const changed = { ...d, payload: copy(d.payload) }
    if (tweak) tweak(changed.payload, changed)
    let record = signed(changed)
    if (wire) record = wire(record) ?? record
    const records = t ? t.records : []
    addCase({ name, op: 'chain', in: { records: [...records.map(place), record] }, refuse: reason, at: records.length + 1 })
  }

  // ---- one builder for each type
  const recovery1 = recoveryOf(1)
  function genesisDraft() {
    const m = labelled('alice1')
    const p = person('alice')
    const epoch = epochOf({ team: 'genesis', number: 1, machines: [m], recovery: recovery1.pub.box, keys: upTo(1), random: randomFrom('genesis') })
    return {
      seed: actors.alice1.sign,
      payload: { v: 1, type: 'genesis', seq: 1, at: timeAt(1), by: m.id, teamName: 'Acme', person: p, machine: m, retentionDays: 365, recoveryKeys: recovery1.pub, epoch }
    }
  }
  function genesis() {
    const d = genesisDraft()
    const record = signed(d)
    const hash = toB64(sha256(fromB64(record.payload)))
    const { person: p, machine: m, epoch } = d.payload
    return {
      recovery: recovery1,
      records: [record],
      st: {
        team: hash, teamName: 'Acme', seq: 1, hash, retentionDays: 365, deleted: false,
        recoveryKeys: recovery1.pub,
        epochs: [{ number: 1, seq: 1, check: epoch.check }],
        persons: [{ id: p.id, name: p.name, role: 'owner', from: 1, to: null }],
        machines: [{ id: m.id, person: p.id, label: m.label, sign: m.sign, box: m.box, invite: null, from: 1, to: null }],
        invites: [],
        usedKeys: [m.sign, m.box, recovery1.pub.sign, recovery1.pub.box]
      }
    }
  }
  const personOf = (t, by) => t.st.machines.find(m => m.id === machine(by).id)?.person ?? null
  function invite(t, by, label, forPerson) {
    const i = inviteOf(label)
    const kind = forPerson ? 'machine' : 'member'
    const target = forPerson ? person(forPerson).id : null
    const expiresAt = '2026-01-05T10:59:00Z'
    const fields = { invite: i.id, key: i.key, kind, ...(target ? { person: target } : {}), expiresAt }
    return draft(t, 'invite', by, fields, st => {
      st.invites.push({ id: i.id, key: i.key, kind, person: target, by: personOf(t, by), expiresAt, epoch: st.epochs.length, state: 'open' })
      st.usedKeys.push(i.key)
    })
  }
  const revoke = (t, by, label) => draft(t, 'invite-revoked', by, { invite: inviteOf(label).id }, st => {
    st.invites.find(i => i.id === inviteOf(label).id).state = 'revoked'
  })
  function join(t, label, machineLabel, newPerson) {
    const i = inviteOf(label)
    const m = labelled(machineLabel)
    const fields = { invite: i.id, machine: m, ...(newPerson ? { person: person(newPerson) } : {}) }
    return draft(t, 'join', machineLabel, fields, (st, seq) => {
      const open = st.invites.find(x => x.id === i.id)
      open.state = 'used'
      if (newPerson) st.persons.push({ ...person(newPerson), role: 'member', from: seq, to: null })
      st.machines.push({ id: m.id, person: newPerson ? person(newPerson).id : open.person, label: m.label, sign: m.sign, box: m.box, invite: i.id, from: seq, to: null })
      st.usedKeys.push(m.sign, m.box)
    }, { seed: i.seed, machineSeed: actors[machineLabel].sign })
  }
  const promote = (t, by, who) => draft(t, 'role', by, { person: person(who).id, role: 'owner' }, st => {
    st.persons.find(p => p.id === person(who).id).role = 'owner'
  })
  function demote(t, by, who, recovery) {
    const epoch = nextEpoch(t, current(t), recovery.pub.box)
    return draft(t, 'role', by, { person: person(who).id, role: 'member', epoch, recoveryKeys: recovery.pub }, (st, seq) => {
      st.persons.find(p => p.id === person(who).id).role = 'member'
      enterEpoch(st, epoch, seq)
      enterRecovery(st, recovery.pub)
    }, { recovery })
  }
  function remove(t, by, who, whichMachines, recovery) {
    const persons = who.map(p => person(p).id)
    const machines = whichMachines.map(m => machine(m).id)
    const leaves = m => persons.includes(m.person) || machines.includes(m.id)
    const epoch = nextEpoch(t, current(t).filter(m => !leaves(m)), (recovery ?? t.recovery).pub.box)
    const fields = { persons, machines, epoch, ...(recovery ? { recoveryKeys: recovery.pub } : {}) }
    return draft(t, 'remove', by, fields, (st, seq) => {
      for (const p of st.persons) if (p.to === null && persons.includes(p.id)) p.to = seq
      for (const m of st.machines) if (m.to === null && leaves(m)) m.to = seq
      enterEpoch(st, epoch, seq)
      if (recovery) enterRecovery(st, recovery.pub)
    }, { recovery })
  }
  function rekey(t, by, recovery) {
    const epoch = nextEpoch(t, current(t), (recovery ?? t.recovery).pub.box)
    return draft(t, 'rekey', by, { epoch, ...(recovery ? { recoveryKeys: recovery.pub } : {}) }, (st, seq) => {
      enterEpoch(st, epoch, seq)
      if (recovery) enterRecovery(st, recovery.pub)
    }, { recovery })
  }
  const settings = (t, by, retentionDays) => draft(t, 'settings', by, { retentionDays }, st => { st.retentionDays = retentionDays })
  function recover(t, who, machineLabel, recovery) {
    const m = labelled(machineLabel)
    const p = person(who).id
    const old = current(t).filter(x => x.person === p)
    const epoch = nextEpoch(t, [...current(t).filter(x => x.person !== p), m], recovery.pub.box)
    const fields = { person: p, machine: m, machines: old.map(x => x.id), recoveryKeys: recovery.pub, epoch }
    return draft(t, 'recover', machineLabel, fields, (st, seq) => {
      for (const x of st.machines) if (x.to === null && x.person === p) x.to = seq
      st.machines.push({ id: m.id, person: p, label: m.label, sign: m.sign, box: m.box, invite: null, from: seq, to: null })
      st.usedKeys.push(m.sign, m.box)
      enterRecovery(st, recovery.pub)
      enterEpoch(st, epoch, seq)
    }, { seed: t.recovery.seed, machineSeed: actors[machineLabel].sign, recovery })
  }
  const end = (t, by) => draft(t, 'team-deleted', by, {}, st => { st.deleted = true })

  const recovery2 = recoveryOf(2)
  const recovery3 = recoveryOf(3)

  // ---- accepted chains, which the refused ones start from
  const one = genesis()                                                             // Alice, owner, alice1
  accept('genesis alone', one)
  const invited = add(one, invite(one, 'alice1', 'bob'))
  accept('an owner invites a member', invited)
  const two = add(invited, join(invited, 'bob', 'bob1', 'bob'))                      // Bob, member, bob1
  const bobInvites = add(two, invite(two, 'bob1', 'bob2', 'bob'))
  const three = add(bobInvites, join(bobInvites, 'bob2', 'bob2'))                    // and bob2
  accept('a member joins, invites their own second machine and it joins', three)
  const carolInvited = add(three, invite(three, 'alice1', 'carol'))
  const four = add(carolInvited, join(carolInvited, 'carol', 'carol1', 'carol'))     // Carol, member, carol1
  const owners = add(four, promote(four, 'alice1', 'bob'))                           // Bob is an owner
  accept('a member becomes an owner', owners)
  const demoted = add(owners, demote(owners, 'alice1', 'bob', recovery2))
  accept('an owner becomes a member, with a new epoch and recovery keys', demoted)
  const revoked = add(carolInvited, revoke(carolInvited, 'alice1', 'carol'))
  accept('an owner revokes an invitation', revoked)
  const bobRevokes = add(bobInvites, revoke(bobInvites, 'bob1', 'bob2'))
  accept('a member revokes the invitation they issued', bobRevokes)
  const aliceRevokes = add(bobInvites, revoke(bobInvites, 'alice1', 'bob2'))
  accept('an owner revokes an invitation a member issued', aliceRevokes)
  const carolGone = add(four, remove(four, 'alice1', ['carol'], []))
  accept('an owner removes a member', carolGone)
  const bobGone = add(owners, remove(owners, 'alice1', ['bob'], [], recovery2))
  accept('an owner removes another owner and both their machines', bobGone)
  const lostSecond = add(three, remove(three, 'bob1', [], ['bob2']))
  accept('a member removes their own second machine', lostSecond)
  const mixed = add(four, remove(four, 'alice1', ['carol'], ['bob2']))
  accept('a person and another person\'s machine removed together', mixed)
  const machineless = add(three, remove(three, 'alice1', [], ['bob1', 'bob2']))
  accept('an owner removes every machine of a member', machineless)
  const backInvited = add(machineless, invite(machineless, 'alice1', 'bob3', 'bob'))
  const back = add(backInvited, join(backInvited, 'bob3', 'bob3'))
  accept('an owner brings back a person with no machine', back)
  const rekeyed = add(two, rekey(two, 'alice1'))
  accept('rekey, the recovery keys kept', rekeyed)
  const rekeyedNew = add(two, rekey(two, 'alice1', recovery2))
  accept('rekey with new recovery keys', rekeyedNew)
  accept('settings 30', add(two, settings(two, 'alice1', 30)))
  accept('settings 36500', add(two, settings(two, 'alice1', 36500)))
  accept('settings null', add(two, settings(two, 'alice1', null)))
  const recovered = add(two, recover(two, 'alice', 'alice2', recovery2))
  accept('recover ends the owner\'s earlier machine', recovered)
  const twiceRecovered = add(recovered, recover(recovered, 'alice', 'alice3', recovery3))
  accept('recover again, by the new recovery key', twiceRecovered)
  const bobBare = add(owners, remove(owners, 'alice1', [], ['bob1', 'bob2']))
  accept('an owner removes every machine of another owner, who stays an owner', bobBare)
  accept('recover where no machine was left', add(bobBare, recover(bobBare, 'bob', 'bob3', recovery2)))
  const staleInvite = add(carolInvited, rekey(carolInvited, 'alice1'))
  accept('an invitation of an older epoch keeps its record', staleInvite)
  const deleted = add(two, end(two, 'alice1'))
  accept('team deleted', deleted)
  const later = add(carolGone, settings(carolGone, 'alice1', 90))
  accept('the log goes on after a removal', later)

  // ---- refused, each with one thing wrong
  const zero32 = toB64(Buffer.alloc(32))
  const smallOrder = toB64(Buffer.concat([Buffer.from([1]), Buffer.alloc(31)]))
  const oneSpare = id => id.slice(0, -1) + String.fromCharCode(id.charCodeAt(id.length - 1) + 1) // the same bytes, spelt another way

  // seq and prev
  refuse('seq skipped', 'log_conflict', two, settings(two, 'alice1', 30), p => { p.seq += 1 })
  refuse('seq repeated', 'log_conflict', two, settings(two, 'alice1', 30), p => { p.seq -= 1 })
  refuse('prev of another record', 'log_conflict', two, settings(two, 'alice1', 30), p => { p.prev = two.st.team })
  refuse('genesis with seq 2', 'log_conflict', null, genesisDraft(), p => { p.seq = 2 })
  refuse('a second genesis', 'log_conflict', one, genesisDraft())
  refuse('a first record that is not genesis', 'log_conflict', null, settings(one, 'alice1', 30), p => { p.seq = 1 })

  // rights
  refuse('a member invites a member', 'forbidden', two, invite(two, 'bob1', 'carol'))
  refuse('a member invites a machine for an owner', 'forbidden', two, invite(two, 'bob1', 'x', 'alice'))
  refuse('a member invites a machine for a member with none', 'forbidden', add(four, remove(four, 'alice1', [], ['carol1'])),
    invite(add(four, remove(four, 'alice1', [], ['carol1'])), 'bob1', 'x', 'carol'))
  refuse('a member promotes', 'forbidden', four, promote(four, 'bob1', 'carol'))
  refuse('a member promotes themselves', 'forbidden', two, promote(two, 'bob1', 'bob'))
  refuse('a member rekeys', 'forbidden', two, rekey(two, 'bob1'))
  refuse('a member changes the settings', 'forbidden', two, settings(two, 'bob1', 30))
  refuse('a member deletes the team', 'forbidden', two, end(two, 'bob1'))
  refuse('a member removes another person', 'forbidden', four, remove(four, 'bob1', ['carol'], []))
  refuse('a member removes another person\'s machine', 'forbidden', four, remove(four, 'bob1', [], ['carol1']))
  refuse('a member revokes an owner\'s invitation', 'forbidden', carolInvited, revoke(carolInvited, 'bob1', 'carol'))
  refuse('an owner who became a member rekeys', 'forbidden', demoted, rekey(demoted, 'bob1'))
  refuse('an owner removes themselves', 'forbidden', owners, remove(owners, 'alice1', ['alice'], [], recovery2))
  refuse('an owner demotes themselves', 'forbidden', owners, demote(owners, 'alice1', 'alice', recovery2))
  refuse('a remove that lists the signing machine', 'forbidden', three, remove(three, 'bob1', [], ['bob1']))
  refuse('an owner invites a machine for a person who has one', 'forbidden', two, invite(two, 'alice1', 'x', 'bob'))
  refuse('an owner invites a machine for a removed person', 'invalid', carolGone, invite(carolGone, 'alice1', 'x', 'carol'))
  refuse('an owner invites a machine for an unknown person', 'invalid', two, invite(two, 'alice1', 'x', 'mallory'))

  // signers
  refuse('signed by a removed machine', 'unauthenticated', lostSecond, invite(lostSecond, 'bob2', 'x', 'bob'))
  refuse('signed by a machine of a removed person', 'unauthenticated', bobGone, settings(bobGone, 'bob1', 30))
  refuse('signed by a machine never seen', 'unauthenticated', two, settings(two, 'mallory1', 30))
  refuse('signed with another machine\'s key', 'unauthenticated', two, settings(two, 'alice1', 30), (p, d) => { d.seed = actors.bob1.sign })
  refuse('genesis signed with another key', 'unauthenticated', null, genesisDraft(), (p, d) => { d.seed = actors.bob1.sign })
  refuse('a signature made for a message', 'unauthenticated', two, settings(two, 'alice1', 30), null,
    r => ({ ...r, sig: signPayload('message', actors.alice1.sign, settings(two, 'alice1', 30).payload).sig }))
  refuse('genesis by another id', 'invalid', null, genesisDraft(), p => { p.by = machine('bob1').id })
  refuse('join by another id', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), p => { p.by = machine('alice1').id })
  refuse('recover by another id', 'invalid', two, recover(two, 'alice', 'alice2', recovery2), p => { p.by = machine('alice1').id })

  // invitations and joining
  refuse('join twice on one invitation', 'invite_closed', two, join(two, 'bob', 'mallory1', 'mallory'))
  refuse('join on a revoked invitation', 'invite_closed', revoked, join(revoked, 'carol', 'carol1', 'carol'))
  refuse('join on an invitation of an older epoch', 'invite_closed', staleInvite, join(staleInvite, 'carol', 'carol1', 'carol'))
  refuse('join on an unknown invitation', 'invite_closed', two, join(two, 'nobody', 'carol1', 'carol'))
  refuse('join signed by another invitation\'s key', 'unauthenticated', invited, join(invited, 'bob', 'bob1', 'bob'), (p, d) => { d.seed = inviteOf('carol').seed })
  refuse('join with no machineSig', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), (p, d) => { d.machineSeed = null })
  refuse('join with another machine\'s machineSig', 'unauthenticated', invited, join(invited, 'bob', 'bob1', 'bob'), (p, d) => { d.machineSeed = actors.alice1.sign })
  refuse('join with a person, for a machine invitation', 'invalid', bobInvites, join(bobInvites, 'bob2', 'bob2'), p => { p.person = person('mallory') })
  refuse('join with no person, for a member invitation', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), p => { delete p.person })
  refuse('join with an unknown field', 'unknown_field', invited, join(invited, 'bob', 'bob1', 'bob'), p => { p.role = 'owner' })
  refuse('join with an unknown field in its machine', 'unknown_field', invited, join(invited, 'bob', 'bob1', 'bob'), p => { p.machine.os = 'x' })
  refuse('join with an unknown field in its person', 'unknown_field', invited, join(invited, 'bob', 'bob1', 'bob'), p => { p.person.role = 'owner' })
  refuse('invite-revoked of an unknown invitation', 'invite_closed', two, revoke(two, 'alice1', 'nobody'))
  refuse('invite-revoked of a used invitation', 'invite_closed', two, revoke(two, 'alice1', 'bob'))
  refuse('invite-revoked of a revoked invitation', 'invite_closed', revoked, revoke(revoked, 'alice1', 'carol'))
  refuse('invite-revoked of an older epoch\'s invitation', 'invite_closed', staleInvite, revoke(staleInvite, 'alice1', 'carol'))
  refuse('a member invitation that names a person', 'invalid', two, invite(two, 'alice1', 'carol'), p => { p.person = person('bob').id })
  refuse('a machine invitation with no person', 'invalid', two, invite(two, 'bob1', 'bob2', 'bob'), p => { delete p.person })
  refuse('an invitation of an unknown kind', 'invalid', two, invite(two, 'alice1', 'carol'), p => { p.kind = 'owner' })
  refuse('an invitation with a date that does not exist', 'invalid', two, invite(two, 'alice1', 'carol'), p => { p.expiresAt = '2026-02-30T10:00:00Z' })

  // machineSig and the outer record
  for (const [name, t, d] of [['settings', two, settings(two, 'alice1', 30)], ['genesis', null, genesisDraft()], ['invite', two, invite(two, 'alice1', 'carol')]]) {
    refuse(`machineSig on ${name}`, 'unknown_field', t, d, (p, x) => { x.machineSeed = actors.alice1.sign })
  }
  refuse('another field beside payload and sig', 'unknown_field', two, settings(two, 'alice1', 30), null, r => ({ ...r, extra: 1 }))
  refuse('no sig', 'invalid', two, settings(two, 'alice1', 30), null, r => ({ payload: r.payload }))
  refuse('a sig of 63 bytes', 'invalid', two, settings(two, 'alice1', 30), null, r => ({ ...r, sig: toB64(fromB64(r.sig).slice(0, 63)) }))
  refuse('a machineSig of 63 bytes', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), null, r => ({ ...r, machineSig: toB64(fromB64(r.machineSig).slice(0, 63)) }))

  // ids and keys are new
  refuse('a machine id seen before', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), p => { p.machine.id = machine('alice1').id; p.by = p.machine.id })
  refuse('a removed machine\'s id', 'invalid', add(carolGone, invite(carolGone, 'alice1', 'x')), join(add(carolGone, invite(carolGone, 'alice1', 'x')), 'x', 'mallory1', 'mallory'),
    p => { p.machine.id = machine('carol1').id; p.by = p.machine.id })
  refuse('a removed person\'s id', 'invalid', add(carolGone, invite(carolGone, 'alice1', 'x')), join(add(carolGone, invite(carolGone, 'alice1', 'x')), 'x', 'mallory1', 'mallory'),
    p => { p.person.id = person('carol').id })
  refuse('a person id that is a machine\'s', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), p => { p.person.id = machine('alice1').id })
  refuse('an invitation id seen before', 'invalid', two, invite(two, 'alice1', 'carol'), p => { p.invite = inviteOf('bob').id })
  refuse('an invitation id that is a person\'s', 'invalid', two, invite(two, 'alice1', 'carol'), p => { p.invite = person('bob').id })
  refuse('a machine id that is its own invitation\'s', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), p => { p.machine.id = p.invite; p.by = p.invite })
  refuse('one id for the person and the machine of a join', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), p => { p.person.id = p.machine.id })
  refuse('one id for the person and the machine of a genesis', 'invalid', null, genesisDraft(), p => { p.person.id = p.machine.id })
  refuse('recover with a machine id seen before', 'invalid', two, recover(two, 'alice', 'alice2', recovery2), p => {
    p.machine.id = machine('alice1').id; p.by = p.machine.id; p.epoch.wraps.at(-1).machine = p.machine.id
  })
  refuse('an id spelt another way', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), p => { p.person.id = oneSpare(p.person.id) })
  refuse('an id of 15 bytes', 'invalid', two, invite(two, 'alice1', 'carol'), p => { p.invite = toB64(fromB64(p.invite).slice(0, 15)) })
  refuse('by that is not an id', 'invalid', two, settings(two, 'alice1', 30), p => { p.by = 'alice' })
  refuse('a box key seen before', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), p => { p.machine.box = machine('alice1').box })
  refuse('a sign key seen before', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), (p, d) => { p.machine.sign = machine('alice1').sign; d.machineSeed = actors.alice1.sign })
  refuse('a removed machine\'s sign key', 'invalid', add(carolGone, invite(carolGone, 'alice1', 'x')), join(add(carolGone, invite(carolGone, 'alice1', 'x')), 'x', 'mallory1', 'mallory'),
    (p, d) => { p.machine.sign = machine('carol1').sign; d.machineSeed = actors.carol1.sign })
  refuse('a machine with the key of its invitation', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), (p, d) => { p.machine.sign = inviteOf('bob').key; d.machineSeed = inviteOf('bob').seed })
  refuse('an invitation with a machine\'s key', 'invalid', two, invite(two, 'alice1', 'carol'), p => { p.key = machine('bob1').sign })
  refuse('recovery keys used before', 'invalid', two, rekey(two, 'alice1', recovery2), p => { p.recoveryKeys = recovery1.pub })
  // a key that is a valid Ed25519 point and also stands as an X25519 one: any 32 bytes do for the second
  for (const [name, t, d] of [
    ['genesis', null, genesisDraft()], ['rekey', two, rekey(two, 'alice1', recovery2)], ['role', owners, demote(owners, 'alice1', 'bob', recovery2)],
    ['remove', owners, remove(owners, 'alice1', ['bob'], [], recovery2)], ['recover', two, recover(two, 'alice', 'alice2', recovery2)]
  ]) refuse(`recovery sign equal to its box, in ${name}`, 'invalid', t, d, p => { p.recoveryKeys.box = p.recoveryKeys.sign })
  refuse('machine sign equal to its box, in join', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), p => { p.machine.box = p.machine.sign })
  refuse('recover with one box key for the machine and the recovery', 'invalid', two, recover(two, 'alice', 'alice2', recovery2), p => { p.recoveryKeys.box = p.machine.box })
  refuse('recover with the machine\'s sign key as the recovery one', 'invalid', two, recover(two, 'alice', 'alice2', recovery2), p => { p.recoveryKeys.sign = p.machine.sign })
  refuse('genesis with one box key for the machine and the recovery', 'invalid', null, genesisDraft(), p => { p.recoveryKeys.box = p.machine.box })

  // small order keys
  refuse('small order sign key in a machine', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), p => { p.machine.sign = smallOrder })
  refuse('small order sign key in an invitation', 'invalid', two, invite(two, 'alice1', 'carol'), p => { p.key = smallOrder })
  refuse('small order box key in a machine', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), p => { p.machine.box = zero32 })
  refuse('small order box key in the machine of a genesis', 'invalid', null, genesisDraft(), p => { p.machine.box = zero32 })
  refuse('small order box key in the machine of a recover', 'invalid', two, recover(two, 'alice', 'alice2', recovery2), p => { p.machine.box = zero32 })
  for (const [name, t, d] of [
    ['genesis', null, genesisDraft()], ['rekey', two, rekey(two, 'alice1', recovery2)], ['role', owners, demote(owners, 'alice1', 'bob', recovery2)],
    ['remove', owners, remove(owners, 'alice1', ['bob'], [], recovery2)], ['recover', two, recover(two, 'alice', 'alice2', recovery2)]
  ]) {
    refuse(`small order recovery sign, in ${name}`, 'invalid', t, d, p => { p.recoveryKeys.sign = smallOrder })
    refuse(`small order recovery box, in ${name}`, 'invalid', t, d, p => { p.recoveryKeys.box = zero32 })
  }

  // epochs
  for (const [name, t, d] of [
    ['rekey', two, rekey(two, 'alice1')], ['role', owners, demote(owners, 'alice1', 'bob', recovery2)],
    ['remove', four, remove(four, 'alice1', ['carol'], [])], ['recover', two, recover(two, 'alice', 'alice2', recovery2)]
  ]) {
    refuse(`wraps without one remaining machine, in ${name}`, 'invalid', t, d, p => { p.epoch.wraps.shift() })
    refuse(`wraps with one machine twice, in ${name}`, 'invalid', t, d, p => { p.epoch.wraps.push(p.epoch.wraps[0]) })
    refuse(`wraps for a machine never seen, in ${name}`, 'invalid', t, d, p => { p.epoch.wraps.push({ ...p.epoch.wraps[0], machine: machine('mallory1').id }) })
    refuse(`epoch number skipped, in ${name}`, 'invalid', t, d, p => { p.epoch.number += 1 })
    refuse(`epoch number repeated, in ${name}`, 'invalid', t, d, p => { p.epoch.number -= 1 })
    refuse(`an unknown field in the epoch, in ${name}`, 'unknown_field', t, d, p => { p.epoch.extra = 1 })
  }
  refuse('wraps for the person removed', 'invalid', four, remove(four, 'alice1', ['carol'], []), p => { p.epoch.wraps.push({ ...p.epoch.wraps[0], machine: machine('carol1').id }) })
  refuse('wraps for a machine removed before', 'invalid', carolGone, rekey(carolGone, 'alice1'), p => { p.epoch.wraps.push({ ...p.epoch.wraps[0], machine: machine('carol1').id }) })
  refuse('wraps without the new machine, in recover', 'invalid', two, recover(two, 'alice', 'alice2', recovery2), p => { p.epoch.wraps.pop() })
  refuse('wraps with the machine that recover ends', 'invalid', two, recover(two, 'alice', 'alice2', recovery2), p => { p.epoch.wraps.push({ ...p.epoch.wraps[0], machine: machine('alice1').id }) })
  refuse('genesis with epoch 2', 'invalid', null, genesisDraft(), p => { p.epoch.number = 2 })
  refuse('genesis with no wrap', 'invalid', null, genesisDraft(), p => { p.epoch.wraps = [] })
  refuse('a wrap whose nonce has 11 bytes', 'invalid', two, rekey(two, 'alice1'), p => { p.epoch.wraps[0].nonce = toB64(Buffer.alloc(11)) })

  // the fields' own rules
  refuse('a genesis that keeps 30 days', 'invalid', null, genesisDraft(), p => { p.retentionDays = 30 })
  for (const [name, days] of [['29', 29], ['36501', 36501], ['30.5', 30.5], ['a string', '30'], ['0', 0]]) {
    refuse(`settings ${name}`, 'invalid', two, settings(two, 'alice1', 30), p => { p.retentionDays = days })
  }
  refuse('settings with no retentionDays', 'invalid', two, settings(two, 'alice1', 30), p => { delete p.retentionDays })
  refuse('another team\'s id', 'invalid', two, settings(two, 'alice1', 30), p => { p.team = zero32 })
  refuse('a role that changes nothing', 'invalid', owners, promote(owners, 'alice1', 'bob'))
  refuse('a demotion of a member', 'invalid', four, demote(four, 'alice1', 'bob', recovery2))
  refuse('a role for an unknown person', 'invalid', two, promote(two, 'alice1', 'mallory'))
  refuse('a role for a removed person', 'invalid', carolGone, promote(carolGone, 'alice1', 'carol'))
  refuse('an unknown role', 'invalid', two, promote(two, 'alice1', 'bob'), p => { p.role = 'admin' })
  refuse('a promotion with an epoch and recovery keys', 'invalid', four, promote(four, 'alice1', 'bob'), p => { Object.assign(p, copy({ epoch: rekey(four, 'alice1', recovery2).payload.epoch, recoveryKeys: recovery2.pub })) })
  refuse('a promotion with an epoch', 'invalid', four, promote(four, 'alice1', 'bob'), p => { p.epoch = rekey(four, 'alice1').payload.epoch })
  refuse('a promotion with recovery keys', 'invalid', four, promote(four, 'alice1', 'bob'), p => { p.recoveryKeys = recovery2.pub })
  refuse('a demotion with no epoch', 'invalid', owners, demote(owners, 'alice1', 'bob', recovery2), p => { delete p.epoch })
  refuse('a demotion with no recovery keys', 'invalid', owners, demote(owners, 'alice1', 'bob', recovery2), p => { delete p.recoveryKeys })
  refuse('a remove of an owner with no recovery keys', 'invalid', owners, remove(owners, 'alice1', ['bob'], [], recovery2), p => { delete p.recoveryKeys })
  refuse('a remove of a member with recovery keys', 'invalid', four, remove(four, 'alice1', ['carol'], []), p => { p.recoveryKeys = recovery2.pub })
  refuse('a remove of an owner\'s machine with recovery keys', 'invalid', owners, remove(owners, 'alice1', [], ['bob2']), p => { p.recoveryKeys = recovery2.pub })
  refuse('a remove of nobody', 'invalid', two, remove(two, 'alice1', [], []))
  refuse('a remove with one person twice', 'invalid', four, remove(four, 'alice1', ['carol'], []), p => { p.persons.push(p.persons[0]) })
  refuse('a remove with one machine twice', 'invalid', three, remove(three, 'alice1', [], ['bob2']), p => { p.machines.push(p.machines[0]) })
  refuse('a remove with a machine beside its person', 'invalid', four, remove(four, 'alice1', ['carol'], []), p => { p.machines.push(machine('carol1').id) })
  refuse('a remove of an unknown person', 'invalid', two, remove(two, 'alice1', ['mallory'], []))
  refuse('a remove of a person already removed', 'invalid', carolGone, remove(carolGone, 'alice1', ['carol'], []))
  refuse('a remove of an unknown machine', 'invalid', two, remove(two, 'alice1', [], ['mallory1']))
  refuse('a remove of a machine already removed', 'invalid', lostSecond, remove(lostSecond, 'alice1', [], ['bob2']))
  refuse('a remove whose persons is not a list', 'invalid', two, remove(two, 'alice1', ['bob'], []), p => { p.persons = p.persons[0] })
  refuse('a name of 61 characters', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), p => { p.person.name = 'a'.repeat(61) })
  refuse('a label with a newline', 'invalid', invited, join(invited, 'bob', 'bob1', 'bob'), p => { p.machine.label = 'Computer\n1' })
  refuse('an empty team name', 'invalid', null, genesisDraft(), p => { p.teamName = '' })
  refuse('an at that is not a time', 'invalid', two, settings(two, 'alice1', 30), p => { p.at = 'today' })
  refuse('a seq that is not a whole number', 'invalid', two, settings(two, 'alice1', 30), p => { p.seq = String(p.seq) })

  // recovery
  refuse('recover by the old recovery key', 'unauthenticated', rekeyedNew, recover(rekeyedNew, 'alice', 'alice2', recovery3), (p, d) => { d.seed = recovery1.seed })
  refuse('recover for a member', 'forbidden', two, recover(two, 'bob', 'bob2', recovery2))
  refuse('recover for an unknown person', 'invalid', two, recover(two, 'mallory', 'mallory1', recovery2))
  refuse('recover for a removed person', 'invalid', bobGone, recover(bobGone, 'bob', 'bob3', recovery3))
  refuse('recover that misses an earlier machine', 'invalid', owners, recover(owners, 'bob', 'bob3', recovery2), p => { p.machines.pop() })
  refuse('recover that lists a machine twice', 'invalid', two, recover(two, 'alice', 'alice2', recovery2), p => { p.machines.push(p.machines[0]) })
  refuse('recover that lists another person\'s machine', 'invalid', two, recover(two, 'alice', 'alice2', recovery2), p => { p.machines.push(machine('bob1').id) })
  refuse('recover that lists a machine already removed', 'invalid', recovered, recover(recovered, 'alice', 'alice3', recovery3), p => { p.machines.push(machine('alice1').id) })
  refuse('recover with no machineSig', 'invalid', two, recover(two, 'alice', 'alice2', recovery2), (p, d) => { d.machineSeed = null })
  refuse('recover with another machine\'s machineSig', 'unauthenticated', two, recover(two, 'alice', 'alice2', recovery2), (p, d) => { d.machineSeed = actors.bob1.sign })
  refuse('recover with no recovery keys', 'invalid', two, recover(two, 'alice', 'alice2', recovery2), p => { delete p.recoveryKeys })

  // after the end, and versions
  refuse('settings after team-deleted', 'team_deleted', deleted, settings(deleted, 'alice1', 30))
  refuse('recover after team-deleted', 'team_deleted', deleted, recover(deleted, 'alice', 'alice2', recovery2))
  refuse('a wrong seq after team-deleted', 'team_deleted', deleted, settings(deleted, 'alice1', 30), p => { p.seq += 5 })
  refuse('an unknown type', 'unknown_type', two, settings(two, 'alice1', 30), p => { p.type = 'archive' })
  refuse('an unknown field', 'unknown_field', two, settings(two, 'alice1', 30), p => { p.extra = 1 })
  refuse('a field of another type', 'unknown_field', two, settings(two, 'alice1', 30), p => { p.persons = [] })
  refuse('v 2', 'unknown_version', two, settings(two, 'alice1', 30), p => { p.v = 2 })
  refuse('v 2 with a type and fields of its own', 'unknown_version', two, settings(two, 'alice1', 30), p => { p.v = 2; p.type = 'archive'; p.extra = 1 })
  refuse('v that is not a number', 'invalid', two, settings(two, 'alice1', 30), p => { p.v = '1' })

  // the order of the checks: two things wrong, and the first one is the answer
  refuse('order: an unknown field before the seq', 'unknown_field', two, settings(two, 'alice1', 30), p => { p.extra = 1; p.seq += 1 })
  refuse('order: a bad time before the signature', 'invalid', two, settings(two, 'alice1', 30), (p, d) => { p.at = 'today'; d.seed = actors.bob1.sign })
  refuse('order: the seq before the signature', 'log_conflict', two, settings(two, 'alice1', 30), (p, d) => { p.seq += 1; d.seed = actors.bob1.sign })
  refuse('order: the signature before the right', 'unauthenticated', two, settings(two, 'bob1', 30), (p, d) => { d.seed = actors.alice1.sign })
  refuse('order: the right before the epoch', 'forbidden', two, rekey(two, 'bob1'), p => { p.epoch.number += 1 })
  refuse('order: the right before who is removed', 'forbidden', two, remove(two, 'bob1', ['mallory'], []))
  refuse('order: the invitation before its signature', 'invite_closed', two, join(two, 'bob', 'mallory1', 'mallory'), (p, d) => { d.seed = actors.bob1.sign })
  refuse('order: the signature before the new ids', 'unauthenticated', invited, join(invited, 'bob', 'bob1', 'bob'), (p, d) => { p.person.id = person('alice').id; d.seed = actors.bob1.sign })

  // sizes, by padding inside the JSON; signed over the padded bytes
  function padded(name, reason, d, size) {
    const text = JSON.stringify(d.payload)
    const fill = size - Buffer.byteLength(text)
    const bytes = text[0] + ' '.repeat(fill) + text.slice(1)
    const data = Buffer.from(`${PREFIX}log\n${bytes}`)
    const sig = toB64(ed25519Sign(ed25519FromSeed(fromB64(d.seed)).privateKey, data))
    const payload = { $b64: { $concat: [text[0], { $repeat: [' ', fill] }, text.slice(1)] } }
    addCase({ name, op: 'chain', in: { records: [...two.records.map(place), { payload, sig }] }, refuse: reason, at: two.records.length + 1 })
  }
  padded('a rekey of 720001 bytes', 'too_large', rekey(two, 'alice1'), 720001)
  padded('a rekey of 720000 bytes, padded', 'invalid', rekey(two, 'alice1'), 720000)
  padded('a settings of 4097 bytes', 'too_large', settings(two, 'alice1', 30), 4097)
  padded('a settings of 4096 bytes, padded', 'invalid', settings(two, 'alice1', 30), 4096)
  refuse('a payload that is not JSON', 'invalid', two, settings(two, 'alice1', 30), null, r => ({ ...r, payload: b64Text('{') }))
  refuse('a payload that is a list', 'invalid', two, settings(two, 'alice1', 30), null, r => ({ ...r, payload: b64Text('[]') }))

  // ---- readRecord: the shape alone, with no state and no signature looked at
  const wire = signed({ ...settings(two, 'alice1', 30), seed: actors.bob1.sign })
  addCase({ name: 'readRecord reads the shape and the hash', op: 'readRecord', in: { record: wire },
    out: { record: settings(two, 'alice1', 30).payload, hash: toB64(sha256(fromB64(wire.payload))), bytes: wire.payload } })
  addCase({ name: 'readRecord of an unknown field', op: 'readRecord', in: { record: signed({ seed: actors.alice1.sign, payload: { ...settings(two, 'alice1', 30).payload, extra: 1 } }) }, refuse: 'unknown_field' })

  // ---- epochs
  const team = two.st.team
  const [a, b] = [machine('alice1'), machine('bob1')]
  const held = [teamKey(1), null, teamKey(3)]
  const random = randomFrom('makeEpoch')
  const epoch3 = epochOf({ team, number: 3, machines: [a, b], recovery: recovery1.pub.box, keys: held, random })
  const checks = [1, 2, 3].map(n => keyCheck(teamKey(n), n))
  addCase({
    name: 'makeEpoch 3, with epoch 2 not held: the new key is added as the last', op: 'makeEpoch',
    in: { team, number: 3, key: toB64(teamKey(3)), keys: [toB64(teamKey(1)), null], machines: [a, b].map(m => ({ id: m.id, box: m.box })), recoveryBox: recovery1.pub.box, random: random.all() },
    out: { epoch: epoch3 }
  })
  const first = genesisDraft().payload.epoch
  const drawn = randomFrom('genesis')
  for (const n of [32, 12, 32, 12]) drawn(n)
  addCase({
    name: 'makeEpoch 1, for a genesis', op: 'makeEpoch',
    in: { team: 'genesis', number: 1, key: toB64(teamKey(1)), keys: [], machines: [{ id: a.id, box: a.box }], recoveryBox: recovery1.pub.box, random: drawn.all() },
    out: { epoch: first }
  })
  const opens = (name, label, epoch, key, forTeam = team) =>
    addCase({ name, op: 'openEpoch', in: { box: actors[label].box, machine: machine(label).id, team: forTeam, epoch }, out: { key: key && toB64(key) } })
  opens('openEpoch, the first machine', 'alice1', epoch3, teamKey(3))
  opens('openEpoch, the second machine', 'bob1', epoch3, teamKey(3))
  opens('openEpoch of a genesis', 'alice1', first, teamKey(1), 'genesis')
  opens('openEpoch with no wrap for it', 'carol1', epoch3, null)
  opens('openEpoch in another team', 'alice1', epoch3, null, zero32)
  const other = randomFrom('another key')
  const wrongKey = { machine: a.id, ...wrapForBox(a.box, teamKey(9), aadMachine(team, 3, a.id), other(32), other(12)) }
  opens('openEpoch of a wrap that holds another key', 'alice1', { ...epoch3, wraps: [wrongKey, epoch3.wraps[1]] }, null)
  const shortKey = { machine: a.id, ...wrapForBox(a.box, teamKey(3).slice(0, 31), aadMachine(team, 3, a.id), other(32), other(12)) }
  opens('openEpoch of a wrap that holds 31 bytes', 'alice1', { ...epoch3, wraps: [shortKey] }, null)
  opens('openEpoch of a wrap of random bytes', 'alice1', { ...epoch3, wraps: [{ ...epoch3.wraps[0], ct: toB64(Buffer.concat([digest('r1'), digest('r2').slice(0, 16)])) }] }, null)
  opens('openEpoch of a wrap with a small order eph', 'alice1', { ...epoch3, wraps: [{ ...epoch3.wraps[0], eph: zero32 }] }, null)
  opens('openEpoch where the check is another', 'alice1', { ...epoch3, check: checks[0] }, null)
  const opensAll = (name, first20, epoch, keys, sums = checks) =>
    addCase({ name, op: 'openRecovery', in: { first20: toB64(first20), team, epoch, checks: sums }, out: { keys: keys.map(k => k && toB64(k)) } })
  opensAll('openRecovery gives every key held', recovery1.first20, epoch3, held)
  opensAll('openRecovery by another code', recovery2.first20, epoch3, [null, null, null])
  opensAll('openRecovery where one key does not match its check', recovery1.first20, epoch3, [null, null, teamKey(3)], [checks[1], checks[1], checks[2]])
  const short = randomFrom('short list')
  opensAll('openRecovery of a list that is too short', recovery1.first20,
    { ...epoch3, recoveryWrap: wrapForBox(recovery1.pub.box, packKeys(held.slice(0, 2)), aadRecovery(team, 3), short(32), short(12)) }, [null, null, null])

  // ---- openInvites: used, revoked and older ones are out
  let t = add(two, invite(two, 'alice1', 'old'))
  t = add(t, rekey(t, 'alice1'))
  t = add(t, invite(t, 'alice1', 'gone'))
  t = add(t, revoke(t, 'alice1', 'gone'))
  t = add(t, invite(t, 'alice1', 'carol'))
  addCase({ name: 'openInvites gives only the open ones of this epoch', op: 'openInvites', in: { state: t.st }, out: { invites: [t.st.invites.at(-1)] } })

  // the runner builds the state: every place taken, and a long history of epochs
  addCase({ name: 'a rekey for 500 machines after 10000 epochs', op: 'largeEpoch', in: { persons: 100, machines: 500, epochs: 10000 }, out: { accepted: true, fits: true } })

  return { actors, records: pool, cases }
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
