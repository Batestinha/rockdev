# Map frame stability — 2026-09-28

The user observed page/map-frame jumping during the headed Chromium journey.
The deployed `6e9e803` baseline reproduced a concrete frame shift: zooming out
until the smaller-area notice appeared moved the map from y=187.84375 to
227.84375 px. Its width changed from 1064 to 1049 px as the page acquired a
scrollbar. The browser reported no page errors. This is separate from the
Google physical-camera retargeting fixed in the preceding release.

## Implementation

- Map notices, including viewport, filter, truncated-feed, catalog, feed and
  Google notices, render inside an accessible map overlay. They no longer
  occupy normal flow above the frame.
- The map's available-height calculation uses document coordinates
  (`getBoundingClientRect().top + scrollY`). Scrolling and a subsequent control
  update cannot enlarge the frame by treating scroll displacement as space.
- A saved map camera is used by the first MapLibre constructor. It no longer
  fits the mainland first and then replaces that view with the requested URL.
- App controls use the same font stack as the app shell, independent of fonts
  loaded by the map provider. An intermediate Firefox journey exposed a
  0.6833 px header shift and a one-pixel map-height change when enabling Google
  3D; this is retained as failed evidence rather than rounded away.

## Verification

Web type checking and the private candidate build passed. Three isolated
Workspace browser checks passed with synthetic services and no external
network: requested initial camera, notice appearance/removal, and scrolled
short-viewport control changes. The existing map-view browser regression also
passed, including the whole-mainland default, mobile/desktop overview, camera
handoff, hierarchy inspection/Explore and candidate/coverage overlays, with no
Google network requests.

Public-service qualification uses a fresh own browser profile, the enrolled
viewer, actual public authentication/API data and the configured Google SDK.
Only candidate static assets are forwarded locally before release. It observes
frame geometry each animation frame, including transient changes, and uses
actual zoom and view controls. No API fixtures or field writes are performed.

Private evidence under `/home/sidecar/rockdev-release-artifacts-20260927/`:

| Evidence | SHA-256 |
| --- | --- |
| `map-frame-live-chromium-baseline-6e9e803/report.json` (expected failure) | `33d6afa416194470ec172ee518a1697652d275ab1858b52cf7260c487c75b922` |
| `map-frame-layout-fix-20260928/browser-LnttsO/report.json` (three passed) | `999ed898850be71bcf5718db0386a9e734e6b46d8cfb20d5213dc3563c8fcd0c` |
| `map-frame-map-views-regression-20260928.log` (passed) | `48fa1f9aedf006c2df0f9a7723ec18ce08cabf5f7ed1bb934e396534f55a2b59` |
| `map-frame-live-chromium-candidate-6e9e803-r2/report.json` (before font fix, five passed) | `609ae80fa6ba479e1b94943386e17f7323e754283f4a4397f2a5fd30935aba5b` |
| `map-frame-live-firefox-candidate-6e9e803/report.json` (font-change failure) | `5eb787fe3597b8114408738985c95857e447053dc50862395e2641500a5bcc7a` |

The final Firefox candidate passed all five public-service checks with the
font fix: saved URL, notice appearance, notice removal, actual 2D/Google 3D
switch, and scrolled short-viewport control updates. Frame sampling contained
no changes before the explicit viewport resize and page scroll. Its private
report `map-frame-live-firefox-font-candidate-6e9e803/report.json` has SHA-256
`f0f475fdc53509eb8f3d0d86e24f59659643789ce2469bae35ff772fdf3b2146`.

The final Chromium candidate also passed all five checks and recorded no
frame changes before explicit viewport resize/scroll. Private report
`map-frame-live-chromium-font-candidate-6e9e803/report.json` has SHA-256
`76f0dea24daabeef7bb2bda07f494a698d933c9377f30101b7b8c0d2f2d0889e`. Both final candidate journeys reported no page errors.

Signed deployment and public qualification are recorded after activation.
