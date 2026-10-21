# Deployed feature end-to-end checks

The 21 October 2026 coverage audit matched both `strongsidecar` web/API image
revision labels and `/opt/topomare/rockdev/current/.topomare-source.json` to
`4d48df822ff00e1445c13a7ed8898575384651e8`. The source tree was
`51fc6eb1c04586bd7cc804385f67dab29bdb8ad0`.

The recent candidate-import and search-area changes had service/contract/unit
tests, but no repeatable production-App browser-to-database journeys. The
blocked-storage startup regression already had a browser script, but the UI
qualification workflow did not invoke it. The queue-resume browser check still
targeted the removed Notifications menu; it now follows the deployed Activity
menu into Discovery and verifies the persisted queue state.

## Coverage

`scripts/ui-qualification/deployed-feature-checks.mjs` adds these journeys to
the existing `real-api.mjs` gate:

| Journey | Observable outcome |
| --- | --- |
| Create a circular scouting area | The chosen radius reaches the registered API and produces the expected PostGIS footprint and center. |
| Resize and reload | Draft editing does not write; saving updates geometry and aggregate revisions, retains immutable history, and survives reload. Replaying the same command adds no revision. |
| Concurrent radius edit | A stale form receives a conflict, preserves its draft, and cannot overwrite the newer geometry. Reload reads the committed radius. |
| Viewer access | The editor is absent and a direct mutation is rejected without changing geometry. |
| Imported candidate contracts | Co-located OSM/espeleoPT records share one marker, current details retain both sources, and earlier clients cannot silently read the expanded contract. Area footprints are included when requested. |
| Source records and photographs | A nonwinning cave source still supplies its published fields, rendered photos and attribution through the authorized candidate URL. Unlisted photos are rejected without an upstream fetch. |
| Larger source image viewer | Keyboard activation opens the image; zoom, next image, attribution and Escape work. |
| Review a cave into a place | Browser review persists a boulder through reload, keeps both source records, does not copy external photographs into protected media, and does not create scanner training examples. |
| Source outage | Stored imported details and review controls remain usable when the external source fails. |
| Review a mapped area as Busted | Review retains the imported polygon, the radius editor cannot replace it with a circle, and the busted-area filter requests hidden areas explicitly. |
| Manage a discovery source | Upload GeoJSON, stage a preview, explicitly activate, filter opportunities by source, open LiDAR scanning, and disable the source through registered APIs. |
| Read-only source access | Viewer accounts can read sources; administrative controls are absent and direct changes are denied. |
| Independent List loading | Saved rows render while the real HTTP proxy holds the discovery request, then opportunities finish loading when released. |

The focused runner also includes the corrected Activity journey: a paused
queue appears under Needs attention, Open Discovery navigates without changing
the queue, and Resume queue persists across reload through the current API.

The UI qualification workflow runs these alongside the existing real-API tests
in Chromium, Firefox and WebKit at desktop and phone viewports. It also runs
`startup-storage-browser.mjs` in all three engines with storage available,
property access denied, and methods denied, including page reload.

## Run the focused suite

From the repository root, install the locked dependencies and browser binaries,
then build the actual production entry:

```sh
npm ci --no-audit --no-fund
npx playwright-core install --with-deps chromium firefox webkit
npm run build:backend-test-dependencies
npm --workspace @topomare/rockdev-web-ui run build
VITE_ROCKDEV_SHARED_APPROACHES_ENABLED=true \
VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED=true \
VITE_ROCKDEV_OFFLINE_FIELD_ENABLED=true \
  npm --workspace @topomare/rockdev-web run build

ROCKDEV_TEST_CONTAINER_ENGINE=docker npm run test:deployed-e2e -- \
  "$PWD/apps/rockdev-web/dist" "$PWD/deployed-e2e-evidence"
```

Use the host's guarded build wrapper where required by its resource policy.
The evidence directory must not already exist. The runner defaults to Podman;
Docker is selected above. `UI_QUAL_DATABASE_PORT` selects a free loopback port
(default 55488). `UI_QUAL_ENGINES=chromium` or `UI_QUAL_WIDTHS=390` narrows a local
diagnostic run; the CI matrix remains complete. For one engine, an installed
browser can be selected with `ROCKDEV_BROWSER_EXECUTABLE`.

The runner uses a disposable, memory-limited PostGIS container with all current
migrations, the real Fastify routes, AccessService and the `rockdev_api` role.
Platform identity/grants, raster pixels, historical bootstrap state and the
external cave website are synthetic. No production database, account, cave
website or OSM service is required. Browser traffic is confined to the fixture;
the cave upstream substitute rejects unexpected outbound destinations.

Screenshots, traces, request outcomes and database cleanup receipts are written
to the requested evidence directory. The runner removes its temporary database
credentials, container and scratch directory. A failed cleanup retains its exact
receipt for recovery. Remove the evidence directory after review; the build and
installed dependencies remain owned by the caller.

## Initial validation, 21 October 2026

All ten journey cases passed at both viewport sizes in Chromium and Firefox.
WebKit also completed the journey assertions, but its first full phone run
reported React error 185 immediately after saving an imported cave. The stack
entered Ant Design's Typography measurement code; the root cause remains
unresolved. Targeted and full phone repeats were clean. This is an intermittent
runtime failure, not a fully clean WebKit qualification: page and DOM errors still fail the gate,
and reports now identify the active step when an error occurs. No error was
added to the reload-diagnostic allowlist.

All nine startup/storage combinations passed across the three engines. The
20 focused radius, source-photo, area-selection and map-loading unit tests and
four browser-navigation diagnostic tests also passed. This validation does not
claim that the complete repository test suite was run.

These cases establish the listed UI/API/persistence behavior. They do not
qualify live Platform grants, upstream data freshness, native Drawpile label
placement, service-worker recovery (covered by its existing browser gate), or
device performance.
