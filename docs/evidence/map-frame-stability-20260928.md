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

## Signed release and deployed verification

Release `rockdev-map-frame-d6e0b25-20260928` activated source
`d6e0b25baf22b2c800e4b6ed708bea224771ea81`, tree
`0fbd402d4c569aa721ee6fb323cff723db46ec2d`. Signed inventory SHA-256:
`94dd590aed8b21e0ad0672390b4dd85895e085960ede644c0fdf8c118554c20a`.

- API: `sha256:ee9d6bc3a7c630f0c99181294134c2227d5fe9bc87865d9501af991f05021736`.
- Web: `sha256:f44f98352a5962884a8269ab285d4a6eb8a81b86cf591ee8058c0b70b1c55e5f`.

Images were built off host from the clean frozen checkout with SBOM and
provenance, published by digest, signed and staged with coordinated release
tooling. Guarded activation passed all four probes and service verification.
Only Rockdev changed; Platform, operator and native integrations were retained.
No migration was needed. The heavy-work timer was restored active.

Chromium and Firefox each passed all five checks against deployed public
static assets and actual API/Google services without the candidate proxy.
The reports contain no frame changes before explicit viewport resize/scroll,
no page errors, no API fixtures and zero field writes.

| Deployed report | SHA-256 |
| --- | --- |
| `map-frame-live-chromium-d6e0b25/report.json` | `2e49699de17af5b47217f227d029d2a4f8e737f02b6c41dc29d836cde2b2fe25` |
| `map-frame-live-firefox-d6e0b25/report.json` | `27de9834d61a42489cc49a29ef8f1d0607a7c36c3eafee57f0a79db3ddfbb444` |
