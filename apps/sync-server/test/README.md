# Testing Bezier Sync

Every script prints a line per case and writes `results/<suite>/<run>.json`; `test:report` merges
the newest run of each suite into `results/report.md` and `results/report.json` and exits non-zero
if anything failed. An agent reads those files, not the logs.

## Runbook

```bash
pnpm --filter @bezier/sync test:unit      # protocol, server and client, against real servers on real files
pnpm --filter @bezier/sync test:harness   # the harness: fixed identities, the test clock
pnpm --filter @bezier/sync test:ops       # Caddyfile, Docker image, doctor, metrics, logs
pnpm --filter @bezier/sync test:report    # one report, non-zero exit on any failure
```

A running server, from outside and through its proxy (makes two accounts, deletes its vault):

```bash
pnpm --filter @bezier/sync test:public https://sync.example.org [enrollment code]
```

The Docker checks are skipped when no Docker daemon runs.

## What the harness gives a test

- `startStack()` (`harness.ts`): a server on 127.0.0.1 in test mode with a primary and a replica
  directory, removed afterwards.
- `stack.as('alice')`: a connection as one of the fixed identities in `fixtures/identities/`
  (alice, bob, carol, dave as members, mallory as the attacker, eve as a member who gets
  removed), registered and logged in. The keys are test keys and open nothing real.
- `stack.advance(ms)`: moves the server's clock, so expiries and timeouts are reached at once.

## Rules for an agent

- Test mode listens on this machine only; the server refuses to start otherwise. Never point a
  test at another host.
- When a case fails once, rerun it three times and report how often it fails instead of retrying
  quietly.
