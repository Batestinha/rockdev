# Rockdev E2E repair candidate — 2026-09-25

Status: local repair candidate. No production Rockdev release has been made from this worktree.

The current local candidate images use source commit `04c4e21e5006bce7be43593f642efab2e17ae3c3` on `release/conciliate-20260924`. They have not been staged or released.

## Repairs

- Migration `214` replaces the topo status trigger with an unambiguous place binding. Migration `215` indexes acquisition states used by interactive readiness checks.
- Browser editor launch failures close the reserved tab and show a visible error.
- Protected media authorization reads object metadata and checks the on-disk object without hashing image bytes. Byte delivery still verifies the full digest. Gateway and API logs include the stage and latency; timeouts return a retryable 503.
- Browse uses keyset cursors while accepting previously issued offset cursors, bounds map-place work, and disables query JIT for its large union. Discovery coverage and acquisition readiness also avoid expensive JIT compilation and unnecessary national scans. Geology accepts numeric URL query parameters.
- Scanning registration skips invalid source geometry. Platform authorization logs stage latency while continuing to check grants on each write.
- Browser and database fixtures use workspace v11, offline sync v8, and current Browse and media contracts. The retired write routes remain fenced.

## Passing local gates

| Gate | Evidence |
| --- | --- |
| Build | `/tmp/rockdev-conciliate-build-20260925.log` |
| Full repository typecheck | `/tmp/rockdev-conciliate-final2-typecheck-20260925.log`: command exit 0 |
| Pinned unit and contract suite | `/tmp/rockdev-conciliate-final-npm-test-20260925.log`: API 392 passed, 5 skipped; web 237 passed; ML 25 passed, 1 skipped |
| Isolated PostGIS integration | `/tmp/rockdev-conciliate-final4-full-integration-20260925.log`: command exit 0; 44 test files passed, 2 skipped, plus 2 LNEG cleanup tests passed; disposable database removed |
| Native map publication | `/tmp/rockdev-map-publication-foreground-20260925.log` |
| Two-instance HTTP collaboration | Included in the full integration run: independent fields, same-field contention, stream replay, and revoked-grant rejection |
| Browse recovery | Chromium `/tmp/rockdev-browse-recovery-chromium-20260925g/run-w1abSo/report.json`, Firefox `/tmp/rockdev-browse-recovery-firefox-20260925g/run-2bG2r5/report.json`, Chromium mobile `/tmp/rockdev-browse-recovery-mobile-20260925g/run-S4UXNv/report.json`; 14 checks each, including a failed save retained after reload, with no uncaught browser errors |
| Workspace and discovery browser | `/tmp/rockdev-workspace-discovery-20260925s/browser-0BbQ7C/report.json` (49 checks); `/tmp/rockdev-discovery-visuals-20260925s/browser-UxyE0Z/report.json` (17 checks); `/tmp/rockdev-scanning-plan-browser-20260925/proof.json` (7 checks) |
| Map views and simulated Google 3D | `/tmp/rockdev-map-views-browser-20260925.log`: 27 checks, no external Google request |
| Browse and map timing | `/tmp/rockdev-browse-map-performance-20260925.json`: 20,000 synthetic boulders, 20 samples per read; p95 flat 754 ms, tree 787 ms, search 1,261 ms, viewport 482 ms; maximum 1,326 ms |
| Native Mergin CE version acceptance | `/tmp/rockdev-mergin-acceptance-20260925.json`: isolated exact-version push, stale push rejection, native changesets and deletion evidence |
| Local candidate container packaging | API `sha256:ac5fc574ccf420dbac32202e74a248c08a3da757f59361c6e8f19ae026019f7f`, web `sha256:da62f6e4b41839b0be4e26ffd9cdb1a6aefa73b1d21593327608f7e779e9c88b`, media gateway `sha256:f666f7a2d838aa11e6af8191f7fdc01f678a41ff5349fdba67ef89ff6e3790c4`; all label commit `3d58a76` and tree `88ebf6becd25f44f1e1a0b8edf81df0fa3b3e9aa`. Logs: `/tmp/rockdev-api-image-candidate-20260925.log`, `/tmp/rockdev-web-image-candidate-20260925.log`, `/tmp/rockdev-media-gateway-image-candidate-20260925.log` |

The earlier integration sweep skipped native map publication and Google 3D database admission. Native map publication passed separately. The Google 3D fixture now runs in the isolated integration runner; see below. The 20,000-boulder timing fixture is a local benchmark, not live production latency.

## Follow-up gates

- `/tmp/rockdev-conciliate-offline-v8d-20260925.log`: real two-instance HTTP/PostGIS v8 batch applies two independent fields, returns current and draft values for a stale field, rejects a revoked write, and obtains a fresh Platform grant decision for each operation. The browser's encrypted draft recovery was already covered by the v11/v8 web tests.
- `/tmp/rockdev-conciliate-native-lease-20260925.log`: real Rockdev `launchEditor` writes the lease and presentation, replays the same launch, blocks a second editor, and exercises Done, connected activity, and disconnect reconciliation against PostGIS. This fixture simulates the native socket snapshot and does not prove a live Drawpile server save.
- Those fixtures exposed and fixed a strict-target error on field lease DELETE, a PostgreSQL type conflict when Done queued a revision, and an unhandled malformed JSON body that had returned 500. The latter now returns 400.
- `/tmp/rockdev-conciliate-followup-typecheck2-20260925.log` and `/tmp/rockdev-conciliate-followup-api-test-20260925.log`: API typecheck passes; 392 unit and contract tests pass, 5 remain skipped.
- `/tmp/rockdev-map-firefox-final-20260925/report.json`: Firefox MapLibre viewport, zoom, layer visibility, and marker-refresh journey with a trace and screenshot. It uses local map data and makes no external map request.
- `/tmp/rockdev-conciliate-google3d-20260925.log`: all four shared Google 3D admission tests pass in the isolated runner, including 160 simultaneous starts across two service instances. The disposable PostGIS project is removed afterward.
- `/tmp/rockdev-conciliate-final5-full-integration-20260925.log`: the full isolated runner passes 45 fixture files, skips only native map publication (already passed separately), and passes both cleanup tests. This run preceded the new v6 echo fixture below.
- `/tmp/rockdev-conciliate-v6-echo3-20260925.log`: v6 projection echo under the Mergin worker database role rejects a mismatched native marker, then retains a verified receipt, advances the project cursor, and creates no second Rockdev field edit. The native evidence is simulated; live Mergin publication remains open.
- The Browse browser fixture now disconnects its actual browser network after a failed field save, edits the unsaved draft during the outage, reconnects, reloads, and verifies the retained value. Chromium `/tmp/rockdev-browse-real-disconnect-chromium-20260925/run-rWC41t/report.json`, Firefox `/tmp/rockdev-browse-real-disconnect-firefox-20260925/run-xzKsEX/report.json`, and Chromium mobile `/tmp/rockdev-browse-real-disconnect-mobile-20260925/run-ys9YFV/report.json` each pass 15 checks with no uncaught browser error. Renderer crash recovery remains unverified.
- The current API, web, and media gateway images were rebuilt sequentially on Fedora from commit `04c4e21` and tree `79f147152f74b805cdca695552832e07bdfeadaa`. Their local image IDs are API `sha256:7313e0c17e72fa052527f2d3852fc8e0cb0b2d63b1d2fd57b74912d74c16ef5c`, web `sha256:28d209d88bc32ca85937d45677cafaec3a11ec1ae7232b9fd2740e39060c4380`, and media gateway `sha256:c08485458698f0ac898cd62e56f5fdf1b7b88f451f51ecf981ab6b62bf46838a`. All three image labels match the commit and tree. Logs: `/tmp/rockdev-api-image-followup-20260925.log`, `/tmp/rockdev-web-image-followup-20260925.log`, `/tmp/rockdev-media-gateway-image-followup-20260925.log`. The web image served `/` and its built JavaScript asset with HTTP 200 through a disposable loopback container; that container was removed.

## Release gates still open

- Run candidate and staged Drawpile gates with a real synthetic Rockdev launch, protected photo verification, native editor lease, drawing save, revision, and preview refresh. The older local diagnostic Drawpile fixture uses simulated launch records and does not satisfy this gate.
- Complete the combined Rockdev v6 projection receipt and echo against a live isolated Mergin version. The PostGIS echo path and native Mergin version acceptance pass separately; their combined boundary is still open.
- Complete the remaining role-visible viewer/operator/admin, provider-failure, and crashed-tab checks in the isolated environment. The v8 HTTP sync and encrypted draft tests pass; a full browser disconnection and crash journey remains open. The Firefox Map pass is narrow and uses local 2D map data.
- Release the API, web, and media gateway changes as immutable images from main only after the gates pass. Then perform the read-only production readiness, dependency latency, error-rate, projection-receipt, and host-pressure checks. The two-operator production smoke test is waived.

Rockdev has not started image transfer, deployment, or other strongsidecar work while the concurrent assistant proposals and polls session's resource window is unknown. Local PostGIS work used a 1 GiB / 1 CPU cap and loopback access.

## Connected release follow-up, 2026-09-25

The operator confirmed there is no saved offline work. The browser now hides offline setup, the offline unlock fallback, map pack controls, and offline queue entry points. New v8 queue creation is rejected in the browser; the server v8 sync contract and old browser storage format remain in source. A failed Platform session check shows a connection-required screen with Retry.

Collaborative place names and problem fields now write each draft to a separate AES-GCM encrypted IndexedDB journal bound to the signed-in actor, record, and field. The nonextractable browser key is stored by IndexedDB. A field write waits for the draft transaction to commit; an acknowledgement only clears the matching mutation. Restored drafts require a fresh lease and revision check. Storage failures and stale values remain visible. Lease-release failures after a network outage no longer cause an unhandled browser rejection.

| Gate | Evidence |
| --- | --- |
| Connected draft store | `apps/rockdev-web/test/connected-draft-store.test.ts`: encrypted bytes, nonextractable key, module-restart recovery, account isolation, and old-ack safety passed. |
| Actual editor process crash | Chromium `/tmp/rockdev-connected-draft-crash-20260925/chromium-EIABjj/report.json` and Firefox `/tmp/rockdev-connected-draft-crash-20260925/firefox-foXggS/report.json`: browser process killed with SIGKILL after the editor confirmed durable storage; same-profile restart restored the field, a fresh lease saved it once, and the acknowledged draft cleared. No browser exception. |
| Browse failure and reconnect | Chromium `/tmp/rockdev-connected-browser-20260925/run-ntoTbg/report.json`, Firefox `/tmp/rockdev-connected-browser-20260925/run-nGyGb0/report.json`, mobile Chromium `/tmp/rockdev-connected-browser-20260925/run-snIcfl/report.json`: 15 checks per run; protected draft retained through a real network outage and reload, no uncaught browser error. |
| Connected workspace and discovery | `/tmp/rockdev-connected-workspace-20260925/browser-CWrXz1/report.json` smoke and `/tmp/rockdev-connected-workspace-20260925/browser-NJpXb3/report.json` full run passed, including retired offline UI assertion. |
| Web test, typecheck, production bundle | 238 tests in 57 files, web typecheck, and Vite production build passed. |
| Pinned Mergin native version | `/tmp/rockdev-mergin-connected-20260925.json` passed against the exact CE image with disposable services, native GeoPackage changesets, stale push rejection, and source deletion evidence. |

The combined native v6 service projection receipt/echo and exact-image Drawpile candidate/staged gate remain open. No Rockdev production release or strongsidecar write has occurred.
