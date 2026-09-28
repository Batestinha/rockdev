# Live geographic container distances — 2026-09-28

The controls described in [Geographic container distances](../geographic-container-distances.md)
are enabled on `https://rockdev.topomare.de`. Current defaults remain Sector
50 m, Area 500 m, Region 5,000 m. Qualification applied these same values;
the preview reported zero created, retired or moved containers/members.

## Signed release

- Active inventory: `platform-geographic-policy-892f1e1-20260928`, SHA-256
  `47d58de0ad48691c9c7be5826206bfdd1dc9b932198095cbc01f076c16722af5`.
- Rockdev source: `f257886b0bec4ed218e6a6325252b655d26629e4`;
  Platform source: `892f1e1c12ffef0628e349789ee01a4fd22eb3e1`.
- Migration target: `228_geographic_grouping_policy.sql`, applied by the
  signed Rockdev operator. Platform registers all three exact read/write
  operations with live `rockdev.view` / `rockdev.admin` authorization.
- Coordinated activation probes and subsequent `verify-service` checks for
  Platform and Rockdev passed. Application images were built off host.

## Checks

Isolated PostGIS/contracts: 9 passed; HTTP authorization/epoch guards: 2
passed; browser controls and uncertain-response retry: 6 passed; Platform
operation catalogue/authorization: 27 passed.

Real public SSO, MFA, API and rendered map checks, without API fixtures:

| Journey | Result | Private report directory |
| --- | --- | --- |
| Chromium admin | 3 passed: read, reviewed preview, apply and original mutation receipt replay; camera unchanged | `geographic-distances-live-admin-chromium-receipt-892f1e1` |
| Firefox viewer | 2 passed: read-only controls; both writes denied with 403 using valid browser CSRF | `geographic-distances-live-viewer-firefox-csrf-892f1e1` |
| Chromium hierarchy | 9 passed: Region → Area → Sector → Boulder and back, visible marker taps and one-level Explore | `map-hierarchy-live-chromium-geographic-distances-f257886` |

Reports and screenshots are retained under
`/home/sidecar/rockdev-release-artifacts-20260927/` with private permissions.
Earlier failed runs remain retained. These checks qualify geographic settings
and the enabled 2D map. Google 3D and the full offline field UI remain disabled
pending their separate live qualification.
