# Thematic map layers and object scanning

This change adds versioned ICNF layers and geological object selection to the
existing manual scanning queue. Migration 279 creates storage only. It does not
register sources, acquire national datasets, change saved selections or start scans.

## Operator activation after deployment

An administrator can use **Administration → Datasets → Set up ICNF layers**. This explicit action registers the versioned manifest at
`POST /v1/rockdev/overlays/install-icnf`. It is safe to retry and preserves existing
operator settings. Enabled sources refresh on the existing maintenance worker,
every 30 days. The same Administration section supports upload, source configuration,
manual refresh and disablement. Installation leaves ZIF disabled and publication blocked.
Registered ICNF endpoints and identity fields are fixed to the reviewed manifest;
changing refresh frequency or disabling a source cannot misattribute a different
provider's data to ICNF.

Deployment requires the existing overlay routes plus the five admin-scoped dataset
reads in Platform's authorization catalog and the matching Rockdev operation projection:
`GET /v2/rockdev/scanning/datasets`, `GET …/features`, `POST …/identify`,
`POST …/preview`, and `GET …/:sourceId/:snapshotId/tiles/:z/:x/:y.mvt`.
Deploy the API, browser and migrations through 280 together. Migration 280 adds
missing display pieces for retained uploads completed before overlays existed;
it never reacquires a source or changes its authoritative geometry. Source
installation remains a separate administrator action. This implementation does
not deploy or restart services.

## Acquisition manifest

Service root: `https://sigservices.icnf.pt/server/rest/services/BDG/`.
Every row uses `MapServer/<layer>` and requests GeoJSON in EPSG:4326.

| Dataset | Service and layer | Feature identity | Scope |
| --- | --- | --- | --- |
| RNAP | RNAP/0 | id | Protected areas, retaining classification and jurisdiction |
| Natura habitats | SIC/0 | site_code | Combined feed; `tipo` retains ZEC versus SIC |
| Natura birds | ZPE/0 | site_code | ZPE boundaries |
| Ramsar | RAMSAR/0 | codigo | Wetland designations |
| Biosphere | BIOSFERA/0 and /1 | id | Reserve boundaries and internal zoning, separately |
| Geoparks | Geoparques/1 | id | ICNF boundaries plus dated UNESCO status review |
| Biogenetic | BIOGENETICAS/0 | id | Reserve boundaries |
| REFLOA | refloa_p/0 and /1 | GlobalID | Forest regime and ICNF-managed areas, separately |
| PEAP | peap/0, /1, /2, /3 | id | Points, supporting areas, interventions, protection regimes |
| PROF | PROF/0, /1, /2 | id | Regions, subregions, ecological corridors; `id_srh` repeats and remains an attribute |
| ZIF | ZIF/0 | id_zif | Held for a dataset-specific rights review |

The combined SIC feed was chosen because the separate ZEC query endpoint failed
verification. It must not turn existing SIC designations into ZEC. PDM/EEM and
municipal-plan extraction are excluded from this implementation.

The [ICNF catalogue](https://geocatalogo.icnf.pt/catalogo.html) is the source
directory. Layer metadata, raw HTTP page SHA-256 hashes, byte counts, download
time, stable feature IDs and original properties are retained with each snapshot.
The [ZIF metadata](https://geocatalogo.icnf.pt/metadados/zif.html) contains historical
reuse restrictions: public geometry endpoints reject it until an operator has
obtained and recorded an applicable rights decision. This release intentionally
provides no one-click bypass for that decision.

Geopark status is a dated review, not a permanent inference from an ICNF name.
The manifest records the six mainland names checked against the
[UNESCO list](https://www.unesco.org/en/iggp/list) on 2026-10-12. New or renamed
features display an unverified status until a subsequent reviewed manifest.
Source publication dates are shown as unknown when the manifest has no verified
date; a recent download does not imply recent source surveying or legal changes.

## Import and publication

The ArcGIS adapter freezes and rechecks the counted object-ID inventory, fetches
bounded batches and recursively splits transfer-limited or oversized batches.
Configured business identifiers (notably REFLOA GlobalID) remain independent of
the ArcGIS OID used to check completeness. ArcGIS error JSON is never a successful
empty result. PEAP points explicitly use a complete `where=1=1` query because the
service fails OID-filtered queries; both inventories and exact returned OIDs are
still checked, with a separate 500-feature cap on that mode. HTTP uses public-address DNS pinning, HTTPS, no redirects, 30-second
page timeouts, a 32 MiB page ceiling and a four-minute attempt deadline.

Worker imports stream to claim-scoped staging, with a 256 MiB acquisition ceiling
and 100,000-feature ceiling. Completion verifies the ordered normalized digest and
count before inserting immutable features, indexed display parts and activating
the snapshot in one transaction. Superseded/failed attempts do not replace the
previous complete snapshot. Staging is deleted after completion/failure/release
and fenced on claim recovery. Uploaded inline snapshots retain their 64 MiB limit.

Source validation checks coordinates in place instead of deep-copying large
geometry arrays. Canonical feature hashes stream coordinate arrays through a small buffer and stay
byte-compatible with existing snapshot receipts. Staging serializes each batch
once; completion reads and validates one retained feature at a time. These bounds
avoid the heap exhaustion seen during the first biosphere zoning import in the
512 MiB API container, whose default V8 heap limit is 256 MiB.

In Administration, enabled layers with no first snapshot display **Waiting for first download**,
including sources the scheduler has not claimed yet. Failed imports and disabled
sources remain unavailable; ZIF retains its rights-review state. After releasing
the importer fix, the normal worker reclaims expired attempts and discards only
their incomplete staging. No manual snapshot or selection reset is needed.

## Map and selection behavior

Thematic layers are translucent map layers above imagery/geology and below
operational roads, trails, labels and markers. Visibility and polygon fill opacity are shared
across MapLibre, Google and Cesium and retained in browser preferences. All three
use the same authenticated snapshot-addressed MVT endpoints and bounded display
features. A busy viewport asks the user to zoom in or reduce visible layers;
display geometry never authorizes a scan. Artificial polygon edges introduced by
tile clipping are excluded from the displayed outlines in all three renderers.

Viewport changes retain each visible layer's last complete geometry until all
replacement tiles for that layer finish. Partial progress from another layer and
failed requests do not blank it. Retention is bounded by the shared feature and
coordinate budgets and by the same published snapshot; disabling a layer,
revoking its catalogue entry, changing its edition, or crossing its minimum zoom
removes it immediately. A complete empty response also clears previous coverage.
Opacity updates reuse the retained geometry without another tile request.
Google and Cesium retain unchanged thematic objects across camera updates.
`node apps/rockdev-web/test/thematic-continuity-browser.mjs` exercises delayed
responses, rapid zoom cancellation, failures and real MapLibre rendered pixels.

The panel begins with **Objects → Stages → Characteristics**, followed by the
always-visible **Map view** controls. **Raster layers**, **Dataset overlays**,
**OSM details** and **Rockdev data** are sibling collapsible sections. Raster
arrows change only the raster stack; no rendering order or saved layer state
changes with these labels. Old session expansion choices migrate from `underlays`
to `rasters`, and `overlays` to both `osm` and `rockdev`.

**Manual scanning selections → Select from datasets** offers two searchable
controls. **Dataset** is optional; with **All datasets**, opening **Items** browses
paginated items from all available named sources, including private uploads. Each
item shows its dataset. Filtering or clearing the dataset retains chosen items.
Points are displayed but disabled for selection.

**Choose on map** enables the chosen dataset's overlay. With All datasets, it
identifies only visible selectable overlays. A normal click replaces the unsaved
selection; Ctrl-click adds without duplicates. Shift does not add. Touch users
have Replace/Add controls. Overlaps open an item chooser, while empty clicks keep
the selection. Done or Escape exits picking without clearing it.

Geological patches are map-only: a click resolves the finest retained mapped unit
and only its connected polygon component, preserving holes. It does not select
every national occurrence of that lithology. Choosing geology exposes the rock
raster above other rasters so it can be picked. Other layer order is preserved.

Selection automatically updates highlights and cell previews. Save as new draft
uses the name and filters above; Add to existing draft offers a separate draft
chooser. Select whole dataset is an explicit secondary action for a specific
source. Neither picking nor preview saves or queues work.

The admin scanner endpoints use the same immutable geometries and display parts
as public overlays, but can read unregistered private uploads. Public endpoints
still exclude them. Registered publication restrictions apply to both paths,
including preview, tiles and whole-source mutations. Uploaded sources without a
public metadata URL expose no fabricated URL.

Preview resolves exact server-side geometry from a source snapshot or geology
release/component hash. It reports the complete count and displays up to 200
cells. Selection takes whole intersecting 512 m mainland cells with positive-area
overlap; maintenance additionally respects the established selected-cell lineage.
It does not clip detector work to the object edge. Overlapping objects and manual
cells deduplicate by grid identity. Existing geology/settlement filters remain in
force when the draft is queued.

Adding objects is draft-only and revision guarded. Immutable object receipts retain
the source/release, feature/component identity, exact geometry hash and name. The
existing queue action remains explicit. Source refresh, layer toggles and object
preview never queue work or rewrite an existing selection. Manual cell edits remain
authoritative and provenance stays as history after such edits.

## Boundaries and future work

No offline thematic packs, national EEM synthesis or automatic restrictions on
walking/climbing access are included. Google/Cesium require their existing provider
configuration. Thematic vectors remain independent of Google's inability to drape
the existing raster geology products. Browser-visible features are display pieces;
selecting an object always goes through the retained server geometry endpoint.

Validation covers the source adapter, immutable snapshot staging, source rights
gates, whole-cell previews, holes, disconnected components, deduplication, pinned
history and the existing selection worker lifecycle in disposable PostGIS fixtures.

Focused checks cover global/private-source search and pagination, pinned snapshots,
publication restrictions, legacy display backfill, and previews beyond 200 cells.
The local Chromium fixture exercises dropdown search, map replacement and Ctrl-add,
overlaps, missed and stale clicks, touch controls, whole-dataset selection, and
draft-only saving. Existing free-cell selection and source-adapter administration
have a separate browser fixture. No picker action submits a queue command. The renderer checks use
native SDK test doubles; no live Google/Cesium account is required.
Web typechecking on this host uses `NODE_OPTIONS=--max-old-space-size=3072`;
Node's default heap was insufficient for the workspace.

For a focused database rerun, set `ROCKDEV_INTEGRATION_FIXTURE_FILTER` to
`overlay-objects.integration.test.ts,scanning-selection-geometry.integration.test.ts,scanning-selections.integration.test.ts,scanning-source-maintenance.integration.test.ts`
and use the existing `npm run test:integration:isolated` runner with a unique project
name and free port. Run the UI acceptance with
`node apps/rockdev-web/test/overlay-picker-browser.mjs`; use
`ROCKDEV_CHROMIUM_EXECUTABLE` when Chromium is installed elsewhere.

Read-only upstream checks verified the configured metadata fields and stable
identifiers. Real adapter runs streamed all 54 PEAP points and 184 PROF subregions
in memory, including the PEAP query fallback and PROF identity correction. The
complete national catalog has not been acquired or published during implementation.

The heap regression runs with `node services/api/test/scanning-source-memory.mjs`:
29 synthetic features, 580,029 positions and an 80 MB application-memory baseline
complete under a 256 MiB heap, peaking at about 371 MiB RSS. The previous importer
fails the same case with heap exhaustion. Twenty codec cases check coordinate
validation and digest parity. The object/staging and source-maintenance PostGIS
fixtures also pass with the corrected importer.

A separate read-only upstream check acquired and verified all 57 ICNF biosphere
zoning features (32,538,084 normalized bytes) under the same heap limit and baseline,
peaking at about 427 MiB RSS. Its downloaded scratch files were removed and no
production snapshot was published by the check.

## ICNF composite and coordinate context

The normal map control presents **ICNF** with one opacity slider. Individual
sources remain under **Advanced**; their saved choices survive switching modes.
An immutable composite pins the current manifest's complete source snapshots and
processing version. A background PostGIS union creates one fill, deduplicated
original boundaries, and grouped points. Fusion uses adaptive spatial cells with
a 50,000-vertex input budget, 30-second statements and a 20-minute build deadline.
Low-zoom coverage simplification preserves cell borders, holes and islands;
full-resolution originals remain available for identification. Tile assembly is
also bounded before collecting geometry. It never replaces source records or
scan references. Failed derivation retains the previous release; disabled or
restricted sources invalidate every retained tile URL until a safe composite is
available. The displayed source count includes only acquired, permitted feeds.
Manifest version 2 repairs REFLOA-AICNF through its FeatureServer endpoint.

Right-click or long-press offers coordinates (copy), Propose a place here, Route
from here, Route to here, Open details, and Measure distance, in that order.
Details load only when opened and keep geology, ICNF memberships, COS land cover,
REFLOA/IFAP ownership evidence and cadastral references separate. No-match is
coverage-specific; absent ownership evidence is Unknown. Parcel boundaries do
not establish ownership. COS rule version 1 treats Matos as likely inculto,
natural pasture, rocky ground and sparse vegetation as uncertain, and recognized
other classes as not indicated. Conflicting boundary classes remain uncertain.

Distance measurement is a shared workspace tool for all three renderers. It
starts at the context coordinate, adds numbered vertices, reports each horizontal
great-circle segment and the total, and supports Undo, Finish, Escape and Clear.
It works without terrain or a network connection.

Land context acquisition uses the dedicated `services/land-data-worker` container
and `scripts/build-land-context.py`. The administrator queues the pinned COS2025v1
or IFAP 2025 edition in Datasets. Enabled sources refresh every 30 days. The
worker streams and retains the original download, verifies identities and valid
geometry, builds an indexed immutable SQLite snapshot and activates it atomically.
It selects COS `cos2025v1` (EPSG:3763) and IFAP `Baldios` (EPSG:4326), excluding
duplicate COS views and IFAP ancillary layers. Polygon self-intersections use
GEOS MakeValid linework, retaining the original WKB digest and repair reason on
the record; normalization that leaves non-area components fails acquisition.
Failures retain the last complete edition. It uses the existing restricted
Rockdev operator database role, a 768 MiB container limit, one CPU and an 8 GiB
free-space admission check. It never enlarges the browser upload or API heap
limits. `ops/images/Dockerfile.land-context` provides the geospatial operator
runtime; `ops/production/compose.land-context.yaml` runs the dedicated worker
using the signed operator image. Hosts with a reviewed fixed service allowlist
can install `ops/production/systemd/topomare-rockdev-land-context.{service,timer}`
instead: each invocation runs one bounded acquisition in an ephemeral operator
container, using the current release's operator digest. The timer checks the
queue every minute; database scheduling controls the 30-day acquisition cadence.
It skips releases without this worker. Preserve retained artifacts on rollback
and stop the timer before reverting an application release without migration 281.


## Available controls and terrestrial fusion (migration 282)

Map & layers reads the published map catalogue for every viewer, including
administrators. Only READY/STALE layers with retained, nonempty tiles appear.
Acquisition failures and rights-review states remain in Administration. The
legacy Arrábida scanning input has no special map toggle; its terrestrial
protected-area coverage remains part of ICNF. Private and legacy datasets remain
available to the scanning picker, with temporary display while choosing on the
map, and exact selected-object previews afterwards.

The primary dataset controls are ICNF, Land classification, and Land ownership.
Individual available ICNF sources are under Advanced. COS uses nine level-1
land-cover colours, available from zoom 12; the coordinate panel retains the
full four-level source attributes. Ownership is available from zoom 10: REFLOA
PROPRIEDA/FIRST_PROPRIEDA plus IFAP Baldios, with coincident evidence dissolved
and conflicting known categories marked explicitly. Missing evidence never
implies private ownership. These land tiles share the existing authenticated
`/v1/rockdev/overlays/:sourceId/:snapshotId/tiles/:z/:x/:y.mvt` route and bounded
rendering path across all map providers. Dense tiles request a closer view.
Enabling a land layer from an overview zooms around the current native map
centre to its available detail. The threshold follows the requested tile level,
including the viewport tile budget, rather than the camera zoom alone. Zooming
back out shows a Show on map action. Loading, empty coverage, denser tiles and
retryable failures are distinct per-layer states; one failed layer does not
discard successful geometry from another.

ICNF processing version 2 excludes all three PROF planning feeds from fusion.
Its 15 eligible feeds include no dedicated water-only dataset. Mixed wetland
and coastal feeds remain eligible, with geometry restricted to terrestrial
Portugal mainland: the reviewed DGT mainland boundary minus COS level-1 class
9 (surface water). Wetlands (class 8) and rocky ground (class 7) remain. The mask
pins both immutable source editions and their hashes. Cross-border source
records remain intact; display is limited to the reviewed mainland footprint.
Fill, original boundary linework, points and coordinate membership all respect
the mask. Simplified bands are clipped again, and original ICNF features,
attributes, scanning selections and provenance are never rewritten.

Operators can use `scripts/prepare-map-layer-release.ts --prepare` in the
qualified image with the dedicated API credential and retained discovery volume.
It creates the mask and derived composite without changing the activation pointer,
then verifies terrestrial containment and real ICNF/COS/ownership tiles. Activate
the qualified application and prepared composite together. `--verify` checks the
selected result. Old processing-version-1 tile URLs are rejected by the new API.
Migration 282 is append-only; source snapshots and earlier releases are retained.

## Vector displays, local cadastre, routes and location (migrations 312–315)

The v2 overlay catalog replaces the land-layer zoom thresholds and drilldown
described above. ICNF, land classification, land ownership and rock types use
immutable vector display releases at every zoom, with detail bands 0, 5, 8, 11,
14 and 18. Tile budgets select a complete coarser derivation instead of truncating
features. Shared boundaries remain matched when simplified and rounded. Source
geometry and attributes remain available for inspection. Rock types use the most
detailed available LNEG coverage before applying category filters; LNEG cartas
and orthophotos remain raster underlays. Land classification and ownership have
persisted category checkboxes and All/None actions in their legends.

The browser uses one complete detail band for each layer across the viewport;
it does not join tiles that fell back to different bands. Regional land-cover
islands share an 8,000-part / 100,000-coordinate allowance, and layers can reuse
capacity left by empty or inexpensive layers. Google uses nonnegative native
drawing orders, with ordinary paths above the thematic fills.

Land classification overviews use area-based region merging followed by shared
boundary simplification. Small regions merge through their longest shared edge;
source gaps, unknown classes and processing-cell boundaries are protected. The
national overview is reduced hierarchically, with an intermediate kept only in
transaction staging. No coarse coordinate grid is imposed on the published
overview. Fine source-bound bands can be reused when immutable source bindings
match, avoiding another national source read for a display-only correction.
Tiles share the remaining viewport allowance instead of reserving equal amounts
for dense land and empty sea tiles. The total display limits stay unchanged.

Prepare displays with `scripts/prepare-vector-overlays.ts --prepare` in the
operator image. Retain the resulting layer/release IDs and qualify their actual
tiles. Promote that exact inventory with
`scripts/activate-qualified-vector-overlays.ts /input/qualified.json` using a
read-only inventory mount and the dedicated `ROCKDEV_DATABASE_URL_FILE`. The
inventory is a bounded JSON array containing `layerId` and `releaseId`; additional
qualification metadata is ignored. Promotion checks source permission and
immutable descriptor identity, shares the display-builder lock, and changes all
activation pointers in one transaction. It never derives or substitutes newer
releases during activation. Enable `ROCKDEV_VECTOR_OVERLAYS_ENABLED=true` only
after qualification. Preparation and cadastral acquisition use independent locks.
Use `--layer=land.classification` after `--prepare` to prepare just that layer;
unavailable requested layers fail explicitly. Existing published data remains
active until the qualified inventory is promoted.

The third land dataset, `dgt-cadastro`, mirrors the complete published mainland
cadastral collection into indexed SQLite shards. Acquisitions compare ordered
reference/property inventories before, during and after geometry retrieval;
their timestamps describe an acquisition interval, not a transactional upstream
snapshot. Refresh is every 30 days, with manual refresh and the existing daily
failure retry. A failed refresh preserves the last complete release. With
`ROCKDEV_CADASTRAL_MODE=local`, coordinate lookups never call DGT and report the
snapshot's download time. Overdue or failed-refresh snapshots are STALE; absent
usable snapshots are UNAVAILABLE. The `prepare` mode supports deployment while
the first national acquisition is still pending. Cadastral map overlays and
browser offline cadastral packs are outside this change.

Catalog v6 and deployment manifest v7 carry independent authority-route PMTiles
snapshots. Older v4/v5 catalog clients remain supported. Official routes default
to enabled; publishing authority, evidence date and explicitly reported
homologation remain separate from ordinary mapped paths and current access.
Publication uses explicit import/release operations, not a recurring importer.
Official routes and via ferratas sit beside the OSM trail controls. Via ferratas
have their own persisted switch; old preferences inherit the previous trail
setting. Both use trail-scale strokes while retaining their teal/purple identity
and preserving difficulty, visibility and restriction markings.

The shared location service supplies MapLibre, Cesium, Google 3D and navigation.
The location button centers once; subsequent fixes update the marker until an
explicit recenter tap. Location and compass readings stay in memory. The
session-only legend switch stops standalone positioning, while navigation keeps
its own consumer and explicit follow behavior.
