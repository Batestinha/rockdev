# Retained 3D renderers and provider budgets

The combined implementation uses CesiumJS 1.146.0 with Google Photorealistic
3D Tiles (ion asset **2275207**) first, then the quarterly Google Maps 3D
JavaScript API when a new ion start is unavailable. MapLibre is the 2D/offline
renderer. Already-admitted healthy native maps are reused before requesting a
new load. All three renderer slots remain mounted; only the unbilled MapLibre
GPU context may be released when hidden.

**Qualification status, 2026-10-09: not live-qualified.** Deployment is tracked
by the signed release receipt; synthetic compiled-UI runs do not establish
provider acceptance. The previously deployed
v15 release still has failing Firefox performance evidence. Its artifacts and
failed reports remain retained; no earlier failure is waived by this work.

The 2026-10-14 detail candidate is implemented and tested in a private preview,
not deployed. Current functional fixtures and live journeys pass in headed
Chromium/Firefox desktop and real Waydroid Chromium/Firefox. One desktop Google
Firefox pan comparison misses the 10% relative target: p95 19.36 → 21.44 ms
(+10.744%); its absolute gates pass. Waydroid Chromium Cesium meets the relative
target but retains slow absolute timings in both builds. These results do not
establish full production performance qualification. The delivery receipt keeps
all failed runs, harness corrections, exact bundle hashes and paired timings.

## Accounts and credentials

Administration → Provider accounts exposes both Cesium ion and Google Maps. Platform
encrypts the token and supports up to 32 accounts per provider, with ordering,
preferred selection, enable/disable, rotation and exact-account tests. Tests do
not enable accounts. DGT and existing Google accounts are not deleted or changed.

RockDev leases the token over Platform's authenticated provider boundary and
resolves only the fixed ion asset. The browser receives a delegated Google
streaming URL and attribution, never the ion token. That URL is also a credential:
never log it or persist it in analytics, projects or offline bundles. Broker
requests have fixed destinations, bounded bodies/time and no redirects.

Migration `273_map_3d_provider_budgets.sql` retires the old shared 150/day,
4,500/month writer. Legacy start/test routes return 426; their history remains
readable and is reconciled conservatively. The v2 budget is global per provider,
not per account, user or tab. Established free monthly ceilings are 1,000 ion
root requests and 5,000 Google Immersive Maps loads. Manual baselines identify
the provider period, timezone, usage report cutoff and unreported usage reserve.
Missing or expired verification blocks new starts. A new month is never assumed
verified merely because a clock crossed the recorded reset.

The release operator can commission the two opening baselines without a human
session: run the image-contained `services/api/dist/map-3d-baseline-import-main.js`
as root with a bounded private `--input` file, its reviewed `--sha256`, and first
`--check`, then `--apply`. The immutable ledger records a dedicated non-human
operator subject and the input digest. This does not grant IAM authority, read
provider credentials, or start a map. The input must contain exactly one baseline
per provider. A conservative report cutoff adds all ambiguous legacy reservations
after that cutoff to both providers; later verified reconciliation never refunds
already recorded uncertain starts within that period.

For an application rollback after migration 273, retain its immutable tables
and ledger. Do not re-enable the legacy admission writer or restore an older
database over newly charged starts. An old application can retain existing maps
but new legacy starts remain blocked; use MapLibre until the corrected release.

At each provider-local day boundary, release
`floor((monthlyRemaining - carriedBank) / daysRemainingIncludingToday)`.
Unused credit carries until that monthly period ends. For a fresh 31-day period,
this initially releases 32 ion / 161 Google starts; later releases adjust to
remaining usage. There is no retroactive windfall for days before the first
baseline. An administrator must deliberately issue an actor-, credential-kind-
and session-bound development grant to bypass the daily bank. Those starts
still consume the monthly balance and grant cap atomically, reducing subsequent
ordinary releases. An administrator without that grant is an ordinary daily
user. Local controls cannot cap direct provider use outside Rockdev.

Reservations commit under a database provider lock before leasing credentials
or dispatching any provider request. Failed, timed-out and uncertain starts
remain charged. A dispatched request cannot be replayed for another external
request. New starts use the preferred or first enabled account; failures never
rotate accounts. Account tests use the exact selected account/version and retain
each admitted native test map independently. Deletion, disablement or credential
rotation is a security disposal exception, not a reason to auto-spend a new load.

Rockdev fetches the admitted ion root once, without transport retries, bounded
to 15 seconds / 4 MiB, and returns it in the start response. A clone-preserving
Cesium Resource serves that root from memory while child streaming remains
direct. The pinned engine's supplied-result clone does not copy credits, so the
wrapper explicitly preserves mandatory attribution as well as the root guard.
The root is never saved to disk, SQL, offline packs or a service worker.

## Google API capability boundary

These are public-API limits, not a claim that all missing old-renderer features
are impossible. In particular OSM labels/categories, trails, building inspection,
coverage polygons, markers and primary-click coordinate tools are implementable
and must not be dismissed as Google limitations. Reference: Google's
[quarterly 3D map API](https://developers.google.com/maps/documentation/javascript/reference/3.65/3d-map)
and [drawing API](https://developers.google.com/maps/documentation/javascript/reference/3.65/3d-map-draw).

| Rockdev operation | Google 3D behavior |
| --- | --- |
| DGT/WMS/PMTiles or geological raster draped onto photogrammetry | No public custom raster-draping API; explicit MapLibre handoff, preserving layer choices. |
| Terrain-aware vertex dragging or drag-box selection | No public arbitrary screen-to-surface pick API; explicit MapLibre handoff, retaining the draft. |
| Secondary click / long-press geographic inspection | Native DOM events do not supply a documented terrain position; explicit MapLibre handoff. |
| Primary-click coordinate placement / elevation / profile endpoints | Use the documented location click position; numerical results come exclusively from Rockdev's retained terrain product. |
| OSM labels, POI categories, trails, building facts | Use Rockdev's own bounded PMTiles source and native Google markers/lines/polygons; not Google Places or native Google labels. |
| Required provider attribution | Retained and readable. It cannot be omitted to gain screen space. |

Every directed handoff captures the outgoing native camera before hiding it,
with full-precision coordinates, independent of the debounced URL bookmark.
Old selection/locate/fitting revisions may not recenter the incoming map. Live
acceptance requires all six transitions to stay within 1e-7 degrees and one CSS
pixel; a mocked Google SDK can test the contract but cannot prove its real pixels.

## MapLibre parity

Both renderers consume `WorkspaceMapProps`. Drafts, filters, selected records,
camera URLs and tools remain workspace state. Cesium provides native coordinate
editing, marker/approach drafting, keyboard/drag handles, inspection, context
menus, scan point/rectangle modifiers, coverage/mask/rule polygons with holes,
access paths/parking, hierarchy/candidate clusters and footprint/locate actions.
Ordinary markers use GPU billboards; only editor handles use DOM elements.
OSM trails, names and POI categories use bounded published PMTiles reads.
The independent **OSM roads** toggle sits directly above **OSM trails** in Map
& layers. It is opt-in (off by default), persists with the existing OSM
preferences and applies to all three renderers without reconstructing a paid
map. Highway, major-road and minor-road lines share styling and a contrasting
casing. Paths and rail/ferry/aerialway features are excluded; the trail toggle
remains independent. The source is the published Protomaps `roads` layer, not a
new paid provider API. See the [Protomaps layer schema](https://docs.protomaps.com/basemaps/layers).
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

The Google photogrammetry tileset uses Cesium's supported `skipLevelOfDetail`
traversal. Live Ribeiro do Cavalo checks found that the default replacement
traversal retained coarse parent surfaces despite loaded finer content; increasing
cache or tightening screen-space error did not fix it. Skip traversal removed the
patches using the same admitted root. A local external-empty-subtree fixture
checks the parent-to-child transition against actual rendered pixels. Collision,
editing depth picks, the upload budget and cache limits remain enabled.
Mixed-detail CPU picking follows the same replacement hierarchy as the native
stencil rendering: an intersected fine child masks its coarse ancestors, while
the parent remains pickable outside the child's actual surface. Cesium's native
triangle queries and bounded reader are retained. This prevents a camera from
colliding with an invisible parent above the displayed fine terrain. A real
WebGL fixture reproduces the unmodified engine's wrong parent height before
checking fine-child collision, camera rays, uncovered parent pixels and teardown.

During physical camera motion, including inertia, zoom 16 and farther out uses
resolution 0.35 desktop / 0.75 mobile and screen-space error 96 / 48. Motion
quality interpolates toward resolution 0.85 and error 24 at zoom 19 and closer.
During continuous motion, sampling and drawing-buffer adjustments are limited
to once per 250 ms. Starting a new physical gesture applies its moving profile
before the first frame, including immediately after a short resting interval.
Measured slow frames restore the previous performance limits for at least 30 seconds
after the last slow frame, spanning successive gestures without repeatedly
churning refinement. The 20.8 ms median / 33.3 ms p95 adaptation thresholds leave
headroom before the hard responsiveness limits.
After 300 ms of settled pose, resolution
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

Discrete 3D zoom buttons and unmodified +/- keys move a quarter level. Wheel
and trackpad deltas stay proportional with lower sensitivity; browser modifier
shortcuts are preserved. Cesium dollies directly toward the rendered cursor
anchor and disables zoom inertia. Google updates the supported `range` property
directly, preserving the SDK's terrain-resolved center, altitude and orientation.
Touch zoom is proportional to finger separation, independently of the reduced
mouse multiplier: spreading two fingers from 80 to 200 pixels moves about 1.3
zoom levels. Both 3D engines distinguish pinch from orbit, support parallel
two-finger drags (horizontal for heading, vertical for tilt), and retain twist
rotation. Google uses supported direct camera properties around a stable target;
Cesium adapts its pinned native aggregator and retains native terrain picking and
collision. Neither adapter replaces single-finger pan or native map taps.
Multitouch cancels long-press actions, and reversing at a tilt limit responds
immediately. MapLibre's zoom controls are unchanged.

Tile failures persist for the lifetime of a Cesium tileset. `allTilesLoaded`
reports traversal completion and cannot clear an unresolved failure. The visible
Retry 3D action uses normal audited admission and disposes the failed instance;
it does not rotate accounts or silently spend another provider start.

Geographic label policy v2 uses semantic scope: continent/large region names
end below zoom 5, countries below 7, states/regions below 10, and districts or
statistical areas below 12. Towns, beaches, trails, peaks and Rockdev places keep
their useful labels regardless of name. The extraction/display pipeline selects
one stable OSM relation anchor before tile clipping, with polygon holes excluded.
Old boundary fragments are suppressed until an immutable archive refresh; their
boundary geometry remains. Stable geographic points from the fallback basemap
remain visible in the meantime. Archive metadata selects that compatibility path
once per immutable version, without resetting the map. Existing schema-v1 archives and fallback place layers
use the same scope limits. Schema capability remains v1 with a separate policy
version, so this does not require an API/database migration. New overview labels
can be stored from zoom 0; addresses remain stored at 16 and displayed at 18.

One 45-second visible-time deadline covers admission, engine, root metadata,
surface and first validated frame. Child-tile transient errors retry twice with
500/1500 ms backoff, but the paid root is never silently retried. A ready map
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

After a production web build, `npm run test:map-provider-retention` exercises
the compiled workspace with owned PMTiles roads/trails and an owned Cesium
mesh. Run with `ROCKDEV_TEST_BROWSER=chromium` and `firefox`. It changes the
native camera before every directed handoff, deliberately stales the URL,
compares road on/off pixels in MapLibre/Cesium, checks independent persistent
switches, and verifies credit readability/non-overlap on desktop and mobile.
Inventory, administration, and exhausted budgets must retain both paid native
instances with exactly one synthetic admission per provider. Turning roads off
does not wait for another successful archive read. Ground-line fill/casing use
explicit drawing order, because the Cesium batching order is not insertion
order. The Google SDK here is a non-rendering contract mock: its native overlay
objects are checked, but these runs cannot establish live Google pixels or
performance. Reports remain `diagnosticOnly: true`, `accepted: false`, with zero
paid provider starts.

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

Before spending live starts, also run `test:cesium-full-workspace` against the
production frontend bundle built with the candidate's release flags. Run once
with `ROCKDEV_TEST_BROWSER=chromium` and once with `ROCKDEV_TEST_BROWSER=firefox`;
both require a headed hardware browser. This loads the complete compiled app,
including its real Ant Design controls, while intercepting all network traffic
with owned city geometry and synthetic API responses. No live account or paid
tile admission is used. The smaller native-renderer and heavy-sibling fixtures
do not cover the full workspace's render fan-out, so they cannot replace this
gate. This fixture adds the same twelve navigation checks, fresh viewport-query
requirements, current object/stage/characteristic filter edits, proposal draft
retention, and two further navigation checks with a retained draft. It is still
not provider or live acceptance: the final 24-case matrix remains mandatory.

An optional absolute output directory after `--` retains a JSON report,
compiled-entry hash, scene timing summary and screenshot. Without it the runner
logs results and removes its exact recorded scratch directory. The fixture
blocks every external request; do not turn those mocks on in live acceptance.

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

### Close cliff rotation regression

`npm run test:3d-cliff-regressions -- --output /absolute/new-evidence --runtime /absolute/task-runtime --credentials /absolute/machine-credentials`

This mandatory camera regression uses headed desktop Chromium and Firefox, then
real Waydroid Chromium and Firefox at the documented device serial. Prepare the
machine identities through Platform's `ROCKDEV-MACHINE-E2E.md`; the runner logs
in through that path before switching to procedurally owned cliff geometry.
The runtime supplies the pinned Playwright browsers and geckodriver. Waydroid
must be running with task-owned Chromium installation recorded in the adjacent
`waydroid-resources.json`; no human profile or physical phone is used.

Desktop runners park the physical X11 pointer outside their browser window
before sending trusted CDP/WebDriver input. Otherwise native hover updates can
inject a buttonless movement into a held automated drag and release capture.
The original pointer position is recorded and restored in `finally`, unless
subsequent physical input has moved it. A held physical button prevents setup.
Live traces retain focus, capture and unexpected buttonless-motion events.
The live Google case also checks the requested zoom after terrain resolution:
the SDK must not leave a zero-distance camera for the first touch to repair.
Waydroid checks physical pinch and one-finger pan after repeated tilt reversals.
It also checks a native tap immediately after multitouch, before a pan can repair
stale pointer state. The final tap check moves to loaded inland terrain: the
preceding pan can leave the target over water without a pickable provider mesh.
It observes one real SDK click in capture, including clicks consumed by an
interactive overlay. Google multitouch retains its starting target through
supported direct camera updates, avoiding the native repick that could collapse
range beside a cliff. Real pointer releases still reach the SDK; tap suppression
ends on the next physical pointer-down. Do not replace native picking with an
inferred coordinate or relax the camera-continuity threshold.

The case starts at zoom 20.5 against an 80 m cliff, holds Ctrl with the left
mouse button, rotates diagonally and repeatedly moves through both tilt limits.
Waydroid exercises physical two-finger rotation and tilt. It records every camera
frame, rejects discontinuous position/orientation changes, checks reversal,
requires trusted input, and verifies terrain collision remains enabled and the
camera stays outside the owned terrain. A separate stroke starts over the sky
near the horizon and must tilt down when reversed; Cesium's free-look fallback
must not invert the orbit gesture. Elevated region, area and sector bounds
must also respect the configured zoom limits. Exact profiles, reverse ports and
fixture builds are removed by the runners. A separate bounded live Sesimbra
case checks the same gesture against real provider detail without exporting
provider geometry or terrain heights.

The orbit adapter observes the pinned Cesium 1.146 controller's movement and
collision-height reads. It rejects a colliding orbit increment instead of
allowing Cesium to lift and reorient it around the old pivot. Pan, zoom and
stationary refinement retain native collision handling. Re-run this matrix when
upgrading Cesium; do not replace the physical gestures with camera assignments.

The same matrix includes practical touch checks: horizontal, vertical and
diagonal 80-to-200-pixel pinches must move 1–1.7 zoom levels; two consecutive
pinches must move 2.3–3.1. Fast gestures, pinch-in, same-contact reversal,
parallel horizontal/vertical drags, twist and immediate taps are checked too.
Camera poses and trusted input events are retained per case. The owned fixture
uses the production touch adapter and mouse multiplier, so it cannot silently
test Cesium defaults that differ from the app. Run only these mobile checks with
`npm run test:cesium-mobile-gestures -- --output /absolute/new-evidence --runtime
/absolute/task-runtime --credentials /absolute/machine-credentials` (as one
command). This owned-geometry suite needs no provider grant.

The creation regression uses the same four real browsers and machine identity
path, with owned HTTP responses and the production Workspace and map engines:
`npm run test:place-creation-regressions -- --runtime /absolute/runtime --credentials /absolute/credentials --output /absolute/new-evidence`.
It covers retry idempotency, retained unfinished drafts, ending coordinate
picking after save/close/discard, and removal of the completed-workspace banner.
It makes no live place writes.

For via ferrata coverage, first run `node --import tsx
scripts/tests/build-ferrata-fixture.mjs /absolute/new-fixture
/absolute/pinned-python /absolute/pinned-tippecanoe` (as one command), then
pass `--ferrata /absolute/new-fixture` to the cliff matrix. This exercises the
production OSM extractor and actual PMTiles encoding, new and historical
archive layouts, MapLibre and native Cesium lines, trail controls, inspection,
and negative cases for difficult hiking paths and route approach members.
Google's native SDK remains part of the separate bounded live-provider matrix.
The fixture directory is task-owned and must be removed after validation.

Run the separate live regression once per browser/provider, with an explicit
one-start development grant and the exact compiled asset binding:
`npm run test:live-cliff-navigation -- --browser desktop-chromium --provider cesium-ion --runtime /absolute/runtime --credentials /absolute/credentials --output /absolute/new-evidence`.
Set `ROCKDEV_ACCEPTANCE_RUN_ID`, `ROCKDEV_ACCEPTANCE_ENTRY` and
`ROCKDEV_ACCEPTANCE_SHA256` from the commissioned run and release receipt. The
browser choices are desktop/Waydroid Chromium/Firefox; providers are
`cesium-ion` and `google-maps`. This case records only camera poses and screen
images, never provider meshes or sampled terrain heights. It revokes its grant
and closes its own profiles after both success and failure.
The live case includes the practical gesture checks for both Waydroid browsers;
`--gestures 1` selects only those checks without the close-cliff sequence.

Google Shift-drag keeps a stable target through supported direct camera
properties; its native retargeting beside a cliff could collapse range to zero.
The map uses the supported `minAltitude: 2` metre ground-clearance limit. Ctrl
free-look and single-finger pan retain SDK input behavior; multitouch uses the
stable-target adapter described above. See the
[Google Map3DElement reference](https://developers.google.com/maps/documentation/javascript/reference/3d-map).
The live regression covers camera continuity for both desktop modifiers,
repeated tilt limits and reversal for Shift orbit, physical touch, and nonzero
range. Google's Ctrl free-look keeps the eye fixed; it does not share the
orbit gesture's target or full-pitch-range contract.

A via ferrata classification does not supply missing altitude. OSM way 884820422
in the retained source is a difficult hiking path with no elevation or ferrata
tag. Both 3D engines project its two-dimensional line onto provider surfaces;
a cliff or overhang can make that line appear at the foot or water surface.
The live Google comparison retained this displacement with occluded segments
hidden. Do not invent route heights, shift its surveyed XY coordinates, or
relabel this particular way without authoritative source data.
