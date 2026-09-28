# Offline imagery extent recovery — 2026-09-28

DGT recovered at 17:26 UTC. A fresh saved-area request around the mainland
cohort, `be373982-7df3-46da-aee0-b01c6d2a3cf0`, nevertheless hit
`partial_provider_outage` after completing its trails file. The first Chromium
journey reached its 20-minute preparation limit while the shared work lane
processed the request. Its own browser profile and original pack identity
were retained and the same area was resumed. Failed evidence is preserved.

The request's mosaic includes world-scale tiles. A live probe of its frozen
catalog at z=0 contacted eight island/mainland providers outside or far beyond
the selected extent. All returned image/png HTTP 200, but the composite was
incomplete and the strict pack reader rejected it. A separate z=4 probe also
contacted Madeira for this small mainland area. HTTP availability alone did
not qualify the original mosaic.

## Changes

The offline worker now supplies the selected extent to the shared tile
service. It filters source footprints against that extent, clips each source
mask to it, and evaluates retained coverage within it. The extent participates
in the tile cache identity. Ordinary online tiles retain their existing full
tile behavior and cache identity.

Unpublished imagery staging from earlier workers is digest-checked and clipped
once in a SQLite transaction, with a bound on individual image bytes and
storage admission for its rollback journal. A durable scope marker binds the
staging to the frozen extent and prevents repeated antialiasing after a
restart. Published packs, immutable file receipts, old request IDs and legacy
read contracts are retained. No migration or protected-photo change is needed.

## Verification before worker deployment

- Map delivery build and type checking passed.
- Worker type checking passed.
- All 22 national imagery tests passed, including unrelated supplier failure,
  visible selected pixels, transparent excluded pixels, scoped cache separation,
  retained imagery covering the selected area, and clipping legacy staging.
- With the same frozen public catalog, a scoped z=0 live probe completed in
  233 ms without contacting unrelated providers. At that scale this small
  selected extent has no visible pixel footprint.
- A scoped z=17 probe contacted DGT's 2025 WMS, received HTTP 200 and retained
  48,640 opaque pixels. Its image is 68,612 bytes. This is real provider output,
  without API fixtures or manually populated caches.

Private evidence under `/home/sidecar/rockdev-release-artifacts-20260927/`:

| Evidence | SHA-256 |
| --- | --- |
| `fresh-imagery-world-scope-probe-20260928.json` | `d564703a46df9cd615174dc487b17ddd6d9668a3d4002c57ab345f66e796fad0` |
| `fresh-imagery-world-scoped-fixed-probe-20260928.json` | `ac4f3256f0181f0c16268c5988349536caa9b5d53ca6d6c45128a9de2c103124` |
| `fresh-imagery-detail-scoped-fixed-probe-20260928.json` | `1d0efbf13fd09948332c3b2de1fb6aa4c11e06c31db0009e9177e454e8675be8` |
| `offline-imagery-extent.unit-r3.log` | `de6ed4643dadd8ef7e41989f954d228af9aa9fdc3b22c303b6e100cc75889f8b` |
| `offline-imagery-extent.worker-typecheck-r3.log` | `084cc76ae2c40bd3ed8d400fde953c5221b69b294952361019ac4c6d33fd456d` |
