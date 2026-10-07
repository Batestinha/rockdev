# Discovery progress and mainland imagery

Discovery exposes authenticated, read-only `/v5/rockdev/detector/progress` and
`/v7/rockdev/detector/coverage` projections. The first separates acquisition,
registration, LiDAR scans and imagery scans. Worker activity is derived from
leases and reports, not a direct host process check. The second uses indexed footprints,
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

The right panel names the last reported file from its frozen inventory and shows
the last worker report time. Its determinate bar counts verified files. It does
not animate a live transfer: partial byte counts and physical worker presence are
not established by the acquisition evidence. A valid lease can outlive a stopped
worker; the retained `workerAlive` API field is this lease projection, not proof
that a process is running now.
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

The **Last reported: downloading data** map state requires a current DGT claim or
heartbeat lease and a downloading event. An expired lease, paused area or failed
job cannot retain this state. Verification has its own last-reported state. These reports take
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

Administrators use **Select priority cells** and explicitly submit **Prioritise
selected cells**. Click replaces the draft, Ctrl/Cmd-click toggles, Shift adds,
and Alt removes. Drag selects intersecting cells; Space-drag pans and Escape
cancels the drag. Replace/Add/Remove controls, Undo and Clear provide visible
alternatives. Resolution uses the actual 512 m survey grid independently of
rendered coverage; summaries never become targets. Draft outlines survive
coverage visibility changes and switching to 3D; precise selection uses 2D.

The preview shows download, scan and publication needs, ready/excluded cells,
and the shared limit of 100 pending cells. Oversized selections are rejected
without truncation. Existing completed outputs are reused; selection does not
request a rescan. Manual priority follows acquisition, registration, scan and
publication. Available selected publications precede more selected scans, with
request order preserved within each stage. Current jobs finish first.

Cells move through **Scanning → Scanned, awaiting publication → Publishing
layers → Ready**. Ready requires usable published layers for completed inputs;
skipped, no usable data and missing retained outputs have separate states.
The map also shows Ready once available layers are published, even if those
sources contain nodata holes; measured source coverage continues to disclose gaps.
Retries keep priority, but backoff never blocks another runnable job. Among
otherwise equally urgent jobs, compatible checkpoints and completed work in
the same cell prefer efficient continuation. The worker never waits for a
partial cell's download, dependency, or retry timer to become eligible.

**Priority rules** are separate from manual selections. Named, enabled rules
match drawn areas, imported administrative polygons, structured geological
units and proportions, distances, registered source data, missing/outdated
coverage, or measured terrain statistics. Missing measurements are Unknown.
Geological reference images do not determine lithology. Native LiDAR publication
records mean slope and RMS height residual against a 3 × 3 pixel local mean.

Rules contribute a bounded −100…+100 adjustment to automatic work; queue age
also contributes. Manual requests always outrank rules. Download areas inherit
their highest dependent cell's score without promoting neighbouring scans.
Started work retains its decision through publication. Rule edits affect only
unstarted work after a complete, current preview is applied. Preview computation
runs in resumable worker batches and reports whole-survey counts, Unknown
inputs, affected cells and explanations. Up to 100 examples can be outlined on
the map. Rule priority changes order; admission exclusions remain separate.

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
