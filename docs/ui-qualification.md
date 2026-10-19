# RockDev UI requalification — 17 October 2026

**Verdict: the current UI is not qualified for a modernization release.** Active stale wiring remains, the frontend regression gate is not green, and repeatable accessibility and localization defects affect ordinary work. The prior backend qualification remains useful, but it does not establish UI correctness, live deployment equivalence or usability.

This is the historical assessment. Subsequent product repairs and their new verification evidence are recorded in [the 18 October repair report](ui-repairs.md), followed by [exploration improvements](ui-navigation.md) and [UI modernization](ui-modernization.md).

This implements the assessment phase: source/API inventory, production-entry browser inspection, isolated real-API journeys, test triage, capability preservation and a prioritized modernization roadmap. Product fixes and deployment are a subsequent phase. Existing product edits from the earlier backend/approach work were preserved.

## Evidence and scope

- [Machine-readable qualification receipt](evidence/ui-qualification-20261017/qualification.json): results, limitations and cleanup receipt.
- [Source baseline](evidence/ui-qualification-20261017/baseline.json): branch, commit, dirty tree and source hashes. The assessed branch is `test/backend-qualification-20261017`, based on `7a98ab4d5cc6dfb57df264947cf92f44d587fd00`; the dirty source hashes identify the actual input.
- [Inventory](evidence/ui-qualification-20261017/inventory.json): 510 registered HTTP routes, 371 frontend/shared modules, 333 import-reachable modules, 754 reachable JSX handler sites, 170 URL references.
- Capability matrix ([CSV](evidence/ui-qualification-20261017/capabilities.csv), [JSON with individual source sites](evidence/ui-qualification-20261017/capabilities.json)): all 754 handler sites assigned to 29 groups, with evidence and a validation gap for each. This is **not** a claim that 754 controls were clicked, nor a count of all dynamic DOM controls.
- [Wiring review](evidence/ui-qualification-20261017/wiring-review.json): disposition of every unmatched static URL fragment, plus the registered-but-retired notification action.
- [Desktop and mobile workflow concepts](evidence/ui-qualification-20261017/workflow-sketches.html): standalone interactive HTML, illustrative data, no service connection.
- [Read-only deployed observation](evidence/ui-qualification-20261017/deployed.txt): image identities, revision labels, frontend flags, HTTP headers and asset hashes from `strongsidecar`.

The main audit uses the **actual production App entry**, with shared approaches, authored trails, Drawpile and offline field features enabled. Browser API fixtures are synthetic and are explicitly identified in each report. The real-API audit instead uses Fastify, AccessService and the `rockdev_api` PostgreSQL role against a disposable PostGIS database with all current migrations. Platform identity/grants, terrain tiles and historical bootstrap activation are synthetic; no deployed user, provider or database was modified.

Browsers: Playwright 1.63.0, Chromium 153.0.8010.12, Firefox 155.0 and WebKit 26.6. Baseline viewports: 1440×900 and 390×844. Admin was inspected in all three engines; viewer/operator coverage was added in Chromium. Both light/English and dark/Portuguese were used. These are headless Linux engines with software graphics. WebKit required locally extracted compatibility libraries on Fedora; it is **not a substitute for Safari/iOS qualification**. Concurrent browser/build load invalidates performance comparisons and weakens timeout attribution.

The deployed web/API images share the base revision label, but that does not prove they contain this dirty working tree. The live browser session, existing service-worker state and real account permissions were not authenticated or qualified. Findings below apply to the recorded source/build unless specifically marked as deployed observations.

## First assessment: stale wiring

| ID / priority | Finding and evidence | Required correction and acceptance |
|---|---|---|
| W1 / P1 | **Active notifications still depend on the retired planner.** `NotificationCenter.tsx` loads the old plan every 15 seconds for admins and conditionally offers “Resume progression”. The actual `POST /v1/rockdev/scanning-plan/resume` returns 409 `scanning_plan_retired`. Old completion links use `scanningStage` or `manualRequest`; the active selection workflow uses `scanRequest`. The retired action is reachable only when retained notification/pause-generation conditions match; this is not a claim that every empty inbox shows it. | Connect current selection notifications and queue actions to the current contract. Preserve readable historical notifications and map their links deliberately. Test retained and new completions, pagination/read state, stale generation, permissions and reload through the real App. |
| W2 / P1 | **Retained geology-sheet UI references removed routes.** `LnegSheetLegendDrawer.tsx`, `lneg-sheet-legend-api.ts` and `local-carta-api.ts` request three unregistered route families: v4 sheet legends, v1 local sheets, and v1 geology release artifacts. The reachable map context limits this mainly to retained/offline sheet contexts; current live geology uses v5 map legends. | Provide an explicit retained-data reader/migration or a clear unavailable state with a current equivalent. Replay an old offline pack online and offline; never erase cached evidence to make the test pass. |
| W3 / P1 | **Fixtures can conceal stale integration.** The older workspace test entry substitutes a dummy notification button. Its HTTP fixture still simulates retired planner and geology routes, and several access fixtures use earlier contracts. The production-entry audit found behavior that those fixtures cannot qualify. | Keep compatibility tests labeled as such. Add production-App fixtures validated against current contracts and a current-schema browser/API lane for mutation and recovery journeys. |
| W4 / P2, source concern | **Detector-readiness copy derives engine status from enabled detector count.** `ScannerDetectorsPanel.tsx:38` asserts that ordinary scans use the earlier scanner when no new detector is enabled. Backend admission separately selects an activated engine and rejects incompatible source formats. An empty detector set alone is insufficient evidence for that statement. | Render authoritative engine/readiness state. Test no activation, current engine with zero enabled detectors, partial qualification and retained earlier results. Do not advertise earlier-scanner fallback without proving it. |

The inventory's 21 unmatched URL fragments do **not** mean 21 dead endpoints. Many are partial URL builders or query suffixes; one is a Platform-owned device-status request. The shared-approach flag bypasses the legacy access editor. Old planner/priority components outside the production import graph are compatibility/cleanup candidates, not automatically live defects.

The assessed source already maps historical `LOW_CLIFF` / `CLIFF_TO_APRON` records to current presentation. Two unit assertions still expect old colors/text. Historical aliases, evidence provenance and older map-catalog readers must be retained where needed. Removing every old identifier would damage compatibility rather than qualify the UI.

## Second assessment: UI and UX

The benchmark is task effectiveness, comprehensible state, keyboard/touch access, resilient fieldwork and consistent visual hierarchy. A modern component library alone does not establish this. Accessibility acceptance should use [WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/), including reflow, labels, contrast, focus and target spacing. Use 44 CSS pixels as a preferred field-control design target; the AA minimum target criterion is 24 CSS pixels with defined exceptions, so a raw list of controls under 44 pixels is not an automatic WCAG failure.

| ID / priority | Observed problem | Evidence and acceptance |
|---|---|---|
| U1 / P1 | **Invalid tab semantics.** An Ant tablist contains additional navigation/actions that are not tabs. Axe reports `aria-required-children` in desktop navigation and place tab sets. | Production browser JSON includes exact DOM selectors. Move independent actions outside tablist ownership; verify active tab/panel relationships and keyboard operation in all engines. |
| U2 / P1 | **Insufficient text contrast in normal states.** Examples include selected blue map text at about 3.75:1, white primary-button text at about 4.1:1 and gray secondary text at about 3.36:1 in the light theme. Some offline tags also fail. | Axe 4.11.0 reports retain foreground/background and selectors. Fix shared tokens and recheck both themes, hover/focus/selected states. Review disabled-control exceptions instead of counting every automated warning. |
| U3 / P1 | **Offline maximum zoom has no accessible name.** `NationalMapPackPanel.tsx:127` renders visible text adjacent to an unassociated number input. | Axe `label` finding on the offline surface. Associate label and input; verify announced name, value, range and errors. |
| U4 / P2 | **Mobile account menu stays open on Escape.** Repeated in the production shell, with source confirmation in `packages/web-ui/src/shell.tsx`. | Add consistent dismissal and focus return; verify keyboard and pointer paths. This observation alone does not establish a keyboard trap. |
| U5 / P2 | **Dense legend controls and small targets.** The “Objects” summary is roughly 22 px high with insufficient spacing in the observed desktop layout. Many additional controls fall below the preferred field-touch target. | Axe target-size details and measured rectangles retained. Fix actual AA failures; enlarge principal mobile actions without indiscriminately enlarging dense desktop tables. |
| U6 / P1 | **Portuguese coverage is incomplete.** Translation tests identify 208 missing direct-call sites and six state-message sites, including current paths/trails and approach metrics. Map controls also retain English accessible names. | Full unit log and Portuguese screenshots. Complete the current vocabulary and error states, localize map-control names, and test long labels without truncating essential meaning. Counts are call sites, not necessarily unique phrases. |
| U7 / P1 | **A delayed initial name read overwrites the editor's newer value.** In the isolated real-API run, ordinary save/reload and lost-acknowledgement recovery passed. With the initial field read delayed 1.2 s, the database and place heading showed “Rapid chromium 1440”, but the still-open editor reverted to “Qualification boulder” and “Editing”. `CollaborativePlaceName.tsx` applies the old read after the pending mutation has cleared. Earlier fast-entry attempts also suggest a false-conflict branch. | Ignore/cancel stale reads or establish the base revision before accepting edits. Assert editor, displayed record and persisted value converge under reordered responses, with no false conflict or lost draft. Retain the screenshot and real-API request/database receipt; earlier loaded-run timeouts are not counted as additional product defects. |
| U8 / P2 | **Default map chrome dominates the workspace.** Desktop starts with roughly 184 px of header/navigation/filter controls, an expanded legend and an empty side panel. Two geolocation actions are exposed. Small screens put multiple workspaces in the account menu and rely on a large scrolling panel. | Recorded desktop/mobile screenshots. Introduce stable task navigation, compact filter summary and one contextual inspector; keep layers and advanced controls discoverable on demand. Measure task completion rather than visual novelty. |
| U9 / P1 qualification gap | **Offline and update support lacks a green browser matrix.** Focused WebKit tests fail at protected storage with `UnknownError`. Firefox and WebKit pass the real-service-worker update test; Chromium's already-current manual refresh times out in both the loaded and isolated retries. | Instrument Chromium's registration/update/activation phases before deciding the root cause. Requalify cold start, protected drafts, quota/expiry, interruption, retry and updates on supported Linux CI plus physical Safari/iOS and Android devices. |
| U10 / P2 qualification gap | **Performance is not yet measured credibly.** The production build precaches about 25.6 MiB across 540 entries. Lab long tasks and startup timings were observed during concurrent CPU-heavy work. | Establish idle and representative mobile/desktop measurements with real data. Aim for LCP ≤2.5 s, INP ≤200 ms and CLS ≤0.1 at the 75th percentile of field visits, per [Web Vitals](https://web.dev/articles/vitals). These lab observations do not establish field percentile performance. |
| U11 / P1 | **Approach metric definition-list structure is invalid when a path is partly ungraded.** `ApproachMetrics.tsx` puts an ungraded `Tag` beside `dt`/`dd` within a definition group. | Supplemental current approach screenshot and axe `definition-list` result. Put associated status inside the description and verify complete, partial and unknown SAC/elevation states. |

The visual conclusions are an expert assessment, not a user study. No claims are made about measured user satisfaction, outdoor readability, glove use, screen-reader conformance or task success rates. Those need the acceptance work below.

## Test interpretation

**Full frontend unit run:** 143 files; 134 passed and nine failed. Of 750 tests, 737 passed, 12 failed and one skipped. The skipped check is official GPX XSD validation, conditional on `ROCKDEV_GPX_XSD_FILE`; internal GPX tests still ran.

| Failure group | Count | Triage |
|---|---:|---|
| Language | 2 | Product translation gaps, confirmed by rendered Portuguese UI. |
| Detector colors and legend wording | 2 | Stale assertions relative to the earlier accepted presentation changes. Update expectations while preserving historical records. |
| Cesium camera and event fixtures | 5 | Fake viewer lacks current camera/event fields (`roll`/`postRender`); not evidence that a real Cesium Viewer lacks them. Repair fixtures and exercise actual rendering separately. |
| Approach anchors | 1 | Test expects a Free anchor line without setting `free`; current renderer only connects anchors in Free mode. Reconcile intended Follow behavior before changing an assertion. |
| Annotation labels | 1 | Expected independent POI labels conflicts with current `poisEnabled && namesEnabled` policy. Resolve the intended control behavior and test both state and displayed map. |
| Dense OSM labels | 1 | Test expects 512 symbols before the current selection/budget stage, receives 250. Keep the cooperative-yield requirement and test the budget/limited indication explicitly. |

The stable aggregate workspace gate also runs 73 focused map/presentation tests. Browser results, original failures and any corrected-fixture retries are recorded individually in the qualification receipt. A successful component fixture does not replace a full-App test. A route-registration match does not prove method, schema, authorization or persistence. No overall green badge is justified by the current evidence.

The aggregate's 73 tests passed, followed by four successful admin palette checks; it then failed because the old HTTP fixture did not recognize current v6 map catalog, v2 overlays and v3 trails calls. Later aggregate phases were not reached. The focused access fixture crashes because the current editor now requires the offline context that its wrapper omits. The browse-recovery retry requests current `/v7/rockdev/browse` against an older fixture and shows “List unavailable”. Search retries stop at a stale textbox/language assumption. These are fixture qualification failures, not proof that the production map, access editor or browse API is broken.

Three esbuild browser fixtures were repaired to resolve and embed the existing public fonts. With that fixture-only correction, Chromium Drawpile's desktop/mobile workflow passes. Search and browse still require contract/context updates; their original errors and retries are retained. No product source was changed to make an assessment check pass.

The real-API audit deliberately seeds historical activation receipts so a new isolated current-schema database can admit edits. This is **not evidence of a successful deployed Mergin/client cutover**. It uses the actual API role for requests; owner access is restricted to synthetic fixture creation and database assertions.

The decisive name-race reproduction is [rapid-entry.json](evidence/ui-qualification-20261017/real-api-race/chromium-1440/rapid-entry.json), with its [screenshot](evidence/ui-qualification-20261017/real-api-race/chromium-1440/rapid-name-entry-observation.png) and request trace. The final assertion fails because the persisted value is the newly entered name while the editor shows its previous value. The preceding [isolated run](evidence/ui-qualification-20261017/real-api-isolated/summary.json) passes six checks: ordinary name save/reload, lost-acknowledgement recovery, queue persistence, stale-command rejection, viewer denial and retired-route rejection. Its original diagnostic expected a conflict; the actual stale-text outcome was preserved and then reproduced with the correct assertion.

## Modernization sequence and release gates

| Order | Work package | Scope and acceptance | Dependency |
|---|---|---|---|
| 1 | Restore a trustworthy qualification gate | Reconcile all 12 unit failures without weakening requirements; repair current fixtures; retain legacy-only labels; make production App, current-schema API and supported three-engine lanes mandatory. Every failed journey has an owner, cause and retained evidence. | Baseline evidence in this assessment. |
| 2 | Repair active stale wiring and edit reliability | Resolve W1–W4 and U7. Current and retained notifications/legends behave deliberately; editing succeeds or retains a recoverable draft under delayed, lost and conflicting responses. No mutation control calls a retired action. | Current contract fixtures from 1. |
| 3 | Establish accessible shared UI foundations | Fix U1–U6 in shared navigation, tokens, input labels, focus and language coverage. Test 320/390/768/1440 CSS widths, landscape, reduced height/virtual keyboard, 200% text and 400% zoom, both themes/languages and all roles. Automated axe plus manual keyboard and assistive-technology checks. | Stable shell and mutation behavior from 2. |
| 4 | Redesign navigation and contextual workflows | Prototype the linked concepts; use one selection/history model across map, list, notifications and workspaces. Separate exploration, development, discovery, offline/sync and administration. Preserve every capability in the matrix and all external ownership boundaries. | Foundations from 3; task review with desktop curators and field users. |
| 5 | Modernize dense domain workflows | Place/geometry edits; photos/topos/problems; shared approaches, trails and OSM; discovery queues and provider administration. Use progressive disclosure, consistent actions, explicit source/unknown states, local/server/projection status and recovery. Keep automatic gain, per-section SAC and independently entered exposure distinct. | Navigation decisions from 4. |
| 6 | Qualify field resilience and performance | Real-device offline capture, pack migration, storage limits, reconnect/conflict, session expiry, update and rollback. Representative large maps/lists/media; supported browser performance budgets and privacy-respecting field metrics. | Completed workflows; real data and provider test environments. |
| 7 | Release qualification | Replay the capability matrix against the exact release image and feature flags; no unresolved P1 defects; no unexplained test failures; all critical journeys pass in supported engines and devices; explicit acceptance of any bounded lower-priority gap. Retain image/source/test receipts together. | All prior gates. |

P1 means a correctness/accessibility/release blocker for the affected supported workflow; P2 is a planned modernization or lower-severity defect. This assessment found no demonstrated irrecoverable data-loss event. Avoid a wholesale rewrite before the integration and recovery gates are credible.

Critical journeys for the final gate are: find/select and revisit a place; create/edit/transition with permission and conflict handling; upload/replace a photo and resume a topo; edit problem details; create a shared approach with mixed SAC sections, elevation source/voids and independent exposure; edit/import a trail and preserve OSM provenance; operate and reopen a scan selection; capture offline then reconcile; install/update while retaining protected work; and publish reviewed evidence through the owned service boundaries. Each journey must cover success, empty/loading/error states, retry, back/deep-link/reload and relevant role restrictions.

## Reproduction and artifact ownership

Use Node 22+, the pinned lockfile and the current feature flags. Install dependencies into a disposable checkout or record newly created directories; build contract/map/pixel/worker packages before API fixtures. Run host builds through `/usr/local/libexec/topomare-guarded-build` where installed and follow its storage lease. Never reuse a production database or account.

```sh
node --import tsx scripts/tests/ui-qualification-inventory.mjs /absolute/new/inventory.json
node scripts/ui-qualification/capabilities.mjs /absolute/new/inventory.json /absolute/new/capabilities.json
npm --workspace @topomare/rockdev-web run test -- --maxWorkers=2
npm run test:workspace-ui-regressions -- /absolute/new/workspace-evidence
```

Build the actual `apps/rockdev-web` Vite entry into an owned output directory with `VITE_ROCKDEV_SHARED_APPROACHES_ENABLED=true`, `VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED=true` and `VITE_ROCKDEV_OFFLINE_FIELD_ENABLED=true`. Supply a pinned local axe-core 4.11.0 script with `AXE_CORE_PATH`, and pinned Playwright browser paths. Then:

```sh
node --import tsx scripts/tests/ui-qualification-browser.mjs /absolute/build /absolute/new/browser-evidence
node --import tsx scripts/ui-qualification/with-database.mjs /absolute/new/database-runtime \
  scripts/ui-qualification/real-api.mjs /absolute/build /absolute/new/real-api-evidence
node --import tsx scripts/ui-qualification/focused.mjs /absolute/new/focused-evidence
```

`UI_QUAL_ENGINES`, `UI_QUAL_MATRIX` and `UI_QUAL_SURFACES` narrow production-browser observations. The real-API runner also accepts `UI_QUAL_WIDTHS`; the database wrapper accepts a specific unused `UI_QUAL_DATABASE_PORT` and `ROCKDEV_TEST_CONTAINER_ENGINE=podman|docker`. Never edit frozen test sources during the aggregate workspace gate. Run timing-sensitive cases without concurrent builds or other browser suites.

Evidence under `docs/evidence/ui-qualification-20261017/` is owned by the **RockDev UI qualification assessment** and retained until a superseding qualification explicitly archives or removes it. It contains synthetic data, screenshots, traces, failures and receipts. The report, workflow concepts and test helpers are durable deliverables. Transient dependencies, browser downloads, build outputs, profiles and database resources are removed after the assessment; the receipt records exact cleanup outcomes. No service deployment is part of this work.
