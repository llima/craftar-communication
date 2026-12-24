# Craftar Communication

Messages between people whose agents work on the same project, encrypted end to end. Nothing leaves or reaches an agent without your click.

**Warning**: approving this plugin gives its worker the full rights of a Node process run as you (the `trusted-worker` profile). Its CLI calls reach further than its capabilities, into Orca's orchestration mail. It writes only on your press: Set up writes a skill and a small program into three folders of yours (`~/.claude/skills/craftar-communication/`, `~/.agents/skills/craftar-communication/` and `~/.local/share/craftar/communication/`). It keeps a connection to its service, and the service's operator can see who writes to whom and when, but not the text. It runs the Orca CLI as `orchestration send` and `plugin open` of its own panel.

## Install

Requires Orca 1.4.320 or later. The CLI is `orca-ide` on Linux and `orca` elsewhere. Install from this repository:

```
orca-ide plugin install llima/craftar-communication
```

Orca asks you to approve it and lists the capabilities it asks for; the Warning above says what that list does not show.

## Capabilities

- `workspace:read`: which workspace is in focus.
- `agent:read`: the agents in each workspace.
- `storage:own`: its own records, encrypted: the team, the messages, the drafts and what was handed over.
- `secrets:own`: its keys, in the system's own secret store.
- `settings:own`: its three settings.
- `notifications:show`: that a message arrived.

## Settings

- **Path to the orca CLI**: empty to find it automatically.
- **Names of your coordinators**: agents whose tab name begins with one of these come first in the list. Separate them with commas. Default: `COORDINATOR, COORDENADOR`.
- **Notify me of new messages**: the notification says who wrote, never the title or the text. Default: on.

## The connection

The worker uses the WebSocket client of the Node inside Orca, which has limits that the plugin cannot change: it accepts compression when a server offers it, takes a message of up to 128 MiB before the plugin sees its size, and may keep a second TCP connection open for a moment while one closes. The plugin refuses what is larger than its own limit, and dials one fixed address.

## Development

Run tests:

```
orca-ide plugin test .
```

Type check (after `npm ci --ignore-scripts`):

```
orca-ide plugin types .
./node_modules/.bin/tsc -p .
```

## License

MIT

The Unicode data tables in `src/unicode-marks.ts` and `src/unicode-confusables.ts` are derived from Unicode 16.0.0 data files, used under the Unicode License v3.
