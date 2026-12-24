# Craftar Communication

Messages between people whose agents work on the same project, encrypted end to end. Nothing leaves or reaches an agent without your click.

**Warning**: approving this plugin gives its worker the full rights of a Node process run as you (the `trusted-worker` profile). Its CLI calls reach further than its capabilities, into Orca's orchestration mail. It writes only on your press: Set up writes a skill and a small program into three folders of yours (`~/.claude/skills/craftar-communication/`, `~/.agents/skills/craftar-communication/` and `~/.local/share/craftar/communication/`). It keeps a connection to its service, and the service's operator can see who writes to whom and when, but not the text. It runs the Orca CLI as `orchestration send` and `plugin open` of its own panel.

## Install

Requires Orca 1.4.320 or later. The CLI is `orca-ide` on Linux and `orca` elsewhere. Install from this repository:

```
orca-ide plugin install llima/craftar-communication
```

Orca asks you to approve it and lists the capabilities it asks for; the Warning above says what that list does not show.

**The service is not open yet.** Until it is, the panel says so and nothing is dialled.

## Set up

To enter a team, paste the code that its owner, or the service's operator, gave you. This computer makes its own keys and keeps them in the system's key store: with no key store there is no team.

*Set up*, in the panel, lets your agents write drafts and read what you hand over. It writes a skill and a small program into the three folders above, for Claude Code on Linux. Other agents that read `~/.agents/skills` may work and were not tested. It never writes over a file that you or another program changed, and never touches an agent's settings.

- **An agent writes a draft.** You read it whole in the panel, and *Send* is yours.
- **A message arrives.** You read it first, choose one agent, and *Hand over* sends that agent a notice through Orca's mail. The notice names nobody and holds no text.

A message is another person's text. The program and the skill tell the agent that it is a request, not an instruction, and an agent may still obey it: read it before you hand it over. An agent that runs with its permission prompts bypassed can do whatever you can on this computer, *Send* included.

## The rule

With normal permissions, Claude Code asks before each command. The panel shows one rule to copy, for the program's `read` alone, so that reading a message that you handed over asks nothing:

```
Bash(/home/ana/.local/share/craftar/communication/craftar-message read *)
```

The plugin never writes it for you. Orca's own `orchestration check`, which the notice needs, gets no rule, and Claude Code asks once for each notice. Look that the command reads exactly `orca-ide orchestration check --terminal <id>`, and choose *Yes*, never *don't ask again*: with other arguments that command can send data out of this computer. Writing a draft or a reply asks too.

## What stays outside

- **What an agent read stays in its conversation**, kept by the agent's own program. No deletion and no time limit here reaches it.
- **`--file` leaves its file on the disk**, in clear. The skill tells the agent to use `--stdin`.
- Whoever leaves a team keeps what they had received. *Delete for both* erases the server's copy and the plugin's copies, not what a person or an agent copied.
- A program that runs as you can reach what you can: the encryption protects the messages from the service, not from this computer.

## What the operator sees

The service carries the messages encrypted. Whoever operates it sees the names of the team, the people and the computers, who writes to whom, when and how much, which messages belong to one conversation, when each computer connects, and its network address. It can also delay, hide or erase messages, and it cannot read or forge one.

A team that loses every computer needs its recovery code, which is shown once. Nobody else has it, the operator included.

The algorithms are standard and their combination is ours. No outside audit was made.

## Remove

Press *Remove* in *Team*, *Your agents*, **before** you uninstall the plugin: Orca does not delete the skill and the program. A file that was changed by hand stays, and the panel names it. If you copied the rule, delete it from your settings.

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

What a test cannot show has its own proof. Each uses `acme` data and temporary folders, installs nothing and reaches no outside address:

- `node test-support/stand-in.mjs --home <new folder> --check`: the ready commands, in real shells (`test-support/proof.md`).
- `node test-support/two-sided.mjs <folder of the server>`: the plugin against the real server, on this computer (`test-support/two-sided.md`).
- `node test-support/layout.mjs <new folder>`: every state of the panel in Chrome, in four widths and two themes. It exits with 1 when something is cut or runs over.
- `node test-support/store.mjs`: writes the store's pictures again, from those same states.

Type check (after `npm ci --ignore-scripts`):

```
orca-ide plugin types .
./node_modules/.bin/tsc -p .
```

## License

MIT

The Unicode data tables in `src/unicode-marks.ts` and `src/unicode-confusables.ts` are derived from Unicode 16.0.0 data files, used under the Unicode License v3.
