# The plugin and the real server

`two-sided.mjs` runs the whole worker of several people, each with a stand-in for Orca and a home of its own, against the server of `craftar-communication-server` on this machine. The data is `acme`'s, nothing leaves the computer, and `plugin test` does not run it: it needs the private repository of the server.

```
node test-support/two-sided.mjs <folder of craftar-communication-server>
```

- It prints a line for each step on which both agree, then `two sides agree`, and exits 0. At the first difference it prints it and exits 1.
- It starts the server by its `scripts/local.mjs`, which chooses a free port, and ends it. One run at a time.
- Between the two there is a wire of the test's own, which cuts a write before or after the server has it.
- The first scenario makes its team with an operator's code, and the second with none, which needs a server that has `OPEN_TEAMS`: its `scripts/local.mjs` turns that on.
- The second scenario takes the server back to an earlier moment, as its operator would. It needs a server that has `save` and `restore` (`4988a22` or newer).
- What it does not show: the requests of the panel, and a loss that no operator made, of which the server says nothing.
