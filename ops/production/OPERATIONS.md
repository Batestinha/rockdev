# Production release, recovery, and cutover

This runbook is for a greenfield Linux/amd64, single-host Compose deployment. Platform remains the
only public gateway and RockDB remains the only canonical Catalog. Keep all four Platform routes
closed, or restricted to the deployment runner, until the staged cutover section. No production
container mounts repository source and no production operator script runs directly on the host.

## 1. Assemble one immutable release

Use a reviewed source snapshot. Publication tags bind both the commit and exact source tree, so a
release assembled from reviewed uncommitted changes cannot collide with another tree at the same
commit. Build and publish the three Drawpile toolchain images from
`drawpile-toolchain-build.env.example` when their exact Containerfile, vendored Drawpile source, or
base images change. Otherwise, reuse an already-published immutable toolchain inventory: the
release builder verifies its recorded Git commit/tree, compares all functional toolchain inputs,
and revalidates its upstream identity, base images, artifact hashes, and registry digests. Copy the
selected inventory's `drawpile-toolchains.env` values into `release-build.env`. Build the 22 release
images, including the image-backed geospatial acquisition service, retain
the OCI inventories, SBOMs, provenance, and no-overwrite publication receipts outside this
checkout, and copy the generated `runtime-images.env`, `runtime-integrity.env`, and
`geospatial-runtime.env` values into the owner-private production environment. The last file binds
the map-acquisition imagery filename and map-pack worker source ID, source version, and minimum zoom
to the validated deployment manifest.

A workspace with no reviewed Area/source binding uses `ROCKDEV_DETECTOR_ROLLOUT_STAGE=UNCONFIGURED`,
omits both source-seed environment settings and prepares the empty detector directory with
`detector-data-init`. Tuning remains disabled by default. When a reviewed binding exists, include
`compose.detector-seed.yaml` alongside the core Compose file. The reviewed detector-source seed
image is a separate protected-artifact build. Prepare and publish it on the encrypted development filesystem using
`ops/detector-seed/README.md`; resolve its registry digest into
`ROCKDEV_DETECTOR_SOURCE_SEED_IMAGE`. Never place the 4.6 GB COG in the repository build context or
copy it to the production host outside the immutable seed image. Set `ROCKDEV_DETECTOR_SOURCE_REGISTRATION` to the prepared registration filename.
Current CNN models and training receipts enter through the authenticated publication endpoint;
independent current shadow and automatic receipts establish readiness.

```sh
npm run build:drawpile-toolchains -- \
  --env /absolute/drawpile-toolchain-build.env \
  --output /absolute/new-toolchain-output
npm run publish:production-release -- \
  --inventory /absolute/new-toolchain-output/toolchain-inventory.json \
  --receipts /absolute/new-toolchain-receipts
npm run build:production-release -- \
  --env /absolute/release-build.env \
  --toolchain-inventory /absolute/new-toolchain-output/toolchain-inventory.json \
  --geospatial-manifest /absolute/geospatial-deployment-manifest \
  --geospatial-input /absolute/owner-private-geospatial-input \
  --output /absolute/new-release-output
npm run publish:production-release -- \
  --inventory /absolute/new-release-output/inventory.json \
  --receipts /absolute/new-release-receipts
```

Run the repository build, typecheck, tests, isolated integration, and Mergin restore rehearsal
against that exact source before accepting the release:

```sh
npm run build
npm run typecheck
npm test
npm run test:integration:isolated
MERGIN_ACCEPTANCE_BACKUP_RESTORE_REHEARSAL=1 ops/mergin-acceptance/run.sh
```

## 2. Install production secret files

Set `ROCKDEV_PRODUCTION_SECRET_ROOT` to an absolute directory outside the checkout. The default
layout is `/etc/topomare/rockdev/secrets`. The root and its four child directories are
root-owned mode `0700`; every secret is a regular, non-symlink mode-`0600` file no larger than
64 KiB. The separately validated, non-credential geospatial deployment manifest may be up to
8 MiB.

On a portable host, install the owner-private tree directly at
`/etc/topomare/rockdev/secrets`; that exact path is the runtime contract and is validated before
Compose runs. Do not introduce a second source tree or an undocumented bind-mount unit. The host
bootstrap creates the service root, while the operator provisions the four owner-specific
subdirectories and files below it with the modes described here.

File ownership is:

| Directory | File owner |
| --- | --- |
| `node` | `62004:62004` |
| `operator` | `0:0` |
| `mergin-backend` | `901:999` |
| `mergin-data` | `999:999` |

Render the authoritative file inventory without reading secret contents:

```sh
docker compose --env-file /run/rockdev/release.env \
  --file ops/production/compose.yaml --profile operator config --format json |
  jq -r '.secrets | to_entries[] | [.key, .value.file] | @tsv'
```

With DGT acquisition disabled, the rendered reader release contains 68 files representing 63
logical inputs; its profile omits both DGT authorities and the agent container. Enabling the
`dgt-acquisition` profile renders 70 files representing 65 logical inputs. Five files in either
count are cross-UID copies, not new authorities. Run release/live validation as root so it can
inspect every UID-owned file.

The following cross-UID copies must be byte-identical:

- `rockdev-api-database-url` in `node` and `operator`;
- the Mergin server database password in `mergin-backend`, `mergin-data`, and `operator`;
- the Mergin Redis password in `mergin-backend` and `mergin-data`; and
- the Mergin operator credential in `operator` and `mergin-backend`.

All independent database passwords, URLs, tokens, HMAC keys, signing keys, TLS keys, Mergin salts,
the Drawpile agent password/operator root, and the Drawpile bootstrap-admin password must be
distinct. The media capability HMAC is exactly 32 random bytes encoded as canonical base64. The
Drawpile server certificate must identify `drawpile-srv`; its private key is a new
logical secret. The command-agent certificate must identify `drawpile-command-agent`, and the
recording-provider certificate must identify `recording-provider`. All three pairs must be currently
valid. The export worker trusts the command-agent leaf; the outbox worker receives an exact bundle
of the command-agent and recording-provider leaves through `NODE_EXTRA_CA_CERTS`. Do not replace
those trust documents with unrelated certificates. The auth and export Ed25519 keys and key IDs are
independent.

The node-owned `detector-import-token`, DGT agent Platform client secret, and request-bound DGT
machine delegation are three distinct service authorities and must be distinct from every other
token or secret. A reader release with `ROCKDEV_DGT_ACQUISITION_ENABLED=false` must omit the
`dgt-acquisition` profile and may leave the two DGT files absent. When the flag is true, the profile
and both files are mandatory; the DGT agent receives only those two Platform files and no database
URL.

The command workers require distinct node-owned `mergin-command-publisher-client-secret` and
`mergin-command-intake-client-secret` files. Provision them through Platform for service clients
`topomare-rockdev-command-publisher` and `topomare-rockdev-command-intake`, respectively. Compose
mounts each secret only in its matching worker; both files are required even while command
processing is disabled. Enable `ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED` only with Rockdev migration
048 and spatial epoch 2 enabled, Platform migration 060, and the Platform command authority enabled. Enabled workers validate
their private secret and current command database before readiness. Platform issues original-actor
native credential leases only to publication; intake uses its independent native reader and fresh
application decisions. Keep the flag false until the coordinated integration and release gates pass.
The API consumes the same flag: disabled admission returns a blocked capability and refuses new
commands, while retained command history and exact idempotent retry receipts remain available.

The tuner requires a new random node-owned `detector-tuning-token` (32â€“512 URL-safe characters,
mode `0600`), distinct from every detector-import/provider authority. Only the API and tuner receive
it. Copy `ROCKDEV_DETECTOR_TUNING_WORKER_IMAGE` and `ROCKDEV_DETECTOR_TUNING_IMAGE_DIGEST` together
from `runtime-images.env`. The steady worker defaults off and exposes only the read-only `inputs`
subdirectory of detector storage; jobs, training files and run receipts remain outside its mount.
Its health check reports process liveness; API leases and native deadlines govern work progress.
Enable `ROCKDEV_DETECTOR_TUNING_ENABLED` in both services only after migration 050, the recorded
049 client cutoff, spatial/detector enablement and release acceptance. Administrators then enable
individual Areas. The existing terrain worker executes paired SHADOW jobs through its normal
queue; manual activation pauses the Area policy.

Current production images require `ROCKDEV_MIGRATION_TARGET=081_national_field_intake_readiness.sql`.
Migration 079 removes the default public execute grants from the national
offline and map-pack trigger functions. This preserves the existing retention,
attachment and Drawpile worker privilege checks and keeps trigger enforcement
active. The isolated 078-to-079 regression test is
`ROCKDEV_PRIVILEGE_TEST_DATABASE_URL_FILE=/private/local-test-url node --import tsx --test scripts/national-worker-privileges.test.mjs`.
Both `migrate` and `release-readiness` receive that exact target. The migration runner retains
all historical migrations and verifies their ledger digests; the deployment validator rejects
older runtime targets. Applying the schema does not activate the hierarchy/client cutoff or
feature flags. Drain accepted legacy work and retain its immutable evidence under the coordinated
cutoff procedure before enabling current clients. The national field-v3 project is a distinct registration. Initialize its native template and
verify intake and active-place projection backfill before opening the new route. Field-v2 remains
registered for previously accepted offline and native work. See `docs/NATIONAL_COVERAGE.md`.

Record that cutover through the database-owned boundary below while running as `rockdev_operator`;
it rejects a disabled or mismatched registration and refuses activation while any current direct
place lacks an applied field-v2 projection. Use fresh UUIDs and the opaque Platform operator subject:

```sql
SELECT rockdev.record_field_project_route(
  '<new-event-uuid>'::uuid,
  'rockdev-field-v2',
  'rockdev-field-v2',
  true,
  '<platform-operator-subject-uuid>'::uuid,
  'Active-place projection backfill and field-v2 acceptance checks passed'
);
```

After every accepted field-v1 batch is `APPLIED`, `QUARANTINED`, or `FAILED`, record a second
route event for `rockdev-field` / `rockdev-field-v1` with `accepts_new_work = false`. The boundary
rejects that event while any accepted field-v1 batch remains non-terminal. At the current-client
cutoff, disable the old local registration through `rockdev.disable_mergin_project` as
`rockdev_operator`; retain the upstream project, immutable versions, intake and reconciliation
evidence. Keep only field-v2 in the current provisioning manifest.

Keep the hierarchy, field, and terrain release in this guarded order; do not combine or reorder the
gates:

1. deploy the web image containing the legacy schema-v1/v2 BASE-only terrain safeguard;
2. deploy the dual-version contracts, migration 047, publisher/reconciliation workers, and
   field-v2 server support while the new UI remains disabled;
3. provision and grant `topomare/rockdev-field-v2`, complete and verify the active-place backfill,
   then record the field-v2 route above as the current project;
4. enable the point-place/media UI and offline-sync v3 only after the current-project and projection
   readiness checks pass; and
5. publish the validated catalog-v3 visualization terrain and complete the production smoke checks
   below.

A failed gate leaves all later gates disabled. Repair forward without rewriting migration,
projection, offline-batch, source-version, or route-event history.

`ROCKDEV_DETECTOR_SUBJECT_UUID` is an opaque Platform subject used for detector
audit/action attribution; RockDev does not create an identity projection or grant for it. The
operator-owned `geospatial-deployment-manifest` is non-credential release evidence but uses the
same protected file boundary. Generate v3 with `npm run prepare:geospatial-deployment:v3` from the
immutable source manifest, reviewed Portugal archive, exact build artifacts, reviewed AOIs, and
the immutable imagery and visualization-terrain derivation receipts, plus the LNEG geology receipt when geology is supplied as documented in
`ops/geospatial/README.md`. Do not copy or edit an example manifest into a live release. Keep the
generated manifest at or below the release contract's 8 MiB bound.

Current terrain jobs use the API-issued v4 generation contract and immutable Area/profile/source
bindings. The source seed supplies a reviewed registration, manifest, terrain COG, land AOI and
physical access artifact. The worker verifies these files sequentially before generation; current
run, native output and worker receipts remain immutable. No disk bootstrap or model job is read.

Training remains development-only and reads current immutable snapshot pages over the dedicated
HTTP boundary. Canonical model/receipt publication enters through the current model endpoint.
An independent current shadow activates the bound CNN at 100 predicted holdout positives and
0.75 precision, then queues automatic work for the active profile. The current rollout validator
binds source approval and exact local/API run receipts before accepting FIELD_REVIEW or ACTIVE.
See `ops/detector-seed/README.md` for the complete preparation and registration commands.

Provision the four external Rockdev volumes against dedicated directories on the encrypted
Topomare data filesystem before rendering Compose. Never bind the general storage root or another
application's subtree. Resolve and inspect an existing volume before reuse; its local-driver
`device` must equal the exact directory below.

```sh
sudo install -d -o root -g root -m 0700 \
  /srv/topomare-data/apps/rockdev/map-data \
  /srv/topomare-data/apps/rockdev/map-pack-data \
  /srv/topomare-data/apps/rockdev/detector-data \
  /srv/topomare-data/apps/rockdev/dgt-acquisition-data
sudo semanage fcontext -a -t container_file_t \
  '/srv/topomare-data/apps/rockdev(/.*)?'
sudo restorecon -RF /srv/topomare-data/apps/rockdev
docker volume create --driver local --opt type=none --opt o=bind \
  --opt device=/srv/topomare-data/apps/rockdev/map-data \
  topomare-rockdev-map-data
docker volume create --driver local --opt type=none --opt o=bind \
  --opt device=/srv/topomare-data/apps/rockdev/map-pack-data \
  topomare-rockdev-map-pack-data
docker volume create --driver local --opt type=none --opt o=bind \
  --opt device=/srv/topomare-data/apps/rockdev/detector-data \
  topomare-rockdev-detector-data
docker volume create --driver local --opt type=none --opt o=bind \
  --opt device=/srv/topomare-data/apps/rockdev/dgt-acquisition-data \
  topomare-rockdev-dgt-acquisition-data
```

Require at least 32 GiB free before map initialization and retain 128 GiB of free working space on
the protected development filesystem. The DGT volume must additionally retain free capacity equal
to every job's remaining bounded bytes plus a permanent 128 GiB reserve; the agent fails closed
before claiming work when that invariant cannot be met. The map-pack worker runs retention before queued work and
enforces both the 8 GiB per-file limit and a 100 GiB aggregate store ceiling from regular-file
metadata. This application ceiling remains mandatory even when the backing ext4 filesystem does
not support an independently enforceable project quota.

The Drawpile outbox uses `https://rockdev.topomare.de` for its authenticated media-control POSTs
and `https://rockdevphotos.topomare.de` for capability-bound object reads. The gateway must route
only `/v1/photos/*/read-authorizations` on the Rockdev host to the media loopback before the web
fallback; the two origins must remain distinct.

The Mergin provisioning manifest uses exactly one opaque field-subject UUID plus the distinct
operator UUID. Start from `ops/mergin-production/provisioning-manifest.example.json`; its credential
paths already match the container mounts. The CE audit credential has this non-secret identity and
must not pin a container IP:

```json
{
  "databaseUrl": "postgresql://rockdev_mergin_ce_audit:SECRET@mergin-database:5432/mergin",
  "expectedDatabase": "mergin",
  "expectedUser": "rockdev_mergin_ce_audit",
  "expectedServerHostname": "mergin-database",
  "expectedServerPort": 5432
}
```

The operator and reader credentials are strict `{ "login", "password" }` JSON documents; the
field-account credential is `{ "password" }`; both Rockdev provisioning database credentials are
`{ "databaseUrl" }`. The validator checks metadata, copy equality, authority separation, TLS pairs,
the hostname-based audit identity, and the single-field-subject manifest without printing values.

Pull first so every digest is local, then run release validation:

```sh
docker compose --env-file /run/rockdev/release.env \
  --file ops/production/compose.yaml --profile operator pull
npm run production:validate -- release --env /run/rockdev/release.env
```

The command above is the disabled reader-release graph. For standalone release validation, enable
acquisition only after Platform has installed both authorities by adding
`--profile dgt-acquisition` to the matching validation lifecycle commands. The validator derives
the same profile from `ROCKDEV_DGT_ACQUISITION_ENABLED=true` and fails live validation if the agent
is absent or unhealthy. On the portable host, the checked-in application unit deliberately starts
only the long-running `core` profile. DGT acquisition is a bounded, one-shot job admitted through
the Platform heavy-work queue with `ops/production/compose.heavy.yaml`; do not add it to the
always-on application unit.

`map-data-init` runs the image-contained geospatial publisher against that strict deployment
manifest. The source-bound release builder verifies and embeds the nine hosted artifacts, or ten when reviewed geology is supplied, in the
separate `rockdev-map-acquisition` image. The short-lived bootstrap service and steady web proxy
expose those bytes only at `https://rockdev.topomare.de/acquisition/*.pmtiles`; `/maps` remains a
distinct writable publication volume. For deployment transition manifests v2 and v3, the initializer trusts unchanged
files only when the current catalog binding, filename, byte size, link count, and write-protection
match the incoming complete inventory exactly. A normal deployment-v3 upgrade therefore downloads
and hashes only the changed Ortofotos v2, LNEG geology, and visualization-terrain artifacts,
streamed in bounded 8 MiB ranges. Any mismatch triggers the legacy full
verification path. It publishes `catalog.json` atomically only after all files are present; existing
archive names with different bytes are rejected. Catalog reads remain bounded at 8 MiB. The live
validator requires valid 127-byte range responses from both Portugal Vector and the manifest-derived
imagery filename, while the API loads the complete catalog from the same read-only `map-data` volume
at startup.

### Publish the spatial catalog v3

Create Ortofotos v2 and visualization terrain with their receipts, the deployment-v3
manifest, and all digest-pinned application images. Include LNEG geology only when its reviewed
source and permission record are available. Build the selected artifacts
from the same tested commit on the separate protected builder. Do not mount source data on the
production host and do not run GDAL, PMTiles conversion, LiDAR processing, candidate detection, or
approval workflows there. Preserve the v1 archive and every existing portable pack.

Before cutover, close the Rockdev ingress path and stop `api` so no new map-pack request can enter.
Leave the current map-pack worker running until this fail-closed query reports zero queued/building
work, then stop the worker and web together:

```sh
rockdev_compose stop api
rockdev_compose run --rm --no-deps \
  -e ROCKDEV_REQUIRE_MAP_PACK_IDLE=true release-readiness
rockdev_compose stop web map-pack-worker
```

Also pause Mergin authoring and drain every legacy offline/Mergin batch. Take and verify the
protected coordinated backup, retain canonical evidence reports for both drain checks, and upgrade
Mergin before activating hierarchy epoch 2. Install and validate a new immutable release environment
with `ROCKDEV_MIGRATION_TARGET=058_optional_map_geology.sql`, then run the bounded migration job while
ingress and writers remain closed. The activation
function takes the shared spatial-write
lock, rejects any still-pending offline batch, snapshots every legacy site and pre-cutover Boulder,
records audit/outbox evidence, and enables the database guards in one transaction. It is deliberately
non-replayable and cannot be reversed; do not substitute direct inserts into either cutover table.
Run the image-contained operator script with the SHA-256 of each retained evidence file and retain
its JSON result:

```sh
rockdev_hierarchy_backup_sha256="<sha256>"
rockdev_hierarchy_offline_sha256="<sha256>"
rockdev_hierarchy_mergin_sha256="<sha256>"
rockdev_hierarchy_actor_uuid="<opaque-platform-subject-uuid>"
rockdev_compose run --rm --no-deps \
  -e ROCKDEV_HIERARCHY_PROTECTED_BACKUP_SHA256="$rockdev_hierarchy_backup_sha256" \
  -e ROCKDEV_HIERARCHY_DRAINED_OFFLINE_EVIDENCE_SHA256="$rockdev_hierarchy_offline_sha256" \
  -e ROCKDEV_HIERARCHY_DRAINED_MERGIN_EVIDENCE_SHA256="$rockdev_hierarchy_mergin_sha256" \
  -e ROCKDEV_HIERARCHY_MERGIN_VERSION="2025.7.3" \
  -e ROCKDEV_HIERARCHY_ACTIVATED_BY="$rockdev_hierarchy_actor_uuid" \
  migrate scripts/activate-hierarchy-epoch.ts
```

Only after that result is retained may `ROCKDEV_SPATIAL_EPOCH_ENABLED=true` be installed for the
joint API/web/worker restart. If activation fails, leave the flag false, keep ingress closed, and
repair forward without editing the append-only ledgers.

Migration `082_remove_lneg_experiment.sql` removes the 1:1M geology experiment's dedicated
sources, contexts, training inputs, scores, exposure records and outboxes. Deploy the API and web
release with this migration; the experiment's routes and reviewer bindings have been removed.

To retire legacy detector candidate epoch 1, apply the current migration target through `migrate`. Record exact legacy
run and candidate counts, then invoke `scripts/retire-legacy-detector-epoch.ts` through the migrate
service with the expected counts, opaque Platform subject, and retirement reason. Preserve its
bounded JSON output as deployment evidence. Never delete the immutable detector source, feature,
event, or provenance rows directly.

For the coordinated place-only client cutoff, apply `049_active_client_retirement.sql`
additively. The migration does not activate the cutoff. Inspect readiness through the
digest-pinned operator image:

```sh
rockdev_compose run --rm --no-deps migrate scripts/retire-active-clients.ts inspect
```

At the approved release milestone, close ingress and drain legacy work before activation.
Prepare an operator-readable, owner-private JSON file containing `retirementId` (a stable
UUID for retries), `activatedBy` (the responsible opaque Platform subject), `reason`, and
`evidence`. Evidence has exactly these fields: `schemaVersion: 1`,
`contract: "topomare.rockdev.active-client-retirement.v1"`, `ingressClosed: true`,
`browserQueuesAcknowledged: true`, and the five lowercase SHA-256 references
`backupManifestSha256`, `drainedWorkEvidenceSha256`, `acceptedFieldV2EvidenceSha256`,
`rejectedFieldV1EvidenceSha256`, `releaseManifestSha256`. These reference the reviewed
backup, drain, field acceptance/rejection and release records. The browser acknowledgement
must come from the operator; the server cannot observe every browser's local queue.

```sh
rockdev_compose run --rm --no-deps \
  --volume /run/rockdev/active-client-retirement.json:/run/rockdev/active-client-retirement.json:ro \
  --env ROCKDEV_ACTIVE_CLIENT_RETIREMENT_FILE=/run/rockdev/active-client-retirement.json \
  migrate scripts/retire-active-clients.ts activate
```

Activation uses restricted operator privileges, refuses competing work after a short lock
timeout, and records the immutable cutoff, audit event and outbox event atomically. Retry
with the same manifest after an uncertain response. Preserve the resulting JSON with the
release record, deploy the complete coordinated images, smoke-test, then reopen ingress.
The cutoff cannot be reset and does not enable detector tuning. Current v4/field-v2/sync-v3
work remains supported; legacy records remain archive evidence.

Stage only one acquisition container at a time, probe both image-contained archives, run the
resource-limited delta publisher, and remove the bootstrap container before restarting the three
catalog consumers together:

```sh
rockdev_compose up --detach --no-deps map-acquisition-bootstrap
curl --fail --silent --show-error --range 0-126 \
  https://rockdev.topomare.de/acquisition/portugal.pmtiles --output /dev/null
rockdev_imagery_file="$(rockdev_compose config --format json | \
  jq -er '.services["map-acquisition-bootstrap"].environment.ROCKDEV_MAP_IMAGERY_FILE_NAME')"
curl --fail --silent --show-error --range 0-126 \
  "https://rockdev.topomare.de/acquisition/${rockdev_imagery_file}" --output /dev/null
rockdev_compose run --rm --no-deps map-data-init
rockdev_compose stop map-acquisition-bootstrap
rockdev_compose rm --force map-acquisition-bootstrap
rockdev_compose up --detach api web map-pack-worker
npm run production:validate -- live --env /run/rockdev/release.env
```

Verify imagery at z8 and z14+, Vector on its own, independent candidate/trail/terrain/site overlays,
range serving, service health, and host load before reopening ingress. Application images can roll
back independently while v2 data remains installed. Revert the catalog and worker settings to v1
only after the same idle-map-pack check proves no v2 request is queued or building; leave the v2
archive and completed packs in place.

For catalog v3, also repeat the retained fixed-camera capture at the reported Praia da CalifÃ³rnia
view with exactly the same center, zoom, bearing, pitch, viewport, pixel ratio, browser image, and
3D exaggeration as the accepted baseline. At zoom 15 or above, confirm that the 2 m RENDER source is
selected only while it covers the complete viewport; pan across its coverage and no-data boundaries
and confirm an immediate fallback to the 10 m BASE source with no wall, spike, or blank tile. Confirm
that the 0.5 m DETAIL/ANALYSIS source is never attached to MapLibre terrain, then turn 3D off and on
once to verify the user toggle. Retain the before/after captures, catalog digest, camera fixture, and
smoke result as release evidence. This check requires the protected render artifact and production
browser stack and must not be replaced by a source-only host test.

## 3. Rehearse a whole coordinated epoch

Before opening production ingress, start a disposable Docker daemon in its own network namespace
and deploy the same release there as `rockdev-restore-rehearsal`. Mount the production secret root
read-only into that daemon host, do not publish the daemon or any nested application port on the
production host, and record both daemon IDs. The validator requires distinct source and rehearsal
daemon identities, so the production loopback ports can be reused safely while both stacks exist.
The disposable daemon replaces the former macOS/device dependency; browser acceptance remains the
supported RockDev client boundary.

Create and verify all twelve empty rehearsal volumes and fourteen networks, then follow the closed-ingress deployment
sequence in section 4 against the disposable daemon with `--project-name rockdev-restore-rehearsal`. Run the automated field
observation â†’ attachment â†’ topo â†’ browser authoring â†’ verified Drawpile export â†’ source receipt â†’
promotion snapshot â†’ RockDB-stub copy journey. Physical browser, QGIS, and mobile-device exercises
are explicitly not part of this acceptance.

Validate the running clone with the project allowlist before taking its coordinated backup:

```sh
npm run production:validate -- live --env /run/rockdev/release.env \
  --project-name rockdev-restore-rehearsal
```

Quiesce the API and every media, Mergin, Drawpile, command, export, and outbox writer. A coordinated
backup must produce these eleven new mode-`0600` artifacts from one quiesced instant, using only
image-contained database/filesystem tools:

1. Rockdev PostgreSQL custom dump;
2. protected-media archive;
3. Catalog-source-media archive;
4. Mergin PostgreSQL custom dump;
5. Mergin Redis persistence artifact after a successful synchronous save;
6. Mergin projects archive preserving numeric ownership;
7. Drawpile recordings and configuration archive;
8. Drawpile command-agent receipts archive;
9. Drawpile export-artifacts archive; and
10. terrain-detector immutable inputs, jobs, runs, and receipts archive; and
11. DGT acquisition immutable originals, sanitized receipts, resumable staging, and retention evidence archive.

Portable map-pack files are intentionally excluded: they expire after seven days, remain
reproducible from the immutable imagery master, and their complete lifecycle evidence is already in
the Rockdev PostgreSQL component.

Copy `coordinated-epoch.example.json` outside the checkout and record the exact commit, tree,
quiescence time, absolute artifact paths, byte lengths, and SHA-256 values. Remove only the exact
rehearsal project volumes, recreate them, and prove they are empty before restoring every component
from that epoch. In-place or partial restore is forbidden.

Restart the clone and repeat database privilege checks, worker freshness, Mergin identity, Drawpile
durable-sync, recording-provider least-privilege checks, attributed contribution replay/export,
source-CAS reconciliation, empty publication backlog, browser offline acceptance, and one exact
export/Catalog-copy probe. Retain four new mode-`0600` evidence files in order: isolated daemon
inspection, empty-volume inspection, restored live validation, and closed-ingress acceptance. Mark
every restore assertion true and validate the v3 evidence before deleting artifacts:

```sh
npm run validate:coordinated-epoch -- /absolute/coordinated-epoch.json \
  --report /absolute/new-coordinated-epoch-validation.json
```

Retain the mode-`0600` v3 manifest, validation report, and four evidence files. Then remove only the
explicitly resolved `rockdev-restore-rehearsal` containers, networks, and volumes and destroy the
disposable daemon. Retain the eleven component artifacts with the accepted epoch rather than deleting
the evidence of the exercise. Production backup retention remains a separate operational policy.

## 4. Deploy production behind closed ingress

Use one command wrapper so every operation has the same exact environment, Compose file, project,
and operator profile. The `ingress` bridge exists only so Docker can publish loopback frontends
that otherwise use internal service networks; it does not publish an additional port:

```sh
rockdev_compose() {
  local -a rockdev_profiles=(--profile operator)
  if grep -qx 'ROCKDEV_DGT_ACQUISITION_ENABLED=true' /run/rockdev/release.env; then
    rockdev_profiles+=(--profile dgt-acquisition)
  fi
  docker compose --project-name rockdev \
    --env-file /run/rockdev/release.env \
    --file ops/production/compose.yaml "${rockdev_profiles[@]}" "$@"
}
```

Create the model without starting it. Resolve the project-prefixed resource names from
`rockdev_compose config --format json`; verify exactly twelve new volumes and fourteen networks, every
durable volume is empty, internal networks remain internal, and only `127.0.0.1:3330-3333` is
published. Stop if any volume already contains bytes in this greenfield deployment.

Run one-shot jobs individually. `run --rm --no-deps` is intentional: it prevents Compose from
restarting an already completed bootstrap when a later one-shot exits.

```sh
rockdev_compose up --detach map-acquisition-bootstrap
curl --fail --silent --show-error \
  --range 0-126 https://rockdev.topomare.de/acquisition/portugal.pmtiles \
  --output /dev/null
rockdev_imagery_file="$(rockdev_compose config --format json | \
  jq -er '.services["map-acquisition-bootstrap"].environment.ROCKDEV_MAP_IMAGERY_FILE_NAME')"
curl --fail --silent --show-error \
  --range 0-126 "https://rockdev.topomare.de/acquisition/${rockdev_imagery_file}" \
  --output /dev/null
rockdev_compose run --rm --no-deps map-data-init
rockdev_compose stop map-acquisition-bootstrap
rockdev_compose rm --force map-acquisition-bootstrap
rockdev_compose up --detach database mergin-database mergin-redis
rockdev_compose run --rm --no-deps bootstrap-roles
# Current images require ROCKDEV_MIGRATION_TARGET=081_national_field_intake_readiness.sql.
rockdev_compose run --rm --no-deps migrate
rockdev_compose run --rm --no-deps mergin-data-init
rockdev_compose run --rm --no-deps mergin-init
rockdev_compose run --rm --no-deps mergin-bootstrap-operator
rockdev_compose run --rm --no-deps mergin-bootstrap-audit-role
rockdev_compose up --detach mergin-server
rockdev_compose run --rm --no-deps mergin-compatibility-check
rockdev_compose run --rm --no-deps provision-mergin
rockdev_compose run --rm --no-deps media-data-init
rockdev_compose run --rm --no-deps map-pack-data-init
rockdev_compose run --rm --no-deps detector-data-init
# Run these only after Platform installs both DGT authorities and the release flag is true:
# rockdev_compose run --rm --no-deps dgt-acquisition-data-init
rockdev_compose run --rm --no-deps detector-source-seed
rockdev_compose up --detach media-gateway api web detector-tuning-worker
ROCKDEV_DETECTOR_ROLLOUT_STAGE=SEEDED \
  rockdev_compose run --rm --no-deps detector-rollout-readiness
rockdev_compose up --detach terrain-detector-worker
```

The first worker pass verifies the large COG and AOI sequentially, registers their exact source
bindings, emits `SOURCE_VERIFIED`, and waits without running the candidate generator. Through an
ingress route restricted to the deployment administrator, open the detector's administrator source
view. Compare release UUID, manifest digest, all three artifact sizes/digests, and map-catalog
version to the accepted seed inventory, then submit the v2 approval with a retained review reason.
Do not approve a partial or conflicting registration. Regular viewers cannot perform this action.

For a fully machine-delegated approval, install and validate the separate Platform release first.
Its delegation must be independently credentialed, expire, and bind the exact source UUID,
manifest SHA-256, and SHA-256 of the retained review reason. Run only the digest-pinned Platform
one-shot approver image with that token mounted read-only. Rockdev forwards the credential and
complete source binding to Platform, accepts only request-bound decision evidence, and records the
Platform decision ID and digest with its immutable approval audit. Never mount the delegation token
into Rockdev, reuse the Rockdev API service credential, or allow the delegation on another route.

After approval, restart only the idle detector worker to request an immediate pass instead of
waiting for its one-hour poll. Wait for its immutable bootstrap receipt, nonzero boulder candidates,
and complete feature rows, then prove `FIELD_REVIEW`. This scan can be I/O intensive; do not run a
seed, backup, map build, or second detector process concurrently.

```sh
rockdev_compose restart terrain-detector-worker
ROCKDEV_DETECTOR_ROLLOUT_STAGE=FIELD_REVIEW \
  rockdev_compose run --rm --no-deps detector-rollout-readiness
rockdev_compose run --rm --no-deps drawpile-data-init
rockdev_compose run --rm --no-deps drawpile-bootstrap
rockdev_compose up --detach drawpile-server drawpile-command-agent
rockdev_compose up --detach \
  media-retention-worker map-pack-worker \
  mergin-celery-worker mergin-celery-beat \
  mergin-intake-worker mergin-attachment-worker drawpile-outbox-worker \
  drawpile-export-worker
rockdev_compose up --detach drawpile-web
# When acquisition is enabled, start dgt-acquisition-agent here after its data initializer succeeds.
rockdev_compose run --rm --no-deps release-readiness
npm run production:validate -- live --env /run/rockdev/release.env
```

Every one-shot must exit zero, every steady container must be running and healthy, worker freshness
files must be current, and the readiness job must report no Mergin reconciliation or Drawpile
publication backlog. Set `ROCKDEV_DETECTOR_ROLLOUT_STAGE=FIELD_REVIEW` in the owner-private release
environment only after its readiness proof passes. Leave it there until genuine field evidence,
current model publication, eligible shadow validation, activation, and an automatic-run receipt allow the
`ACTIVE` validator to pass. Run the same automated closed-ingress journey used by the restore clone
against the production candidate. Do not substitute a manual browser/device report.

## 5. Open routes in stages

For each stage, open only the listed Platform route, run its canonical external probe plus the
focused automated journey, and then rerun live validation before proceeding:

1. Rockdev web plus API/protected media: `rockdev.topomare.de` and
   `rockdevphotos.topomare.de`;
2. Mergin: `rockdevmap.topomare.de`;
3. Drawpile: `rockdevdraw.topomare.de`.

Completion requires all three route stages, live validation, the automated journey, and the
coordinated restore report to pass. If a stage fails, close that route and every later route first,
stop affected writers, and preserve state and immutable evidence. Restore only a complete preceding
accepted epoch into verified-empty replacement volumes; never delete media inline or roll back an
append-only migration in place.

National map delivery keeps usable local imagery during provider outages. Partial
browser PNGs use `private, no-store`; only complete tiles enter the disk cache or
an offline pack. The vector base stays visible in transparent imagery gaps. A
provider retries after 60 seconds with one recovery probe; coverage status polls
without overlap every 30 seconds and prompts visible imagery to retry.

Migration `083_national_candidate_geography_indexes.sql` adds geography indexes,
a generated copy of the immutable heuristic score and its ordering index. It
preserves candidate evidence, IDs and review decisions. The compact
`GET /v4/rockdev/detector/candidates/map` endpoint renders the first 500 markers,
then pages up to 5,000; selection fetches the full candidate by ID. Both require
`rockdev.view`. `GET /v4/rockdev/coverage/status` reports lightweight processing
and provider state; static coverage geometry is fetched separately.

The terrain worker admits 1,024 MiB, one CPU and no swap. With the 1,536 MiB
host reserve, admission requires 2,560 MiB of available memory. The full scan
and 2,000-item learning qualification both passed within this limit; the scan
preserved identical candidate evidence. Native subprocesses
receive a 64 MiB GDAL cache and one library thread; Node's heap is bounded at
384 MiB. The owning Platform production profile must specify the same worker
memory, retaining the 1,536 MiB host reserve and one heavy-job lock. Apply the
migration and API before the web image, then the qualified worker/profile.
Retain the previous image digests and configuration as rollback inputs; the
additive score column and indexes remain compatible with the earlier map API.
Run `scripts/smoke-national-map-providers.ts` with the deployed v3/v4 catalog on
the host and in the operator image to separate a provider transport failure
from a delivery failure; record `ROCKDEV_PROVIDER_PROBE_CONTEXT` for each run.
