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

## Usage controls

The Google project `rockdev-508810` reports its daily 3D quota as unlimited and
not adjustable in both the IAM and Maps quota consoles (2026-09-16). Do not mark
the provider quota verified for this project.

Rockdev instead admits at most **150 new map starts per UTC day and 4,500 per UTC
month**, across all users and tabs. The authenticated, CSRF-protected POST endpoint
`/v1/rockdev/maps/google-3d/loads` reserves an allowance immediately before a map
is constructed. PostgreSQL serializes reservations across API instances and
retains them through restarts. Failed or abandoned starts still count. There are
no automatic reservation retries or refunds. Unused allowances are not retained
while a view is hidden. Reusing an existing map needs no further allowance.

If the database, API or authorization is unavailable, or either limit is reached,
no new Google map is created and the workspace returns to DGT 2D. API denial
identifies the exhausted period and its UTC reset time. Existing maps remain usable.

These are application admission limits, **not a Google-enforced billing cap**.
The browser key is public and its direct use can bypass Rockdev's accounting.
Keep website and API restrictions in place. Other projects on the billing account
may share the allowance. Budget alerts do not automatically stop charges.

## Activation

Complete these operator checks before supplying the optional build inputs:

1. Create a dedicated Google Cloud project and enable Maps JavaScript API.
   Use native Maps JavaScript 3D, not the raw Photorealistic 3D Tiles API.
2. Create a browser key restricted to Maps JavaScript API and the actual Rockdev
   HTTPS origins. Use a separate restricted development key if needed.
3. Apply migration `111_google_3d_load_allowances.sql` and deploy the API that
   enforces the shared limits. Select `VITE_ROCKDEV_GOOGLE_MAPS_USAGE_CONTROL=ROCKDEV_LIMIT`
   to use this design. Keep `VITE_ROCKDEV_GOOGLE_MAPS_QUOTA_VERIFIED=false` unless
   an applicable provider daily limit has actually been configured and verified.
4. Verify current pricing/free allowance and that other projects on the billing
   account do not consume the reserved allowance. The current 5,000 monthly free
   loads leave headroom over the 4,500 application allowance. Usage and billing
   attribution must be confirmed in the actual project; the frontend cannot
   guarantee zero cost. Set alerts as an additional notification.
5. Supply the optional **build-time** inputs to the web image:
   `VITE_ROCKDEV_GOOGLE_MAPS_API_KEY` and
   `VITE_ROCKDEV_GOOGLE_MAPS_USAGE_CONTROL=ROCKDEV_LIMIT`.
   A genuinely verified provider quota remains supported with the older
   `VITE_ROCKDEV_GOOGLE_MAPS_QUOTA_VERIFIED=true` input; the application admission
   check still applies. Omitting a key or either activation mode keeps the switch
   disabled. Never commit a real key.
6. Build/stage the immutable web image through the existing release process.
   Perform one bounded Firefox and Chromium smoke check around Sesimbra, then
   check Google metrics for load count and the correct SKU. Confirm repeated
   2D/3D and Work/Admin switches reuse the same instance.

Google authentication, initialization, network and quota failures, return to 2D with an explanation. Active script loading and admission have a
20-second timeout; the first scene gets a separate 30-second timeout after the
map is attached. A normal streamed scene must not lose its rendering time to
script loading.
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
