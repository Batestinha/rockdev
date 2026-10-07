# Local geology and configurable scanning sources

Use migrations through `185_scanning_projected_geology_repair.sql` and one
reviewed source commit on main. Retain the existing signed release, database
backup, global processing stop, pause state, source inventories and current
leases. Production execution is container-only and image-only.

## Acquire and qualify

Build `ops/images/Dockerfile.geology-ingestion` with a digest-pinned qualified
geospatial base. Run acquisition and digest commands as bounded operator jobs.
Keep raw originals, download receipts, OCR, per-sheet profiles and all derivations
outside Git. The image contains the current commands and the two hand-transcribed pilot legends;
`prepare-lneg-carta-profiles.py` generates source-bound raster-first profiles for the complete
retained collection.

The protected acquisition and the runtime release keep every ZIP and auxiliary explanatory PDF,
along with the map PDF, extracted JPG/world file, OCR/profile evidence, PMTiles and the exact
acquisition manifest. The local release operator enforces a 32 GiB aggregate artifact ceiling.

`acquire-lneg-cartas.py` retains public metadata/PDFs. `complete-lneg-downloads.py`
uses the ordinary public download form with actual operator details and the
retained terms. `acquire-lneg-index.py` validates the complete sheet inventory.
`acquire-lneg-cgp50k-snapshot.py` uses that retained index to inventory and page through the
official INSPIRE CGP50k polygons. It validates every requested identifier and polygon, then emits
bounded import packets with a complete immutable inventory. This is an operator acquisition only;
map, context and scheduling requests use the local snapshot and never call LNEG.
`digest-lneg-cartas.py` binds each profile to its exact source PDF and JPG/JGW;
`attach-carta-index.py` adds discovery footprints without spatial qualification.
Assisted legend text remains unreviewed and separate from its English translation.

Generate profiles before the immutable digest:

```
/opt/geospatial/bin/python /workspace/scripts/prepare-lneg-carta-profiles.py \
  --originals /protected/cartas --index /protected/index.geojson \
  --receipt /protected/index.receipt.json --base-profiles /workspace/data/lneg/profiles \
  --output /protected/generated-profiles
/opt/geospatial/bin/python /workspace/scripts/digest-lneg-cartas.py \
  --originals /protected/cartas --profiles /protected/generated-profiles \
  --store /protected/store --output /protected/releases
```

The generated path supports ordinary PT-TM06 JGW and explicitly profiled Lisboa Hayford JGWX
sources. It retains raster-only sheets with complete unknown coverage. Raster-derived unit
polygons remain ineligible for ranking and exclusion until their symbols, contacts and material
descriptions pass the existing independent review gate. The separately retained complete official
CGP50k vector snapshot is qualified for point context, ranking and partial-cell exclusion.

A spatial release must retain explicit unknown/conflict regions, source-derived
PMTiles and alignment uncertainty. VERIFIED requires an independent retained
review report, at least three checked controls per sheet, and reviewed legends
and contacts. Ranking and exclusion are separately qualified. Provisional data
never excludes scanning; the verified coarse reference remains separately visible.

Acquire administrative boundary sources of operator interest using a configured
ingestion adapter. `acquire-scanning-boundaries.py` remains a legacy acquisition
tool for deployments that currently use sources such as SNAC, REN, or REFLOA;
none of those dataset names is required by the application contract. Only
complete count/identifier/page inventories can become selectable snapshots.
Imports resume committed pages, normalize polygon members of collections, and
retain provenance. Use FeatureServer alternatives when MapServer omits geometry.
For REN, follow DGT's guidance for the oversized national service: combine the
Norte, Centro, Lisboa e Vale do Tejo, Alentejo and Algarve WFS layers into one
qualified snapshot, namespace their stable `ID` values by region, and require
every regional feature count and page before completion.
Timeouts remain required FAILED sources. UNAVAILABLE requires definitive retained
results from official alternatives and a visible reason; never use it for a
transient provider failure.

## Assemble the data image

After qualifying the application/operator images, create a private build context:

```
seed/operation.json
seed/releases/<carta-manifest>.json
seed/geology/lneg-cgp50k-mainland-<part>.json
seed/boundaries/<dataset>/manifest.json
seed/boundaries/<dataset>/normalized-<page>.json
seed/boundaries/REN/diagnostic.json
seed/store/discovery/artifacts/sha256/<prefix>/<sha256>
```

`operation.json` uses `topomare.rockdev.local-geospatial-release-operation.v1`,
schemaVersion 1, a unique operation `id`, `releaseId`, exact `sourceCommit` and
`sourceTree`, and a strict `command`. Retain the exact file SHA-256 independently.
The IMPORT command contains `boundaries: [{file, sha256}]`, `geology: [{file, sha256}]`, optional
`carta: {file, sha256}`, and `activateCarta: true` after verification. These hashes
identify file bytes, which can differ from a manifest's canonical content digest.
Copy only artifacts referenced by the qualified carta manifest into the bundle.

Build with `ops/discovery/Containerfile.local-geospatial-bundle` and the exact
qualified `ROCKDEV_OPERATOR_IMAGE`. Publish and retain the bundle digest. Merge
`compose.discovery-data.yaml` into the current production Compose model, set
`ROCKDEV_DISCOVERY_DATA_IMAGE` to that digest, and run:

```
docker compose <current private environment and Compose files> \
  --file ops/production/compose.discovery-data.yaml --profile operator \
  run --rm --no-deps discovery-data-install /seed/operation.json <file-sha256>
```

The installer reads the dedicated owner secret, drops to UID/GID 62004, verifies
and copies immutable artifacts with no overwrite, imports complete boundaries,
and activates the selected local document/spatial release. Retries verify existing
bytes and retain previous evidence. Owner release actions have their own audit
records; they do not borrow a Platform user UUID. API mutations still require an
opaque authorized user and `rockdev.admin`.

## Release 1 manual selections

Automatic scanning plans are retired. Their historical records remain readable;
legacy authoring endpoints reject writes with an explicit upgrade-required or
plan-retired response. Do not run old SEED_PREVIEW/APPLY operator procedures on
a Release 1 database.

1. Configure source packages through `/v2/rockdev/scanning/sources`. The returned
   adapter capabilities describe file uploads and installed service protocols;
   dataset identifiers do not select application policy. Uploaded GeoJSON needs
   stable feature IDs. Live adapters acquire complete inventories and retain
   page digests. Refresh defaults to 30 days and is configurable per package.
2. Create named selections through `/v2/rockdev/scanning/selections`. Freely add
   native mainland 512 m cells, a drawn geometry, a whole source snapshot, or
   named source features. Source membership is materialized and can then be
   freely edited. There is no semantic cell-count limit; request byte bounds and
   paginated reads still apply.
3. Queue each selection explicitly. Geology and settlement filters default on
   and are stored per selection. Frozen masks are prepared in bounded background
   pages before admission. Fresh selections precede maintenance; maintenance
   cannot extend beyond explicit selections and actually scanned history.
4. Verify reorder, individual pause/resume/cancel, queue-wide pause and
   pause-after-completion using revision/generation checks. Running work may
   finish after withdrawal, but no withdrawn selection authorizes another scan.
   Existing source versions, batch inputs, admissions and command receipts stay
   immutable.
5. Verify a failed, incomplete or stale refresh cannot replace the last complete
   snapshot or modify existing selections. Source configuration changes fence
   activation of an older in-flight attempt. Expired worker claims are retried
   with bounded attempts; uploads remain operator initiated.

These administrative geometries are selection context, not walking permission
or prohibition. Non-machine-readable extraction and nature-access reasoning are
not part of Release 1.

Verified settlement lookups use dedicated partial indexes. A national source can
contain millions of ordinary building rows; those rows must not be fetched and
discarded while calculating settlement masks. Migration 181 changes indexes only,
so an interrupted preview can resume with its existing frozen inputs and cells.

Partial policy masks combine urban and qualified geology over the cell core and
halo, preserving unknown, mixed, conflicting and uncertain contact areas. A small
remaining eligible area still scans. Full exclusion requires the entire land
core to be excluded. Checkpoints and completed work bind the frozen mask digest;
source nodata remains distinct from policy exclusion.

Use the existing signed host release manager to activate application images and
source bindings; preserve other applications' entries. Run migrations in the
operator container before the new API/web/worker, then verify readiness and host
probe deadlines. Repair forward if a check fails; preserve immutable historical
plans, inputs, completion receipts, notifications and native source evidence.
