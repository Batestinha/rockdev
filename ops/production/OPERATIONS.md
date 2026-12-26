# Production release, recovery, and cutover

For local cartas and configurable scanning stages, use the [current scanning upgrade](../discovery/LOCAL-GEOLOGY-SCANNING.md).
For an existing place-epoch-2 installation, also see the [discovery upgrade](../discovery/README.md).
This runbook also documents greenfield Linux/amd64, single-host Compose deployment. Platform remains the
only public gateway and RockDB remains the only canonical Catalog. Keep all four Platform routes
closed, or restricted to the deployment runner, until the staged cutover section. No production
container mounts repository source and no production operator script runs directly on the host.

Map startup depends on Platform's exact geography and archive registrations.
Deploy the matching Platform contract before Rockdev when adding GET/HEAD map
archive access. Archive HEAD must preserve its method in the authorization
request and signed decision. Refresh the diagnostic operation projection from
that Platform catalogue and verify both archive ranges and a rendered map through
the public app; direct Rockexplorer health alone does not prove browser access.

Host maintenance must leave `topomare-storage-monitor.timer` active. Every application unit has a
`Requires=topomare-storage-monitor.timer` dependency, so stopping that timer propagates a stop to the
application stacks. To hold storage checks during a bounded maintenance operation, runtime-mask only
`topomare-storage-monitor.service`, leave the timer active, and remove the runtime mask when the hold
ends. Verify the timer remains active and the service inactive before starting an application unit.

## 1. Assemble one immutable release

Use a reviewed source snapshot. Publication tags bind both the commit and exact source tree, so a
release assembled from reviewed uncommitted changes cannot collide with another tree at the same
commit. Build and publish the three Drawpile toolchain images from
`drawpile-toolchain-build.env.example` when their exact Containerfile, vendored Drawpile source, or
base images change. Otherwise, reuse an already-published immutable toolchain inventory: the
release builder verifies its recorded Git commit/tree, compares all functional toolchain inputs,
and revalidates its upstream identity, base images, artifact hashes, and registry digests. Copy the
selected inventory's `drawpile-toolchains.env` values into `release-build.env`. Build the current release
images, including the image-backed geospatial acquisition service, retain
the OCI inventories, SBOMs, provenance, and no-overwrite publication receipts outside this
checkout, and copy the generated `runtime-images.env` and `runtime-integrity.env` values into the
owner-private production environment. Apply the migration target from `geospatial-runtime.env`
without replacing the reviewed DGT acquisition, spatial epoch, or Discovery activation flags.
The image-contained map acquisition service remains bound to the validated deployment manifest.
Keep offline field support and the other reviewed web feature flags explicit in `release-build.env`;
the strict release contract rejects missing or non-boolean selections.

Boulder discovery uses one v5 worker for native terrain, independent imagery, training and evaluation.
Initialize `detector-data` with `detector-data-init`; sources live under
`discovery/sources/<manifest-sha256>/`, and verified review/model artifacts under
`discovery/artifacts/sha256/`. The API receives the artifact volume read-only. Enable
`ROCKDEV_DISCOVERY_ENABLED` together with the current spatial epoch and use the distinct
`ROCKDEV_DISCOVERY_TOKEN_FILE` boundary. The worker is admitted by the existing host heavy-work
scheduler with one CPU, 1280 MiB RAM and no swap. It checkpoints bounded jobs.

Register verified native sources through the v5 source workflow; automatic DGT acquisition registers
both terrain and orthophotos. Human boulder records queue source windows for both modalities, and
reviewed annotations supply immutable training truth. Learning needs 50 positives and 50 negatives
in three independent training areas for each class/modality. Promotion needs the separate test-set
quality gate. Inspect learning history, pause, or roll back through Admin. Geology excludes qualified unsuitable portions using the same partial-mask path as urban areas;
unknown, mixed and uncertain contact areas remain eligible. Historical detector receipts and
expired portable-pack deletion ledgers remain retained, with no retired build or detector worker.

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

For the scoped editor Move release, run the [automated browser gate](../../scripts/tests/SCOPED_EDITOR_MOVE.md)
against the candidate images and again against the staged images. Retain its pixel measurements,
screenshots, Linux Chromium/Firefox reports, and exact Drawpile image
digests. Do not activate this release until `scoped-editor-move-gate.mjs` passes. A manual editor
test does not satisfy the gate.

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

With DGT acquisition disabled, the rendered reader release contains 70 files representing 65
logical inputs; its profile omits both DGT authorities and the agent container. Enabling the
`dgt-acquisition` profile renders 72 files representing 67 logical inputs. Five files in either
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

Current production images require every migration through the discovery context refresh migration.
Keep the existing field-v3 project and opaque Platform subjects. Complete migration and release
readiness in the operator image before starting the new API, web and worker together. Repair forward
without rewriting migration, projection, offline-batch, source-version, or route-event history.

The operator-owned `geospatial-deployment-manifest` is non-credential release evidence using the
protected file boundary. New builds accept only the current v4 deployment/catalog. It binds the
native-analysis archives separately from the bilateral display terrain, whose exaggeration is 1.
The display source and manifest bind the same exact receipt file and output archive. Keep the
manifest within its 8 MiB limit. Names/POIs and geographic search cover mainland Portugal and both
archipelagos; current v4 offline archives include their bounded local search index and bundled glyphs.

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

`ROCKDEV_DGT_ACQUISITION_VOLUME` selects the source-download store shared by acquisition,
its initializer and the detector. All active LAZ files, download staging and decoding caches
belong on SSD storage. On the reviewed host, `topomare-rockdev-dgt-acquisition-data-v3`
binds `/srv/topomare-hot/apps/rockdev/dgt-acquisition-data-v3`; the earlier HDD v2 store is
retained solely for cutover recovery. Do not fall back to HDD when SSD capacity is unavailable.
Wait for capacity and evict only eligible cache objects through the retention ledger.
Preserve the stricter of the application reserve and the host's 25% free-space floor.

For a storage cutover, wait for an idle acquisition/detector boundary, copy the complete
store with ownership, permissions and hard links, verify retained content hashes, and retain
a migration receipt and the original volume. Pace the one-time transfer and pause it under
host I/O pressure. Keep the SSD store selected during application rollback; synchronize any
later writes before explicitly returning to a recovery copy. Frozen source inventories and
completed scientific evidence remain unchanged.

The incremental pipeline requires migrations 302–305 and compatible API, acquisition,
and detector images before enabling the optional host companion. Publish each validated
LAZ file with its immutable hash, chunk hashes and native-header receipt. An unchanged
read-only inode reuses that proof; it does not trigger another full hash or point count.
A cell is admitted only after its complete frozen halo inventory is ready. Prefetch is
limited to the current cell plus four following cells, with an 8 GiB additional budget
shared across survey areas. Explicit rescans retain distinct identities; fresh requests
share compatible queued, running and completed work.

After replacing an older API, reconcile native jobs admitted between migration 303's
backfill and API activation into `discovery_canonical_scans`, using
`discovery_raw_scan_identity(payload)` and the same `native-scan:<identity>` advisory
lock as the API. Append missing identity/job pairs only; preserve completed receipts
and frozen requests. Verify that each compatible queued/running/completed identity
has a reusable index entry before incremental source registration resumes.

The paired workers share the host heavy lane and its I/O ceiling. The host applies
per-container limits before launch: detector reads 8 MB/s and writes 2 MB/s;
acquisition reads and writes 2 MB/s. Downloads yield at 2% full I/O pressure,
bulk reads at 5%; both recover after four samples at or below 1%.
Missing or stale telemetry closes work admission. Capacity waits preserve checkpoints.
Run `record-pipeline-release.ts` in the operator image with retained browser/native
acceptance digests to record an operational revision without changing scientific history.

Native scan masks repair topology before and after coordinate conversion. Invalid
polygon components are repaired individually and unioned so overlapping exclusions
remain excluded. The repair preserves holes and component edges, adds no buffers,
and retains the immutable source mask hash. An unrepaired invalid mask fails closed.
When a new worker image receives a verified checkpoint for the same work hash, it
recomputes unfinished geometry from the retained raw-point cache. It never mixes
partial measurements from different images or rewrites the original checkpoint
artifact. Checkpoints for different work remain rejected.

Idle acquisition scrubs retained raw files after 30 days, at most 256 MiB per admission
and 1 MiB/s. Corrupt inputs move to `quarantine/<sha256>.<scrub-lease-id>` in the active
store. These files belong to Rockdev recovery, are bound to scrub receipts, and remain
until replacement bytes are verified and an explicit retention action approves removal.

The Drawpile outbox uses `https://rockdev.topomare.de` for its authenticated media-control POSTs
and `https://rockdevphotos.topomare.de` for capability-bound object reads. The gateway must route
only `/v1/photos/*/read-authorizations` on the Rockdev host to the media loopback before the web
fallback; the two origins must remain distinct.

The Mergin provisioning manifest uses one opaque Rockdev service reader UUID plus the distinct
operator UUID. Historical human accounts may remain in the manifest only as disabled accounts with
revoked memberships. Start from `ops/mergin-production/provisioning-manifest.example.json`; its credential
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
the hostname-based audit identity, and the service-reader manifest without printing values.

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

The host profile classifies `rockdev-source-refresh` as light work. It authenticates with DGT,
normalizes the provider catalog, and appends one immutable snapshot without claiming acquisition
work. Queue it when the reviewed provider policy or deployed acquisition-agent image changes. A
daily fallback refresh covers external catalog drift. Every `rockdev-acquisition` run refreshes the
catalog before claiming user work, so catalog freshness does not depend on the fallback interval.
Do not restore the former 15-minute source polling cadence or classify catalog-only refreshes as
heavy work.

`map-data-init` runs the image-contained geospatial publisher against the strict current
schema4 deployment manifest. The release builder verifies and embeds its hosted artifacts in the
separate map-acquisition image. The bootstrap service and steady web proxy expose those bytes at
`https://rockdev.topomare.de/acquisition/`; `/maps` remains the distinct publication volume.
The publisher streams bounded ranges, verifies source and derivation bindings, rejects an existing
archive name with different bytes, and publishes `catalog.json` atomically after verification.
Catalog reads remain bounded at8MiB. The API loads the same read-only current catalog at startup.

### Publish the current map and discovery release

Use [the current upgrade procedure](../discovery/README.md) for the existing installation. It covers
source and geographic snapshot installation, migration103, map publication, the shared API/worker
image identity, removal of retired host overrides, and the verified heavy-job resource budget.
Do not repeat previously activated hierarchy or client cutoffs. Preserve their immutable activation
and archive records, existing media, Mergin state, and encrypted browser field queues.

Stop admission of new map-pack work during the bounded cutover, drain the current pack worker, and
verify its idle state through the qualified operator image before replacing the catalog consumers.
Stage only one acquisition bootstrap container, verify bounded range responses from its exact
inventory, run the current publisher, remove the bootstrap container, and start the current API,
web and worker together. Publication accepts only the current manifest; there is no retired
catalog or pack mounting fallback.

Retain fixed-camera beach and town captures with center, zoom, bearing, pitch, viewport, pixel ratio
and image digest. Confirm1x display terrain, independent hillshade (off on imagery by default),
level building volumes and identified estimated heights. Fine render terrain must cover the entire
viewport; outside its verified coverage use the current coarse source. Native analysis terrain
must never be attached to MapLibre for display. Check coastal/nodata seams, labels and POIs on
imagery/vector maps, island coverage, both search origins and a network-disabled current pack.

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
# Current images require ROCKDEV_MIGRATION_TARGET=252_product_place_quarantine.sql.
rockdev_compose --profile heavy run --rm --no-deps migrate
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
rockdev_compose up --detach media-gateway api web
```

Migration 252 and the matching API/web images must be healthy before quarantining historical E2E
places. Run the operator from the same immutable release image and retain its non-secret plan beside
the release receipts. The plan must report exactly 39 direct Boulders, 2 active Boulders, 21
automatic containers, 43 protected photos, 61 topo lines, 34 archive receipts, no detector/scanner
links, and no prior quarantine rows. Review its exact IDs, revisions, dependencies, preserved Area
and retiring Sector before applying the printed SHA-256. Never substitute a stale hash.

```sh
rockdev_quarantine_actor=REVIEWED_PLATFORM_OPERATOR_UUID
rockdev_quarantine_plan=/absolute/owner-private-receipts/e2e-place-quarantine-plan.json
rockdev_compose run --rm --no-deps migrate scripts/quarantine-e2e-places.ts plan \
  --actor "$rockdev_quarantine_actor" >"$rockdev_quarantine_plan"
chmod 0600 "$rockdev_quarantine_plan"
jq -e '.baselineMatches == true and .counts == .expectedBaseline' "$rockdev_quarantine_plan"
rockdev_quarantine_sha256="$(jq -er '.planSha256' "$rockdev_quarantine_plan")"
rockdev_compose run --rm --no-deps migrate scripts/quarantine-e2e-places.ts apply \
  --actor "$rockdev_quarantine_actor" --plan-sha256 "$rockdev_quarantine_sha256"
```

After apply, verify Map, Browse (including Archived), Search, exact place/photo URLs, offline exports,
parent selection and promotion input no longer expose quarantined IDs. Confirm the protected-photo,
topo-line and archive-receipt counts are unchanged, the named automatic Sector is retired, the
Praia da Califórnia Area remains active, and detector-created places remain visible.

The host scheduler admits the current discovery worker when source registration, scans, context
refreshes, or learning work are due. The read-only pending-work v3 probe labels eligible scan
jobs as terrain analysis and other discovery work as maintenance. It reports the mainland
scanning pause separately, because
maintenance can remain due while scans are paused. Activate the Platform host validator that
accepts v3 before deploying this probe.
Inspect Discovery status for registered source resolutions,
all three candidate kinds, exclusions and per-modality learning state. An empty training set keeps
the independently usable bootstrap detectors active. Do not create synthetic field truth to force
training readiness. Inspect immutable v5 receipts for source, configuration, model, memory and wall
time bindings. No superseded detector service or source-seed overlay is started.

```sh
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
rockdev_compose --profile heavy run --rm --no-deps release-readiness
npm run production:validate -- live --env /run/rockdev/release.env
```

Every one-shot must exit zero, every steady container must be running and healthy, worker freshness
files must be current, and the readiness job must report no Mergin reconciliation or Drawpile
publication backlog. Discovery uses the current bootstrap detectors until genuine human examples
and independent held-out evaluation satisfy its promotion gates. Check both learning modalities,
immutable source/model receipts and the current discovery status. Run the same automated
closed-ingress journey used by the restore clone against the production candidate.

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

The compact `GET /v5/rockdev/detector/candidates/map` endpoint pages up to 5,000 markers;
selection fetches combined evidence by candidate ID. Both require `rockdev.view`.
`GET /v4/rockdev/coverage/status` reports processing and provider state separately from static
coverage geometry. Current source updates trigger bounded context reassessment without another
native scan. Only explicit area exclusions and verified artificial footprints act as spatial vetoes.

The current discovery worker uses 1280 MiB, one CPU and no swap. Keep the host's existing 1536 MiB
reserve and one heavy-job lock. Before enabling it, update the owning host's application profile to
the same 1280 MiB budget. The smaller allocation lets the mainland queue run on the shared host
without reducing its reserve. Qualify native LiDAR/imagery scans and learning in the exact worker
image at this limit before activation. Native jobs checkpoint after at most 840 seconds; leases and receipt checks
remain authoritative. Retain prior immutable release evidence for diagnosis and repair forward after
cutover. Run the provider smoke script in the operator image with the current v4 catalog.
# Rockdev collaboration cutover

The assignment removal in `206_remove_live_assignments.sql` is forward only.
Stage Platform's Mergin service writer and Rockdev migrations through
`205_projection_supersession_receipts.sql` first. Keep the new collaboration API
and v6 publisher inactive while the old field route is writable.

1. Run `rockdev_compose run --rm --no-deps migrate scripts/collaboration-cutover.ts audit`.
   This uses the migration owner's private database URL in the isolated operator
   image. Record the actual unresolved v5 count;
   the planning count of 75 is not an assertion about current production state.
2. Freeze old Rockdev writes, the v5 publisher, offline batch publisher, place
   command publisher, and direct human Mergin writes. Stop the old
   `mergin-offline-publisher` process. Wait for zero in-flight commands and batches.
   Keep Rockdev read only through the baseline and supersession steps.
3. Set `ROCKDEV_COLLABORATION_CUTOVER_FREEZE_CONFIRMED=1` only after the freeze.
   Run `rockdev_compose run --rm --no-deps -e ROCKDEV_COLLABORATION_CUTOVER_FREEZE_CONFIRMED=1 migrate scripts/collaboration-cutover.ts enqueue-baseline`.
   Run `rockdev_compose --profile service-writer-provision run --rm mergin-service-writer-provision`
   to verify the native Rockdev projection service account from a short Platform credential lease.
   Start the v6 publisher with `rockdev_compose up -d mergin-offline-publisher`.
   No human Mergin account is needed for Rockdev editing. Repeat `audit`
   until `missingVerifiedV6` and `missingRetiredV6Tombstones` are zero and no
   v6 publication is in flight.
4. Run the same one-shot operator command with `supersede-v5` in place of
   `enqueue-baseline`. This writes immutable
   per-intent receipts and closes unresolved v5 work. Repeat `audit`; require
   `unresolvedV5: 0` and no in-flight work.
5. Provision the Rockdev-managed Mergin service reader with `reader` memberships on active
   projects, replace the intake and attachment reader credential with that account, and use
   ledger-backed provisioning to revoke and disable the legacy human Mergin account. Verify
   both workers can read with the service credential. Migrate through
   `213_numbered_topo_presentation_refresh.sql`, deploy the new API and browser together with
   `ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED=false`, and keep retired write routes closed.
   Two operators must save different fields on one place, see
   same-field contention, reconnect the event stream, and inspect a rejected
   offline draft before ending read-only mode.

If the final migration or smoke test fails, keep the new API read only and use
a corrective forward release. An old app image cannot run after assignment
tables are dropped. Monitor lease contention and expiry, stream reconnects,
offline stale/revoked results, and v6 projection lag.

## Native point presence and paused queue recovery

`point-prominence-faces-v2` separates rock presence from base measurements.
Boulders and short cliffs retain the 2–10 m height range; large source faces have
an observed height above 20 m. Sloped or unobserved bases never suppress them.
Candidate ranks are not probabilities. Uncertainty is visible by default while
mandatory geology, urban and open/inland-water exclusions remain enforced.

Deploy compatible contracts, API, web, native worker and operator readers with
append-only migrations 306–309. A scientific change needs a new implementation
revision and provisional bootstrap; an operational pipeline receipt is not a
substitute. Preserve SSD hot paths, existing I/O limits and pressure admission.

Before recovery, retain a checksummed queue snapshot and the original REORDER
audit ID. Keep the manual queue paused and hold an idle worker boundary. The activation
option checks the snapshotted global control and temporarily pauses it inside
the recovery transaction. In the released operator image, run:

```sh
node --import tsx scripts/recover-scanner-revision.ts \
  --manifest /recovery/manifest.json --snapshot /recovery/snapshot.json \
  --activation /recovery/activation.json
```

The optional activation file binds `workerImageDigest`, `previousReceiptSha256`
and verified `waterSnapshotId`. Activation and queue recovery share one
transaction; dry-run rolls everything back. Repeat the exact inputs with
`--apply` after inspecting the preview. The command rejects changed queue or
selection revisions and unaudited order, and is idempotent by request ID.
It reopens completed faulty requests, creates new immutable batches without old
terminal credit, retires unfinished faulty jobs and invalidates their completion
credit across overlapping requests. Source selections, completed receipts,
previous masks, completion events and independent human evidence stay intact.
The activation option restores the prior global scan control before commit,
keeping the manual queue paused for the user. Verify ordering, zero old-revision credit,
shared-cell deduplication and preserved receipts before releasing the boundary.

Full-cell native replay and API publication are bounded regressions, not national
precision/recall qualification. Independent positive observations without a
candidate are retained as source-bound proposal evidence; unreviewed areas,
views and unmatched observations never become automatic negative labels.

## Scan request activity and work retirement

Migrations 310–311 add append-only work retirement, claim checkpoints and shared
request progress. Publish the compatible Platform activity reader and checkpoint
authorization operation before activating the new API and acquisition worker at
a worker boundary. Keep the scanner queue paused through this release; activation
does not grant permission to resume it. Verify the original request order and cell
membership before and after activation.

Activity presents each named scan request once. Downloads and scan jobs remain
linked in its details. A live claim identifies the request that admitted it;
expired `PUBLISHING` events do not imply a running worker. Pausing stops admission
but retains inputs needed by every queued or individually paused request.

Maintenance retires obsolete unfinished work after a scanner revision or queue
change, otherwise within five minutes. It preserves completed evidence, receipts,
request history and source inventories. Worker checkpoints permanently end their
claim, and late mutations cannot reactivate it. Download admission is a read-only
plan shared with claiming; only claims create pins or recovery work. Missing
cache entries are reconstructed from immutable publication evidence.

Retired temporary bytes are released through the existing retention ledgers.
Current consumers, explicit holds and live leases prevent removal; staging purges
have their own bounded lease. Cleanup and exact-file recovery remain bounded and
respect the pipeline I/O gate. Use the real-browser lifecycle fixture against a
disposable PostGIS database, then verify production activity and unchanged pause
state through the documented machine-E2E path. Do not resume scanning to test this
release.
# OSM commissioning

Keep `ROCKDEV_OSM_PUBLISH_ENABLED=false` until Platform has a registered public
OAuth application with PKCE, callback `https://rockdev.topomare.de/osm-callback`,
and scopes `read_prefs write_api`. Configure Platform's `TOPOMARE_OSM_CLIENT_ID`,
`TOPOMARE_OSM_REDIRECT_URI`, and `TOPOMARE_OSM_ORIGIN`; use the same origin for
`ROCKDEV_OSM_ORIGIN`. The supported origins are `https://www.openstreetmap.org`
and the isolated `https://master.apis.dev.openstreetmap.org` test service.
Accounts and client registrations are separate on each service.
Contribution identities, exact-review hashes and published object references are
bound to their OSM server. Sandbox records remain isolated when the configured
server changes; they cannot be approved, uploaded or reconciled against production.

Assign the Platform `osm_curator` role only to designated human curators.
No migration grants it to existing users. Curators connect their own accounts
in RockDev; tokens are encrypted by Platform and never returned to the browser.
Test OAuth, review, upload and lost-acknowledgement recovery on the test service
before enabling production uploads. Each live upload still requires explicit
approval of its exact changes and confirmation under the connected account.
The callback must remain no-store/no-referrer with query logging disabled.

Reference contracts: [OSM API](https://wiki.openstreetmap.org/wiki/API_v0.6),
[OAuth](https://wiki.openstreetmap.org/wiki/OAuth), and
[climbing tags](https://wiki.openstreetmap.org/wiki/Key:climbing).

### Installed signed local-registry image references

The normal deployment validator understands digest-pinned images from the
installed 169.254.74.1:5055/topomare/ release registry. A local repository
must identify the exact image role: canonical rockdev-<role> or a bounded
release-name prefix ending in that same role. Existing irregular historical role names (native Drawpile server/browser, map acquisition, terrain and navigation) are explicitly enumerated in the validator, not accepted as a general wildcard.

Authenticate the Platform-signed release set and verify the release/environment
digest before supplying a release environment. The application validator
checks image reference syntax and equality between each rendered local service
image and its exact environment role, including dormant roles, and continues
to enforce the rest of the deployment boundary. This check is not a replacement
for Platform signature/source verification. No floating tags, alternate local
registry/namespace, another application or image role, or silently substituted
digest is admitted.

A validator source change has its own source-tree identity. Re-run the normal
hosted reader qualification and obtain the artifacts with matching image/source
labels; never relabel a prior qualification. Retain the previous signed release
set and its immutable images and use the normal signed rollback if activation
is unsuccessful.

The reviewed production/offline migration target list includes the repository's
exact 419/420 migrations. The two read-only API credentials for automatic
RockDB projection and reviewed delivery may retain owner-read-only 0400
instead of 0600 when the exact node path, one link, UID/GID and isolated
read-only API secret binding are proven. Other token paths, ownership,
protection and provisioning requirements remain unchanged.

The discovery worker artifact digest remains independently accountable even
when its heavy profile is dormant. Validate it against the exact signed
terrain image; do not substitute a different digest to make a reader cutover
pass until the actual discovery execution and its prior provenance are
reconciled.

## Leads

Migration `424_leads.sql` adds the lead tables beside the discovery tables and changes nothing that exists. The
discovery and opportunity tables stay the writers of scanner output, imports and the outcomes recorded through the
current screens; triggers only note which discovery objects changed (`rockdev.lead_projection_queue`).

Leads are filled and kept up to date by the API in the background, and only when `ROCKDEV_LEAD_PROJECTION=enabled`.
Deploy with it disabled first. Then:

1. Enable it and start one run: `POST /v1/rockdev/leads/migration` with `{"operation":"start","runId":"<new uuid>"}`
   (administrator). The run queues every discovery object in batches of 2000 and the API works through the queue
   200 objects at a time with a pause between steps. Stopping the API or disabling the switch only pauses it.
2. Follow it with `GET /v1/rockdev/leads/migration`. When the run is `COMPLETED` its reconciliation report is there:
   every check names an expected and an actual count. `consistent: false` means do not continue; the report says
   which comparison disagrees. `{"operation":"report"}` makes a fresh report at any time.
3. Running a second run later is harmless: every row it writes is keyed by the row it copies.

To go back, disable the switch. The lead tables can stay; nothing reads them but the `/v1/rockdev/leads` routes.

### Progressive exploration

Migration `425_progressive_exploration.sql` is additive. It adds `rockdev.opportunity_outcomes`, the outcome in force
for each discovery object, filled from `opportunity_consumptions` and kept by triggers; the opportunity map and lists
read it where they read the receipts before, so they show the same as before until something reopens. It also adds
the tables for finds inside open areas and for ground recorded as searched. The receipts in
`opportunity_consumptions` are never changed.

`ROCKDEV_PROGRESSIVE_AREAS` defaults to `disabled`: the first boulder created inside an area lead closes it, as
before. With `enabled` (it needs `ROCKDEV_LEAD_PROJECTION=enabled` and a completed lead migration run; the API refuses
to start otherwise):

- a boulder created or imported inside an open area lead is recorded in `rockdev.area_discoveries`, the place gets its
  discovery origin as before, and the lead stays open;
- every area lead that only a first find had closed is opened again, once, by the background projection: one
  `PROGRESSIVE_REOPEN` receipt per lead, naming the first-find receipt it follows. Busted leads, directly confirmed
  leads and removed objects are not touched. `GET /v1/rockdev/leads/migration` reports `reopenedFirstFinds` and
  `firstFindsStillClosed` (0 when done) under `outcomes`, and three checks compare the leads with the opportunity map.

Switch it on together with RockExplorer's `CLIMBING_PROGRESSIVE_SEARCH_AREAS`, which does the same for the search
areas people create (RockExplorer `ops/climbing/README.md`); RockDev must already run with rockexplorer 2.17.0.

Recording searched ground (`POST /v1/rockdev/leads/:id/searched`), completing, busting and reopening
(`POST /v1/rockdev/leads/:id/resolution`) do not depend on the switch. A bust made there shows as busted on the
opportunity map without a consumption receipt.

To go back, set the switch to `disabled`: new finds close areas again. Leads already reopened stay open and keep
their discoveries and searched ground; nothing is removed.


### Detection on catalogue datasets

Migrations `427_detection_schedule.sql` and `428_detection_context.sql` are additive. `ROCKDEV_DETECTION_SCHEDULER`
defaults to `disabled`: no plan is made and no cell is run; Administration → Analysis still reads plans, coverage and
priorities. With `enabled` the API plans eligible coverage of every active catalogue dataset whose detector is
switched on for its region, and works through the cells in the background within the limits of the region's
configuration. Enable it for one region first: detectors are switched on per region in Administration, so a region
without any enabled detector gets no work.

- Portugal's provider datasets (DGT, LNEG, OSM, EspeleoPT) stay with the national scanner. The scheduler never plans
  them, so the two never write the same evidence.
- A plan is bound to the dataset edition, the region's grid, the detector version and its settings. A new edition or
  new settings supersede the plan; completed receipts stay.
- "Prioritise analysis" only reorders waiting cells. It never creates work, and it stays within the same limits.
- To go back, set the switch to `disabled`: running cells finish, waiting cells stay waiting, nothing is removed.

### Regional learning

Migration `429_regional_learning.sql` is additive. `ROCKDEV_REGIONAL_LEARNING` defaults to `disabled`: no round runs
by itself and "Run a round now" answers `learning_disabled`; Administration → Learning still shows what was found.
With `enabled`, a round per region and detector trains only when enough judged detections exist, evaluates on ground
it never trained on, and promotes only through the gates; the database itself refuses an activation without a passed
evaluation of that model. Until a model is in use the detector's rules decide, exactly as before.

- Hold a scope from Administration (or `PUT /v1/rockdev/learning/regional/controls`) to stop it learning without
  touching the others.
- Roll back from Administration (or `POST /v1/rockdev/learning/regional/rollbacks`): the previous model, or the
  rules, come back into use and the scope is held. Receipts are kept.
- To go back entirely, set the switch to `disabled`. A model already in use stays in use until rolled back.
