# Core correctness audit — 2026-12-12

Baseline: `ec51da1`, Kiro Desk 1.1.0. Fixes were reviewed on `codex/core-audit` and merged through PR #1 for Kiro Desk 1.1.1. The audit did not install or modify the running application.

Three GPT-6.3 Astra agents at Max reasoning reviewed account scheduling, transport/protocol handling, and persistence/update handling. The primary agent reproduced additional file and permission issues, integrated the changes, and reviewed the combined result. A second review reproduced additional stale-response and metering races before the fixes were finalized.

## Confirmed findings and fixes

P1 denotes account isolation, data integrity, stuck requests, incorrect output, or incorrect recorded consumption. P2 denotes a narrower scheduling, statistics, or recovery failure. Each row groups related reproduced failures.

| ID | Priority | Reproduced failure | Resulting behavior |
| --- | --- | --- | --- |
| A1 | P1 | Refreshing A could overwrite B after an external IDE account switch, or borrow B's rotating token when both accounts used the same provider. | IDE writeback requires a matching token. Recovery from a different disk token requires positive account identity verification. |
| A2 | P1 | A delayed refresh could restore deleted accounts, undo edits or switches, cancel a newer timer, or roll newer credentials back through a renderer save or late usage/manual-refresh response. A usage retry failure could also discard freshly rotated credentials. | Background updates patch the latest matching account. Credential lineage, identity, and response guards preserve newer credentials and edits. Shared refresh results are saved before retrying usage. |
| A3 | P2 | Two batch starts in the same event turn could bypass concurrency limits. Automatic refresh included accounts in Trash or queued before being moved there. | Batch ownership is registered before yielding and rechecked after waits. Automatic tasks recheck Trash and cancellation state before starting work. |
| A4 | P2 | A newly refreshed token with a lifetime of 15 minutes or less could cause repeated zero-delay renewals. | Renewal lead time is limited to half the new token lifetime, with the lifetime passed through manual and switch IPC paths. |
| A5 | P2 | An old region's usage, identity, or error response could overwrite a key after its region changed. | Commits require the original key and region to still match. |
| N1 | P1 | Canceling after response headers did not stop the upstream stream. A normal HTTP request could outlive its timeout while reading its body. | Caller cancellation remains active for the full stream; ordinary request timeouts include body reads. |
| N2 | P1 | Retried attempts retained discarded text, reasoning, tools, and managed-search calls. Truncated frames or incomplete tool arguments could appear successful. | Unsent attempt state is rolled back before retrying. Flushed streams are never replayed. Incomplete framing or tool JSON fails explicitly. |
| N3 | P1 | Managed searches charged only their last round. A later failure or explicitly metered failed attempt could lose already reported consumption and evade the next quota check. | Member accounting records actual upstream rounds/attempts. Client accounting counts one incoming request and sums observed usage, including reported usage from failed attempts. |
| N4 | P1 | Compressed quota errors retried incorrectly; truncated gateway responses appeared complete; timeouts could count twice or append JSON to a partial stream; aborted control requests hung. Resetting statistics midstream could produce more successes than requests. | Compressed error inspection is bounded. Each attempt has one terminal outcome; truncated downstream sockets are interrupted. Aborted control reads reject. Reset generations exclude old outcomes and metering. Client cancellations use status 499 without an upstream-error warning. |
| N5 | P1 | HTTP administrative logs included complete proxy-client keys, and another valid client key could read them. | The HTTP log boundary removes `keyValue`, retaining key names. Internal local accounting records remain unchanged. |
| D1 | P1 | Legacy usage migration discarded pending account/settings changes. A failed disk write cleared the dirty set, preventing a later retry from saving the data. | Migrate to the new store before removing legacy values. Preserve pending snapshots and dirty state until disk writes succeed, then retry failed background saves. |
| D2 | P1 | Malformed backups could import null rows and break subsequent reads. A later write failure could leave a partial import. Imported proxy keys could inherit another key's local spend, and explicit empty key sections were ignored. | Validate known sections before preview/import. Commit the primary store last and roll auxiliary changes back on synchronous failures. Match retained spend by credential, respect explicit clearing, and recover previously running services after failure. |
| D3 | P2 | Backup retention could delete unrelated files named `auto-*.json`. | Retention only matches the application's full generated filename pattern. |
| D4 | P1 | Disabling managed permissions restored an old whole-file backup, removing later user rules/comments or deleting a newly edited file. Read/remove failures could discard recovery information. | Restore exact original bytes only for an unchanged generated file; otherwise remove only the owned block. Preserve user replacements and deletions, propagate file access errors, and retain restoration data on failed readback. |
| D5 | P1 | Concurrent configuration writes shared one temporary file and exposed incomplete JSON. | Serialize writes per path, use unique exclusive temporary files, and retry transient replacement locks. A failed replacement preserves the previous file instead of falling back to partial overwrite. |
| U1 | P1/P2 | Installer open/write errors could escape or hang waiting for `drain`. Canceling during verification could still produce an installable result. | Observe writable-stream failure and completion, cancel reads on write errors, and check cancellation throughout verification/publication. No installer is run by the tests. |

## Validation

The baseline passed 60 regression tests, 22 integration scenarios, and both TypeScript checks. The confirmed failures required additional concurrency, interruption, and disk-failure cases.

After the fixes:

- `npm run test:regression`: **124 passed**, including **64 added cases**.
- `npm run test:integration`: **22 passed**, using 78 synthetic upstream requests.
- `npm run build`: main and renderer TypeScript checks plus production build passed.
- `git diff --check`: passed.

The regression command now includes these focused suites:

- [Account and pool refresh](../scripts/test-pool-refresh.mjs): 16 cases, including delayed responses, account replacement, same-turn batches, and short token lifetimes.
- [HTTP cancellation and timeouts](../scripts/test-net.mjs), [proxy streams and accounting](../scripts/test-proxy-stream.mjs), and [Key Gateway streams](../scripts/test-key-gateway-stream.mjs): 25 cases.
- [Persistent state and import integrity](../scripts/test-state-integrity.mjs): 8 cases with isolated real `electron-store` files.
- [File and permission integrity](../scripts/test-file-integrity.mjs): 8 cases, including concurrent readers/writers and injected access failures.
- [Import recovery through production IPC](../scripts/test-import-recovery.mjs): 4 cases.
- [Updater regression suite](../scripts/test-updates-main.mjs): 3 additional cases for disk failure and cancellation.

All credentials, accounts, installer bytes, and upstream responses used by these tests are synthetic. Native paths, stores, and IDE/CLI files used by the simulator are disposable. No real account refresh, paid request, installation, or installed application restart was performed.

## Algorithm improvements

- Usage 401 recovery shares in-flight credential renewal with proxy/manual/background refresh instead of consuming the same rotating token twice.
- Batch admission and per-file write serialization enforce the intended concurrency limits instead of allowing overlapping work to bypass them.
- Automatic tasks skip trashed accounts, and short token lifetimes no longer produce renewal loops.
- Successful streams remain incremental. Retry rollback is limited to state not yet sent to the client; successful responses are not buffered for this audit.

These improvements are verified through behavioral assertions. No overall latency or throughput gain is claimed without a workload benchmark.

## Remaining work and practical limits

- Real OAuth callbacks, IDE/CLI interaction, macOS Keychain, native tray behavior, and installer execution require separate platform testing. Existing close-to-tray defaults are unchanged.
- Interrupted attempts without upstream usage reports cannot be billed precisely by the app. Input/output token figures retain the existing estimation approach; this audit does not turn them into provider-exact token billing.
- Import rollback covers synchronous write failures. A process or OS termination during a multi-file commit still needs a persistent recovery journal for complete crash recovery.
- Error inspection and decompression are limited to 256 KiB, but the gateway still buffers the original error body. A later transport improvement should bound or stream that raw buffer too.
- Model-list/search recovery currently tries a bounded leading subset of the pool. Rotating that subset could improve fairness when later members are healthy, while retaining a request-latency bound.

Release packaging and publication are tracked separately in the [changelog](../CHANGELOG.md#111---2026-12-12).
