# Historical area-opportunity consumption

The live owner-replica consumer evaluates a climbing place only when it first
enters the cache. Installing migration 415 does not revisit places already cached.
Use this one-time maintenance command to reconcile that deployment gap. Do not
reset the cache/cursor or reinterpret ordinary edits as new finds.

Rockexplorer exports its own immutable creation history with
`services/climbing-api/dist/discovery-maintenance.js --mode export-creations
--before <ISO timestamp>`. It uses the shared historical decoder for retired
stages and kinds. Rockdev receives a private, SHA-256-verified
`rockexplorer.discovery-creations.v1` artifact, never an owner database credential.
The cutoff should precede activation of live consumption. The export is bounded
to 10,000 records and 24 MiB of retained record data.

Run production maintenance only from immutable images containing the compiled
commands, using the host's guarded builder and work lane. Mount the export as
read-only data with mode 0600, owned by the runtime user. Set
`ROCKDEV_DATABASE_URL_FILE` to the Rockdev API/operator database secret file.

```
node services/api/dist/opportunity-backfill-main.js --mode preview \
  --input /input/creations.json --sha256 <file-byte-sha256>
node services/api/dist/opportunity-backfill-main.js --mode apply \
  --input /input/creations.json --sha256 <file-byte-sha256> \
  --plan-sha256 <reviewed-preview-planSha256>
```

Retain the private preview and receipt. Preview is read-only. Apply requires its
exact digest and rechecks each batch before writing. Transactions cover at most
20 creations, with statement/lock timeouts. Repeating the same operation reuses
immutable consumption receipts and the unique opportunity/place provenance row.
An interrupted run can be previewed again and resumed.

Only available, unarchived boulders qualify for area opportunities. Matching uses
the original creation point and the latest retained candidate at that time,
including polygon holes. The current effective lead must also remain eligible
and cover that historical point. Later imports, later boundary expansions,
removed or busted leads, direct opportunities, archived places and unlocated
creations do not qualify. Historical evidence and its source snapshot hash are
retained; no field observation or training label is fabricated.

The existing `retainOpportunityConsumption` writer queues provenance for every
matched place, including multiple places within one area. The running cache
worker delivers it through the authenticated owner discovery-origins endpoint.
After delivery, export the exact expected origins:

```
node services/api/dist/opportunity-backfill-main.js --mode provenance \
  --input /input/creations.json --sha256 <file-byte-sha256>
```

This refuses to report completion while any matched outbox entry is missing or
undelivered. Give the resulting private manifest and its byte hash to
Rockexplorer's `discovery-maintenance.js --mode verify-origins --input <file>
--sha256 <hash>`. Completion requires `verified: true`, no failures, and the
expected total number of links. That comparison reads canonical place records,
not only delivery acknowledgements. Retain the verification with the source
commits and immutable maintenance image digests.

Tests: `services/api/test/opportunity-backfill.test.ts` covers input and approval
digest checks. `opportunity-backfill.postgis.test.ts` exercises real PostGIS
containment, immutable migration 415, original source hashes, exclusions,
multiple resulting places and duplicate-free reruns in a disposable database.
It requires `OPPORTUNITY_BACKFILL_TEST_DATABASE_URL` with host `database-test` and
database `opportunity_backfill_test`, plus
`OPPORTUNITY_BACKFILL_TEST_MIGRATION` pointing to migration 415. No live database
is accepted by that fixture.
