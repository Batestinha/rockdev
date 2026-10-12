# RockDev geospatial pipeline

## Shared labels and display-only updates

The shared label contract is `topomare.rockdev.osm-labels.v1` in
`packages/contracts/src/osm-label-policy.ts`. Its coverage table pins the public
Tracestrack reference revision; it does not claim parity with an unversioned live
style. Named POIs use text, and supported unnamed amenities use unboxed Maki
pictograms. Geographic names use the persistent OSM-labels switch; POI categories
and road/trail visibility remain additional controls. Editing markers remain
separate from basemap labeling.

The outdoor extractor retains relevant addresses, aviation identifiers and route
and boundary memberships. It deduplicates contained node/area labels before
tiling. `build-outdoor-display.ts` adds `label_points` and `label_lines`, whole-area
interior anchors outside holes, stable identities and display priorities. Address
features stay in storage zoom 16 while becoming visible at display zoom 18.
Readers inspect capability once per archive version and retain a compatibility
path for immutable older packs. Self-hosted Noto Sans, glyphs and symbols are
included in offline assets. Cesium and Google retain their connectivity requirements
and share a deterministic 250-symbol ceiling.

After qualifying new label readers, derive display data from the same retained
OSM source bytes used by the current navigation release. Use
`prepare-outdoor-deployment.ts --display-only /previous/manifest.json
/new/outdoor-root /new/manifest.json` to publish a new immutable display archive,
receipt and catalog revision. It checks the source identity and preserves navigation
artifacts and previous release receipts. Existing offline packs continue working
until replaced. This path does not permit overwriting a published archive.

Run derivations and image builds through the host's guarded-build tool with
calculated storage growth. Retain source and release receipts; remove only the
recorded task-owned scratch resources. Acceptance must cover actual tile encoding,
polygon holes, duplicate names, relation-only names, tile boundaries and zoom-18
addresses in zoom-16 tiles, followed by real desktop and Waydroid browser checks
through Platform's documented machine-account path.

This directory defines the offline, reproducible build boundary for terrestrial Parque Natural da
Arrábida. Raw Ortofotos, LiDAR, LNEG source media, national terrain, and OSM snapshots are protected
working data, never canonical Catalog state and never production API mounts. Run the base v2 source build only in the
pinned geospatial image, using `build-manifest.arrabida-v2.example.json` as the fail-closed template.

The v3 catalog publishes ten public immutable artifacts: selectable Portugal Vector, DGT
Ortofotos 2025 WebP-95 imagery at zooms 8–19, physical OSM trail segments, the paired offline routing
graph, regional 10 m terrain, 0.5 m analytical LiDAR terrain, LiDAR slope, LiDAR 2 m contours,
LNEG 38-B geology, and 2 m visualization terrain. (Portugal vector is supplied independently, while
geology and visualization terrain have their own reviewed derivation receipts.) It also
emits one private LiDAR analysis COG for the Rockdev-owned detector worker. The v3 transition
derives imagery overviews, geology tiles, and smoothed visualization terrain without rerunning DGT
source acquisition, analytical LiDAR processing, terrain detection, or approval workflows.

## Reviewed DGT sources

The source review dated 2026-08-28 is recorded in
`evidence/dgt-source-review-2026-08-28.json`. Its SHA-256 is bound to the ready-to-add online
source in `map-source.dgt-ortosat2023.json`. The existing Rockdev Portugal PMTiles archive was
also inspected and fully SHA-256 hashed; its review is in
`evidence/rockdev-vector-review-2026-08-28.json`. `catalog.dgt-live.json` combines those two exact
sources into a schema-valid runtime catalog.

The append-only v2 release reviews are
`evidence/arrabida-source-review-2026-08-29.json` and
`evidence/arrabida-source-review-2026-08-30-terrestrial-v2.json`. The first binds all 427 CDD
originals through the sanitized acquisition receipt, the official regional DEM archive and sole
TIFF entry, the OSM snapshot, and the predecessor AOIs. The second preserves that evidence and
binds the corrected physical-terrestrial land AOI, its prepared terrain mask, derivation script,
thresholds, topology rules, and retained/excluded control points. The v2 build manifest repeats
those byte lengths and SHA-256 digests and refuses to process a CDD file that is missing from or
differs from the receipt.

- The historical `dgt-ortosat2023-rgb` WMS evidence is retained for provenance and v1 snapshot
  compatibility, but it is not part of catalog v2. The release basemap is an immutable derivative
  of original DGT Ortofotos 2025 GeoTIFF sheets: RGB bands 1–3, Lanczos reprojection, WebP quality
  95, with reviewed raw tiles at zooms 14–19, clipped to the reviewed 250 m acquisition area. The
  v2 imagery archive adds average-resampled zooms 8–13 while retaining every z14–19 coordinate and
  payload byte-for-byte.
- `dgt-lidar-portugal-continental-2024` supplies LAZ plus 0.5 m, 2 m, and 10 m DTM/DSM GeoTIFFs in
  PT-TM06/ETRS89 with Cascais heights. DGT CDD downloads are CC-BY 4.0, so acquired inputs and
  attributed derivatives may be analyzed, redistributed, and packaged offline. The current
  supported acquisition uses the pinned DGT CDD Downloader code through
  `scripts/acquire-dgt-cdd.py`, in chunks no larger than 180 km2 and with exact collection
  allowlisting; DGT has not published a supported automation API, so this remains a protected
  development-only workflow.

Run the credential-free upstream checks before every source review or release:

```sh
npm run validate:geospatial-upstreams -- \
  --manifest /absolute/rockdev/ops/geospatial/upstream-validation.dgt.json
```

The command performs bounded, no-redirect probes of the DGT availability/licence/metadata pages,
OGC collection, WMS capabilities, and one Arrábida JPEG map response. It emits response sizes and
SHA-256 evidence to standard output. It never authenticates to CDD.

`catalog.dgt-live.json` can be loaded directly through `ROCKDEV_MAP_CATALOG_FILE`. To reproduce it,
merge the DGT source into the reviewed immutable vector source:

```sh
npm run assemble:map-catalog -- \
  --base /absolute/rockdev/ops/geospatial/base-catalog.rockdev-portugal.json \
  --source /absolute/rockdev/ops/geospatial/map-source.dgt-ortosat2023.json \
  --catalog-version arrabida-dgt-2026-08-28 \
  --generated-at 2026-08-27T23:08:47.000Z \
  --output /absolute/catalog.json
```

The assembler refuses source-ID collisions and existing output files. The resulting catalog can
be loaded through `ROCKDEV_MAP_CATALOG_FILE` or embedded in a deployment manifest.

Acquire originals only in the protected development acquisition area. Credentials must be supplied
as an absolute, non-symlink, owner-only mode-0600 `DGT_CDD_CREDENTIAL_FILE`, mounted read-only into
the pinned acquisition container. Never put the credential in command arguments, logs, receipts,
images, catalogs, or repository files. Requests must use exact collection allowlists, at most
180 km² per chunk, one stream with five-second pacing, `.part` resumability, digest verification,
and atomic completion. If the provider does not uniquely expose original Ortofotos 2025 RGB+NIR
GeoTIFF sheets or complete 0.5 m DTM coverage, stop: do not build or modify the live release.

On a persistent operator host, keep the JSON credential as a root-owned mode-0600 encrypted
systemd credential outside the repository (the current host uses the canonical credential name
`/etc/credstore.encrypted/rockdev-dgt-cdd.json`, sealed with `host+tpm2`). Install the reviewed host
helpers without copying the credential into the repository:

```sh
sudo install -o root -g root -m 0755 \
  ops/geospatial/host/rockdev-dgt-cdd-with-credential \
  /usr/local/libexec/rockdev-dgt-cdd-with-credential
sudo install -o root -g root -m 0755 \
  ops/geospatial/host/rockdev-dgt-cdd-run \
  /usr/local/sbin/rockdev-dgt-cdd-run
```

Run future protected acquisition launchers through `sudo rockdev-dgt-cdd-run COMMAND ...`. The
root-managed runner asks systemd to decrypt the credential for a short-lived, unprivileged service.
The wrapped command receives only `DGT_CDD_CREDENTIAL_FILE`, pointing to an owner-only temporary
file on `/run`; it must mount that path read-only into the pinned acquisition container. Both the
temporary file and systemd credential directory are removed when the command finishes. Never print
the variable's contents, pass credential values as arguments, or copy the file to persistent
storage. This gives future CDD downloads a reusable authenticated path without placing plaintext in
persistent NVMe storage, the repository, container images, or logs.

The current host retains one recovery copy only on the LUKS-encrypted development disk. It is
`root:root` mode 0600 and is not the normal acquisition input; unprivileged Rockdev processes must
not be able to read it. This recovery copy exists solely to reseal the system credential after a
TPM or host-key replacement without asking the provider account owner for the credential again.

The acquisition output must remain on a healthy dedicated filesystem with at least 128 GiB free.
The wrapper caps payload writes at 16 MiB/s, durably syncs every 16 MiB, and fails immediately on
read-only, I/O, quota, or capacity errors instead of treating them as retryable network failures.
For the Seagate Basic USB device `0bc2:aa15` used by the current host, Linux must apply
`usb-storage.quirks=0bc2:aa15:u`: this disables UAS and its deep command queue for that device while
retaining ordinary single-command USB mass-storage operation. Confirm `ID_USB_DRIVER=usb-storage`,
queue depth 1, a passing SMART status, zero pending/offline-uncorrectable sectors, and a writable
non-emergency mount before acquisition. The host SMART daemon must monitor raw reallocation,
command-timeout, pending, and uncorrectable changes and run periodic self-tests.

Run the current-host preflight immediately before creating the acquisition container. It binds the
reviewed SMART counters, USB identity and quirk, queue bounds, mount source/options, free-space
floor, latest self-test, and recent kernel log into one fail-closed check:

```sh
npm run check:geospatial-storage -- \
  --path /srv/topomare-data/apps/rockdev-development/sources/dgt-cdd-arrabida-2026-08-29/files
```

The downloader archive is pinned by both commit and SHA-256. A typical protected invocation is:

```sh
/opt/geospatial/bin/python /workspace/scripts/acquire-dgt-cdd.py \
  --downloader /reviewed/downloader/dgtcd_downer.py \
  --downloader-archive /reviewed/downloader.tar.gz \
  --credential /run-secrets/dgt-cdd.json \
  --aoi /aoi/arrabida-acquisition-250m.geojson \
  --output /acquisition/files \
  --receipt /acquisition/receipt.json \
  --gdalinfo /opt/geospatial/bin/gdalinfo \
  --apply
```

The receipt contains stable provider item identifiers, sanitized collection URLs, dimensions,
CRS, byte lengths, and SHA-256 values. Signed object-store query strings and credentials are never
recorded.

Expand the reviewed receipt into the immutable build manifest without copying source data or
credential material:

```sh
npm run prepare:geospatial-build -- \
  --template /absolute/rockdev/ops/geospatial/build-manifest.arrabida-v2.example.json \
  --receipt /absolute/protected-acquisition/receipt.json \
  --output /absolute/protected-build/build-manifest.json
```

The preparer refuses an existing output and requires the receipt's exact reviewed size and digest.
The generated manifest lists all original imagery and DTM paths beneath `/input/dgt-cdd`; mount that
protected acquisition root read-only when running the image. Mount the regional archive, extracted
TIFF, OSM snapshot, and AOIs at their exact manifest paths. Set `TMPDIR` to a scoped build directory
on the protected development disk so large intermediate rasters never spill onto the system disk.

The four AOIs are immutable inputs. `park` is the reviewed ICNF PNA boundary. `land` starts with
the park/CAOP2025-mainland intersection and is further intersected with positive physical terrain
derived from the receipt-bound DGT 0.5 m DTM: maximum-resample to a 5 m EPSG:3763 grid, retain
elevations above 0.05 m, remove land components below 25 m², and retain enclosed water holes of at
least 100 m². This prevents administrative coast polygons that follow outer harbour works from
classifying marina or offshore water as terrestrial terrain. `acquisition` is the reviewed 250 m
buffer used to download complete edge coverage; it is not silently recomputed when the publication
mask is corrected. `terrainSupport` covers every regional/detail terrain tile needed at the
switching boundary. Record normalized GeoJSON bytes and upstream digests in the append-only source
review and acquisition evidence.

The historical catalog-v1 Arrábida release bindings are in
`map-sources.dgt-arrabida-lidar-2026-08-28.json`. They bind the DEM, slope, and contour sources to
the exact built byte lengths and SHA-256 values, the approved DGT review digest, and the zoom
ranges observed in the PMTiles headers. Assemble them with `catalog.dgt-live.json` only for the
matching protected artifact release:

```sh
npm run assemble:map-catalog -- \
  --base /absolute/rockdev/ops/geospatial/catalog.dgt-live.json \
  --source /absolute/rockdev/ops/geospatial/map-sources.dgt-arrabida-lidar-2026-08-28.json \
  --catalog-version arrabida-dgt-lidar-2026-08-28 \
  --generated-at REVIEWED_ISO_TIME \
  --output /absolute/protected-release/catalog.json
```

## Ortofotos z8–13 overview derivation

Run overview derivation only on a separate protected builder with the digest-pinned geospatial
image. If that builder is unavailable, stop. Never run this heavy operation on the production host.
Copy `imagery-overview-request.v2.example.json` to an owner-private release workspace, replace all
example identities with reviewed values, and keep the v1 input, MBTiles staging, v2 output, and
receipt on owner-private storage. Then run inside that image:

```sh
npm run derive:imagery-overviews -- \
  --request /absolute/owner-private/imagery-overview-request.json \
  --apply
```

The command verifies the v1 digest and PMTiles v3/WebP header, streams at most the configured tile
count into a mode-0600 MBTiles database, and asks the pinned GDAL `gdaladdo` to create only the
power-of-two average overviews for z13 through z8. It restores the raw z14–19 rows before invoking
the pinned PMTiles converter. Publication fails unless every zoom 8–19 is populated, archive bounds
are unchanged, all high-zoom coordinates and payloads match v1, and the requested sample of lower-
zoom WebP tiles fully decodes to 256×256 pixels. Existing output or receipt paths are never replaced.
The mode-0400 receipt binds the parent source release, builder image, executable digests and
versions, output digest, zoom inventory, and validation results. Keep both v1 and v2 archives.

## LNEG geology and visualization terrain

Acquire LNEG sheet 38-B manually into owner-private protected storage. Keep the original permission
evidence there and commit only its redacted, digest-bound `NON_COMMERCIAL` source review. Validate
the ZIP inventory, path safety, archive/member digests, JPG/JGW pairing, EPSG:3763 georeference, and
review digest before extracting or building. Then run the geology builder in the digest-pinned
geospatial image; its strict request binds the reviewed JPG/JGW, the source-manifest land AOI byte
size and SHA-256, executable paths, output, and new owner-private receipt:

```sh
npm run validate:lneg-38b-source -- --request /absolute/protected/lneg-validation-request.json
npm run build:lneg-geology -- --request /absolute/protected/lneg-geology-build-request.json
```

The builder clips valid sheet coverage to the reviewed land AOI, reprojects to EPSG:3857, emits
transparent 256 px PNG tiles, and chooses the first maximum zoom from 14–17 at least as fine as the
native pixel size. Existing output or receipt paths are never overwritten.

Build `arrabida-terrain-render-v2.pmtiles` from immutable raw DTM evidence. The current v2
request binds the native source, an optional raw fallback DTM (`fallbackSource: null` when native
coverage is complete), the output coverage and a verified `landMask` with exact byte size and
SHA-256. An existing Terrarium archive cannot serve as raw fallback because its original nodata
provenance is unavailable. Native and fallback DTMs must resolve every land cell; the build fails
on unresolved land nodata. Only cells outside the verified land geometry become sea-level zero.

The display derivative uses bilateral smoothing with spatial sigma 1 pixel, elevation range
sigma 1.5 m and radius 3 pixels. Cross-tile halos preserve seam continuity and sharp cliff edges.
All Terrarium pixels are opaque and finite. The builder derives z15 by averaging z16 elevations,
encodes at 1/256 m precision, and uses 1× terrain height. Hillshade is a separate map control.

```sh
npm run build:visualization-terrain -- \
  --request /absolute/protected/visualization-terrain-build-request.json
```

The v2 receipt binds every source/mask/output digest and the
`BILATERAL_SIGMA1_RANGE1_5_RADIUS3_TERRARIUM_V2` algorithm. Catalog generation independently
checks the native LiDAR and land-mask bindings against the source manifest. Analytical tools use
the native analytical sources.

For catalog v3, generate the deployment manifest from the unchanged source manifest plus the three
derivation receipts and place all ten public files in an owner-private build context using their
exact immutable names: Portugal vector, Ortofotos v2, physical trails, routing graph, regional DEM,
analytical detail DEM, slope, contours, LNEG geology, and visualization terrain. The
production release builder verifies every byte length and SHA-256 before embedding them in the
pinned `rockdev-map-acquisition` image. During closed-ingress bootstrap, the operator-profile
acquisition service exposes those image-backed bytes at
`https://rockdev.topomare.de/acquisition/*.pmtiles`; the steady web tier later proxies the same
internal-only service. The final `https://rockdev.topomare.de/maps/*.pmtiles` URLs remain backed by
the separate writable map-data volume and cannot bootstrap themselves. Run `map-data-init` only
after a bounded range probe at the acquisition URL returns the PMTiles header rather than the web
application's HTML fallback.

```sh
npm run prepare:geospatial-deployment:v3 -- \
  --source-manifest /absolute/protected-build/output/arrabida-source-manifest.json \
  --base-catalog /absolute/rockdev/ops/geospatial/base-catalog.rockdev-portugal.json \
  --portugal-archive /absolute/owner-private-geospatial-input/portugal.pmtiles \
  --artifact-root /absolute/protected-build/output \
  --aoi-root /absolute/protected-source/aoi/arrabida-2026-08-29 \
  --imagery-receipt /absolute/protected-release/arrabida-ortofotos-2025-v2.receipt.json \
  --geology-receipt /absolute/protected-release/arrabida-lneg-cgp50k-38b-v1.receipt.json \
  --terrain-receipt /absolute/protected-release/arrabida-terrain-render-v2.receipt.json \
  --catalog-version arrabida-dgt-ortofotos-lidar-trails-2026-09-02-v3 \
  --previous-catalog-version arrabida-dgt-ortofotos-lidar-trails-2026-08-30-v2 \
  --generated-at REVIEWED_ISO_TIME \
  --deployment-id REVIEWED_UUID \
  --output /absolute/protected-release/geospatial-deployment-manifest
```

The generator refuses an existing output, verifies all unchanged source artifacts, the derived
imagery, geology, visualization terrain, receipts, and reviewed Portugal archive byte-for-byte,
decodes the routing graph to bind its node and edge counts, and copies the exact reviewed AOI
geometry into catalog v3. It emits deployment manifest v3 with `NON_COMMERCIAL` usage, the complete
ten-artifact recovery inventory, previous catalog version, exact changed catalog/artifact IDs, and
all generalized derivation receipts. The legacy `prepare:geospatial-deployment` command continues
to read and emit deployment v1/v2 for historical recovery. Example manifests contain no deployable
digests.

## Reproducible artifact flow

The flow is:

1. Review each provider release, coverage polygon, license, offline/cache right, analysis right,
   redistribution right, and checksum. A source without affirmative reviewed rights is omitted.
2. Run `scripts/build-geospatial-artifacts.ts` against the original Ortofotos sheets, official
   MDT10m2024 base, 0.5 m DTM tiles, and one pinned Portugal OSM PBF. The base is normalized to
   0 m outside terrain and emitted at z8–14. The source-specific NoData values are `-9999` for
   MDT10m2024 and `-999` for the current CDD 0.5 m DTM release; both are converted to 0 before
   Terrarium encoding. The detail VRT places the base first and sanitized
   LiDAR last, then emits z14–18. Every Terrarium tile is decoded and scanned; a missing tile,
   wrong PNG dimensions, out-of-range height, former -9999 sentinel, or flat zero pit over the
   separately bound positive-terrain raster fails the build. Legitimate shoreline and vertical-
   datum crossings remain valid. Slope and contours derive only from original LiDAR.
   Before geometry export, the pinned Portugal snapshot is restricted by the wider, immutable
   `terrainSupport` polygon with Osmium's `complete_ways` strategy and relations disabled. Export
   uses a disk-backed node-location index, stops on incomplete geometry, and preserves numeric OSM
   way IDs. Trail extraction then admits only physical trails (`path`, `footway`, `track`,
   `bridleway`, `steps`, and explicitly unpaved minor roads); hiking-route relations and itineraries
   are never ingested. The separate access derivative retains every physical highway class except
   motorway/motorway-link and the reviewed non-physical set. Rockdev bounds-rejects and clips both
   derivatives against the exact land AOI. Private/prohibited trail geometry remains visible in red
   but is absent from the routing graph.
3. Create catalog v3/deployment v3 from the emitted SHA-256 inventory plus the imagery, geology,
   and visualization-terrain receipts. All ten hosted artifacts must match acquisition URL, file
   name, byte length, and digest exactly, and any LNEG deployment must be `NON_COMMERCIAL`.
4. Run `scripts/publish-geospatial-map-data.ts` through the production `map-data-init` operator.
   For a v2/v3 transition manifest it reuses unchanged files only if the current catalog bindings
   and safe filesystem metadata match exactly. The normal v3 upgrade therefore range-downloads and
   hashes only Ortofotos v2, geology, and visualization terrain. Any mismatch falls back to full digest verification. Legacy deployment
   manifests retain the full verification path. `catalog.json` is replaced atomically only after
   every required archive is present and verified.
5. Place the immutable source manifest, its bound private analysis COG and land AOI, model, label
   set, ACCESS_WAYS artifact, immutable generation profile, and a small v4 `.job.json` in the
   dedicated detector volume. The Rockdev-owned,
   network-isolated worker verifies the COG/AOI against that source manifest, derives and
   non-max-suppresses bounded 16×16 terrain patches itself, using anonymous disk-backed global
   arrays and bounded in-memory numerical tiles for park-scale grids. It scores them, submits the run only to the
   authenticated internal API, and writes an immutable receipt binding the generated candidate-set
   digest. Legacy v1–v3 jobs remain readable, but new generation uses v4 and
   `CLIFF_TOE_APRON_V1`; no external
   candidate document is required. An administrator must first approve the exact source release
   digest.
6. Eligible shadow runs self-activate only at 100 or more predicted holdout positives and at least
   75% precision. Field reviewers submit two independent immutable labels; disagreements require
   curator adjudication. Automatic runs suppress BUSTED/existing/nearer candidates within 250 m,
   create at most 100 `POTENTIAL_UNVISITED` sites per batch, and hold the remainder until an audited
   administrator continuation.

`deployment-manifest.example.json` is structural documentation. Its `example.test` acquisitions,
checksums, byte sizes, review digests, and opaque subject UUID must be replaced with reviewed
release evidence. Do not deploy the example values.

The runtime remains provider-neutral: adding or replacing imagery/LiDAR providers changes the
versioned catalog manifest, not application code. The public browser sees credential-free map
URLs only; provider acquisition credentials are restricted to the protected development boundary
described above and cannot be embedded in the catalog, repository, release inputs, or runtime.
