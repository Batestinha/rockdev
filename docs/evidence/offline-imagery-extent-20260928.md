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

## Complete zoom-range check before release

The first complete zoom-range probe found a further failure at z=3: the
selected area was smaller than a pixel, but mask antialiasing still triggered
a continent-scale DGT 2018 request. That request returned an empty image and
correctly failed the strict reader. The built 2332d23 images were not deployed.

Scoped masks now have no imagery footprint until either projected dimension
reaches one pixel. The same rule clears old unpublished staging at those
scales. Useful scales still enforce provider failure; an additional regression
test proves that a detail outage fails rather than producing a successful
empty tile. Scoped cache identities and staging markers include this revision.

All 25 tiles in the exact frozen selection passed a live probe of the shared
service. Zooms 0–7 made no supplier request; zooms 8–13 used DGT 2018, and
zooms 14–17 used DGT 2025. All provider calls returned HTTP 200. The 23 imagery
tests, map delivery build, and worker type checking passed. This does not yet
qualify a published saved-area bundle or its cold offline browser journey.

The field browser helper also accepts the public UI without a candidate
proxy, retaining explicit candidate and lost-acknowledgement runs. Public
runs use normal certificate verification and record the absence of a static
proxy. Syntax checking passed; public execution awaits feature qualification.

| Evidence | SHA-256 |
| --- | --- |
| `fresh-imagery-all-zooms-scoped-20260928.json` | `c5d06fe0bd8ddd2d05755451883bb5c882511fd056837dd7ecd9afc62bb2d3ff` |
| `fresh-imagery-all-tiles-subpixel-fixed-20260928.json` | `07be7d6e0ab59f2182c5ba034b98ecce0910dff329a1ba36a5be634b362fa239` |
| `offline-imagery-subpixel.unit.log` | `2bfb441aa5c801e5648744aa8abad3fb982cfa48faa375a01e33a7f508806220` |
| `offline-imagery-subpixel.worker-typecheck.log` | `084cc76ae2c40bd3ed8d400fde953c5221b69b294952361019ac4c6d33fd456d` |

## Deployed corrected worker

Release `rockdev-imagery-extent-r3-e13d485-20260928` is live from commit
`e13d485b0689c630dad8bfd369a2321dbb37e0b9`, tree
`e1f37b2f0e1414c899a70a09252cff54d048a90c`.
The enabled inventory SHA-256 is
`fcbfcca861a8ad189ab12d256ad1e2ee07102fc600aef65e881abfbe3214fce5`.
All 4 activation probes and service verification passed; the scheduler timer
was restored and active. The full offline UI remains disabled.

| Role | Image digest |
| --- | --- |
| API | `sha256:bac2825d4133c8d6959548c920ef268e78af1a8b940230165a4c69b2884b74c8` |
| Web | `sha256:f3129edd3012f72fbff89d13fbcaaf7f0e9a3fbe86ac74853d10b2132e4a9d7c` |
| Map worker | `sha256:11b6d28911486ec2f63e716016a6903ae69c64002c334bfd2421d0508a532c92` |

The initial worker-only candidate failed the required source binding check for
API/Web. It was not activated. Matching source images were built and staged
through the same check; it was not relaxed. The failed staging log is retained.

The original `be373982-7df3-46da-aee0-b01c6d2a3cf0` request exhausted its
fifth attempt under the old worker before activation. Its failure records and
one completed file receipt remain intact. The preserved Chromium profile
requested `d3a3fc43-0a70-4b54-85ed-09d2fcd15ea8` through the real UI after the
update, confirming the terminal request was replaced with a new identity.
This request is queued in the shared scheduler; it has no reported failure.
The browser helper now checks terminal states promptly and retains the old
request identity when retrying through the UI. Published-bundle and fresh
cold-offline journeys remain pending.

| Evidence | SHA-256 |
| --- | --- |
| `rockdev-imagery-extent-r2-stage-release.log` | `f5c1d51d48726fa6fa862c06ecf8272546cefa694b3cbd4fce4eb6fd865affac` |
| `rockdev-imagery-extent-r3.activation.log` | `ec76a561d07a17438b948c9cccd02d790340c0630d0fe13e444e26f30bea1e5a` |
| `fresh-imagery-staging-before-e13d485.json` | `0c05b0f731c77913cb3d76b38ef14c18b9c4eb2de1e709d5965516034333528c` |
