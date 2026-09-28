# Fresh orthoimagery availability from production — 2026-09-28

Fresh requests to DGT's 2025 WMS returned no HTTP response from the production
host and the development machine: bounded connection checks timed out or were
refused. DGT's 2018 WMTS overview service also timed out from both machines.
Checks used a 10-second connection limit and a 15-second overall limit.

The endpoint is still published in DGT's current
[2025 dataset metadata](https://snig.dgterritorio.gov.pt/rndg/srv/api/records/96d83932-f957-40d6-a2ea-3a25751c4b2d/formatters/snig-view)
(metadata date 2026-09-17). The
[official orthoimagery page](https://www.dgterritorio.gov.pt/atividades/cartografia/cartografia-topografica/ortofotos/ortofotos-digitais)
also links the 2025 service and the 2018 WMTS overview endpoint.

A follow-up check at approximately 16:06 UTC reached port 80 from both
machines, but received HTTP 302 directing the request to the same HTTPS
endpoint. The HTTPS requests again timed out from both machines with no HTTP
response (8-second connection limit, 12-second overall limit). The HTTP
redirect does not provide a working imagery download route.

## Route checks and official alternatives

Both machines and a public DNS resolver resolve the published host to
`193.137.94.111`. No alternate IPv6 address or local hosts override was found.
The HTTPS failures occur while connecting to port 443, before a TLS handshake;
changing certificate validation would not repair that connection.

The current DGT VMapPT and Portugal Visto do Céu viewer configurations still
reference the same imagery host. The checked alternate 2025 WMS/WMTS paths
returned 404, and the viewer's generic proxy timed out. This establishes
unavailability from the tested routes, rather than a worldwide outage claim.

The official CDD search returned public metadata for original 2025 COGs
`464-4` and `464-2` around Sesimbra. A bounded original-object range request
redirected to the provider's login route; it did not return image bytes. A
working approved provider session is necessary to qualify that alternative.
Existing acquisition policy, credential leases, checksums, validated band
profiles and reviewed redirects remain the boundary for raw acquisition.

## Storage and retained coverage

DGT's [2025 metadata](https://snig.dgterritorio.gov.pt/rndg/srv/api/records/96d83932-f957-40d6-a2ea-3a25751c4b2d/formatters/snig-view)
describes 25 cm RGB+NIR mainland imagery in 8 km × 5 km files. An approximate
89,000 km² × 16 pixels/m² × four byte bands is 5.7 decimal TB uncompressed,
before alpha, file padding, overviews, derived tiles or backups. This is a
calculation, not a measurement of the compressed national download inventory;
island datasets are separate.

Rockdev does not need a national raw mirror to provide selected-area imagery.
The acquisition agent already has a 512 GiB managed-geodata admission bound,
keeps a 20 percent filesystem reserve, and retires eligible raw working inputs
through its receipt-backed retention flow. The imagery delivery cache has an
independent bound. Immutable evidence and protected field media are retained.

A read-only production check found six imagery publication receipts referring
to the same retained 500 m cell near Bloco dos Amores, rather than six distinct
coverage cells. Its 6,354,101-byte PMTiles artifact exists and has native
25 cm source provenance. Making this downloaded layer available in the normal
map can cover that cell without the national service; it cannot provide fresh
imagery for uncovered areas. Its browser qualification is recorded separately.

Private alternate-route metadata, configurations and bounded probe reports
are retained in `dgt-alternate-endpoints-20260928/` under the private evidence
directory below.

Rockdev's stored imagery tiles remain visible, as confirmed in both production
scan coverage browser journeys. This does not qualify fresh downloads. The
imagery map pack remains blocked by `partial_provider_outage`; incomplete
provider output cannot become a completed offline pack. Full offline field UI
rollout remains gated by a successful real imagery pack and its browser journey.

Private reports remain under `/home/sidecar/rockdev-release-artifacts-20260927/`:
`dgt-imagery-availability-after-scan-coverage-20260928.json`,
`dgt-ortho-current-endpoint-20260928.json`, and
`dgt-ortho-2018-and-2025-production-20260928.json`.

## Provider recovery at 17:26 UTC

A new bounded production probe received HTTP 200, `text/xml` and a valid
`WMS_Capabilities` document from the same published HTTPS endpoint in 237 ms.
A fresh 256 × 256 GetMap around the cohort's uncovered location
(-9.087, 38.443) then returned 45,398 image bytes with 65,536 opaque pixels.
Visual inspection confirmed an actual wooded terrain orthophoto. This is new
provider evidence; the earlier timeout and failed-pack records remain intact.

Private recovery reports: `dgt-ortho-production-after-map-frame-20260928.json`
and `dgt-ortho-fresh-production-map-frame-20260928.png.evidence.json`. Image
SHA-256: `91f61348d293bf123c1c116023f1e90890ce8ee8775fd2dd28b4b47fc7928320`.
Fresh saved-area qualification is now possible and remains a separate gate
from this successful single-image probe.
