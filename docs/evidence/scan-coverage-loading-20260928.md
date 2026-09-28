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

## Signed production release

- Source: `ef96f43eda72cf53d4d6445f1490f9be4961c322`;
  tree: `ab719ca7517ce9b704d4aed2d01279dbece1ff59`.
- Inventory: `rockdev-scan-coverage-ef96f43-20260928`, SHA-256
  `b0eda1c4c83ab01c954cb9633fe0062e9d1d37bdf17f613d62631d50357f204a`.
- API image: `sha256:eeee8bb0f6e130e77fb48b41b5e22fabecf062332f7340a7dfbcdc0cf084d68a`.
- Web image: `sha256:842c21e3f95bd621c9ef9dfbf7d01bd222b7828202fb672d905b897a334869e3`.

Images were built off host from a clean committed checkout, published with
SBOM and provenance, then signed and staged through the installed coordinated
release tooling. Guarded activation passed all four probes and service
verification passed. Only Rockdev changed. Platform remains at `892f1e1`; no
database migration was needed. Pending Google camera changes are excluded from
this release, and the full offline field UI flag remains disabled.

## Deployed-site verification

The same journeys passed after activation against the deployed static assets
and real public APIs, without the candidate proxy. Actual coverage cells paint,
can be tapped, refresh with zoom, disappear when switched off, and reload with
the persisted visibility setting.

| Browser | Result | Private report directory | Report SHA-256 |
| --- | --- | --- | --- |
| Chromium | 6 passed | `scan-coverage-live-chromium-ef96f43` | `e14246a59ae0d9eb60e4a192572a6bba519732e7e1cda602868e6d9f678fee19` |
| Firefox | 5 passed | `scan-coverage-live-firefox-ef96f43` | `215ae97074591360ae9f53e1f5db0ea4cb781f7b3ed0aa3fdd5ef8f4e4b47f85` |

Final isolated Workspace regression: five checks passed, report SHA-256
`d5a1fc34e428d6ed4a56d175ea8f06ab0aef363e03a11ecc1468857f9b38dba0`.
Web type checking passed.
