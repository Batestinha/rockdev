# Current place workflows

Migration `048_current_place_workflows.sql` is additive and **unreleased**. It does
not activate the client cutoff, start a publisher, or change canonical places
when a command is queued. The API now connects command admission, status reads
and action details. Migrations through 047 are unchanged. Native publication,
reconciliation, browser integration and the full cutoff/tuning plan remain in
progress; this branch is not ready for a production rollout.

## Retained command and action evidence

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

The future publisher must write the canonical JSON returned by
`place_mergin_command_marker(command)` as UTF-8 **without a trailing newline** to
`place-commands/<command UUID>.json`. The marker binds command/source identity,
actor and request/basis/result digests. The future transport must recognize a
`PLACE_COMMAND` publication marker and retain its path, size and SHA-1 in the
native intake's `publicationMarkers` array. The current adapter does not yet
retain those command markers in its canonical intake payload. The existing
field-v2 GeoPackage remains point-only: verified command reconciliation must
apply a container's requested footprint from the immutable command, and retain
the requested GPS/manual position attribution for Boulder commands. Those worker
connections and native publication/reconciliation acceptance tests are pending.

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
Current v3 route integration and policy-1 retirement at cutoff are pending.

## Verification

All 44 contract tests pass, including ten workflow/actor/review tests. The
contracts and API builds and API typecheck pass with the existing prerequisites.
The focused viewport, preview-locking and spatial-phase route tests also pass.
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

The successful `rockdev-current-workflows-postgres-16.json` report completed at
`2026-09-11T20:17:39Z`: clean migration, populated 047→048 upgrade, 22 check groups,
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

The tests use explicit simulated native/model/media records. They do not call
real Mergin or Platform, publish a native project, verify actual media bytes, execute
a detector, or verify browser flows. The harness runs recorded source overlays;
final release images and the complete rollout gates remain required.
