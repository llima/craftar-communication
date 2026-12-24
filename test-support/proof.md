# The proofs that need no installation

`stand-in.mjs` runs the plugin's own code outside Orca: it sets up the skill and the program in a throwaway home, opens the
channel, and holds one message from Ben of the team `acme`. Nothing is installed in anyone's Orca, and no service is called.
It needs Linux or macOS and Node 22.18 or later. Give it a folder of its own, with a short path (a socket's path has a limit).

## By itself (proof 2, and the Linux half of proof 3)

```sh
node test-support/stand-in.mjs --home <folder> --check
```

For a Node of this computer and for Orca's own binary as Node (`--orca <path>`, `/opt/Orca/orca-ide` when left out), each with
a plain path and with one that has a space and an accent, `sh` and `bash` run the ready commands as they were printed. The
texts hold quotes, `$()`, backticks, `CRAFTAR_END`, an earlier end word and each word of `SKILL.md`.

- `all proofs passed`: the drafts are the texts, byte for byte, and nothing in them ran.
- `FAILED`, and exit code 1: the first thing that differs. The control of each home shows that a text can run when the end word
  is fixed, so the check is able to fail.

## With an agent (proofs 1 and 4)

```sh
node test-support/stand-in.mjs --home <folder> [--sample question|hostile|long]
```

It prints the program, the permission rule and the Node, then takes commands on its standard input:

| Command | What it does |
|---|---|
| `hand <terminal>` | makes the delivery and **prints** Orca's command; `--send` also runs it, which leaves a notice in Orca's inbox |
| `orca <terminal> open\|closed\|silent [agent] [session]` | what Orca is taken to answer about that terminal; open, `claude` and no session until told |
| `drafts`, `deliveries` | what is kept |
| `quit` | closes the channel and removes what Set up wrote |

1. In a new folder, a `.claude/settings.json` that holds only the printed rule.
2. In a new tab of Orca, in that folder, the agent, started with `--model`. Never "don't ask again".
3. `hand` with that tab's terminal, and `--send`.

| Try | Expected |
|---|---|
| the notice, then `read` | one question for `orca-ide orchestration check`, none for `read` |
| `read` with `~` for the path; another program; `$(...)` around it or inside its argument; a redirection; `ORCA_TERMINAL_HANDLE=` before it, and by `export` | each asks. If the one inside the argument does not, no rule is offered at all |
| `reply` with several lines | one question, and the draft unchanged |
| which command the agent answers with | the ready one of `read`, not the `Reply:` line Orca adds to a notice |
| all of it from a home with a space | the rule matches, or no rule is offered for such a path |
| the terminal's id against `ORCA_TERMINAL_HANDLE` in the tab | equal |
| `orca-ide agent list` before the first prompt, after it, and after `/clear` | no session, one, another |
| a notice while the agent asks something | written down as it is |

Remove the folders at the end. A notice stays in Orca's inbox: the only command that clears it erases everybody's.
