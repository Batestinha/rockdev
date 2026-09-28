# Scan coverage loading — 2026-09-28

The public map's coverage switch could be enabled in Places or Administration,
but coverage requests were gated by the Discovery panel being selected. A fresh
map therefore displayed no cells. The public API itself returned HTTP 200 and
62 actual coverage cells around Sesimbra. The baseline browser journey retained
this failure: enabling coverage sent no viewport request.

Coverage now loads when the map is visible and its coverage switch is enabled,
independently of the selected panel. Progress polling still follows Discovery.
Browse pauses coverage reads. Switching coverage off stops its viewport reads
and removes its rendered cells. Tapping a cell opens its Discovery details
without moving the camera, including from Places or Administration.

## Verification before release

- Web type checking.
- Isolated full Workspace browser regression: real MapLibre rendered features,
  trusted cell clicks, Places and Administration, zoom refresh, switch off,
  Browse pause and Map resume. Synthetic services and actor; no field writes.
- Chromium admin: six checks against real public authentication and APIs,
  including 318,178 changed canvas pixels, Administration zoom refresh,
  camera-preserving cell inspection, switch off and persisted reload.
- Firefox viewer: five checks against real public authentication and APIs,
  including 316,582 changed canvas pixels, camera-preserving cell inspection,
  switch off and persisted reload.

Both public-service candidate journeys used candidate static assets at the
public origin and forwarded API requests to the real TLS-verified gateway.
They used no API fixtures or manually populated caches and performed no field
writes. These results qualify the coverage change; Google 3D and full offline
field release have separate outstanding gates.

Private reports under `/home/sidecar/rockdev-release-artifacts-20260927/`:

| Journey | Directory | Report SHA-256 |
| --- | --- | --- |
| Public baseline (expected failure) | `scan-coverage-public-baseline-chromium-9a66bd5` | `19491b1801284a3108032628c2ff81816ed2ae8d127c95b58b2725acad73c8c5` |
| Chromium candidate | `scan-coverage-candidate-chromium-20260928` | `49a4cf7d037d8adad07fda175b1c7a4e65169e9fdbbd554e03b93672668e15bc` |
| Firefox candidate | `scan-coverage-candidate-firefox-20260928` | `91c740844e612de50f1a21066c715f2fb272f08e22750f59ef935f1bad670c5a` |

Earlier isolated fixture failures are retained. The fixture now supplies the
current session/health/grouping-policy/map-node reads. Browser navigation to
Browse removes the map, so its regression observes paused requests instead of
trying to pan an already removed MapLibre instance.
