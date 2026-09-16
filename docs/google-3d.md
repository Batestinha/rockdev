# DGT 2D and optional Google 3D

Every new workspace starts with flat DGT Ortofotos Portugal. MapLibre remains
responsible for drawing, coordinate picking, routing, measurements and offline
maps. It cannot be pitched in 2D and does not display estimated building blocks.
Alternative basemaps, vector coverage fallback and independent overlays remain.

Google 3D is an optional browsing view using the Maps JavaScript `maps3d` library
on the quarterly channel. Nothing contacts Google until the user enables 3D.
Places and discovery candidates use Rockdev selection and presentation; updates
reuse existing native markers. Google supplies its own imagery, terrain, labels
and attribution. DGT attribution and overlay controls belong to the 2D view.

Both renderers remain mounted through view and Work/Admin changes. The Google
map is created at most once in that workspace, then released on logout or page
teardown. The center and approximate scale follow the active view; first entry
uses a 55-degree tilt. A map load is a map initialization, not each pan, zoom or
Rockdev marker update. Full reloads/new tabs/new sessions can create new loads.
Drawing, navigation and picking switch to 2D and prevent entry to 3D while active.
The two views share the existing bounded, debounced viewport API; Google's
`bounds` property restricts the camera and is never used as the visible extent.

## Activation (currently disabled)

There is no Google project or browser key configured for this release. Keep 3D
disabled until the following operator checks are complete:

1. Create a dedicated Google Cloud project and enable Maps JavaScript API.
   Use native Maps JavaScript 3D, not the raw Photorealistic 3D Tiles API.
2. Create a browser key restricted to Maps JavaScript API and the actual Rockdev
   HTTPS origins. Use a separate restricted development key if needed.
3. In Google Cloud, verify and set a **provider-enforced ceiling of 150 native
   3D map loads per day**. Verify which quota actually meters the Immersive Maps
   SKU. A request-per-minute quota or billing alert is not a daily load ceiling.
   If no applicable daily ceiling is available, leave 3D disabled and revisit
   the cost-control design before enabling it.
4. Verify current pricing/free allowance and that other projects on the billing
   account do not consume the reserved allowance. The planned 5,000 monthly free
   loads leave 350 headroom over 150 × 31 = 4,650. Quota enforcement and billing
   attribution must be confirmed in the actual project; the frontend cannot
   guarantee zero cost. Set alerts as an additional notification.
5. Supply both optional **build-time** inputs to the web image:
   `VITE_ROCKDEV_GOOGLE_MAPS_API_KEY` and
   `VITE_ROCKDEV_GOOGLE_MAPS_QUOTA_VERIFIED=true`.
   The latter records operator verification, not a browser-enforced quota.
   Omitting either keeps the switch disabled. Never commit a real key.
6. Build/stage the immutable web image through the existing release process.
   Perform one bounded Firefox and Chromium smoke check around Sesimbra, then
   check Google metrics for load count and the correct SKU. Confirm repeated
   2D/3D and Work/Admin switches reuse the same instance.

Google authentication, initialization, network and quota failures, including a
20-second active initialization timeout, return to 2D with an explanation.
There is no automatic retry loop. After correcting a failure, reload the page
and explicitly choose 3D again. Missing photogrammetry coverage remains Google's
native rendering; it does not enable MapLibre terrain or estimated extrusions.
Google requests are not registered with Rockdev's service worker or map-pack
cache. No Google imagery or terrain is stored in offline packs.

References: [3D API](https://developers.google.com/maps/documentation/javascript/reference/3d-map),
[version channels](https://developers.google.com/maps/documentation/javascript/versions),
[usage and billing](https://developers.google.com/maps/documentation/javascript/usage-and-billing),
[cost controls](https://developers.google.com/maps/billing-and-pricing/manage-costs).

## Verification

Run `node scripts/tests/map-views-browser.mjs` from the repository root for the
isolated Chromium check (set `ROCKDEV_TEST_CHROMIUM` if its path differs). It uses
real React and MapLibre with a fake Google SDK and blocks external requests.
It covers lazy initialization, turning off during loading, marker updates and
selection, camera handoff, hidden tabs, editing, failure fallback and teardown.
The frontend Vitest suite tests camera bounds, default basemap selection and
initialization timeout/authentication failure behavior without live accounts.
