# Current workflow interface and discovery map products

Implementation baseline: `1eaa45102919545918e74f59577dc30eb02c3c19`.
Worktree: `feat/workflow-map-overhaul`. Production is unchanged during development.

The accepted design is a persistent map with Places, Discovery, Offline & Sync,
and Administration workspaces. Place development proceeds through overview,
photos/topos, field sync and Catalog review. Editing, inspection, measurement and
scan selection are exclusive map tools. Superseded active paths are removed;
immutable evidence and deployed migrations are preserved.

Logical layers cover imagery, scan progress, source availability, hillshade,
elevation/slope inspection and candidate evidence. Scan progress remains a native
512 m vector lattice with LiDAR/imagery facts independent of candidate visibility.
Published rasters come from retained discovery inputs and retain source versions,
valid-pixel masks, numeric values and derivation receipts. Publishing is independent
of scan completion and uses the existing bounded worker and tile-delivery system.

## Delivery checklist

- [x] Current contracts, append-only publication storage and coverage v7.
- [x] Resumable, source-bound map publication and bounded tile/inspection delivery.
- [x] Persistent task workspace, independent layers and exclusive map tools.
- [x] Main-map geometry/position editing and readable Catalog review/history.
- [x] Map-pack v5 with frozen layers, provenance and coverage snapshot.
- [x] Superseded UI/routes/readers removed, evidence preserved.
- [x] Unit, integration, browser, migration, build and release-policy checks.
- [x] [Coordinated cutover documentation](../workflow-map-cutover.md) and old-device drain gates.

## Verification record

Before implementation: 55 focused map tests and 17 browser fixture checks passed.
A targeted browser probe reproduced coverage disappearing with candidates disabled
while its own switch remained on. Code inspection found coverage intercepting trail
clicks and scan selection overlapping other tools. The deployed detailed raster
catalog is Arrábida-specific; current source acquisition/scanning extends mainland-wide.

LNEG's official 1:50 000 geological sheets are the geological raster, with independent
visibility, opacity/order, sheet inspection and links to legends/notes. They remain a
live online display service; retained discovery rasters provide numeric measurements.

The regression browser uses actual React/MapLibre with a synthetic actor, raster and
API responses. It checks coverage at five zoom levels, independent candidate and
coverage visibility, scan selection/control, raster order/opacity, LNEG metadata,
valid zero elevation with source provenance, offline/reconnect state, persistent-map
workspace navigation, browser Back, mobile layout and friendly contract mismatch UI.
No field writes or external browser requests are used in these checks.

Validated on 2026-09-17:

- Full workspace build and typecheck; script typecheck; clean diff check.
- 748 workspace unit tests passed. Current field registration, intake, command and
  projection tests were rerun after removing remaining field-v2 execution (26 passed).
- The isolated PostGIS run passed 69 tests across 22 API integration files, including
  real native raster publication, numeric zero, source binding, partial valid area,
  rescan retention, map-pack recovery and current field/offline admission. The optional
  Google load-accounting integration fixture was skipped (four tests).
- All 121 migration files applied and verified on a fresh isolated database; schema
  invariants and both fresh/upgrade removal tests for the former LNEG experiment passed.
- 23 workspace browser checks passed, plus the separate 2D/3D browser suite. The
  fixture requires expanded tile coordinates and exercises real PNG decoding for
  offline zero values, no-data transparency and nonnumeric layer provenance.
- Release policies passed (65 checks plus pinned Mergin/project policies). Script
  tests passed (3 Node tests and 64 Vitest tests). Native acquisition, preparation,
  terrain/rendering and new map publication tests passed (76 tests).
- A separate read-only live LNEG probe returned a valid 256-pixel geological tile
  and sheet 38-B, Setúbal, 1994, second edition, with explanatory notes.

Optional model tests (21) and optional external fixture/toolchain tests remain
skipped without their assets. No model training, live field writes or production
deployment was performed. Browser network fixtures do not establish real-account
Mergin, Drawpile or Catalog integration; those existing boundaries retain their
service tests. Deployment uses the coordinated cutover runbook and current images.
