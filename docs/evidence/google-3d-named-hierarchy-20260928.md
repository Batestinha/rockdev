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
