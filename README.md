# Craftar Communication

Messages between people whose agents work on the same project, encrypted end to end. No message leaves or reaches an agent without your click.

![Craftar Communication beside two of its panels, on made-up data](assets/cover.png)

**Warning**: approving this plugin gives its worker the full rights of a Node process run as you (the `trusted-worker` profile). Its CLI calls reach further than its capabilities, into Orca's orchestration mail. Set up, on your press, writes a skill and a small program into three folders of yours (`~/.claude/skills/craftar-communication/`, `~/.agents/skills/craftar-communication/` and `~/.local/share/craftar/communication/`). From then on, each time Orca starts, the plugin writes a socket and its secret into the `run/` folder of the third, and any agent of yours can ask the program for the names and roles of your team. It keeps a connection to its service, and the service's operator can see who writes to whom and when, but not the text. It runs the Orca CLI as `orchestration send` and `plugin open` of its own panel, and Set up runs `node --version` to find a Node to use.

It is for people who use [Orca](https://github.com/stablyai/orca) and let agents work there. One of you asks a question about the project; an agent writes it, or answers it, and each of you reads the text before it goes. Everyone in the team installs the plugin.

**Today (2026-12-29) the service takes no new teams**: *Create a team* answers that none can be created, and you enter only with an invitation from a team that exists, or with a code from the service's operator. This line changes when that does.

## Install

Requires Orca 1.4.324 or later. The CLI is `orca-ide` on Linux and `orca` elsewhere. Install from this repository:

```
orca-ide plugin install llima/craftar-communication
```

Orca installs nothing until you approve it: the command stops with `approval_required`, lists the capabilities, and prints the command to run again with `--approve`. The Warning above says what that list does not show. Orca takes the newest version tag, and *update* moves it to a newer one. Installed while there was no tag, it is the latest commit, and stays on it until you install again. Then press *Messages*, in the bar at the bottom of the window.

## Set up

To create a team, press *Create a team* and type two names: the team's, and yours. To join one, press *Join a team* and paste the code that its owner or your own other computer gave you. A code from the service's operator, to create a team or to recover one, is pasted there too. This computer makes its own keys, and Orca keeps them as this plugin's secrets, protected by the system's key store: with no key store there is no team. An installation is in one team at a time.

*Set up*, in the panel, lets your agents write drafts and read what you hand over. It writes a skill and a small program into the three folders above, for Claude Code on Linux. It needs Node 22 or later, or uses Orca's own. There is no Set up on Windows. Other agents that read `~/.agents/skills` may work and were not tested. It never writes over a file that you or another program changed, and never touches an agent's settings. With no `~/.claude` folder, it writes nothing there. After an update of the plugin, the panel may offer to update these files.

- **An agent writes a draft.** You read it whole in the panel, and *Send* is yours.
- **A message arrives.** You read it first, choose one agent, and *Hand over* sends that agent a notice through Orca's mail. The notice names nobody and holds no text.

The panel shows the conversations by project. A conversation is of the project of the agent that began it; when the other person began it, you choose which one, and only the agents of that project are offered. Choosing sends nothing. *Change project* moves the conversation later, and an agent that already has a message of it can no longer read or answer it. The project is kept on this computer only, encrypted: neither the service nor the other person gets it.

A message is another person's text. The program and the skill tell the agent that it is a request, not an instruction, and an agent may still obey it: read it before you hand it over. An agent that runs with its permission prompts bypassed can do whatever you can on this computer, *Send* included.

## The rule

With normal permissions, Claude Code asks before each command. The panel shows one rule to copy, for the program's `read` alone, so that reading a message that you handed over asks nothing:

```
Bash(/home/ana/.local/share/craftar/communication/craftar-message read *)
```

The plugin never writes it for you. Orca's own `orchestration check`, which the notice needs, gets no rule, and Claude Code asks for each notice, at times twice. Look that the command reads exactly `orca-ide orchestration check --terminal <id>`, or `orca-ide orchestration check --run <id> --terminal <id>` for an agent that coordinates a Run of Orca, and choose *Yes*, never *don't ask again*: with other arguments that command can send data out of this computer. Writing a draft or a reply asks too.

## What is kept, and where

- **On the service.** It runs on Cloudflare, and its databases are created in Cloudflare's United States jurisdiction. It keeps the messages, encrypted, for the time the team chose: 12 months at first, and an owner can choose any number of days from 30 on, or no limit. The names, of people removed too, stay for as long as the team exists, and for 30 days after an owner deletes it. It also keeps, in clear, what *What the operator sees* lists, but for the network addresses, which it does not store. It writes no log of names, codes or content.
- **On your computer.** The plugin keeps the team, the drafts and the recent messages in its own folder of Orca, encrypted, and the key that opens them among its secrets in Orca. Older messages come back from the service when you scroll or search. The search runs on your computer.
- **Encrypted**, before they leave your computer: the title and the text of a message. The computers of the team hold the keys, and the recovery code opens the history too; the service has neither. Any of those keys opens every message of its time, and it is the service that gives a message only to who wrote it and who it is for. A computer that was removed keeps the keys it had.
- **An owner can enter as you.** They have to turn off any computer you have first. Then they can make a code for a new one in your name, and with it read your conversations and write as you. *Changes*, in *Team*, shows everyone in the team who turned off your computers and, once the code is used, that you have a new one and who made its code. Before that only the owners see that there is a code. Your computer says who removed it, when it next connects; the other people get no notice.
- **Not encrypted for the service**: the names and everything else in *What the operator sees*.

## When the service stops

The service runs on Cloudflare's free plan, whose limits all the teams share. Some are for a day: once they are used up, by any team or by a stranger, the service can stop for everyone until midnight UTC. The room for data is 5 GB for all the teams together, and 1 GB for each team, and it does not come back at midnight. A team stops taking messages when it keeps 800 MB, and it keeps up to 200 MB of what one person sent: deleting some of yours makes room for you again. When the room for all is full, or for one team its own 1 GB, the service can refuse messages, changes and deletions, and let nobody connect, until the operator makes room. While the service is stopped, erasing messages whose time ended can be late too.

To make room, the operator may delete a team that was made with no code, never had a second person or a message, has no open invitation and no code from the operator that still works, and to which no computer was connected for 30 days. A computer of that team keeps its copy, says that the service does not know the team, and offers *Delete this copy*. **Nothing promises that the service is up**, or that it goes on: it can stop, refuse new teams or lose recent messages.

When a message is refused because the team reached its 800 MB, or you your 200 MB, the plugin says that it was not sent and asks you to delete old ones that you wrote: it does not know which of the two limits it was. Nor does it know which of the other limits it was. What you see:

- *Offline. Trying again on its own.*, after about a minute with no connection. You can still read what is on this computer.
- While the connection only looks open, the panel can say nothing for some minutes, or at all: a message that stays in *Leaves when connected* is then the sign.
- A message you sent waits there and leaves by itself later. You can cancel it while it was never tried, and stop one that the service has failed with for more than a day. Between the two it only waits.
- A team you were creating says that it is not ready yet, and goes on by itself.
- Another change says one of two things. *Not done yet*: the plugin keeps trying. *The service did not answer*: nothing was kept, and you press again.

## What stays outside

- **What an agent read stays in its conversation**, kept by the agent's own program. No deletion and no time limit here reaches it.
- **`--file` leaves its file on the disk**, in clear. The skill tells the agent to use `--stdin`.
- Whoever leaves a team keeps what they had received. *Delete for both* erases the server's copy and the plugin's copies, the other person's when their computer next connects, and not what a person or an agent copied. The service keeps who wrote to whom and when until the message would have expired, and for about 31 days after you delete it if that is later. With no limit of time, it keeps that for as long as the team exists, and for up to 30 days after it is deleted. For up to 30 days, whoever controls the server's account could still recover what was erased there, encrypted.
- A program that runs as you can reach what you can: the encryption protects the messages from the service, not from this computer.

## What the operator sees

The service carries the messages encrypted. Whoever operates it sees the names of the team, the people and the computers; who is an owner, and who invited, added or removed whom, and when; how long messages are kept; who writes to whom, when and how much, which messages belong to one conversation, which one each answers, and when it arrived; when each computer connects, and its network address. The operator is this plugin's author, and Cloudflare runs the machines. It can also delay, hide or erase messages, and with what it holds it cannot read or forge one. Two limits of that: it could hide that somebody was removed, so that the others go on using a key which that person has; and a plugin that was altered would read the text before it is encrypted, so you trust this repository, whose author also runs the service. The service's own code is not public.

A team whose owners lost every computer needs two codes to come back: its recovery code, which only who saved it has, and an owner code from the operator. Whoever has both codes can come back as any owner they choose, also while the team is in use: that turns off the computers of that owner, *Changes* says only that this owner came back with the recovery code, and the computers that were turned off say the same and ask to tell the team if it was somebody else. So keep that code where nobody else reads it. With every computer of the team and that code lost, nobody can read the history again, the operator included. The panel of who created the team keeps a reminder to save the recovery code, and no longer shows the code once *I saved it* is pressed. A code that replaces another is shown at once, until the same press.

## What was not checked

- **No outside audit** was made of the encryption, the plugin or the service. The algorithms are standard, and their combination is ours.
- **No legal check** was made of the service against any data protection law, the Brazilian (LGPD) and the European (GDPR) ones included. The databases are in Cloudflare's United States jurisdiction; where Cloudflare keeps the data that can restore them was not confirmed. It may run the service's code in any country, and it logs the ids of the databases outside that jurisdiction. Whether you may put your work or a client's in it is for you to find out.
- **It was tested on Linux, with Claude Code.** It was not run on macOS or Windows.
- **A conversation between two people, each on their own computer, was not tested yet**: the tests ran both sides on one computer, with a copy of the service on it. On the real service, creating a team, joining it and deleting it were tested, with one person at both sides, and messages were not.

Found a problem? Open an issue, and put no message, name or code in it. For a fault of security, open one that says only that you found one, and not what it is.

## Remove

Uninstalling does not take you out of the team, and does not delete the skill and the program. So, **before** you uninstall:

1. Press *Remove* in *Team*, *Your agents*. With no team, or with one that ended for this computer, it is at the end of the page. It shows up only while files that *Set up* wrote are there, and not while Orca cannot open the key store of your system. Without it, delete the three folders above by hand. A file that somebody changed stays, and the panel names it.
2. If you copied the rule, delete it from your settings.
3. Turn this computer off in *Team*, from another computer of yours, or ask an owner to do it: a computer cannot turn itself off. If you are the only owner and this is your only computer, make someone else an owner first, or delete the team. You stay in the list of people, with no computer: to leave for good, ask an owner to press *Remove* at your name.
4. Keep Orca open and connected until the panel says that this computer left the team. Then press *Delete this copy* and confirm: it erases the messages and the keys kept here. If an owner deleted the team, the plugin erases them by itself.

Then uninstall it. Orca deletes the plugin's files and the folder of what it saved; whether it also deletes a plugin's secrets was not confirmed, which is why step 4 comes first:

```
orca-ide plugin uninstall llima.craftar-communication
```

**To erase the messages of everyone**, an owner presses *Delete team* in *Team*. The service erases the messages at once and the names of the team 30 days later, and each computer of the team erases its copy when it connects in those 30 days. A computer that comes back later, or that was removed before, keeps its copy until the person who uses it presses *Delete this copy*, or until the messages reach the end of their time. What an agent read stays too. For up to 30 days after each erasure, whoever controls the service's account could still recover what was erased, with the messages encrypted. Short of that, each person can delete the messages they sent, one by one, by *Delete for both*, and an owner can shorten the time that all are kept. Removing somebody from the team erases none of their messages.

## Capabilities

- `workspace:read`: the names and folders of your projects and workspaces, to show the conversations by project, to say where each agent is and to take no Node from inside one.
- `agent:read`: the agents in each workspace.
- `storage:own`: its own records: the team, the messages, the drafts, the project of each conversation and what was handed over, all encrypted, and what Set up wrote (paths, hashes and the Node it found), in clear.
- `secrets:own`: its keys, in Orca's store of secrets, which the system's key store protects.
- `settings:own`: its three settings.
- `notifications:show`: that a message arrived.

## Settings

- **Path to the orca CLI**: empty to find it automatically.
- **Names of your coordinators**: agents whose tab name begins with one of these come first in the list. Separate them with commas. Default: `COORDINATOR, COORDENADOR`.
- **Notify me of new messages**: the notification says who wrote, never the title or the text. Default: on.

## The connection

The worker reaches one fixed address, `relay.craftar.dev`, by one WebSocket and by two kinds of `POST` request: to create a team, with a code or with none, and to use an owner code. The WebSocket client is that of the Node inside Orca, which takes a message whole before the plugin sees its size. The plugin refuses what is larger than its own limit.

## Development

Run tests:

```
orca-ide plugin test .
```

What a test cannot show has its own proof. Each uses `acme` data, installs nothing and reaches no outside address:

- `node test-support/stand-in.mjs --home <new folder> --check`: the ready commands, in real shells (`test-support/proof.md`).
- `node test-support/two-sided.mjs <folder of the server>`: the plugin against the real server, on this computer, for who has the server's repository (`test-support/two-sided.md`).
- `node test-support/layout.mjs <new folder>`: every state of the panel in Chrome, in four widths and two themes. It exits with 1 when something is cut or runs over.
- `node test-support/store.mjs`: writes the store's pictures in `assets/` again, from those same states.

Never enter a real team from a development install (`plugin dev load`): there, any program can press the panel's buttons for you.

Type check (after `npm ci --ignore-scripts`):

```
orca-ide plugin types .
./node_modules/.bin/tsc -p .
```

## License

MIT

The Unicode data tables in `src/unicode-marks.ts` and `src/unicode-confusables.ts` are derived from Unicode 16.0.0 data files, used under the Unicode License v3.
