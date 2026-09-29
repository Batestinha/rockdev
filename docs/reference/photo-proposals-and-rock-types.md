# Photo proposals and rock-type shading

Propose offers **From coordinates** and **From geotagged photo**. Photo proposals
require Boulder and protected-photo grants. JPEG, PNG and WebP GPS metadata is
read on the device in a bounded worker. The original file stays in the existing
protected photo queue. GPS is the camera position and must be reviewed; coordinate
edits make the position source MANUAL. Importing into a draft preserves its name,
notes and position until the user chooses **Use photo coordinates**. Missing or
invalid GPS leaves the photograph attached for manual or map-picked positioning.
The physical feature can be Boulder or Short cliff.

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

Live packets and worker jobs have size, vertex, dictionary, concurrency and
queue bounds. A failed fine provider is an error, rather than evidence of absent
coverage. Neighbouring detail tiles share zoom-11 source windows; only one
three-scale window opens at a time, and each output tile retains its own coverage
and unit index. Workers reuse the unit index when filters change. Existing v7 saved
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

Release Platform's catalogue permission first. Build Rockdev off host from the
reviewed commit, retain every unchanged native/service image by digest, and use
the coordinated signed release procedure. The API and web source identity must
match: initially pair the API with `web-qualification`, which keeps the existing
field UI flag false. Photo proposals and rock shading share that flag. Qualify
the enabled `web` target through the candidate static proxy against real public
APIs, then replace the qualification image with that exact tested digest. Keep scanning pauses and
existing evidence intact. This feature adds no database migration.

Persistent Drawpile sessions count towards its server capacity even after a
place is archived. The signed agent sets a bounded minimum of 128 sessions on
startup (`ROCKDEV_DRAWPILE_SESSION_COUNT_LIMIT`, 25–256), preserves a higher
existing limit, and verifies the setting through the private service account.
It keeps all sessions and histories; concurrent command execution stays bounded.
