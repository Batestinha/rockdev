# Live named place zoom levels — 2026-09-28

The behavior in [Named place zoom levels](../map-place-zoom-levels.md) is live
on `https://rockdev.topomare.de`. Region remains visible through 12.60469,
Area through 14.84809, and Sector through 16.85221. Above each boundary the
next named level appears. Place feeds and renderers have no numbered place
clusters; scan-candidate clustering remains enabled when that layer is shown.

## Signed release

- Rockdev source: `9a66bd590b381df6a9ba9140394859d4908a59de`;
  tree: `782126e5c92a2ec6541ed5b054d4e4ad7f383b0b`.
- Inventory: `rockdev-named-zoom-9a66bd5-20260928`, SHA-256
  `4035b30bfd657f07d220156da63e67ad3f55c145bb8790df581fa2b587185160`.
- API image: `sha256:e6707ca59f0bdcda22907bdf22d6fc7b815fef59bfa6fb0610069bc39d877517`.
- Web image: `sha256:78477a9c863fa0e55916d41a4c8af147004840f01dc4cd735c6e32c3a231e028`.

Images were built off host from a clean committed worktree, published with
SBOM and provenance, then signed and staged through the installed coordinated
release tooling. Guarded activation and Rockdev service verification passed.
No database migration was needed. Platform remains at `892f1e1`; geographic
assignment settings remain at migration 228.

## Verification

Focused shared hierarchy and offline-draft tests: 16 passed. Web type checking
passed. The isolated browser journey passed real MapLibre canvas taps,
overlap selection with leader lines, panel padding, parent selection, and
candidate clustering. Its simulated Google SDK checked the same seven-step
named hierarchy sequence; this is not live Google qualification.

Public SSO/MFA, actual API data and rendered 2D marker taps, without API fixtures:

| Browser | Result | Private report directory | Report SHA-256 |
| --- | --- | --- | --- |
| Chromium | 12 passed | `map-named-zoom-live-chromium-fresh-data-9a66bd5` | `1de98bb3cc1b4576373d3765cba0ffe11edad527307b8a0ca1b83f69d9072bf9` |
| Firefox | 12 passed | `map-named-zoom-live-firefox-fresh-data-9a66bd5` | `bf56a4d8bd4d2ed05d608dd819c4ebb5187e63fa7ec80e6c3609d08908cb20de` |

Each complete journey checks the four levels, manual zoom in both directions,
all three exact screenshot boundaries, taps preserving the camera, and explicit
one-level Explore. The harness waits for a fresh viewport read on every reload
and compares the persisted camera at its five decimal precision. Earlier failed
harness runs are retained separately, including their screenshots and reports.
All reports are under `/home/sidecar/rockdev-release-artifacts-20260927/` with
private permissions.

Google 3D and the full offline field UI remain disabled pending their separate
live qualification. The shared grouping implementation is included in both.
