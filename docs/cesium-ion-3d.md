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
static photogrammetry tileset, cleared per owning tile on unload and on teardown.
A conservative spatial broad phase excludes only triangle groups whose bounds
cannot intersect the actual native collision ray; Cesium still computes the
exact world-space intersections in original order. Unsupported transforms,
instancing and vertical exaggeration use the unfiltered query. Its CPU buffers
and bounds share the same byte budget. Native-height comparisons and real WebGL
readback-count tests pin the private 1.146 seams.
Camera-controller surface picks use the same bounded reader and Cesium's exact
native ray intersection against rendered photogrammetry tiles. This avoids a
synchronous GPU depth readback at the start of each drag. The substitution is
scoped to the controller's synchronous update; editing/selection depth picks,
unsupported scene modes, exaggeration and no-hit fallback retain native behavior.
Forty browser-fixture camera rays must match the unmodified engine exactly.

During physical camera motion, including inertia, resolution is 0.35 desktop /
0.75 mobile and screen
space error is 96 desktop / 48 mobile. After 300 ms of settled pose, resolution
returns to 1 and error to 16 / 24. Clicks do not change resolution. Frustum-only
events and sub-millimetre collision corrections cannot keep this profile stuck.
Hover, viewport publication and bounded label sampling share that motion state.
Single-sample rendering with FXAA remains enabled; collision is never disabled.
Native canvas MSAA is also disabled so FXAA is not combined with a second
antialiasing pass. The inactive MapLibre renderer is disposed, releasing its
workers, pending rendering and GPU resources; reactivation restores its camera
and parent-owned layer/edit state. During motion the pinned native Cesium GPU
job scheduler has a 6 ms budget (2 ms per job type), then 12 ms at rest. Its
original 50 ms budget is restored on teardown. Native priorities and progress rules are retained.
This bounds scheduled work, not the execution time of an indivisible GPU upload.
The upload budget takes effect on pointer-down, protecting the first camera
frame without changing a click's drawing buffer or invalidating its depth pick.
OSM decoding yields in small slices, and optional overlay work pauses during
pointer gestures, camera motion and inertia. Native entities are reconciled by
feature identity instead of removed and rebuilt on each viewport refresh;
changed entities are applied in at most 24-operation / 4 ms idle batches.
Settled viewport publication uses a React transition so sidebar updates can
yield to new input. Labels and POIs remain visible during navigation.
Asynchronous map-layer, place, discovery and geology responses explicitly use
transitions too: priority does not propagate from a viewport update across a
network request. Derived raster state preserves identity when unchanged.
User edits remain immediate, as does clearing protected place data after an
authorization failure; background data continues updating during navigation.
The pinned native label/billboard visualizers reuse a successful unchanged
static-property update during motion. Collection/position/style changes
invalidate it; dynamic properties, availability and external parents bypass it.
Geometry visualizers and primitive rendering are not skipped. Screen-space
decluttering keeps its current world-anchored representatives during gestures
and inertia, then recomputes in an idle frame. It never hides all labels during
navigation, and a fresh gesture cancels a pending layout pass.

One 45-second visible-time deadline covers admission, engine, root metadata,
surface and first validated frame. Root/tile transport retries reuse the same
admission; transient errors retry twice with 500/1500 ms backoff. A ready map
survives optional refinement failures with an explicit degraded status. Auth
and quota failures are terminal for retries and never trigger browser-directed
account rotation. A bounded, redacted in-memory phase trace supports diagnosis.

Raster fetch/decode has a 20-second active deadline and bounded retries. One
server-advertised Retry-After cooldown up to 60 seconds may pause that deadline;
the complete tile request remains bounded to 100 seconds. Longer/repeated
cooldowns fail visibly. Hung fetch/decode still stops after 20 seconds, and
disposal cancels the cooldown. The live DGT recovery check allows 110 seconds;
the separate 3D startup deadline and navigation limits are unchanged. HTTP/auth,
quota, invalid ranges, decode failures and cancellation are not successful
transparent tiles. Only genuine empty content is transparent. Errors clear
when the failed tile recovers or its layer generation is replaced. Optional
PMTiles persistence cannot discard or block valid network bytes; ETags, exact
ranges and source revisions prevent mixed archives and stale offline fallback.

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
The additional owned city contains 172,032 triangles, two refinement levels,
16 blocks, 1,800 decoded OSM labels/POIs, high ground and actual tile unloads.
Unchanged OSM entities must survive viewport refreshes by identity. The dense
fixture uses the same 1440×1000 desktop viewport as live acceptance. Its triangle normals are checked
and its collision heights compared against the unmodified engine. Use
`CESIUM_DENSE_FIXTURE=1` for this scenario. Both fixtures remain diagnostic-only,
even with `ROCKDEV_TEST_GPU=hardware` (headed hardware qualification).
Hardware fixtures enforce the live frame budgets; only explicitly software
fixtures use the wider software budgets.
The dense scenario also runs pan and rotation while the real `useMapLayers`
hook handles repeated local catalog responses inside a heavy React tree.
At least eight responses must progress during the measured gestures. This is
a required regression, not an optional profiling flag: mesh-only navigation
missed synchronous renders caused by later data responses. The same hardware
frame/input limits apply, with no hiding panels or freezing data to pass them.

The separately authorized machine-E2E live runner uses no response fixtures. It
checks real ion-brokered Google tiles and textures, independent raster settings,
visible loaded attribution with no control overlap, editing and network recovery.
Live Chromium and Firefox pan **and rotation** must stay within 33.3 ms median,
66.7 ms p95 and 250 ms maximum; p95 pointer-to-camera-frame latency must be at
most 100 ms. Three consecutive runs at 45 and 15 degrees each retain their own
gate; averages never hide a slow run. Dispatch cadence, streaming traffic,
collision work and resolution restoration are recorded. Startup-only smoke
checks do not establish responsiveness.
Latency starts at each actual pointer-move event timestamp, including delivery
delay, and ends at the next camera-changing frame. Every delivered move must be
accounted for. Button-down-to-frame timings remain in the report as diagnostics:
a press held still is not a camera command. Dense fixtures deliberately hold
each button for 500 ms before moving to guard this distinction. The old combined
pointer-event metric is retained too; past failed reports are not reclassified.
Credit text must stay readable at 9–11 px, with one footer no taller than 48 px
on desktop / 96 px on mobile, clear of the expanded layer controls.
Diagnostic `--performance profile*` runs are explicitly not acceptance results.
`CESIUM_QUALITY_DIAGNOSTIC=1` compares fixed motion profiles in one admitted
session. `ROCKDEV_FIREFOX_ACTIONS=1` diagnoses the alternative standard WebDriver
timed gesture transport on the same owned browser; it is also diagnostic-only.
All coalesced movement timestamps remain in the input-latency evidence.
The default navigation driver delivers a timed 60 Hz stream without a per-move
acknowledgement barrier: Chromium sends bounded concurrent native CDP mouse
commands directly. Playwright 1.63's HTML drag-and-drop interception injects
renderer-side probes before each left-button move, unlike middle-button moves;
the canvas driver avoids that unrelated work without changing event trust,
coordinates, cadence or the full dispatch-to-frame latency gate. The old path
is available only as `ROCKDEV_PLAYWRIGHT_POINTER=1` diagnostic evidence;
Firefox uses its native parent-process injection API through APZ, in the owned
instrumented window only. No DOM-dispatched events or camera mutations substitute
for input. Every one of the 135 dispatched coordinates must reach a camera frame
in order, as a trusted event. A second 100 ms p95 latency gate starts at the
scheduled native dispatch time, before event delivery or driver queuing. It
includes scheduler lateness. Hardware dense fixtures inject 180 ms main-thread
stalls and require the unchanged gates to reject them. Serialized Playwright
input remains available with `ROCKDEV_SERIAL_POINTER=1` for diagnostics only;
historical failed evidence is never reclassified.
The historical `map-views-browser.mjs` targets the retired Google UI;
`test:google-map-regressions` now tests retained compatibility helpers only.

The live runner records performance and raster failures without skipping the
independent checks that follow, and still exits nonzero. Baseline/software-only
runs cannot report `accepted: true`. Draft tests open the actual tool foldout,
keep the pointer target clear of the legend, and assert changed coordinates.
`live-machine-browser-matrix.mjs` requires a private machine-lease renewal hook
and one exact deployed application source commit. Reports also pin the clean
test-runner commit independently, so a test-only correction does not require
relabeling or redeploying unchanged runtime images; mixing either revision fails.
`ROCKDEV_LIVE_DIAGNOSTIC=1` runs full checks without making acceptance claims.
Its 24 cases include five fresh desktop starts per
browser/location (Lisbon and Sesimbra) plus four mobile confirmations. Missing,
software, headless, unverified, failed or mixed-build cases fail the aggregate.
It stops at the first failed candidate without spending the remaining budget.
Each 3D case also requires the inactive 2D canvas to be absent and verifies that
the real WebGL context does not enable a second native antialiasing pass.
DGT success requires actual decoded imagery and changed rendered ground pixels;
removing it must restore native pixels. The baseline and restored scene must
each finish visible tile refinement and remain pixel/pose-stable for 500 ms
within a 20-second deadline, without freezing the renderer. A full-resolution
buffer alone is not stable refinement. The original mean-RGB restoration limit
of less than 5 remains unchanged; camera or buffer-size differences fail too.
Reports retain before/after scene metadata, numeric differences and screenshots,
including failures. A restoration failure remains red while independent 2D and
offline recovery checks continue. Dense fixtures also measure first navigation
before collision-height and ray-comparison probes warm their caches.
`--suite dgt-transport` is a read-only,
zero-3D-admission diagnostic, not acceptance.

**The preceding v9 live acceptance was not green (2026-10-08).** The 438 web unit tests and both
native-engine fixture browsers pass, but live Firefox still exceeds pan/rotation
budgets (latest medians 62.9 / 72.02 ms; p95 198.42 / 240.46 ms). Explicit DGT
overlays report a raster error in live Chromium and Firefox. One fresh Chromium
session also timed out loading 3D. These failures are retained, not waived.
Native Google facade textures, compact desktop/mobile credits, editing, 2D
preference restoration and offline recovery have separate checks; passing them
does not imply performance or provider acceptance. A Sesimbra sample near the
user's screenshot was inspected, but its exact saved viewpoint was not supplied.
The final 390 × 844 Chromium run passed all 20 live checks, including explicit
DGT imagery and its 86.6 px wrapped credit footer; this does not waive desktop
failures. The recovery candidate adds the stricter gates above; only its complete
same-build machine-browser receipt establishes a clean handoff. Fixture or unit
passes do not waive those live gates.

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
