# protocol/

The formats that the plugin and its server agree on, the code that writes, reads and checks them, run by both, and the vectors. It imports nothing from outside, so it runs in Node, in Orca's worker and in Cloudflare Workers.

**Not audited:** the algorithms are standard, their combination is ours, and nobody outside has reviewed it.

## Encoding

Binary values are base64url with no padding. A value has exactly one spelling: decoding and encoding again gives the same text, with the length of its field. Otherwise `invalid`.

A time is `YYYY-MM-DDTHH:MM:SS`, optionally a point and three digits, then `Z`. It is UTC, a date that exists, seconds from 00 to 59. Otherwise `invalid`.

A payload is written in one way: no space between tokens, no name twice in an object, whole numbers in decimal digits, only the escapes JSON requires, in their short form, no byte order mark, valid UTF-8. The order of the fields is free. Otherwise `invalid`.

A signature covers `craftar-communication/v1/<kind>`, a newline, then the payload bytes. `<kind>` is `log`, `message` or `auth`.

## Keys

| Name | Algorithm | Used for | Who holds |
|------|-----------|----------|-----------|
| Machine signing key | Ed25519 | signs messages, log records and the connection | the machine |
| Machine box key | X25519 | receives a new team key | the machine |
| Team key `K(n)` | random 32 bytes | root of the epoch's message keys | every machine that remains after epoch `n` starts |
| Key check of `K(n)` | HKDF | proves a received key is the right one | public |
| Message key | HKDF | one message | sender and recipient |
| Invitation keys | HKDF | an Ed25519 seed that signs the entry, and an AES key | the invitation issuer and the person who joins |
| Recovery keys | HKDF | an Ed25519 seed and an X25519 private key | whoever holds the recovery code |

Every HKDF uses SHA-256, the prefix `craftar-communication/v1/`, and outputs 32 bytes.

| Info | Salt |
|------|------|
| `key-check` | the epoch number in decimal |
| `message` | the message id (decoded) |
| `invite-sign` | the team id (decoded) |
| `invite-wrap` | the team id (decoded) |
| `recovery-sign` | empty |
| `recovery-box` | empty |
| `box-wrap` | ephemeral public key then recipient public key (both decoded) |

Wrapping for a public box key: an ephemeral X25519 key pair; an AES key from HKDF(the shared secret, salt = ephemeral then recipient, `box-wrap`); AES-256-GCM with 12 byte nonce and 16 byte tag. An all zero shared secret is refused. On the wire: `{eph, nonce, ct}`.

Weak public keys are refused: a small order Ed25519 key, or one not on the curve or not canonical; an X25519 key whose shared secret with any private key is all zero.

| What is encrypted | Associated data |
|-------------------|-----------------|
| a wrap for a machine | `craftar-communication/v1/machine-wrap`, team, epoch, machine |
| a wrap for recovery | `craftar-communication/v1/recovery-wrap`, team, epoch |
| a wrap for an invitation | `craftar-communication/v1/invite-wrap`, team, invitation, epoch |
| a message | `craftar-communication/v1/message`, team, id, conversation, sender person, sender machine, recipient, epoch |

The associated data is UTF-8 text: a label, then values as they appear in the JSON (ids in base64url, an epoch in decimal), joined by newlines with none at the end. In the first record, whose hash is the team id, the team's place is the word `genesis`.

## Codes

| Code | Prefix | Characters after the dot |
|------|--------|--------------------------|
| Create a team | `ccm1-team.` | 48 |
| Join as a new person | `ccm1-invite.` | 112 |
| Add a machine | `ccm1-machine.` | 112 |
| Bring back an owner | `ccm1-owner.` | 48 |

The part after the dot is the base64url of the code's bytes followed by the first 4 bytes of the SHA-256 of the prefix, dot included, and those bytes.

The recovery code is 56 characters of base32 (A to Z, 2 to 7), in groups of four with hyphens. It is 20 random bytes, then the first 15 bytes of the team id.

## Log records

Every payload has `v` (1), `type`, `team` (absent in `genesis`), `seq` (from 1, no gap), `prev` (SHA-256 of the previous payload bytes, absent in `genesis`), `at` (the time), and `by` (the machine that signs). The team's id is the SHA-256 of the first record's payload bytes (43 characters).

| Type | Signed by | Other fields | What it changes |
|------|-----------|--------------|-----------------|
| `genesis` | the new machine | `teamName`, `person`, `machine`, `retentionDays` (365), `recoveryKeys`, `epoch` | creates the team with one owner |
| `invite` | an owner, or the person's own machine | `invite`, `key`, `kind` (`member` or `machine`), `person` (only for `machine`), `expiresAt` | opens an invitation |
| `invite-revoked` | an owner, or the person who issued it | `invite` | closes an invitation |
| `join` | the invitation's key; the new machine in `machineSig` | `invite`, `machine`, `person` (only for `member`) | adds a person or a machine |
| `role` | an owner | `person`, `role`; also `epoch` and `recoveryKeys` when an owner becomes a member | changes a role |
| `remove` | an owner, or a person for their own machines | `persons`, `machines`, `epoch`; `recoveryKeys` when a removed person is an owner | removes persons and machines |
| `rekey` | an owner | `epoch`, `recoveryKeys` (optional) | starts a new epoch |
| `settings` | an owner | `retentionDays` | changes the retention period |
| `recover` | the current recovery key; the new machine in `machineSig` | `person`, `machine`, `machines`, `recoveryKeys`, `epoch` | brings back an owner, removes their earlier machines |
| `team-deleted` | an owner | | deletes the team |

A `machineSig` signs exactly what `sig` signs: the same payload bytes under the same `log` prefix.

### Epoch

`epoch` is `{number, check, wraps: [{machine, eph, nonce, ct}], recoveryWrap: {eph, nonce, ct}}`. `wraps` names every machine that remains, the new one included, exactly once.

The key list in `recoveryWrap` is `K(1)` to `K(n)`, 32 bytes each, in order; 32 zero bytes stand for a key its author does not hold.

## Message

```json
{
  "v": 1, "team": "...", "id": "...", "conversation": "...", "inReplyTo": "...",
  "from": { "person": "...", "machine": "..." }, "to": "...",
  "epoch": 3, "head": { "seq": 12, "hash": "..." }, "at": "2026-12-24T10:00:00Z",
  "nonce": "...", "ct": "..."
}
```

`ct` encrypts `{"title": "...", "text": "..."}`. A first message has a title and no `inReplyTo`; a reply has `inReplyTo` and no title.

The title is 1 to 200 characters, no newline or tab. The text is 1 to 32,768 bytes of UTF-8, plain text; newline and tab are allowed.

**Server checks**, in order: shape and size; the machine is current and is that person's (`unauthenticated`); the signature (`unauthenticated`); the epoch, older (`stale_epoch`) or above the current one (`invalid`); the head (`invalid`); the recipient, equal to the sender (`invalid`) or not current (`not_a_member`).

**Receiver checks**, in order: shape, size, `v`, `team`, and that it is mine. If the log holds the machine in `from`: signature (`unauthenticated`); head beyond the log (`head_ahead`) or another hash (`log_split`); machine current at `head.seq` and that person's (`unauthenticated`); epoch in force at `head.seq` (`invalid`). If the log does not hold it: `head_ahead` when the head is beyond the log, else `unauthenticated`.

## Connection

Address: `wss://<host>/v1/teams/<team id>`.

1. The server sends `hello` `{nonce, time, versions, incarnation}`.
2. The client sends `auth` `{payload, sig}`. The payload is `{v, nonce, team, host, role, id, code}`.
3. The server answers `ready` `{seq, event, wrap}`, or an error.

| Role | Signs with | May |
|------|-----------|-----|
| `machine` | the machine's key | everything its person may do |
| `invite` | the invitation's key | `log`, and `append` its `join` |
| `recovery` | the recovery key in force | `log`, and `append` its `recover` |

### Client frames

| Frame | Fields | Answer |
|-------|--------|--------|
| `auth` | `payload`, `sig` | `ready` or error |
| `log` | `n`, `after` | `records` `{n, records, more}` |
| `sync` | `n`, `after` | `events` `{n, events, upTo, more}` |
| `append` | `n`, `record`, `wrap` (optional), `lost` (optional) | `ok` `{n, seq}` |
| `keys-stored` | `n` | `ok` `{n}` |
| `send` | `n`, `message` | `ok` `{n, event, receivedAt}` |
| `ack` | `n`, `ids` | `ok` `{n}` |
| `history` | `n`, `conversation` (optional), `before` (optional), `limit` (optional) | `messages` `{n, messages, more}` |
| `delete` | `n`, `id` | `ok` `{n}` |
| `machines` | `n` | `machines` `{n, machines}` |
| `retention-preview` | `n`, `days` | `count` `{n, count}` |

### Server frames

| Frame | Fields |
|-------|--------|
| `hello` | `nonce`, `time`, `versions`, `incarnation` |
| `ready` | `seq`, `event`, `wrap` |
| `event` | `event`, `kind`, and kind-specific fields |
| `error` | `n` (optional), `code`, `retryAfter` (optional), `versions` (optional) |
| `records` | `n`, `records`, `more` |
| `events` | `n`, `events`, `upTo`, `more` |
| `messages` | `n`, `messages`, `more` |
| `count` | `n`, `count` |
| `machines` | `n`, `machines` |
| `ok` | `n`, `seq` (optional), `event` (optional), `receivedAt` (optional) |

### Events

| Kind | Also holds |
|------|-----------|
| `record` | `record` |
| `message` | `message`, `receivedAt` |
| `delivered` | `id`, `at` |
| `deleted` | `id` |

### Error codes

| Code | Meaning |
|------|---------|
| `unsupported_version` | the protocol version is not accepted |
| `unauthenticated` | the signature is wrong, or the machine is unknown |
| `removed` | the machine was removed |
| `team_deleted` | the team was deleted |
| `forbidden` | not allowed by this role or person |
| `not_found` | the team or conversation is unknown |
| `invalid` | malformed or violates a rule |
| `too_large` | exceeds a size limit |
| `log_conflict` | `seq` or `prev` does not match |
| `stale_epoch` | the message was made in an older epoch |
| `id_conflict` | the id exists with different bytes |
| `conversation_gone` | the conversation has expired |
| `not_a_member` | the recipient is not a current member |
| `clock` | the time is too far from the server's clock |
| `invite_closed` | the invitation is used, revoked, expired or of an older epoch |
| `code_invalid` | the operator's code is wrong or expired |
| `limit_reached` | a rate or count limit was reached |
| `rate_limited` | too many requests; `retryAfter` says how long |
| `restoring` | the team's database is being restored |
| `internal` | an error on the server |

## Limits

| What | Limit |
|------|-------|
| `TEXT_BYTES` | 32,768 |
| `TITLE_CHARS` | 200 |
| `NAME_CHARS` | 60 |
| `CT_BYTES` | 73,728 |
| `FRAME_BYTES` | 1,048,576 |
| `RECORD_BYTES` | 720,000 |
| `MESSAGE_BYTES` | 102,400 |
| `WRAP_BYTES` | 524,288 |
| `SMALL_RECORD_BYTES` | 4,096 |
| `RECORDS_PER_DAY` | 200 |
| `OFFER_RECORDS` | 1,000 |
| `OFFER_BYTES` | 8,388,608 |
| `MESSAGES_PER_HOUR` | 60 |
| `PERSONS` | 100 |
| `MACHINES` | 5 |
| `OPEN_INVITES` | 20 |
| `RETENTION_MIN` | 30 |
| `RETENTION_MAX` | 36,500 |

## Refusal reasons

| Reason | Meaning |
|--------|---------|
| `invalid` | malformed value or violates a rule |
| `too_large` | exceeds a size limit |
| `forbidden` | not allowed by this role or person |
| `log_conflict` | `seq` or `prev` does not match |
| `stale_epoch` | the message was made in an older epoch |
| `invite_closed` | the invitation is used, revoked, expired or of an older epoch |
| `not_a_member` | the recipient is not a current member |
| `unauthenticated` | the signature is wrong, or the machine is unknown |
| `code_invalid` | the operator's code is wrong or expired |
| `team_deleted` | the team was deleted |
| `unknown_version` | the `v` field is higher than supported |
| `unknown_type` | the record type is not known |
| `unknown_field` | an extra field beside `payload` and `sig` |
| `key_not_held` | the epoch's key is missing |
| `head_ahead` | the message's `head.seq` is beyond the receiver's log |
| `log_split` | the message's `head.hash` does not match the receiver's log |

## Vectors

The vector files are in `protocol/vectors/`: `encoding.json`, `keys.json`, `codes.json`, `log.json`, `message.json`, `frames.json`.

Run them from the repository:

```
orca-ide plugin test .
```

Regenerate them:

```
node protocol/vectors/generate.mjs
```

Check without writing:

```
node protocol/vectors/generate.mjs --check
```

### Format

Each file has `actors` and `cases`. `actors` is `{<label>: {id, sign, box}}`: an id and the two private seeds.

A case is `{name, op, in, out}` or `{name, op, in, refuse}`.

| Field | Meaning |
|-------|---------|
| `op` | the operation to run |
| `in` | the input |
| `out` | the expected output |
| `refuse` | the expected refusal reason |
| `at` | for `chain`: the place of the refused record |
| `n` | for frames: the `n` that the refusal carries |
| `where` | for `head_ahead`: `signed` or `unsigned` |

`log.json` also has `records`: a number in a chain's `records` is a place in that list.

`message.json` has `states`: a string in `state` is a name in that object.

A string may be written as `{"$repeat": [<text>, <count>]}`, `{"$concat": [<part>, ...]}`, or `{"$b64": <part>}`. They nest.

The generator is a second implementation on purpose: it never imports the code it checks. Every key in them is made up.
