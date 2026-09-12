# Current place workflows

The 2026-09-12 user instruction is to keep no legacy runtime paths. The field-v1
extractor and its acceptance suite have been removed; the worker's extraction
entry point uses field-v2 only and rejects other registered schemas before
accessing source bytes. Immutable historical evidence remains retained. The
remaining old route/offline/reconciliation branches must be retired as the rest
of the cutoff plan is completed; permanent dual-mode compatibility is excluded.

Migration `048_current_place_workflows.sql` is additive and **unreleased**. It does
not activate the client cutoff, start a publisher, or change canonical places
when a command is queued. The API now connects command admission, status reads
and action details. The native command transport, durable publisher, independent
native proof and command-specific reconciliation are implemented. Migrations
through 047 are unchanged. The dedicated Platform authority contract and HTTP
client are implemented, with an undeployed matching endpoint in the separate
Platform checkout. Worker configuration and loop wiring are implemented behind
the default-false `ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED` flag. Identity commissioning,
browser integration and the full cutoff/tuning plan remain in progress; this branch
is not ready for rollout.

## Retained command and action evidence

Latest worker/admission integration: `verification/rockdev-current-workflows-postgres-34.json`
passes 46 groups, including current-role startup, disabled admission with retained retries/history,
and backup/restore; owned cleanup passed. `verification/rockdev-command-worker-compose.json`
records passing disabled and enabled production configurations. The focused API checks and
TypeScript build pass. Final images, real identity commissioning and rollout remain pending.

`place_mergin_commands` freezes one Platform actor, mutation UUID, current
field-v2 source binding, aggregate/geometry/source-version preconditions, strict
request, and canonical place basis. Rename, container lifecycle, Boulder
position, and container geometry are separate operations. Invalid geometry,
no-op changes, stale preconditions and competing nonterminal commands fail.
Admission locks the current accepted project route, active writable membership
and account projection without granting the API write access to those projections.
The command service additionally checks fresh request-bound Platform permissions,
exact unexpired assignments for assigned renames, applicable ancestor lifecycle,
and bounded descendant geometry coverage. Machine delegations cannot author
human commands. Optional GPS accuracy and observation time remain in the frozen
position request, with strict API and SQL bounds.

`place_mergin_command_events` retains queued, publishing, committed, applied,
quarantined and failed transitions. The API can admit a queued command. Only the
Mergin worker can advance execution. Events require the exact predecessor;
expired publication leases receive an additional publishing event. Terminal
events remain terminal. Each event writes audit and outbox evidence atomically.

Publication receipts bind the exact requested result and canonical marker bytes.
Reconciliation receipts additionally bind the actual native intake's project,
actor, version, GeoPackage digest, marker and accepted change. An applied receipt
also requires the canonical place to equal the requested result. The accepted
event sequence is independent of the place aggregate revision. A committed or
applied status without its receipt rolls back at commit.

The native command transport writes the canonical JSON returned by
`place_mergin_command_marker(command)` as UTF-8 **without a trailing newline** to
`place-commands/<command UUID>.json`. The marker binds command/source identity,
actor and request/basis/result digests. Intake downloads that exact version's
marker within a 4096-byte limit, checks its manifest size/SHA-1, and retains the
actual SHA-256 with its path, size and SHA-1. SQL reconciliation receipts require
all of those fields. Command versions retain `publicationMarkers` in the hashed
canonical payload; historical offline/projection payload bytes and hashes remain
unchanged. Updated/deleted markers and mixed or multiple command markers fail.

`MerginCePlaceCommandTransport` checks the exact source version and frozen native
basis, updates one existing field-v2 feature and preserves unrelated fields,
features and tables. Only the requested operation changes name, lifecycle or
point geometry, with exact aggregate/geometry increments. Rename and lifecycle
preserve the original geometry bytes, including precision beyond canonical
PostGIS serialization. No parent, notes or projection proof is rewritten.
The writer checks the full unrelated database content before committing SQLite.
Native uploads contain exactly the updated GeoPackage and one new marker.
Actual native author, version, manifest, marker and GeoPackage bytes must match.

A lost response after attempting native commit remains uncertain. Recovery reads
the original N+1 version even if the project head has advanced; it never relabels
a later version or starts a duplicate push. It also reads the frozen preceding
version N, applies only the retained command in a private SQLite copy, and
compares every logical row and schema object to N+1. Matching the target and marker
alone cannot conceal unrelated changes. GeoPackages are bounded to 32 MiB, and
verification to 200 schema objects, 20,000 rows and 64 MiB of encoded row content.
HTTP reads stop at their byte bounds. Private temporary copies are removed.

The existing dedicated native reader now exposes `readPlaceCommandPublication`.
It verifies the exact version-manifest digest, original native author, downloaded
marker and intake GeoPackage digest, then compares the full preceding/current
file manifests and reconstructs the expected SQLite database. This detects
unrelated file changes even when the version's change list omits them. Publisher
recovery shares the same manifest and logical-database verification. The reader
uses its own credential and can prove a retained publishing/committed command
after the original actor loses access; it makes no project write requests.
Its authenticated login must return the configured reader identity. Reconciliation
obtains this proof before opening the canonical mutation transaction.

The existing field-v2 GeoPackage remains point-only. The command reconciler applies
the exact retained container footprint and GPS/manual Boulder attribution, with
one aggregate increment and the operation's geometry increment. Rename preserves
physical point precision, position attribution, notes and creation origin. An
accepted event retains the actual extracted change; nine-decimal comparisons do
not rewrite native evidence. Boulder source-version provenance advances in the
same canonical update. Container geometry retains a revision with the command's
native/request basis; applicable derived footprints and Area snapshot staleness
are updated through the existing helpers.

Intake locks the project, spatial mutation scope and current source route before
rechecking exact source/basis, active account/membership, ancestry, coverage and
assignment. Fresh application authority binds the actor, command, request/basis,
intake digest and exact native version, without requesting an actor credential.
Permission or current-state denial quarantines the proven native change without
changing the canonical place. A malformed, crossed, timed-out or unavailable
authority response rolls back intake for retry. A lost publisher completion can
be recovered by the real intake service actor with a publication receipt and final
reconciliation in the same transaction. Cursor, canonical state, accepted or
quarantined evidence, receipts, audit and outbox commit together; concurrent intake
returns one application and one exact replay.

Migration 048 permits inactive original authors only for the exact retained native
command publication, with a final reconciliation receipt. Deferred guards prevent
revoked work from applying or an incompletely disposed command from advancing the
cursor. Existing enabled-project, registration, schema, sequence and ordinary
membership rules remain. Worker cutover access is limited to the `epoch` column.
Without the injected command proof/authority handler, intake still rolls back
before insertion or cursor advance; it cannot fall through to ordinary field edits.
No production worker loop enables this workflow yet.

`MerginPlaceCommandPublisherService` claims queued commands and expired publication
leases under the existing project publication lock. It rechecks current source,
membership, canonical basis, ancestry, descendant coverage and exact live rename
assignments. Execution requires a fresh, bounded authority response for the exact
actor, command, project and request/basis digests, with a native credential for
that actor. The publishing event retains the decision and lease identifiers,
permission flags and times, without retaining a password. The publisher/intake
database fixture injects fake authority. `HttpPlatformPlaceCommandAuthority` now
provides a separate versioned Platform boundary for each stage. Publication uses
the `topomare-rockdev-command-publisher` service; reconciliation uses
`topomare-rockdev-command-intake`. Stage, actor, command, place, native feature,
request/basis digests and source version must match even on a denial. Only a
granted publication response can carry a `ROCKDEV_PLACE_COMMAND` credential.
Reconciliation additionally binds the intake digest and exact N+1, and cannot
carry a credential. Browser authorization and the offline-sync lease purpose
remain separate. A fresh request ID prevents reuse of an earlier allow decision.

The client bounds token acquisition, HTTP and streamed response reads, rejects
redirects and non-no-store responses, and sanitizes upstream errors. Only a valid,
current, fully bound denial becomes a permission denial; malformed, crossed,
stale, timed-out or unavailable decisions remain retryable provider failures.
The matching Platform endpoint uses current central account/application/group/
grant/deny rules and retains immutable decision/lease metadata plus audit, without
passwords. It defaults off and requires unreleased Platform migration 059 and
separately commissioned service identities. No production worker uses it yet.

The API and both workers share the command enablement flag. Disabled admission
blocks new commands while retaining status/history and exact idempotent retries.
Enabled workers validate their private stage-specific secret and the current
command schema/worker grants before readiness. The publisher rotates projection,
offline and command queues after retries or exceptions; command selection rotates
between projects. Intake attempts one pending nonpublication recovery per cycle,
rotating past unresolved commands, and recovery errors do not stop ordinary intake.
Production validation binds all three flags, requires migration 048 and spatial
epoch 2 when enabled, and rejects shared or cross-mounted command credentials.

The native call keeps the project lock, and committed event plus publication
receipt are atomic. Canonical places remain unchanged. Both existing offline and
field-projection publishers exclude unresolved publishing/committed commands and
recheck under the same lock before making a claim. The command publisher and
recovery service reject an absent current schema; remaining old offline/projection
schema branches belong to the pending cutoff removal. Uncertain commits and recovering claims
remain unresolved until exact native evidence is available; permission revocation
or provider outages cannot fabricate a failed publication. Marked native commits
can now be reconciled after permission or canonical-basis drift.

`MerginPlaceCommandRecoveryService.recover(commandId)` independently resolves a
retained publishing attempt when unrelated, unmarked native work consumed its
exact N+1. It takes the same project publication lock and rechecks the current
event. The dedicated reader fetches complete N and N+1 snapshots, the finalized
N+1 metadata/delta and integrity-checked source bytes. It requires exact provider,
project, path, command, request and basis bindings; sorted unique canonical paths;
a complete consistent file delta; and no command marker in either snapshot or
any delta list. The full proof is bounded to 16 MiB of canonical JSON. Missing,
oversized, unavailable, crossed or contradictory evidence stays unresolved. The
reader requires no fresh actor lease or current membership and never publishes,
extracts features or changes the intake cursor.

The pinned native server finalizes at `upload.version + 1` and declares a unique
`(project_id, name)` version constraint. These source semantics make an occupied,
unmarked N+1 terminal for that original upload, even after later head versions.
Read-only source evidence is retained in the plan workspace at
`verification/mergin-command-fixed-version-source-01.json`, including the image
digest, source hashes and line references. This is source inspection, not a live
native concurrency test.

Recovery writes a `failed` event with service actor `mergin-intake`, reason
`native_version_consumed`, and an immutable
`place_mergin_command_nonpublication_receipts` proof in one SQL transaction.
The event has no `sourceProjectVersion`: the conflicting native version is not
this command's publication. Its detail exposes only the failure code, conflicting
version and proof digest; the full proof is readable only by worker/operator
roles. SQL independently checks the binding, manifest digest, absent marker,
complete delta and exact publishing predecessor. Deferred receipt constraints,
audit and outbox all commit atomically. Canonical state and intake remain
unchanged, including when ordinary intake already consumed the conflicting
version. Replay is idle. The helper is not yet wired into the production worker;
fair scheduling, configuration and final runtime/release gates remain required.
Migration 048 also permits the actual `DEVELOPMENT_PLACE` quarantine kind while
preserving every historical field-v1 kind.

`place_action_details` is optional evidence bound to one existing place,
Boulder, correction or Mergin-command action. Actor, target, revisions, request
digest and occurrence time must match the original action. Command details also
bind its exact reason and source-basis digest. No historic action details are
invented. The public action shape distinguishes creation (null → 1), an applied
revision (N → N+1), and queue admission (N → null). Every admitted command now
retains a detail in the admission transaction. New direct lifecycle and geometry
actions retain their reasons; direct rename/position actions retain a detail when
the caller provides a reason. Direct details have no source-evidence digest.
New action and detail timestamps match exactly; no historical timestamp is changed.

## API admission and reads

The existing v2 name, lifecycle, position and geometry mutation routes determine
transport from the place's current source binding. Direct results remain applied
201 responses (200 on replay). Mergin results are 202 command envelopes, including
replays, and require aggregate, geometry and source-project revisions plus a reason.
Neither queueing nor a publication receipt alone changes a canonical place.

`GET /v2/rockdev/places/:placeId` returns the strict v2 detail and per-action
capabilities. `GET /v2/rockdev/places/:placeId/mergin-commands` returns bounded,
keyset-paginated history; append `/:commandId` for current command status. All
three reads require fresh view authorization and return `Cache-Control: no-store`.
Cursors bind to one place and command lookup cannot cross place boundaries.
The capability contract includes `OFFLINE_SYNC_V3`; offline transport selection
and its browser integration are still pending.

Direct mutation paths recheck source ownership under their row lock, preventing
a concurrent projection from turning an admitted direct request into a direct
Mergin write. Lifecycle actions reject the current state and allow every other
state for Region, Area and Sector, including restoration under archived ancestry.
Boulders inherit their immediate Sector's lifecycle. Geometry and positioning
remain blocked by unavailable ancestry.

Before migration 048, detail reads work but Mergin command admission/status return
an explicit unavailable result. They never fall back to direct writes. The
existing spatial-epoch feature gate applies to all new routes.

## Detector review policies

The versioned actor contract separates opaque Platform-user subjects from
service names. Clients cannot provide actors in mutation requests.

Policy 1 preserves historical v4 reviews and the existing v2 browser codec with
positive potential. Policy 2 and the new v3 codec forbid potential, retain GPS
and photo evidence for decisive reviews, and require a negative reason. Resolved
labels must bind the exact raw review and policy. Existing rows receive policy
1 without changing their evidence fields. The new constraints are `NOT VALID`
to preserve historical null values admitted by the former nullable SQL checks;
new writes are strict. Normal full backup/restore preserves those historic rows.
The current browser uses `/v3/rockdev/detector/reviews` and current candidate/photo
routes. Retired review/queue/adjudication/correction routes return 404. Policy-1
values remain available to archive readers; active review writes use policy 2.

The terrain worker consumes only API-owned v4 jobs and current manual Boulder
extraction work. It does not read the retained epoch-1 job inbox or poll retired
worker endpoints. Disabling generation makes the worker idle.

Current compact-CNN training snapshots exclude epoch-1 and policy-1 labels.
Training pages and `/internal/v2/rockdev/detector-models` reject mixed historical
snapshots. The development trainer reads only the current v2 snapshot boundary;
`--publish` submits its canonical publication directly after retaining the model,
receipt and publication files. It no longer emits a legacy shadow job or seed
manifest. Publication alone does not activate a model. A current SHADOW job selects
an un-staled current CNN release for its exact Area/source binding. Its retained
training receipt must contain at least 100 predicted holdout positives with 75%
precision before the completed independent shadow activates the model. Tuning
pairs cannot confer CNN eligibility. Activation queues one AUTO_CREATE job when
an active profile exists for that binding; profile activation itself queues none.

Migration 055 retains current model activations, fixed CNN/heuristic/ensemble
scores, creation decisions and immutable batches. Passing v4 candidates create
at most 100 POTENTIAL_UNVISITED Sectors per batch, with 250 m current negative,
busted, existing-place and prior-promotion suppression. These proposals create no
Boulder or field-confirmation photo. Creation uses a service actor; field
publication retains the authenticated explicit-job or shadow requester and uses
the existing Mergin lease/grant checks. Parent recovery retains the same actor.

`POST /v3/rockdev/detector/runs/:runId/continuations` takes a mutation UUID and
reason. Concurrent/retried mutations return the same batch; altered input conflicts.
Stale models block new jobs/batches while exact recorded retries remain readable.
The retired activation and continuation URLs return 404.

The capability-gated Admin view lists current-format sources, jobs, training
snapshots and CNN receipts through bounded `/v3/rockdev/detector/**` pages. Select
a source's Area to inspect its history, then use its current source binding to
create a profile. A reviewed registration JSON file is bounded to 64 KiB and
previewed before submission; artifact preparation remains an operator workflow.
The independent machine-delegated v2 DGT approval contract retains its exact scope.
Run history shows scores, decisions, service/user attribution and next-batch
availability. Profile, shadow, activation, snapshot and batch retries reuse their
prepared request after an uncertain response. Current map availability and CNN
scores no longer depend on the retired bootstrap/status/source/provenance paths.
Native/image/release and browser visual acceptance remain pending.

## Verification

All 44 contract tests pass, including ten workflow/actor/review tests. The
contracts and API builds and API typecheck pass with the existing prerequisites.
The focused viewport, preview-locking and spatial-phase route tests also pass.
At recovery checkpoint `75bf6c0`, the native transport/adapter/HTTP/publisher,
reconciliation and extractor suites passed 149 focused tests across ten files.
These included all four real SQLite operations, native push and
uncertain-response recovery with a fake Mergin server, exact preceding-version
reconstruction, crossed author/marker/result and unrelated-content rejection,
stream bounds, historical payload compatibility, unhandled-command rollback and
the existing publishers' fresh command checks after acquiring the project lock.
The latest reader tests prove all four operations after actor revocation and a
later native head, reject crossed proof bindings, detect unrelated database/file
changes, require the exact preceding version, and reject a different login identity.
The reader unit fixtures use real SQLite files and fake native HTTP, with extraction
stubbed while proof independently compares the actual files. Separate extractor
tests and the database integration below execute real extraction. Final local log:
`verification/rockdev-place-command-recovery-tests-01.log` in the plan workspace.

After removing the field-v1 implementation and its nine acceptance tests, the
current field-v2 extractor, command transport and sync-v3 delta suites pass 83
tests, followed by the API build. Eight new current-schema cases verify the
actual worker entry point, early rejection of retired/unknown schemas, retired
headers and Site tables/deltas, invalid point bytes, source integrity and feature
count bounds. This preserves the relevant security checks on the current parser.
Log: `verification/rockdev-retired-field-parser-tests-01.log`, SHA-256
`bba27c7f4f8f2cd532e50b337f71c9b69da48889e67fbc6c452157f5434713c3`.
The broader Windows API run passed 160 tests and failed 11 tests in unchanged
configuration/private-file/symlink checks that require POSIX identity, mode bits
or `O_NOFOLLOW`. Its log is `verification/rockdev-place-api-tests-01.log` in the
plan workspace. These checks still require the complete Linux release suite;
runtime file protections were not weakened to accommodate Windows.

`scripts/tests/current-place-workflows-postgres.mjs` bundles its database fixture
and the actual current API routes/services, and runs them in an explicit pinned
API image alongside a new pinned PostGIS
container. Both containers use one owned internal network, no exposed ports,
no production mounts or credentials, bounded resources and fake accounts.
The test client is nonroot, read-only and capability-free. Cleanup verifies the
exact labels/IDs and removal of both owned containers and the network.

Run from a development checkout after `npm ci`, supplying immutable images
already available on the selected host and a new absolute report path:

```powershell
$env:ROCKDEV_TEST_SSH_HOST = 'strongsidecar'
$env:ROCKDEV_TEST_POSTGRES_IMAGE = '<PostGIS image digest>'
$env:ROCKDEV_TEST_API_IMAGE = '<Rockdev API image digest with pg and Fastify in /app/node_modules>'
$env:ROCKDEV_TEST_REPORT = '<new absolute JSON report path>'
# If Docker's default address pools are exhausted, first verify a free private
# 10.251.x.x/28 against the host routes and Docker networks, then set:
# $env:ROCKDEV_TEST_SUBNET = '<verified unused subnet>'
npm run test:current-place-workflows:postgres
```

The successful `rockdev-current-workflows-postgres-29.json` report completed at
`2026-09-11T22:21:32.524Z`: clean migration, populated 047→048 upgrade, 39 check groups,
real role restrictions and concurrent connections, and full backup/restore of
all 180 Rockdev tables pass. Historical evidence includes a positive potential
of 2 and a null admitted by the previous policy. The suite rejects invented
attribution, crossed markers/results, missing receipts and incorrect canonical
application; it also executes the exact successful SQL reconciliation fixture.
It exercises actual HTTP admission/status under the API database role, all four
Mergin operations, permission and assignment revocation, invalid geometry and
GPS evidence, 90 distinct lifecycle transitions across all container kinds,
18 lifecycle no-ops, inherited Sector state, cross-place cursors, source-dispatch
drift, and concurrent idempotent admission on independent connections. An injected
detail-write failure rolls back the command, queued event, audit and outbox together.
The phase-047 API test proves that unavailable commands cannot cause direct writes.
The Linux Node/SQLite fixture materializes all four actual PostgreSQL command
results, including precise GPS rounding, and proves TypeScript marker bytes equal
the SQL function's canonical bytes. Missing or incorrect downloaded marker
SHA-256 fails the reconciliation receipt. The full backup still covers 180 tables.

The actual worker-role publisher fixture covers all four claims and receipts,
current permission denial, source/basis drift, newly uncovered descendants,
expired assignments, crossed or timed-out authority, native login binding,
competing worker connections, uncertain-commit recovery and atomic receipt-failure
rollback. Its native responses and authority are simulated, and explicit SQL
fixture dispositions free its shared project between publisher-only cases.

The additional worker-role integration uses the actual publisher, HTTP transport,
adapter, field-v2 SQLite extractor, independent proof and command reconciler against
a fake native server and fake Platform authorities. All four operations, footprint-
only geometry, precise container/Boulder renames and original actor attribution
pass. Permission denial, stale basis, newly uncovered descendants and missing live
assignments produce actual quarantine. Crossed/timed-out application authority
does not consume the cursor. An injected final reconciliation-receipt failure
rolls back canonical application and recovered publication evidence; retry recovers
the original native N+1 after a later head without a second push. Two actual intake
connections serialize into one application and one replay. Audited membership and
account retirement before intake allows only the proven command's quarantine;
crossed authors, markers or GeoPackage digests, and a missing final command receipt
are rejected by the database. Column privileges exclude cutover backup evidence.

Report 29 records migration 048 LF SHA-256
`3c1a1770f1c3d3a8b86beeac3fd33eacf45ca2ac9e5b74b0bd68c756e46b006f`
and verifies removal of both owned containers and their network. Native preceding
snapshots are seeded from each case's SQL fixture; this does not verify an entire
historical native project chain or bind N to a prior retained intake receipt.

The latest `verification/rockdev-current-workflows-postgres-32.json` completed at
`2026-09-11T23:39:31.573Z` with 45 check groups and backup/restore of all 181 tables.
It adds actual publisher uncertainty followed by an independently proven,
unmarked competing native version using fake HTTP and real SQLite/PostgreSQL.
It verifies no mutation on unavailable/crossed/marked evidence or an active
publisher lock; SQL rejection of missing/forged receipts and malformed deltas;
Unicode scalar file ordering; actual receipt-trigger failure rollback; two
concurrent worker connections producing one terminal event; proof immutability
and browser-role exclusion; and recovery after ordinary intake already advanced.
Source archive SHA-256 is
`2a95270ec9569aa84b274bd6295b6807727d89f132689e87c9552df54e338f0b`;
migration 048 LF SHA-256 is
`75cc4e2c285b3ac45b5e386f168f2cadd34df50e228a64a9f8efb91dad900aa1`.
The report confirms both owned containers and the internal network were removed.
Report 30 is a failed SQL-operator-precedence diagnostic, fixed in passing reports
31–32; no failed report is counted as successful verification.

The tests use explicit simulated native/model/media records. They do not call
real Mergin or Platform, publish to a real native project, verify actual media bytes, execute
a detector, or verify browser flows. The harness runs recorded source overlays;
final release images and the complete rollout gates remain required.
The integrated source now runs under pinned Linux Node 22/PostGIS, and the final
Windows Node 24 API build/typecheck passes. Final release-image verification and
the complete Linux suite remain required.

The subsequent authority client passes 19 contract/provider checks; the separate
Platform checkout passes 37 focused contract, service, OIDC-verifier, route and
migration-profile checks. Both API builds pass. Its isolated
`platform-place-command-authority-postgres-03.json` completed
`2026-09-11T23:00:21.933Z` with seven check groups: minimal clean IAM foundation,
populated 058→059 upgrade, exact old offline lease preservation, actual Rockdev
client → injected Fastify HTTP → Platform service/IAM under a narrow runtime role,
real group grants/denials/expiry/account suspension, concurrent request reuse,
audit-failure rollback, immutable/credential-free SQL evidence, Linux private-file
configuration and full backup/restore of all 14 IAM/audit tables in that fixture.
Owned containers and network were removed. OIDC identities and commands are
synthetic; this is not the full Platform schema, native workflow, deployed service
identity or complete runtime provisioning/release suite. The original Windows
configuration test stops at its POSIX private-file check; the Linux harness uses
its existing synthetic builders to test the actual configuration loader and new
flag without weakening file protections.

The shared 2026-09-11 plan amendment also requires access maps, QR/coordinate
evidence, legends, guidebook attributes, georeferencing, interpretation approval
and coordinated versioned RockDB publication. Those requirements remain pending;
this command checkpoint does not complete that scope or either full plan.
