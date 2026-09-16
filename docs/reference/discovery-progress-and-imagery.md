# Discovery progress and mainland imagery

Discovery exposes authenticated, read-only `/v5/rockdev/detector/progress` and
`/v5/rockdev/detector/coverage` projections. The first separates acquisition,
registration, LiDAR scans and imagery scans. A worker is running only while its
lease is valid and processing is enabled. The second uses indexed footprints,
clips them to the reviewed mainland boundary and viewport, and coarsens its grid
to keep responses below 500 features. Coverage describes processed source
extents; nodata gaps and field suitability are not established by completion.

The map shows coverage when discovery is enabled, with an independent visibility
control, selection details, current work, recent completions, retries and existing
admin pause/resume controls. Polling stops in hidden tabs and offline. Failed
refreshes retain the last response, clearly marked stale. Completion revisions
refresh candidates even when a completed scan found zero candidates. A queued
replacement preserves the fact that an earlier scan completed.

The Protomaps `water` layer contains both lines and polygons. Filling its river
lines created large triangular false lakes around Évora. Explicit geometry filters
now preserve water polygons and render rivers separately as lines. The regression
fixture records geometry types from the affected public tile, including Rio Sado,
Rio Xarrama, Rio Almansor, Rio Degebe and Ribeira de Odivelas.

The DGT 2025 RGB WMS advertises a maximum scale denominator of 50,000. Requests
outside its supported detail range can return transparent images. Its catalog
entry therefore declares the online minimum zoom separately from retained local
imagery. Transparent provider responses are failures, never permanent successful
cache entries. Tile cache keys include the delivery implementation version.

The 2018 DGT WMTS provides overview matrices in EPSG:3763. The development builder
`scripts/build-mainland-imagery-overview.py` verifies the capabilities, retains and
hashes bounded native tiles, reprojects them into Web Mercator, clips the reviewed
coastline, and emits a PMTiles archive with levels 0–13. Matrix 07 provides roughly
18.77 m pixels, suitable for an overview, not boulder inspection. A separate catalog
coverage entry preserves the 2018 acquisition year and attribution; 2025 detail
has precedence. Hosted parent tiles remain visible during detail outages, while
partial outage responses are excluded from offline packs and persistent caches.

The specific [DGT dataset metadata](https://snig.dgterritorio.gov.pt/rndg/srv/api/records/daf5479d-29c8-4e0c-b7b8-0e1791891186/formatters/xml)
licenses 2018 photography under CC BY 4.0 and requires the credit “Informação
geográfica cedida pela Direção-Geral do Território”. Native source samples,
capabilities, checksums and the completed derivation receipt accompany publication.

Google 3D remains opt-in. Coverage uses retained polygon overlays on the same
Google map instance; polling, selecting coverage, and switching map views do not
create another Google map load. Imagery-provider health and scan lifecycle remain
separate indicators.
