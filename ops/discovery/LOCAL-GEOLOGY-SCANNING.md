# Local geology and scanning plan release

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

Acquire SNAC, REN and both REFLOA layers using `acquire-scanning-boundaries.py`.
Only complete count/identifier/page inventories can become selectable snapshots.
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

## Preview, apply and verify

Use a new immutable operation packet (and a thin image containing it) for each
administrative command. Every command retains its exact source/release binding.

1. SEED_PREVIEW: include a unique `requestId` and `expectedRevision` from STATUS.
   The default plan derives Arrábida's centroid in EPSG:3763, uses 8 km outward
   bands, and keeps all required boundary conditions. Replays reuse its plan.
2. ADVANCE_PREVIEW: `batches` is bounded to 1–100; each batch has a 20-second SQL
   deadline. The API also compiles and reconciles in bounded background passes.
3. STATUS: optionally specify `previewRevision`. Retain READY preview counts,
   overlaps, unresolved conditions, uncovered cells, masks and the preview SHA.
   Verify the selected source snapshot IDs, required modalities, park membership,
   native origin, priority adjustments, and pause options before applying.
4. APPLY: include `requestId`, `expectedRevision`, `previewRevision` and
   `previewSha256`. Application, initial stage selection, completion events and
   pause decisions are atomic. Existing manual requests become finite batches;
   leases and compatible completed work retain their receipts. Existing automatic
   pauses and the separate global stop are preserved.
5. Confirm Arrábida is the current automatic stage with completion pause enabled.
   Confirm later automatic claims are blocked and new manual requests can run
   after the current lease during an automatic pause. Verify header notifications,
   per-user read state, admin resume, local legend/context, and an offline pack.

The initial plan's counts are snapshot results, never constants. If REN remains
FAILED, affected later-stage memberships remain unresolved and later progression
stays blocked. Correct imports and apply a new reviewed revision when ready.
Already applied memberships cannot change as coverage improves.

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
