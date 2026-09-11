# Current place workflow foundations

Migration `048_current_place_workflows.sql` is additive and **unreleased**. It does
not activate the client cutoff, register browser routes, start a publisher, or
change canonical places when a command is queued. Migrations through 047 are
unchanged. The full place-only cutoff and tuning plan remains in progress.

## Retained command and action evidence

`place_mergin_commands` freezes one Platform actor, mutation UUID, current
field-v2 source binding, aggregate/geometry/source-version preconditions, strict
request, and canonical place basis. Rename, container lifecycle, Boulder
position, and container geometry are separate operations. Invalid geometry,
no-op changes, stale preconditions and competing nonterminal commands fail.
Admission locks the current accepted project route, active writable membership
and account projection without granting the API write access to those projections.
Fresh Platform permission decisions and ancestor/assignment checks still belong
to the future command service.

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

`place_action_details` is optional future evidence bound to one existing place,
Boulder, correction or Mergin-command action. Actor, target, revisions, request
digest and occurrence time must match the original action. Command details also
bind its exact reason and source-basis digest. No historic action details are
invented. The public action shape distinguishes creation (null → 1), an applied
revision (N → N+1), and queue admission (N → null).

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

The 42 contract tests pass, including eight new workflow/actor/review tests. The
contracts build and API typecheck pass with the existing prerequisite packages.

`scripts/tests/current-place-workflows-postgres.mjs` bundles its database fixture
and runs it in an explicit pinned API image alongside a new pinned PostGIS
container. Both containers use one owned internal network, no exposed ports,
no production mounts or credentials, bounded resources and fake accounts.
The test client is nonroot, read-only and capability-free. Cleanup verifies the
exact labels/IDs and removal of both owned containers and the network.

Run from a development checkout after `npm ci`, supplying immutable images
already available on the selected host and a new absolute report path:

```powershell
$env:ROCKDEV_TEST_SSH_HOST = 'strongsidecar'
$env:ROCKDEV_TEST_POSTGRES_IMAGE = '<PostGIS image digest>'
$env:ROCKDEV_TEST_API_IMAGE = '<Rockdev API image digest with /app/node_modules/pg>'
$env:ROCKDEV_TEST_REPORT = '<new absolute JSON report path>'
# If Docker's default address pools are exhausted, first verify a free private
# 10.251.x.x/28 against the host routes and Docker networks, then set:
# $env:ROCKDEV_TEST_SUBNET = '<verified unused subnet>'
npm run test:current-place-workflows:postgres
```

The successful `rockdev-current-workflows-postgres-11.json` report completed at
`2026-09-11T19:18:41Z`: clean migration, populated 047→048 upgrade, 13 check groups,
real role restrictions and concurrent connections, and full backup/restore of
all 180 Rockdev tables pass. Historical evidence includes a positive potential
of 2 and a null admitted by the previous policy. The suite rejects invented
attribution, crossed markers/results, missing receipts and incorrect canonical
application; it also executes the exact successful SQL reconciliation fixture.

The tests use explicit simulated native/model/media records. They do not call
Mergin or Platform, publish a native project, verify actual media bytes, execute
a detector, or verify browser flows. The harness runs recorded source overlays;
final release images and the complete rollout gates remain required.
