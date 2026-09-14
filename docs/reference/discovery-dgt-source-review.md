# DGT discovery source review — 14 September 2026

The current release uses independently registered native terrain and orthophotography. The
Praia da Califórnia pilot has already completed both worker/API paths. National acquisition must
also accept the provider's current delivery format and bind each approval to the deployed worker.

## Reviewed collections

| Collection | Analysis input | Delivery evidence |
| --- | --- | --- |
| `MDT-50cm` | One elevation band, 0.5 m, EPSG:3763 | Existing approved `data` asset route; retained June 2024 native terrain |
| `ORTOS-2025` | RGB at 0.25 m, EPSG:3763; preserve validity masks and exclude NIR from RGB input | Current `visual` asset, including RGB + NIR + alpha GeoTIFFs |

The public CDD catalog retrieved at 22:42 UTC normalizes to
`26075708f8c0ef09cc5bf1676b7a86a413d6199e1635444a8098c9a74b6aa176`, matching the
latest retained catalog. A bounded POST search at the beach returns orthophoto
`ORTOS-2025-cog-25cm-464-4` and terrain `MDT-50cm-116165-06-2024`. A separate GET item
listing ignored the supplied bounding box; that response is retained as an unfiltered sample,
and is not used as evidence of beach coverage.

The current collection records contain a generic `proprietary` license value. The publisher's
specific [2025 orthophoto announcement](https://www.dgterritorio.gov.pt/novo-catalogo-de-ortofotos-de-portugal-continental-no-centro-de-dados-da-dgt)
and [open-data conditions](https://www.dgterritorio.gov.pt/dados-abertos) explicitly provide
CC BY 4.0 terms. The [dataset's SNIG metadata](https://snig.dgterritorio.gov.pt/rndg/srv/api/records/96d83932-f957-40d6-a2ea-3a25751c4b2d/formatters/xml)
also explicitly identifies that license and requires DGT attribution. Both the generic field and
the more specific license evidence are preserved in the review; neither is silently discarded.

## Exact retained evidence

| Evidence | Bytes | SHA-256 |
| --- | ---: | --- |
| Complete current CDD catalog | 81,062 | `8394815da41dea91dcfd7a5338e1dd6e644eb1a720e7aac768b66cccd95ad554` |
| Current orthophoto collection | 1,655 | `7247063c80e5cdea8591bdfc0b3b08e6684a7f28f5a250b3d8d75be1a0da7d03` |
| Current terrain collection | 2,094 | `18d60e4205e19a4b648c0fdc2edfc38fc0f8d8833e45405e36f4fc68e32c3413` |
| Beach orthophoto search | 7,964 | `c0a6eacb71056a11e72aee815215be83679fc11953a54d071d69abbf9825f818` |
| Beach terrain search | 7,153 | `bb40cc97d56fbd9fcbaf1b473446bf65392be7ab2eac3e235eefae8d11bef1fe` |
| Specific 2025 SNIG metadata | 33,132 | `e091d8a048cd12574f7b66b614f99fac802ef938367193213ef17b3957282eda` |
| Previously approved DGT open-data terms | 211,267 | `4ec5672375faff5a1baa1a829dbff79ab01fc04bc1bad911403c1beffb980f3b` |

The source responses and acquisition timestamps are retained outside the source repository in
the release's private `dgt-review` directory. The existing approved license response was recovered
from the previous release evidence and verified byte for byte. This permits an image-only terrain
policy renewal without changing its license identity.

The reviewed orthophoto delivery routes are the CDD download endpoint and the previously verified
`https://stratus.d.incd.pt:8080/orto/` storage route. An unauthenticated download probe redirects to
the DGT login page; it does not establish successful authenticated delivery. The original beach
GeoTIFF is retained locally on the analysis host and is used for native format verification.

New approvals are attributable to the release operator and exact source/image inventory. Existing
human approvals and acquisition receipts remain immutable. Reacquisition may follow an explicit
approval chain only when the delivery constraints and license are unchanged and the resulting
policy names the configured current agent image.
