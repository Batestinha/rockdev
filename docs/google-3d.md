# DGT 2D and optional Google 3D

Legacy rollback documentation. See [Cesium ion 3D](cesium-ion-3d.md) for the active
renderer and `npm run test:cesium-map-regressions` for current browser acceptance.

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
`/v1/rockdev/maps/google-3d/starts` reserves an allowance before releasing the
runtime key to the browser, before any SDK request or map construction.
PostgreSQL serializes reservations across API instances and
retains them through restarts. Failed or abandoned starts still count. There are
no automatic reservation retries or refunds. Unused allowances are not retained
while a view is hidden. Reusing an existing map needs no further allowance.

If the database, API or authorization is unavailable, or either limit is reached,
no new Google map is created and the workspace returns to DGT 2D. API denial
identifies the exhausted period and its UTC reset time. Existing maps remain usable.

The read-only `configuration?version=2` response includes the current allowance
without consuming a start or leasing a credential. The map toggle stays disabled
until the check succeeds, and is disabled with a reset-time explanation when the
allowance is exhausted. A last-slot race is still decided atomically by `starts`:
its denial immediately disables the toggle and supersedes older in-flight
availability responses. An already-admitted retained map remains usable, but its
admission cannot authorize a new frame after a credential/selection change.
The original configuration response remains compatible with already-open tabs.

An exhausted account fallback chain is a different error, not proof of a quota
failure. Neither a loading indicator nor a brief visible frame establishes that
Google billed a map load; provider usage records are needed for that conclusion.

These are application admission limits, **not a Google-enforced billing cap**.
The browser key is public and its direct use can bypass Rockdev's accounting.
Keep website and API restrictions in place. Other projects on the billing account
may share the allowance. Budget alerts do not automatically stop charges.

## Runtime provider accounts

Google keys are runtime provider accounts, not frontend build inputs. Rockdev
administrators manage them under **Administration → Provider accounts → Google
Maps 3D**. They can add multiple Google Cloud projects, rotate a key, enable or
disable an account, order the pool and optionally choose a preferred account.
Changing the pool does not rebuild or redeploy Rockdev. An open workspace notices
the new selection revision and replaces only its isolated Google map frame; its
2D map, selected place and draft state stay mounted.

Platform encrypts the credentials and returns only short-lived, account-bound
leases to the Rockdev API. The API admits a map start before delivering a key to
the browser. Each attempted account gets a new same-origin frame because the Maps
JavaScript SDK can only be loaded once per window. Rockdev tries the preferred
account first and then each remaining enabled account in configured order when a
browser reports an invalid key, a quota failure or an unknown SDK failure. It
never loops back to an account during the same start. Browser observations are
shown to administrators but do not automatically disable an account.

Complete these operator checks before initially provisioning or changing a key:

1. Create a dedicated Google Cloud project and enable Maps JavaScript API.
   Use native Maps JavaScript 3D, not the raw Photorealistic 3D Tiles API.
2. Create a browser key restricted to Maps JavaScript API and the actual Rockdev
   HTTPS origins. Use a separate restricted development key if needed.
3. Apply the Google load-allowance and runtime-provider migrations and deploy the
   Platform provider broker plus the Rockdev API that enforces the shared limits.
4. Verify current pricing/free allowance and that other projects on the billing
   account do not consume the reserved allowance. The current 5,000 monthly free
   loads leave headroom over the 4,500 application allowance. Usage and billing
   attribution must be confirmed in the actual project; the frontend cannot
   guarantee zero cost. Set alerts as an additional notification.
5. In Rockdev Administration, add the project ID and restricted browser key,
   enable the account, test it, and set its order or preference. Never commit a
   real key. The production release verifier rejects Google API-key literals in
   the compiled web assets.
6. Build/stage the immutable web image through the existing release process; no
   key is passed to that build.
   Perform one bounded Firefox and Chromium smoke check around Sesimbra, then
   check Google metrics for load count and the correct SKU. Confirm repeated
   2D/3D and Work/Admin switches reuse the same instance.

Google authentication, initialization, network and quota failures, return to 2D with an explanation. Active script loading and admission have a
20-second timeout; the first scene gets a separate 30-second timeout after the
map is attached. A normal streamed scene must not lose its rendering time to
script loading.
Fallback is a single bounded pass over the enabled account pool. After correcting
a failure, explicitly choose 3D again. Missing photogrammetry coverage remains Google's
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
