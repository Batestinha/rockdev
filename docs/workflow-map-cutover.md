# Workflow and map release cutover

This release removes superseded execution paths. Apply it as a coordinated release,
after draining older clients with the currently deployed images. Keep all immutable
field evidence, receipts, snapshots, original encrypted browser records and media.
The implementation worktree does not change the running production release.

## Current boundaries

| Boundary | Current format |
| --- | --- |
| Place API | v3 |
| Field project / native intake | `rockdev-field-v3` |
| Offline workspace / batch submission | 7 / 4 |
| Discovery work and internal worker routes | 6 |
| Scan coverage | 7 |
| Raster catalog / publication receipts | 1 / 1 |
| National offline map pack | 5 |
| Catalog promotion snapshot | 3 |
| Database target | `129_discovery_priority_area_edges.sql` |

Migration 118 repairs DGT preview renewal: separate requests may retain the same
inventory checksum. It can be applied before the UI cutover with the existing
acquisition worker running. Verify a new completed LiDAR acquisition before
continuing. Migrations 119–121 install map publications, packs and field cutoff.
Migrations 122–129 add bounded live reads, publication-aware priority, manual grid
selection and rule evaluation. On an already completed cutover, apply only pending
migrations and replace the API, web, operator and detector images together. Retain
the existing field cutoff and completed release evidence.

Older immutable documents can be retained or shown as history; they cannot be
submitted, retried or converted into current work. Existing browser queues retain
their original bytes and request identities. A lost HTTP acknowledgement must be
resolved against its original receipt before deciding whether any work remains.

## Before closing ingress

1. Save a verified database/media backup and the current image/release manifest.
   Inventory every enabled field project, accepting route, pending browser batch,
   Mergin poll/intake/attachment, field projection, place command and Catalog request.
2. Have users submit and reconcile older device queues through the deployed release.
   Check the original batch ID and receipt when submission may already have occurred.
   Obtain acknowledgement for devices that are offline; a server count cannot prove
   that every device is drained. Do not rewrite, discard or silently resubmit a queue.
3. Reconcile all older field work to terminal receipts with the deployed workers.
   Close old accepting routes and disable old field projects through the operator
   workflow. Preserve those projects and their immutable ledger entries.
4. Resolve uncertain Catalog HTTP outcomes by their original submission identity.
   Retain older promotion snapshots as history; create a current snapshot for new work.
5. Prepare all current images together, including API, web, operator, Mergin workers,
   terrain detector and map-pack worker. The detector image includes the native map
   publisher with pinned PMTiles/Mercantile dependencies. The map-pack worker needs
   the read-only detector artifact mount and `ROCKDEV_DISCOVERY_DATA_ROOT` from Compose.
   Use the canonical `ops/images/Dockerfile`; the former partial mainland image overlay
   has been removed so it cannot retain superseded runtime modules.

## Apply and verify

1. Close write ingress and stop workers. Wait for in-flight transactions and external
   requests to finish. Do not mix old/new worker envelopes or deploy the web alone.
2. Apply migrations through 129 using the image-only operator. Migration 120 preserves
   older map-pack requests/publications and records unfinished superseded builds as
   failed. Migration 121 takes non-waiting locks and refuses undrained older field work.
   A refusal requires completing the drain, not bypassing the gate.
3. Inspect `rockdev.workflow_map_cutover_readiness()` as the operator: every count must
   be zero. Inspect `rockdev.active_client_retirement_readiness()` as well. If the
   existing client retirement fence has not been activated, activate it with verified
   field-v3 acceptance, retired-field rejection and drain evidence using
   `npm run retire:active-clients -- activate` inside the operator image. Preserve an
   already activated fence and its original evidence; do not replace its identity.
4. Start the coordinated images, reopen read/write ingress and refresh browser assets.
   Confirm current bootstrap formats. Old clients receive an update requirement;
   obsolete batch submission stays disabled and retained device work remains intact.
5. Verify place creation/editing on the persistent map, photo/topo/verified export and
   Catalog review, current field sync, candidate inspection and independent coverage.
   Confirm a native map publication can progress while prediction scanning is paused.
   Check numeric elevation/slope, no-data transparency, source provenance and a pack-v5
   download/import while disconnected. LNEG sheet inspection requires connectivity.

If startup verification fails, close ingress and stop workers. Do not point older
images at the migrated database: their work and map-pack formats are incompatible.
Fix forward, or restore the coordinated backup and images after reconciling any
external effects created since the backup. Never roll back immutable evidence by
deleting individual receipts or resetting publication state.

## Raster meaning and availability

Discovery imagery, elevation, slope, hillshade and usable-source masks come from
retained source rasters. Publication is resumable and independent of candidate
counts. Each native 512 m cell retains its valid-pixel area, source digest, native
resolution and derivation receipt. A full-cell scan counter is not proof of full
coverage; holes remain partial, and unmeasured area remains unknown. A rescan keeps
earlier published area visible until new products are ready.

Elevation/profile tools use the numeric publication, including valid zero values.
Display colors are not sampled. Profiles expose per-sample source and resolution,
and leave gaps where no value exists. Packs freeze a catalog revision, the selected
source when pinned, contributing cells, numeric/display tiles and a dated coverage
snapshot. Their coverage applies only to the downloaded region.

The geological raster is the official
[LNEG Carta Geológica de Portugal 1:50 000 mosaic](https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp50k/),
served through a bounded allowlisted proxy. Point inspection identifies sheet, year,
edition and links to that sheet's legend and explanatory notes. Unpublished sheets
remain gaps. It is a live online service, excluded from immutable offline packs and
from numeric geology measurements. The normalized geological evidence used by the
detector remains a separate source.

## Mainland source inventory

The read-only inventory on strongsidecar on 2026-09-17 found four mainland LiDAR
sources with 143 distinct indexed assets (1,925,244,218 bytes); 141 had acquired object
bindings and all 143 had cache entries. Acquisition showed 16 completed cells, one
preview and 1,532 queued cells across three registered areas. Data extends beyond
Arrábida, but mainland coverage is partial. Neither source bounding boxes nor the
262 completed LiDAR scan jobs establish complete mainland coverage. This release
does not change acquisition policy or start a mainland download.
