# Discovery progress and mainland imagery

Discovery exposes authenticated, read-only `/v5/rockdev/detector/progress` and
`/v7/rockdev/detector/coverage` projections. The first separates acquisition,
registration, LiDAR scans and imagery scans. A worker is running only while its
lease is valid and processing is enabled. The second uses indexed footprints,
selects fixed native grid cells intersecting the survey and viewport, and coarsens its grid
to keep responses below 500 features. Coverage describes processed source
extents; nodata gaps and field suitability are not established by completion.

The map shows coverage when discovery is enabled, with an independent visibility
control, selection details, current work, recent completions, retries and existing
admin pause/resume controls. Polling stops in hidden tabs and offline. Failed
refreshes retain the last response, clearly marked stale. Completion revisions
refresh candidates even when a completed scan found zero candidates. A queued
replacement preserves the fact that an earlier scan completed.

**Data downloads** shows queue and capacity waits, source inventory checks,
downloading, per-file verification/storage, source registration and readiness for
scanning. Recent areas show verified file counts and bytes, stored files, worker
heartbeats, completion time, retry time and a map location button. Verified-byte
progress excludes the file currently in transit. Download evidence remains
separate from scan completion and field review.

The right panel names the file currently downloading from its frozen inventory.
Its determinate bar counts verified files; an in-flight file uses an indeterminate
bar because the existing acquisition evidence does not report partial byte counts.
**Detection activity** refreshes every five seconds and shows the leased cell,
source files, reported processing stage and completed-stage count. Stages have
unequal durations; the bar is not an estimated time percentage. A disconnected or
stale worker is never presented as fresh activity. Source registration and map
raster publication are shown separately from prediction scans.

**Waiting for source data** means usable files have not arrived. **Downloaded ·
awaiting scan setup** means files have arrived but source registration is pending.
**Queued for scanning** means inputs are registered and a scan awaits a worker.
Cells use fills, patterns and borders, with no status text over the map; the legend
uses matching swatches and selecting a cell opens the detailed explanation.

Candidate map pagination bounds raw identities before evaluating their current
object policy. Each object still fuses all eligible evidence across modalities.
Filtered pages can be empty with a continuation cursor. Shared candidate and
coverage concurrency is limited to two reads, and abandoned queued camera
requests are discarded before acquiring a database connection. Source payloads
are decoded only for the bounded page; global views preserve the same policy.

The orange **Downloading data now** map state requires a current DGT claim or
heartbeat lease and a downloading event. An expired lease, paused area or failed
job cannot remain live. Verification has its own state. Current transfers take
precedence over earlier processed sources in all three coverage source modes;
the selected area's scan and source measurements remain visible. Global status
explains when the bounded processing backlog or pending source registration
prevents another area from downloading. The coverage route is explicitly admitted
by Platform's authorization gateway with the existing `rockdev.view` permission.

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

## Scan admission and controls

The detailed grid represents 512 × 512 m prediction cores. At wider zoom levels,
2,048 m, 8,192 m and 32,768 m polygons summarize those cores; they are not larger prediction
jobs. Source acquisition uses its own 8 km grid. Coverage polygons keep their full
square shape; measured source areas disclose gaps inside them. The legend uses the same
polygon fills and borders as the map. Viewport refreshes retain existing coverage
until the replacement arrives, and unchanged GeoJSON does not rebuild sources.

Administrators can select up to 100 detailed cells and submit **Scan selected
cells next**. Pending scans are promoted without duplication. Completed cells
receive a new run; known empty or excluded inputs are not retried. Missing source
data is acquired ahead of ordinary acquisition work. Requested cells get the
next available worker slots, then ordinary work continues. Active work is not
preempted by a selection. Requests remain visible with acquisition, queued,
running, completed, skipped, no-data, or needs-attention status.

**Pause scanning** stops issuing work and the worker checkpoints under the existing
pause protocol. **Resume scanning** continues pending work. **Automatic scanning**
is independent: disabling it permits manual requests while preventing new ordinary
scans and acquisitions. Already issued source preparation may finish. Re-enabling
it continues the automatic queue after eligible manual work. Both controls and
manual requests are authenticated admin mutations with retained audit records.

The admission gate runs before prediction. An entirely offshore core is skipped.
A geological exclusion requires the entire core to be covered by active units
whose complete material descriptions contain only the configured unconsolidated
sand, gravel, silt, clay, mud, or peat vocabulary. Adjoining unsuitable units may
jointly cover a core. A gap, overlapping suitable or unknown unit, mixed material,
or incomplete description keeps the core eligible. Talus, till, colluvium,
weathering mantles, generic deposit names, and poor bedrock rankings alone cannot
exclude a core. Admission records retain source hashes, unit IDs, scale, and policy;
changed context is re-evaluated before a lease is issued.

This is mapped geological screening at the source's scale (currently LNEG
1:1,000,000), not a field determination that a location contains no boulders.
It replaces post-scan geological rejection; older immutable observations and
receipts remain intact. Artificial structures and other non-geological exclusions
still apply to candidates.

Native preparation checks usable pixels inside the owned core, not merely its
halo. An empty core produces source-bound evidence and terminal **No usable data**,
not a failed prediction or an endless retry. Completed scans with zero detections,
skipped scans, and cells with no usable input remain distinct outcomes.
