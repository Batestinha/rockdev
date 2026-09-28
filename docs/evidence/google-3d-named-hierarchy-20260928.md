# Google 3D named hierarchy and camera qualification — 2026-09-28

The existing configured Google account and build key were used with Rockdev's
`ROCKDEV_LIMIT` admission. The public production API admitted each test browser
once (HTTP 201). Provider quota remains unverified; no unlimited or verified
quota setting was enabled. These checks used candidate static UI files with
the real public authentication, API, data, and Google quarterly SDK 3.65.14a.
They did not replace the API or Google with fixtures.

Google could change its terrain target on a trusted marker tap without moving
the physical camera. Reporting that target as a new map center changed the
logical camera and grouping zoom. The adapter now compares the SDK's physical
camera position, orientation and viewport; an unchanged view keeps its logical
center and zoom. Manual zoom changes the SDK range around its resolved target.

The quarterly SDK also ignored the first relative-ground flight to a new
terrain view. Explicit camera actions now set the requested view first, then
resolve the ground target when the SDK reports the scene ready. A manual
pointer action, manual zoom, deactivation or teardown cancels a pending target.
The initial map uses the requested camera directly without an extra flight.

Chromium and Firefox each passed 11 real browser checks. Both rendered visible
Region → Area → Sector → Boulder markers and merged them in reverse on manual
zoom out. Screenshot artwork matching located each hit target, followed by a
trusted pointer click and the expected detail panel. Taps preserved both the
logical camera and the physical camera to millimetre/subpixel tolerances.
Explore moved to the next Area level, whose marker was visible and tappable.
Switching views retained one Google instance and one load admission. Both
final Explore cameras resolved their target approximately 281.43 m above sea
level. No Google key/billing/quota errors or UI error messages were observed.

In Firefox, terrain streaming could keep the SDK's whole-scene steady flag
false after a completed manual zoom. The journey therefore checks a stable
physical camera for manual zoom, then separately requires visible marker
pixels and a successful trusted tap. Explore still waits for scene readiness.
Provider response/failure counts are recorded beyond the bounded request
sample; Firefox's completed journey had no failed provider requests.

Private evidence under `/home/sidecar/rockdev-release-artifacts-20260927/`:

| Journey | Report SHA-256 |
| --- | --- |
| `google-3d-named-grouping-live-ground-ready-5e1b0cf/report.json` (Chromium) | `f173d680679925d6728caed3e5d514a37fda65bdffb77e7c0c2240d33cf87f82` |
| `google-3d-named-grouping-live-ground-ready-firefox-physical-camera-5e1b0cf/report.json` | `2c5659e5a7cd3a65fbaac1258ab8e2c2360f9527e2e5427e50e22659c91b0cf3` |

The isolated browser suite also passed with no Google network requests,
including terrain retargeting, manual zoom, camera handoff, hierarchy
inspection/Explore, candidate grouping, scan coverage and retained overlays.
Production qualification is recorded separately after signed deployment.

## Signed deployment and public journeys

Release `rockdev-google-imagery-6e9e803-20260928` activated source
`6e9e803960800fcb6fb7fe3876799e87c9e53173` with tree
`af54b8546b378c96b60fd9f49450a949e20ff88c`. Its signed inventory SHA-256 is
`06d827fe2e651535d3f5fd256ad5e0710b06fe60d17df08fcc25186490839c59`.
The source-bound API and web images were built off host with SBOM and provenance,
published by digest, signed and staged through coordinated release tooling.
Guarded activation passed four probes and service verification. Only Rockdev
changed; Platform `892f1e1`, the operator and native integrations were retained.
The full offline field UI remains disabled pending the fresh imagery gate.

Both full journeys passed against the deployed public static assets, public API
and actual Google provider, with no candidate proxy or API fixtures. Each
passed all 11 checks and used one admitted Google load.

| Deployed journey | Report SHA-256 |
| --- | --- |
| `google-3d-named-grouping-live-chromium-6e9e803/report.json` | `63c777cb10a84065dd4ac79ef1e1467478489c55b216ec6bbb5d62436d3ec73a` |
| `google-3d-named-grouping-live-firefox-6e9e803/report.json` | `a1b0cd9bba09b666f34099995f69f21f927083b8f4d4be08508c1790fa5a04da` |

A subsequent user-observed page/frame shift is investigated separately in
`map-frame-stability-20260928.md`; these camera journeys did not exercise the
low-zoom notice which moved the frame.
