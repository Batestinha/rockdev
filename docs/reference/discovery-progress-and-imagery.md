# Discovery progress and mainland imagery

## Current request activity and retirement

Activity lists named scan requests in scheduling order. Its current-revision
cell counts distinguish scanned, excluded and unusable outcomes. Overlapping
requests share compatible work; only the request that admitted a live claim
appears running. Expired claims and a paused queue cannot leave a stale
"publishing" event appearing as running. Request links open Discovery → Scans
and focus the identified request; historical child links remain readable.

Background maintenance retires obsolete scan jobs and acquisitions with no
current consumer, including while paused. Retirement commits separately from
mask preparation, so a preparation timeout cannot roll cleanup back. Pausing
also stops preparation. Sweeps are bounded and recheck request/revision changes;
active claims, later overlapping requests, raw-file holds and completed evidence
remain protected. Physical staging removal uses the existing retention ledger
and an exclusive, renewable purge lease. Ending a worker claim is immutable and
prevents a late heartbeat or publication from reviving it.

Deployment requires explicitly running the image-owned `scripts/migrate.ts`
through `311_scan_request_activity.sql`, then `scripts/verify-migrations.ts`.
Changing `ROCKDEV_MIGRATION_TARGET` or reloading the service alone does not run
the operator migration profile. Deploy compatible API, acquisition-worker and
Hub readers together, retaining the original queue control and scanner revision.

`scripts/tests/scanning-lifecycle-browser.mjs` drives disposable PostGIS and
the compiled Hub through real desktop and Waydroid Chromium/Firefox. Production
verification compares queue identity/order/membership and immutable evidence
before and after, without resuming scans.

## Coverage and source progress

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

Administrators create persistent **Manual scanning selections**. Click replaces
the map draft, Ctrl/Cmd-click toggles, Shift adds, and Alt removes. Drag includes
every 512 m cell having positive-area overlap with the gesture; Space-drag pans
and Escape cancels the drag. Replace/Add/Remove, Undo and Clear remain available.
There is no cell limit per selection, submission, or pending queue. API paging is
only a transport bound and never truncates the stored selection.

A selection can instead include a complete configured source snapshot or named
features within it. Source packages are rows with generic structured-file or
live-service adapter keys: labels such as SNAC and REFLOA are deployment data,
not application enums. Snapshot features are intersected with the reviewed
mainland boundary using positive-area overlap and the whole intersecting 512 m
cell is retained. Operators can then add or remove individual cells.

Geology and mapped-settlement filters are explicit per selection and default to
on. Their exact input snapshots and masks freeze when a selection is queued.
They are contextual exclusions, not access-permission evidence. Existing
completed outputs are reused; a selection does not implicitly rescan them.

Cells move through **Scanning → Scanned, awaiting publication → Publishing
layers → Ready**. Ready requires usable published layers for completed inputs;
skipped, no usable data and missing retained outputs have separate states.
The map also shows Ready once available layers are published, even if those
sources contain nodata holes; measured source coverage continues to disclose gaps.
Retries keep priority, but backoff never blocks another runnable job. Among
otherwise equally urgent jobs, compatible checkpoints and completed work in
the same cell prefer efficient continuation. The worker never waits for a
partial cell's download, dependency, or retry timer to become eligible.

Automatic plans and priority rules no longer admit work. Historical plans,
receipts, and completed automatic cells remain readable. Cells already scanned
automatically are migrated into the maintenance envelope, while unstarted
automatic expansion is not carried forward.

Several selections may remain drafted, queued, paused, or edited independently.
Queue order is explicit; all fresh selections precede maintenance selections.
Pausing one selection lets the next eligible selection proceed. An optional
pause-after-completion stops the queue. Cancellation removes only future
priority, and already admitted jobs may finish against their immutable decision.

Maintenance selection geometry is intersected with the retained lineage of
explicitly selected cells plus migrated completed cells. Refreshing a mainland
boundary or source snapshot cannot enlarge that lineage. Source refresh defaults
to 30 days, supports per-package overrides and on-demand requests, and activates
only a complete immutable snapshot. A failed refresh records its error and keeps
the last complete snapshot active.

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
