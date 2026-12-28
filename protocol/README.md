# protocol/

The formats that the plugin and its server agree on, the code that writes, reads and checks them, run by both, and the vectors. It imports nothing from outside and uses only what Node, Orca's worker and Cloudflare Workers all have. Its imports carry no file extension, so plain Node needs a loader or a bundler; Orca and the server's build bring their own.

**Not audited:** the algorithms are standard, their combination is ours, and nobody outside has reviewed it.

## Encoding

Binary values are base64url with no padding. A value has exactly one spelling: decoding and encoding again gives the same text, with the length of its field. Otherwise `invalid`.

A time is `YYYY-MM-DDTHH:MM:SS`, optionally a point and three digits, then `Z`. It is UTC, a date that exists, seconds from 00 to 59. Otherwise `invalid`.

A payload is written in one way: no space between tokens, no name twice in an object, every number whole, from 0 to 2^53 less 1, in decimal digits with no sign, only the escapes JSON requires, in their short form, no byte order mark, valid UTF-8. The order of the fields is free. Otherwise `invalid`. The numbers of a frame have the same bounds.

A payload, a message's content, a frame and the body of a `POST` hold at most 16 levels of objects and lists, the outermost being the first. This is counted in the text, before anything walks the value. One more is `invalid`.

A signature covers `craftar-communication/v1/<kind>`, a newline, then the payload bytes. `<kind>` is `log`, `message` or `auth`.

## Keys

| Name | Algorithm | Used for | Who holds |
|------|-----------|----------|-----------|
| Machine signing key | Ed25519 | signs messages, log records and the connection | the machine |
| Machine box key | X25519 | receives a new team key | the machine |
| Team key `K(n)` | random 32 bytes | root of the epoch's message keys | every machine that remains after epoch `n` starts, whoever joins later, and whoever recovers the team |
| Key check of `K(n)` | HKDF | proves a received key is the right one | public |
| Message key | HKDF | one message | any machine that holds `K(n)`: what keeps a message from the other members is that the server hands it to its two persons only |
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

An X25519 key, a wrap's `eph` included, has one spelling: its 32 bytes, read as a little endian number with the top bit counted, are less than 2^255 less 19. Otherwise `invalid`. In a log record, an `eph` in that form whose shared secret is all zero is accepted: that wrap opens for nobody, and the machine that got it says so.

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

The recovery code is 56 characters of base32 (A to Z, 2 to 7), in groups of four with hyphens. It is 20 random bytes, then the first 15 bytes of the team id. It is typed by hand or pasted: letter case, hyphens, spaces, tabs and line breaks are ignored.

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

Inside them: `person` is `{id, name}`, `machine` is `{id, sign, box, label}`, `recoveryKeys` is `{sign, box}`. A name and a label are 1 to 60 characters on one line.

A `machineSig` signs exactly what `sig` signs: the same payload bytes under the same `log` prefix.

### An open invitation

The team is not deleted, and the invitation is not used, not revoked, and of the current epoch. One of kind `machine` that someone else issued is open only while the person it names has no machine, so the first machine that enters closes the others. `openInvites` gives the open ones; expiry is left to the server. A `join` or an `invite-revoked` for one that is not open is `invite_closed`.

### Epoch

`epoch` is `{number, check, wraps: [{machine, eph, nonce, ct}], recoveryWrap: {eph, nonce, ct}}`. `wraps` names every machine that remains, the new one included, exactly once.

The key list, in `recoveryWrap` and in the wrap of an invitation, is `K(1)` to `K(n)`, 32 bytes each, in order; 32 zero bytes stand for a key its author does not hold.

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

**Server checks**, in order: shape and size; the team goes on (`team_deleted`) and is this one (`invalid`); the machine is current and is that person's (`unauthenticated`); the signature (`unauthenticated`); the epoch, older (`stale_epoch`) or above the current one (`invalid`); the head (`invalid`); the recipient, equal to the sender (`invalid`) or not current (`not_a_member`).

**Receiver checks**, in order: shape, size, `v`, `team`, and that it is mine. If the log holds the machine in `from`: signature (`unauthenticated`); head beyond the log (`head_ahead`) or another hash (`log_split`); machine current at `head.seq` and that person's (`unauthenticated`); epoch in force at `head.seq` (`invalid`). If the log does not hold it: `head_ahead` when the head is beyond the log, else `unauthenticated`.

## Connection

Address: `wss://<host>/v1/teams/<team id>`.

1. The server sends `hello` `{nonce, time, versions, incarnation}`.
2. The client sends `auth` `{payload, sig}`. The payload is `{v, nonce, team, host, role, id, code}`: `id` is the machine or the invitation, absent for `recovery`; `code` is the operator's code, present only for `recovery`. `host` and `code` are one line of text.
3. The server answers `ready` `{seq, event, wrap}`, or an error.

| Role | Signs with | May |
|------|-----------|-----|
| `machine` | the machine's key | everything its person may do |
| `invite` | the invitation's key | `log`, and `append` its `join` |
| `recovery` | the recovery key in force | `log`, and `append` its `recover` |

### The two calls

| Call | Body | Answer |
|------|------|--------|
| `POST /v1/teams` | `{code?, record}`, the record being a `genesis` | `{team}` |
| `POST /v1/owner-codes` | `{code}` | `{team}`: which team the code is for, without consuming it |

`readTeamRequest` gives `code: null` for a body with no `code`, which only a service that is open to them takes. `readTeamRequest` and `readOwnerRequest` read them, with a frame's limits of size and depth; the record is left for `applyRecord(null, record)`, which checks its signature too and refuses any other type. The answer is 200. An error is `{type: "error", code}`, with `retryAfter` where stated, and status 400, except `code_invalid` 403, `too_large` 413, `rate_limited` 429 and `internal` 500.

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

The `wrap` of `append` and of `ready` is `{nonce, ct}`; in `ready` it is `null` when there is none. An item of `messages` is `{event, message, receivedAt, deliveredAt}`, and one of `machines` is `{id, label, lastSeen}`: the last field of each is a time or `null`.

### Error codes

| Code | Meaning |
|------|---------|
| `unsupported_version` | the protocol version is not accepted |
| `unauthenticated` | the signature is wrong, or the machine is unknown |
| `removed` | the machine was removed |
| `team_deleted` | the team was deleted |
| `forbidden` | not allowed by this role or person |
| `not_found` | the team is unknown, or the message id is unknown or another person's |
| `invalid` | malformed or violates a rule |
| `too_large` | exceeds a size limit |
| `log_conflict` | `seq` or `prev` does not match |
| `stale_epoch` | the message was made in an older epoch |
| `id_conflict` | the id exists with different bytes |
| `conversation_gone` | the conversation has expired |
| `not_a_member` | the recipient is not a current member |
| `clock` | the time is too far from the server's clock |
| `invite_closed` | the invitation is used, revoked, expired (the server alone judges that) or of an older epoch, or it was made for a person who has a machine again |
| `code_invalid` | the operator's code is wrong, expired, used or of another kind |
| `limit_reached` | a limit of the team or the person was reached; to a creation with no code, the service takes none now |
| `rate_limited` | too many requests; `retryAfter` says how long |
| `restoring` | the team's database is being restored |
| `internal` | an error on the server |

## Limits

| What | Limit |
|------|-------|
| `LEVELS` | 16 |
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
| `invite_closed` | the invitation is used, revoked, expired (the server alone judges that) or of an older epoch, or it was made for a person who has a machine again |
| `not_a_member` | the recipient is not a current member |
| `unauthenticated` | the signature is wrong, or the machine is unknown |
| `code_invalid` | the text is not a code of any kind, or was mistyped |
| `team_deleted` | the team was deleted |
| `unknown_version` | `v` is a whole number other than 1 |
| `unknown_type` | the record type is not known |
| `unknown_field` | an extra field, beside `payload` and `sig` or inside a payload |
| `key_not_held` | the epoch's key is missing |
| `head_ahead` | the message's `head.seq` is beyond the receiver's log |
| `log_split` | the message's `head.hash` does not match the receiver's log |

## What these functions do not check, and the caller must

**The server, on a connection:**

- Until `auth`, nothing else is served. The nonce of `hello` is a new draw, and the one in `auth` is that one; its host is the one of the request.
- `checkAuth` says what to serve. `open`: what the role may do. `removed` or `team_deleted`: that error, then only `log`, and for `removed` only up to the record that removed the machine. A closed invitation is refused.
- An invitation past its `expiresAt`, by the server's clock, is `invite_closed`: at `auth`, and again when its `join` arrives.
- An operator's code given in `auth` is judged there, before any `log`: it exists, is in time, is unused, is of the kind asked for (`codeHash` does not cover the kind) and was issued **for this team**. The `recover` comes later without the code, so the server remembers it, judges it again, and consumes it in the same write.
- A role sends only what its row allows. A record's `by` (unless `lost`) and a message's `from.machine` are the connection's machine; a `join` names the connection's invitation. Otherwise `forbidden`.
- After each record it stores, every open connection is judged again: a removed machine, or any machine of a deleted team, gets the error and then only `log`; one whose own `join` or `recover` was just accepted gets `ok` and is closed with code 1000; another whose invitation closed gets `invite_closed` and is closed, and one whose recovery key was replaced is closed.

**The server, on what it stores:**

- One at a time: every check here is asynchronous, so a record or a message is judged and written on the same state, with nothing in between. `ok` comes only after the write.
- *Repeats* come before any other check, except while a restore has the team closed: a record or a message already stored gets the same answer, and the same id with other bytes is `id_conflict`. A creation code already used answers the team it made, for the same `genesis` and while that team exists, also for 7 days after it expires; for another `genesis` it is `code_invalid`. A creation with no code, sent again, answers the same team, also once the service no longer takes them.
- *The clock:* `at` within 24 hours, except in `genesis`, and `expiresAt`; neither for a `lost` record.
- *While a restore has the team closed*, only `log` and a `lost` append are served, before the operator confirms a version: anything else, `sync` included, is `restoring`.
- *`lost`* is accepted only while a restore has the team closed; otherwise `forbidden`, unless the record is already stored. It is kept apart, as what that machine offers: it enters no log, changes nobody's rights and is shown to nobody else, until the operator confirms a version.
- *A conversation:* its two persons, that a message with no `inReplyTo` starts a new one, and `conversation_gone`.
- *An invitation's `wrap`* comes with every `invite` that is not `lost`, and with nothing else. It is given only to the machine named in the `join`, never to the invitation's connection, in every `ready` until `keys-stored`; then it is erased, as it is when the invitation closes unused or that machine is removed.
- *The limits* of persons, machines, invitations, records and messages.
- *Whose it is:* `history`, `sync` and live events give a person only their own messages; `delete` is the sender's; `ack` ignores an id that is not theirs; `machines` lists the person's own; `retention-preview` is for owners.
- *The answer.* `unknown_version`, `unknown_type` and `unknown_field` are not error codes: they are answered as `invalid`, and an `auth` with another `v` as `unsupported_version`. A `rate_limited` carries `retryAfter`, and an `unsupported_version` carries `versions`. A failure of the storage is `internal`, never that item's refusal.
- Of a code only its hash is kept. No content, code, key or name goes to a log.

**The plugin, on the log:**

- A record that is refused stops the log there. `unknown_version`, `unknown_type` and `unknown_field` ask the person to update; anything else is a warning.
- A log is never replaced by a shorter one, nor by one that differs from a stored record at any `seq`. The team id of an invitation or of a recovery code is the one it reads, and the `{team}` that `POST /v1/owner-codes` answers is only a hint, to compare with that one.
- Every `join`, `role`, `remove`, `rekey`, `settings`, `recover` and `team-deleted` is shown to the person: that is the only defence against an owner who enters as someone else.
- When `openEpoch` gives `null` for an epoch that has a wrap for this machine, it says so and names who signed that epoch. A recovery fills what the newest `recoveryWrap` lacks from every earlier one it can open: `openRecovery` reads one.
- `removed` and `team_deleted` are only words of the server: nothing is erased, and nobody is told they were removed, before the signed record that says so was verified.
- After an `incarnation` it has not seen, no record it did not already have is stored, and nothing is erased because of what the server says, until a `sync` is answered. Its own retention goes on.

**The plugin, on a message:**

- Only these refusals come after its signature was verified, and may name somebody, who is the person holding `from.machine` in the verified log, never `from.person`, which is not proved yet: `head_ahead` with `signed`, `log_split`, `unauthenticated` with `from.machine` or `from.person`, `invalid` with `head.epoch`, and what `openMessage` refuses. Any other names nobody.
- `head_ahead`: ask for the log and check again; if it still is, refuse and warn. `log_split`: refuse and warn.
- `checkReceived` never decrypts, so nothing is shown before `openMessage` answers. **`key_not_held` is not a refusal**: it is shown as such, and the message is not acknowledged.
- It did not arrive after the event that removed its sender's machine. A removal already in the log when the cursor starts counts as passed.
- The two persons of the conversation, as far as it holds the earlier messages.
- An id already received or deleted, or an `at` older than the period kept, is never announced as new.
- `ack` goes only after the message was accepted and stored.
- A failure to read one message refuses that message only, and the next one is read. A frame that cannot be read closes the connection. A failure of the key store refuses nothing: the item is read again when the store answers.
- A name, a title and a text may hold characters that hide or reorder others: marking them is the screen's work.
- `retryAfter` and `versions` may be absent from an `error`.

**The plugin, on what it makes:**

- Every nonce and ephemeral secret is a new draw of the platform's random source, on every attempt; so is each `K(n)`, code and new id. `sealMessage`, `seal`, `wrapForBox` and `makeEpoch` take them from the caller and cannot tell a repeated one.
- A message keeps its id when it is sealed and signed again after `stale_epoch` or `clock`; after a lost answer the same bytes go again.
- `at` and `expiresAt` count from the last `hello`, never from the machine's own clock; only a `genesis` comes before any `hello`. `auth` signs the host it dialled.
- A line ending in a text becomes one newline before sealing: `checkText` refuses a carriage return.
- Keys are stored before a `genesis`, a `join` or a `recover` is sent. No invitation is made without the current epoch's key.
- No function here opens an invitation's `wrap`: it is `open` with the AES key of `inviteKeys` and `aad.invite`, then `unpackKeys` with the verified log's checks up to the epoch of the invitation, which is also the epoch of `aad.invite`. The team may have started a newer one since.

Both: a failure that is not a `Refused` is a fault of the reader. It is that item's refusal, and never ends anything else.

## Vectors

The vector files are in `protocol/vectors/`: `encoding.json`, `keys.json`, `codes.json`, `log.json`, `message.json`, `frames.json`.

Run them from the repository:

```
orca-ide plugin test .
```

`orca-ide` is the name of Orca's command on Linux; elsewhere it is `orca`.

Regenerate them:

```
node protocol/vectors/generate.mjs
```

Check without writing:

```
node protocol/vectors/generate.mjs --check
```

### Format

Each file has `cases`, and every one but `encoding.json` has `actors`, `{<label>: {id, sign, box}}`: an id and the two private seeds, `null` where that actor has none.

A case is `{name, op, in, out}` or `{name, op, in, refuse}`.

| Field | Meaning |
|-------|---------|
| `op` | the operation to run |
| `in` | the input |
| `out` | the expected output |
| `refuse` | the expected refusal reason |
| `at` | for `chain`: the place of the refused record |
| `n` | for frames: the `n` that the refusal carries |
| `where` | what was refused, where a case names it; for `head_ahead`, `signed` or `unsigned` |

`log.json` also has `records`: a number in a chain's `records` is a place in that list.

`message.json` and `frames.json` have `states`: a string in `state` is a name in that object.

A string may be written as `{"$repeat": [<text>, <count>]}`, `{"$concat": [<part>, ...]}`, or `{"$b64": <part>}`. They nest.

The generator is a second implementation on purpose: it never imports the code it checks. Every key in them is made up.
