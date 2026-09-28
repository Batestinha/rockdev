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

Rockdev's stored imagery tiles remain visible, as confirmed in both production
scan coverage browser journeys. This does not qualify fresh downloads. The
imagery map pack remains blocked by `partial_provider_outage`; incomplete
provider output cannot become a completed offline pack. Full offline field UI
rollout remains gated by a successful real imagery pack and its browser journey.

Private reports remain under `/home/sidecar/rockdev-release-artifacts-20260927/`:
`dgt-imagery-availability-after-scan-coverage-20260928.json`,
`dgt-ortho-current-endpoint-20260928.json`, and
`dgt-ortho-2018-and-2025-production-20260928.json`.
