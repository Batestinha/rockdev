# Cesium ion 3D view

The active renderer uses CesiumJS 1.146.0 and Google Photorealistic 3D Tiles,
ion asset **2275207**. MapLibre remains the 2D/offline renderer. Legacy Google
Maps code, contracts and encrypted accounts remain for one-release rollback;
the new UI does not select that renderer.

## Accounts and credentials

Administration → Accounts exposes Cesium ion in place of Google Maps. Platform
encrypts the token and supports up to 32 accounts per provider, with ordering,
preferred selection, enable/disable, rotation and exact-account tests. Tests do
not enable accounts. DGT and existing Google accounts are not deleted or changed.

RockDev leases the token over Platform's authenticated provider boundary and
resolves only the fixed ion asset. The browser receives a delegated Google
streaming URL and attribution, never the ion token. That URL is also a credential:
never log it or persist it in analytics, projects or offline bundles. Broker
requests have fixed destinations, bounded bodies/time and no redirects.

The existing 150/day and 4,500/month admission ledger is shared with legacy 3D;
it is an application safety limit, not a provider billing guarantee. Tests and
failed starts count. A session can try at most three accounts, and only a
broker-confirmed authentication failure permits fallback. Quota, network,
schema and browser errors never rotate accounts. Browser observations cannot
declare credentials invalid. Account configuration revisions invalidate stale
selections, and replayed requests retain their original admission and account.

## MapLibre parity

Both renderers consume `WorkspaceMapProps`. Drafts, filters, selected records,
camera URLs and tools remain workspace state. Cesium provides native coordinate
editing, marker/approach drafting, keyboard/drag handles, inspection, context
menus, scan point/rectangle modifiers, coverage/mask/rule polygons with holes,
access paths/parking, hierarchy/candidate clusters and footprint/locate actions.
Ordinary markers use GPU billboards; only editor handles use DOM elements.
OSM trails, names and POI categories use bounded published PMTiles reads.
Local overlay queries use the camera's ground footprint instead of its distant
ellipsoid horizon, and OSM labels use native screen-space decluttering.

XYZ, WMS EPSG:3857, PMTiles and rock-type rasters share ordered alpha composition,
revision replacement, clipping and overzoom. Draping uses the pinned engine's
experimental tileset imagery API; engine upgrades require real-pixel regression
tests. Numerical elevation/profiles use retained RockDev sources, never extracted
Google geometry. Provider attribution stays visible. No Google mesh analysis,
export, offline download or service-worker caching is introduced.

The default 3D basemap is the native textured Google mesh, including oblique
facades. Raster selections have separate 2D/3D preferences: a 2D orthophoto must
not silently paint over those textures. All overlays remain available explicitly
in 3D; orthophotos can stretch down walls when deliberately enabled. Switching
back to 2D retains its previous visibility, opacity and ordering.

The viewer starts lazily, suspends while hidden, and falls back to MapLibre for
offline operation, unsupported WebGL or startup failure. Drawpile's cross-origin
isolation remains enabled. Cesium runtime assets are excluded from PWA precaching.
Startup completes after a visible, depth-backed mesh frame; ongoing higher-detail
tile refinement does not leave the usable map behind a loading indicator.
Implausible coarse-globe depths cannot anchor the camera or supply edit points.
A bounded, single-point detailed-height lookup is used only to position the
startup camera, including on high ground; it is never saved as terrain evidence.
Provider and workspace data credits share a compact footer. Its measured height
reserves space below Map & layers, including wrapped mobile credits. Mandatory
ion/Google and visible-data attribution is retained; duplicate OSM credit is not
added. Hover GPU picking runs only after the pointer and camera settle, never
during panning, inertia, wheel navigation or editing tools.
Symbol positions share bounded idle surface samples, rather than registering
one mesh-height callback for every label glyph. Sampling pauses during camera
movement; tile refinement and move-end refresh positions. Camera collision
protection remains enabled. Repeated exact height queries share only in-memory,
frame-phase results and are invalidated around traversal/rendering; these values
are never saved as terrain or evidence data.
Static tile collision queries also share a bounded CPU-side decoding of their
existing vertex/index buffers (64 MiB desktop / 32 MiB mobile), avoiding a GPU
readback on every camera step. The original exact triangle query still runs;
camera heights are not approximated or reused across positions. This
Cesium-1.146-specific reader adapter is scoped to synchronous queries of the
static photogrammetry tileset, cleared on tile unload/teardown and covered by
real WebGL readback-count tests. Single-sample rendering with FXAA avoids the
cost of four-sample MSAA while retaining full-resolution textures.

## Tests and deployment

Run `npm run test:cesium-map-regressions` and the `cesium-*` API/contract tests.
The real-browser suite uses an owned synthetic GLB and local raster pixels,
blocks unrelated network requests and requires no live provider account.
Set `ROCKDEV_TEST_BROWSER=firefox` to run it with Playwright Firefox; the default
is Chromium (override its executable with `ROCKDEV_TEST_CHROMIUM`). The suite
checks actual rendered raster pixels, mesh picking and native editing in both.
The owned GLB includes a textured vertical wall: the test checks its native
pixels and their restoration after raster removal. Dense glyphs have a bounded
mesh-scan count. Both sustained pan and middle-button rotate/tilt send 135 real
pointer moves each, assert camera motion, zero drag-time hover picks and frame
budgets (software fixture: 200 ms median / 350 ms p95 / 1 s maximum).

The separately authorized machine-E2E live runner uses no response fixtures. It
checks real ion-brokered Google tiles and textures, independent raster settings,
visible loaded attribution with no control overlap, editing and network recovery.
Live Chromium and Firefox pan **and rotation** must stay within 50 ms median, 100 ms p95
and 1 s maximum; startup-only smoke checks do not establish responsiveness.
Credit text must stay readable at 9–11 px, with one footer no taller than 48 px
on desktop / 96 px on mobile, clear of the expanded layer controls.
Diagnostic `--performance profile*` runs are explicitly not acceptance results.
The historical `map-views-browser.mjs` targets the retired Google UI;
`test:google-map-regressions` now tests retained compatibility helpers only.

The live runner records performance and raster failures without skipping the
independent checks that follow, and still exits nonzero. Baseline/software-only
runs cannot report `accepted: true`. Draft tests open the actual tool foldout,
keep the pointer target clear of the legend, and assert changed coordinates.

**Live acceptance is not green (2026-10-08).** The 438 web unit tests and both
native-engine fixture browsers pass, but live Firefox still exceeds pan/rotation
budgets (latest medians 62.9 / 72.02 ms; p95 198.42 / 240.46 ms). Explicit DGT
overlays report a raster error in live Chromium and Firefox. One fresh Chromium
session also timed out loading 3D. These failures are retained, not waived.
Native Google facade textures, compact desktop/mobile credits, editing, 2D
preference restoration and offline recovery have separate checks; passing them
does not imply performance or provider acceptance. A Sesimbra sample near the
user's screenshot was inspected, but its exact saved viewpoint was not supplied.
The final 390 × 844 Chromium run passed all 23 live checks, including explicit
DGT imagery and its 86.6 px wrapped credit footer; this does not waive desktop
failures.

1. Apply Platform migration `079_rockdev_cesium_ion.sql`, then RockDev migration
   `272_cesium_3d_runtime_accounts.sql`. Neither resets usage or existing accounts.
2. Deploy matching Platform provider routes, integration catalogue and gateway
   allowlists, then RockDev's API/frontend, through scoped signed releases.
3. Use Accounts or Platform's `compose.cesium-ion-import.yaml` private-file
   consumer to commission the supplied token. The importer is idempotent and
   audits a non-human service principal, with no Keycloak or owner-login authority.
   Use operator-owned 0400/0600 input copies; remove them immediately afterwards.
   Prefer an asset-read-only token, but do not rotate a supplied token implicitly.
4. Enable `ROCKDEV_CESIUM_3D_ENABLED=true` only after migrations/account setup,
   then run bounded live browser acceptance with an owned machine-E2E lease.

Rollback disables that flag and activates the previous signed RockDev/Platform
release. Preserve both additive migrations, account pools and usage history.
Do not restore a whole database just to roll back the renderer.
