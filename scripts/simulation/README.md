# Local integration simulation

Run from the repository root with the installed project dependencies and Node 22.19 or later.

```sh
npm run test:integration -- --report-dir ../integration-results
```

The runner writes `simulation-results.json` and `simulation-report.md`, then removes its temporary sandbox. The JSON reports scenario names, elapsed times, counts, and assertions without storing credential values or upstream message bodies.

- The simulated upstream listens on a random loopback port. The gateway and Local Proxy run their production HTTP handlers on two more gateway ports and one proxy port.
- The production store, account import and switching logic, key management, AWS event-stream parser, routing, and usage accounting run in the simulation. Electron path discovery, OS identifiers, out-of-process commands, and external transport use test adapters. The Windows and Linux CLI scenario writes only a temporary SQLite database.
- The Key Gateway forwards with its explicit selection. Local Proxy handles a pool of managed accounts or a pool of Kiro API keys, according to its configuration. Local Proxy client keys authorize callers and have their own usage ledger.
- Browser OAuth, installed Kiro processes, macOS Keychain, production TLS, and real usage billing require separate verification. The test process never launches an installed Kiro process or contacts an external API.
