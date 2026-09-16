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

The normal service remains useful with the bootstrap detectors while human examples
accumulate. LiDAR and visual learning each require50 positives/50 negatives across3 TRAIN
areas per class. Promotion additionally requires100 source-visible held-out objects across
5 areas per class, recall≥85%, precision≥60%, improved F2 and no class/overall regression.
Counts from a beach execution proof do not establish those quality targets.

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
