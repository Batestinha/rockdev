# Current discovery release

This is the upgrade procedure for the existing place-epoch-2 Rockdev installation.
It uses discovery API/worker v5, map catalog/bootstrap/portable packs v4, and migrations
through `104_discovery_function_permissions.sql`. Historical evidence is retained; retired
detector, tuning and portable-pack execution paths are not started.

## Qualify and prepare

Build the complete release from one tested commit and tree. Retain OCI images, SBOMs,
provenance, native/API and browser proofs, the schema4 geospatial deployment manifest,
and the geographic COPY receipt outside the Git checkout. Build and publication commands
are in [the production runbook](../production/OPERATIONS.md).

Prepare a private data-image context with these files:

```
installation.json
sources/<source-manifest-sha256>/<native-source-file>
context/<geological-packet>.json
context/geographic-copy.receipt.json
context/entries.copy.gz
context/exclusions.copy.gz
context/dgt-release-policy.json
context/release-inventory.json
context/<retained-DGT-policy-evidence>
```

`installation.json` uses `topomare.rockdev.discovery-installation.v1`: `sources` contains
strict source registrations, `geology` lists the retained packet filenames, and
`geographic` is `{ "receipt": "geographic-copy.receipt.json" }`. Source hashes bind every
native raster byte. The geographic receipt binds the exact classified snapshot,
compressed files and uncompressed COPY payloads. COPY data contains explicit columns
and EWKB geometry; it is not an executable SQL dump. Production does not reclassify the
national OSM extract. Independent format versions in these evidence records do not
provide a retired application execution path.

Build this context with [Containerfile.bundle](Containerfile.bundle) and an immutable
qualified `ROCKDEV_OPERATOR_IMAGE`, then retain its exact image digest and input hashes.
The installer reads only the root-private Rockdev owner credential before dropping all
supplementary groups and changing permanently to UID/GID62004. It copies verified native
files into the current source directory, imports and activates the verified geographic
snapshot atomically, and registers the geological packets and source jobs. Replays verify
existing bytes; mismatched source or snapshot content is rejected. No API role receives
temporary-table or owner privileges.

The DGT policy packet is prepared only after the final source/image inventory exists. It binds
the exact inventory bytes, release ID, commit/tree, agent image, reviewed collection routes and
retained metadata/license/sample-item files. Use `scripts/approve-dgt-release-policies.ts` from
that same qualified bundle image. Existing human approvals remain immutable; release approvals
identify the release operator rather than borrowing a person's user ID.

## Upgrade the existing installation

1. Retain the current signed release, private configuration hashes, database backup and
   map/source inventories. Stage the new signed release through the existing host release
   manager. Preserve every other application's source/image/configuration binding.
2. Pause Rockdev's heavy-work admission and writers for the bounded cutover. Drain active
   leases and current portable-pack builds. Run readiness from the qualified operator image.
   Existing browser field queues remain encrypted and migrate once when the new app loads.
3. Set the exact migration target above; run `migrate` in the operator container. Do not
   reactivate older hierarchy/client cutoffs or rewrite any migration or history row.
4. Publish the verified current map inventory through `map-data-init`. Publish the new
   catalog only after all source files and receipts verify. Keep historical archives and
   portable-pack expiry receipts for their normal retention workflow.
5. Run `detector-data-init`, then merge `compose.discovery-data.yaml` with the production
   Compose model and run `run --rm --no-deps discovery-data-install` using the qualified bundle
   digest. Retain the installation JSON receipt. Do not mount source trees in production.
6. Install the current API/web/worker together. Set `ROCKDEV_DISCOVERY_ENABLED=true` and
   keep the worker image digest identical at the API and worker. Remove retired tuning
   services from host Compose overrides and remove retired detector environment keys.
   Keep the current Mergin, media, Drawpile and Platform identity boundaries intact.
   Before resuming DGT acquisition, use the same one-time bundle service with
   `run --rm --no-deps --entrypoint node discovery-data-install --import tsx
   scripts/approve-dgt-release-policies.ts --packet /seed/context/dgt-release-policy.json
   --inventory /seed/context/release-inventory.json`. Retain its approval receipt. The API
   and DGT agent must share `ROCKDEV_DGT_AGENT_IMAGE_DIGEST`. The new agent refreshes the
   catalog before its queued-work cycle, associating the new policies with a fresh snapshot.
7. Update only the Rockdev detector heavy-job budget to one CPU/1280MiB/no swap. Preserve
   the host's 1536MiB reserve and one-heavy-job lock. Keep the host admission budget and
   the Compose container limit identical. Resume the existing host scheduler;
   source processing, native scans and learning checkpoint between bounded leases.
8. Verify readiness, three discovery kinds, the beach's source evidence, unsuitable-only
   geology, actual urban exclusions, source annotation controls, names/POIs and both search
   origins. Verify mainland/island search and a current offline pack with network disabled.
   Retain the final image digests, catalog digest, checks and browser captures before
   reopening the updated application.

The historical release used bootstrap detectors while human examples accumulated.
Its LiDAR and visual learning required 50 positives/50 negatives across 3 TRAIN
areas per class. Promotion additionally requires100 source-visible held-out objects across
5 areas per class, recall≥85%, precision≥60%, improved F2 and no class/overall regression.
Counts from a beach execution proof do not establish those quality targets. These
historical learning gates do not qualify the point-cloud-only policy below.

DGT mainland border tiles can declare TM06 with an unnamed metric vertical CRS.
Registration checks their horizontal EPSG:3763 projection, and cell preparation keeps
the original elevation samples while aligning the horizontal grid. It does not apply
a vertical datum transformation. Checksums continue to bind the original source files.

## Recovery

Mainland acquisition covers the reviewed continental boundary in 8 km cells. New
downloads sample a 64 km lattice before filling the other offsets, spreading early
results beyond the initial Sesimbra area. Acquisition and registration pause when
the configured scan backlog is full; each native scan remains bounded to 512 m.
The application opens with a flat mainland overview, with DGT imagery available
when zooming in. Google 3D remains an explicit, separately metered view.

Retained completed acquisitions are registered with the current scanner one at a
time. Their old cells, source bindings and receipts stay immutable. A separate
`discovery_source_acquisitions` record identifies the current registration. Coverage
counts an acquisition as ready for discovery only after that record exists.

After deploying a provider-reader repair, retry failed cells from the qualified
operator image using `scripts/retry-mainland-acquisitions.ts --plan-id <UUID>
--release-id <release>`. This records the release operator in the retry audit,
preserves failed download evidence, and obtains a fresh preview on the next cycle.
Provider item footprints must retain full floating-point precision when read from
PostGIS: rounding them to nine decimal places causes false metadata-drift failures.

A resumable scan binds its job, source, model, work digest and worker image. A different
worker image starts fresh work; previous checkpoints and receipts remain immutable.
Human corrections invalidate dependent labels/models and queue fresh work even when a
boulder moves within the same cell. Geological and artificial-context changes re-assess
current objects without requiring another native scan.

Repair forward under the current contracts if a cutover check fails. Preserve the previous
signed release and all native/map/media evidence. Do not restore retired execution paths
as an application fallback or delete historical files outside their retention ledger.

## Point-cloud-only policy and coordinated rollout

`POINT_CLOUD_V1` uses raw LAS 1.4 / LAZ point format 8 in the reviewed mainland
CRS. Raster proposal generation and raster model inference are forbidden for
this engine. Historical raster receipts remain readable. The point detector's
geometry thresholds are provisional: implementation and synthetic mechanics
checks do not establish field precision or recall.

Deploy compatible API, acquisition-agent, worker and web readers with append-only
migrations 283–288 before activation. Keep the Discovery UI cutover together with
policy activation; its scan review describes the mandatory policy. Migration 283
initializes the policy as `LEGACY`, so applying migrations alone never switches
the live detector. Pause new admissions and allow running worker leases to finish
before activating. Do not reactivate retired automatic scan plans.

1. Retain the reviewed `LIDAR_LAZ` provider policy for the deployed acquisition
   agent image. Verify actual collection identifiers, download permissions, LAS
   dimensions, native CRS, checksums and inventory coverage.
2. Run `extract-geographic-search.py` from the retained OSM snapshot, then import
   its v6 receipt with `import-geographic-search.ts`. Unnamed water polygons,
   multipolygon holes, reservoirs and riverbank areas contribute water footprints.
   Wetlands and waterway centerlines alone do not. An invalid or missing water
   snapshot blocks new-policy work. Geology, settlements and mainland/sea clipping
   remain mandatory; no request flag can disable geology or settlement rules.
3. There is no pre-existing ground-truth dataset. Start from the conservative
   point geometry policy using `activate-point-cloud-policy.ts --bootstrap
   IMPLEMENTATION_SHA256 --worker-image sha256:DIGEST --water-snapshot SNAPSHOT_ID`
   in the qualified operator image. The retained bootstrap receipt explicitly says
   `NOT_ESTABLISHED` for accuracy. This requires compatible readers, the verified
   water snapshot, a reviewed LAZ collection and an idle worker boundary; it does
   not manufacture a passing evaluation. Activation creates an immutable LAZ
   acquisition plan. Outstanding requests receive new masks and provenance;
   completed evidence stays unchanged.
4. Normal Rockdev use supplies learning examples automatically. Existing place
   confirmations and busted/corrected decisions from every contributor enter the
   same observation queue. Only an explicit presence decision attached to that
   object's immutable point measurements creates a partial label. Browsing,
   clicking, an ignored suggestion and missing annotations never imply presence
   or absence. A manual find without matching point evidence waits for native
   source processing. No raster scene is generated for point learning.
5. The community ranker trains automatically after the existing cooldown, with
   at least 50 positive and 50 negative objects across three training areas per
   direct candidate class. Each object has one current vote, regardless of repeat
   visits; immutable observation revisions and source measurements remain bound
   to snapshots. Deterministic sampling is bounded to 4,096 objects per class.
   Fixed 10 km geographic groups and 500 m border buffers keep training and
   evaluation observations at least 1 km apart. Validation and test each require
   10 positive and 10 negative decisions across at least two areas, ranking AUC
   at least 0.75 and improvement of 0.01 over the current ranking. These metrics
   apply only to observed objects and cannot measure area precision or recall.
   Accepted models adjust ranking by at most 0.2; they cannot loosen geometric
   admission, height/base rules or mandatory exclusions. Corrected observations
   and place geometry invalidate dependent models immediately. Pause and rollback
   apply to community ranking; historical raster models remain readable.

Cliff-to-apron areas retain their existing bounded feedback from subsequent
nearby boulder finds. They are search areas, not presence labels for a boulder;
no negative is inferred when nobody finds or records one. Their geometric
policy stays provisional. Direct boulder and low-cliff feedback trains separate
rankers as enough ordinary contributions arrive.

If fully reviewed geographic cells become available later, the optional
`evaluate-point-cloud.py` workflow can qualify field accuracy. Its
`topomare.rockdev.point-cloud-ground-truth.v1` manifest requires immutable human
review receipts, explicit positive/negative footprints and completed cell review;
it counts unmatched predictions as false positives. Run it inside the pinned
worker runtime and retain `quality.json.evidence/` alongside the result. The
existing per-class 100-positive/50-negative/five-area, 90% precision and 80% recall
checks apply only to this full-cell qualification. `activate-point-cloud-policy.ts
--quality /retained/quality.json --worker-image sha256:DIGEST --water-snapshot
SNAPSHOT_ID` can promote a provisional release after those checks. Ordinary
community labels never pretend to establish full-cell coverage.

Raw originals are temporary inputs. Exact admitted job dependencies and explicit
`national_raw_holds` protect them; completed evidence alone does not pin raw files.
Hold admission locks the physical cache row and rejects missing bytes or an
authorized deletion. Eviction rechecks dependencies after taking that same lock.
Release and reacquisition continue through the existing retention ledger. Candidate
measurements survive release; compressed excerpts are bounded to 256 KiB per
candidate and 8 MiB per cell, with thinning and omissions shown explicitly.

## Combined acceptance

Use the installed machine-account launcher described by Platform's
`ops/platform-runtime/ROCKDEV-MACHINE-E2E.md`, including its pinned operator image,
cohort lease, fresh browser login and final release. Never substitute a human
account. `scripts/tests/combined-discovery-browser.mjs` runs the same isolated UI
journey with `desktop-chromium`, `desktop-firefox`, `waydroid-chromium` and
`waydroid-firefox`. Waydroid must be a real Android session with an actual browser
surface; a desktop mobile viewport is insufficient. The suite authenticates using
the real machine path, then uses isolated UI data and a disposable PostGIS database.
Its reports distinguish those checks from production API/provider acceptance.
The database route also runs the real scan service against the disposable
database: it activates a synthetic policy inside a rollback, reprepares an old
queued request, preserves completed masks and historical flags, and queues an old
draft twice with one command identity. It joins only the verified task container's
network namespace; the database is never published on a host port. Synthetic
quality inputs from this test are never production qualification receipts. The
route also exercises provisional startup without ground truth, actual point
feedback capture and fitting, geographic holdouts, deduplication, corrections,
immutable evidence, readable ranking history and immediate stale-model fallback.

The optional native route runs the real PDAL codec and both OSM extractors in an
owned container through strongsidecar's guarded-build tool. A pressure deferral
or failed check is retained as a failure, never reported as a pass. The synthetic
LAZ cases are mechanics checks, not an accuracy evaluation. All temporary profiles,
ADB forwards, fixture builds, containers and staging directories must be recorded
and removed by exact identifier; restore task-changed Waydroid display settings.

With `--label-archive /absolute/fixture.pmtiles`, the suite decodes actual tiles,
checks every label family and zoom-18 addresses stored at zoom 16, renders them
through MapLibre and the actual Cesium overlay reconciler, and verifies controls
and deterministic limits. Google image-marker construction is checked in the
browser DOM; that check does not qualify the live Google SDK. Named buildings
and their address share one multiline 3D marker at zoom 18, so collision handling
cannot permanently hide the address behind the building name.

Before production cutover, additionally qualify the expanded immutable PMTiles
archive in MapLibre, Cesium and Google 3D, cold offline packs, provider-session
retention, enlarged text, screen-reader operation, both languages/themes, and the
full migration/rescan path. Complete the planned usability study with people doing
candidate discovery, scan creation and stalled-work diagnosis without assistance.
Do not describe these pending release checks as completed from isolated UI tests.
