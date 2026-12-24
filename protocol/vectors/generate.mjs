// Independent second implementation using node:crypto only
// Never imports any file from protocol/
// Run twice: same bytes. --check: writes nothing, exits 1 naming the first file that differs.

import { createHash, createHmac, createCipheriv, createDecipheriv, generateKeyPairSync, sign, verify, diffieHellman, createPrivateKey, createPublicKey } from 'node:crypto'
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

  // openBox: bad aad (another invitation)
  const inviteAad = aadInvite(teamId, inviteId, 1)
  const inviteEph = seedFrom('invite-eph')
  const inviteNonce = seedFrom('invite-nonce').slice(0, 12)
  const inviteWrap = wrapForBox(rk.box, keyList, inviteAad, inviteEph, inviteNonce)
  const otherInviteId = toB64(sha256(Buffer.from('acme other invite')).slice(0, 16))
  const badInviteAad = aadInvite(teamId, otherInviteId, 1)
  cases.push({ name: 'openBox bad invite invalid', op: 'openBox', in: { secret: rk.boxSecret, wrap: inviteWrap, aad: badInviteAad }, refuse: 'invalid' })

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
  const yP2 = Buffer.from('efffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f', 'hex')
  // Actually p+2 in little endian
  const yP2Correct = Buffer.from('efffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f', 'hex')
  cases.push({ name: 'signPub y=p+2 not canonical invalid', op: 'signPub', in: { pub: toB64(yP2Correct) }, refuse: 'invalid' })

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
