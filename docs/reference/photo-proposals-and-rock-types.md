# Photo proposals and rock-type shading

Desktop and mobile Propose offer **From coordinates** and **From geotagged photo**;
the mobile floating button opens a compact action menu. Map context actions also
offer **Propose a place here**. Each entry has its own location guidance and keeps
the same draft and Create action. Only the photo entry displays the GPS photo
selector. Ordinary attachments are available to every Boulder draft and never
change its position. Photo proposals
require Boulder and protected-photo grants. JPEG, PNG and WebP GPS metadata is
read on the device in a bounded worker. The original file stays in the existing
protected photo queue. GPS is the camera position and must be reviewed; coordinate
edits make the position source MANUAL. Importing into a draft preserves its name,
notes and position until the user chooses **Use photo coordinates**. Missing or
invalid GPS leaves the photograph attached for manual or map-picked positioning.
New physical-place proposals use Boulder. Earlier short-cliff subtypes remain in
retained records, with the current boulder symbol and their original evidence.
The photo proposal panel offers **Choose geotagged photo** or **Replace
geotagged photo**. Replacement removes only the previous proposal photo and
preserves other attachments and form fields. The new GPS position requires the
same explicit choice; cancellation or a rejected file leaves the draft intact.

All Rockdev web photo inputs share library selection, mobile rear-camera capture,
and desktop drag and drop. Attachments accept several files; location photos and
saved-photo replacements accept one. Acquisition retains original file bytes and
uses the existing validation, upload and replacement handlers. Camera capture does
not imply embedded GPS: an untagged photo uses the same manual/map fallback.
User-facing coordinate fields and pairs use latitude first; map/API geometry
remains longitude first. The Map and List views retain their existing saved URLs.

Offline capture uses the existing account-scoped encrypted store and v9 journal:
PHOTO_ADD depends on BOULDER_CREATE and references its local place identity.
Captures can be outside saved areas. Existing permit, storage, upload, retry and
conflict rules still apply.

**Map & layers → Raster maps → Rock types** contains searchable, tri-state
checkboxes within the existing 236 px control. Parent selection includes every
descendant, including descendants hidden by search. Selected types are combined
with OR. The hierarchy places andesite under Volcanic and quartzite under
Metamorphic; Plutonic and Subvolcanic have their own branches. Filters change
shading only. They do not alter places, scan candidates or LiDAR processing.

The read-only indexed tile contract is
`GET /v1/rockdev/geology/rock-types/tiles/:z/:x/:y` (zooms 8–15, overzoomed thereafter).
Platform admits existing Rockdev viewers. LNEG mapped polygons resolve
1:50,000, then 1:200,000, then 1:1,000,000 coverage **before** type filtering.
An unchecked fine unit never reveals a matching coarse unit underneath.
Mixed units retain their constituents and use stripes. Source inspection uses
the same indexed pixels and states the original scale and mapped lithology;
zooming does not improve geological accuracy.

Production reads tiles, right-click context and outlines from a retained,
versioned SQLite dataset. An off-host build acquires the complete official
inventories at all three scales, retains the original pages and their checksums,
proves a sparse polygon cover and compiles every tile at zooms 8–15. A missing
required tile blocks publication. Uncovered cells return an empty index.
No public LNEG query runs during these browsing reads. The catalog's dataset
revision pins tile and context requests; changing filters reuses the unit index.
Packets, worker jobs and caches have size, vertex, dictionary, concurrency and
queue bounds. Existing v7 saved
areas provide the full frozen polygons and labels locally; shading is clipped
to the saved extent. No map-pack, workspace or journal version changes are needed.
Older packs without retained LNEG polygons cannot supply this overlay.

Rock shading remains a 2D feature. Native Google 3D browsing is retained; 3D
geology overlays are deferred.

## Verification and release

Focused tests cover TIFF endianness, GPS containers, malformed metadata, manual
coordinate changes, parent selection, bilingual rock matching, holes,
overlapping units, finest-scale precedence and authorization before provider
reads. Run the real workspace and workers with:

```sh
node --import tsx scripts/tests/proposals-rocks-browser.mjs
```

For the photo UI alone, set `ROCKDEV_BROWSER_PHOTOS_ONLY=1` on that command.
`node apps/rockdev-web/test/photo-sources-browser.mjs` checks desktop/mobile
selection, drop cardinality, disabled states, cancellation, original bytes,
proposal-menu touch targets and dismissal, and Portuguese labels. The offline
photo and replacement browser journeys also exercise the shared picker through
encrypted capture, redraw, confirmation and
upload recovery. Browser tests verify the rear-camera input binding; opening a
device's native camera and its GPS settings still requires a physical-device check.

The journey uses synthetic accounts and services in Chromium, Firefox and a
mobile Chromium viewport. It verifies original upload bytes, lost completion
acknowledgements, retained drafts, Short cliffs, native raster pixels, unchanged
camera/frame, cached filtering, frozen-source inspection, encrypted v9
dependencies, account isolation and a cold restart with networking disabled.
Browser qualification does not substitute for public-stack role journeys.
Both image build paths compile with production NODE_ENV after installing build
dependencies. `verify-web-release.mjs` rejects development React entries and
missing native shell registration in the compiled bytes. Live enrollment waits
for actual service-worker control before any network-disabled restart.
The live offline suite accepts `--rock-types true` to inspect frozen mapped units
after a network-disabled cold reload. The conflict journey accepts
`--geotagged-photo true` with the labeled GPS fixture to verify photo import,
restart and protected-original replay with no saved areas.

The existing Platform permissions and public read contracts are preserved.
Build Rockdev off host from the reviewed commit, retain unchanged native/service
images by digest, and use the coordinated signed release procedure. Migration
231 adds append-only geology releases and activations in `rockdev`. Install and
verify the complete data image through the one-time owner boundary before
activating the application images. Keep scanning pauses and existing evidence
intact. See [the geology data release procedure](../../ops/production/geology-data-release.md).

Persistent Drawpile sessions count towards its server capacity even after a
place is archived. The signed agent sets a bounded minimum of 128 sessions on
startup (`ROCKDEV_DRAWPILE_SESSION_COUNT_LIMIT`, 25–256), preserves a higher
existing limit, and verifies the setting through the private service account.
It keeps all sessions and histories; concurrent command execution stays bounded.
