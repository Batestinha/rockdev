# RockDev UI modernization — 2026-10-18

The workspace now uses a shared green visual system, a desktop task rail, a phone field-navigation bar, expandable desktop inspectors and sectioned administration. Existing permissions, mutation contracts, protected drafts, map providers and retained records remain the boundaries for every workflow. This work changes the development checkout; it does not deploy a release.

## Implemented changes

- Shared light/dark surface, text, border and focus tokens; Noto Sans typography, consistent sections, forms, status presentation and reduced-motion handling. The component gallery is available in Vite development at `/design-system.html`; it is not a production entry.
- Desktop tasks: Explore, Approach Paths & Trails, Discovery, Offline & Sync and permission-gated Administration. Phones expose Map, List, Propose, Offline and More; account/settings remains in the header. Both layouts invoke the same workflow actions.
- The map starts with its legend collapsed unless the user saved a different preference. Controls, attribution and contextual sheets account for the phone navigation bar. Inspectors can expand on desktop. Small edits use compact dialogs; longer media editors use the phone viewport.
- Paths and administration subsections have validated URL state and browser Back behavior. Switching administration sections retains visited editors. Trail drawings survive task switches and have explicit resume/discard actions.
- Approach/parking content, media, discovery and offline work use the shared heading/section patterns. The offline workspace puts saved work and sync ahead of device protection and map downloads. Technical deletion restrictions are available under a disclosure.
- Administration and media modules load on demand. A failed download has a local retry action. Build-generated URLs bind retries to the same hashed module, including after the browser caches a failed import; retry does not reload the app or adopt another release's code.
- The original Noto Sans fonts were compressed to WOFF2 without subsetting. Glyph order and Unicode mappings match the originals. The two UI font files total 1,913,892 bytes, down from 4,371,736 bytes. Original licensed font files remain in the repository; the redundant TTF copies are excluded from the PWA precache.
- New copy is translated into Portuguese. A skip-to-workspace link and explicit focus indicators complement the retained keyboard navigation.
- Discarded startup API responses now release their bodies, including failed catalog fallbacks and health/session checks. This fixes a reproduced Chromium stall when requesting a service-worker update while map services are failing; the original nonempty error-response fixture now passes without changing update timeouts or acceptance assertions.

## Qualification and evidence

Evidence belongs to this task in [ui-modernization-20261018](evidence/ui-modernization-20261018/). Failed attempts are retained and distinguished from final passing runs. Synthetic API data is never evidence of production service correctness.

Implementation and the planned automated qualification are complete. The [final qualification receipt](evidence/ui-modernization-20261018/final-qualification.json) records passing gates, build boundaries, retained failures and release follow-up.

The qualification includes:

| Boundary | What it establishes |
| --- | --- |
| Web typecheck and unit suite | Type compatibility and existing logic/contract regressions |
| Design-system gallery | Shared components, draft retention, reflow and automated accessibility across browser engines, widths and themes |
| Production App | Actual compiled entry, role-dependent surfaces, themes/languages, navigation, error recovery and automated accessibility |
| Frozen workspace journeys | Map and list interactions, phone input, selection, forms and existing workflow regression checks |
| Current API/PostGIS | Existing browser-to-HTTP-to-API-role persistence, recovery, notification and permission journeys |
| Focused components | Protected offline workflows, service-worker updates, Drawpile bridge, search/browse recovery and approach metrics |
| Pixel 7a over wireless ADB | Android Chrome on physical hardware, native viewport, trusted touch, visible on-screen keyboard and browser accessibility checks |
| Waydroid | Native Android Jelly/WebView smoke through Android input and accessibility; separate from physical-device acceptance |

The final production build is `build-v9`. Its [captured inputs](evidence/ui-modernization-20261018/build-v9.json) match the checkout. The only product change after `build-v8` is response-body cleanup in six source files; visual markup, styles and navigation are identical. The [integrity receipt](evidence/ui-modernization-20261018/final-build-integrity.json) records that delta. Results below identify checks retained from earlier builds; they are not presented as reruns of every matrix on the final build.

| Check | Result | Evidence |
| --- | --- | --- |
| Final-build web typecheck and full frontend unit suite | Pass; 147 files, 768 tests passed, one existing skip | [Typecheck](evidence/ui-modernization-20261018/typecheck-v9.log), [unit log](evidence/ui-modernization-20261018/unit-v9.log) |
| Final-build service-worker updates in visible Chromium, Firefox and WebKit | 15 checks: cancellation, refresh, actual waiting-worker activation and retained drafts, map cache and preferences; original JSON error responses | [Update summary](evidence/ui-modernization-20261018/updates-final-v9/summary.json) |
| Final-build modernization behavior in visible Chromium, Firefox and WebKit | 48 checks across desktop and phone widths; no page or fixture errors | [Behavior summary](evidence/ui-modernization-20261018/modernization-final-v9/summary.json) |
| Final-source protected offline workflows | Permit, photo and replacement bundles passed in all three engines at desktop and phone widths, including unlock/restart and lost-acknowledgement recovery | [Offline summary](evidence/ui-modernization-20261018/offline-final-v9/summary.json) |
| Final-build targeted API/PostGIS recovery | 18 scenarios in six engine/width contexts; composed Chromium/Firefox results and corrected WebKit rerun, identical product sources | [Final API summary](evidence/ui-modernization-20261018/integration-response-final-summary.json) |
| Focused component qualification | 18 case bundles qualified; updates/offline repeated on final sources, with unaffected earlier component results retained | [Composed focused summary](evidence/ui-modernization-20261018/focused-final-summary.json) |
| Qualification driver regression tests | Four checks preserve unexpected-error detection while identifying outgoing-page WebKit network diagnostics | [Driver test log](evidence/ui-modernization-20261018/navigation-diagnostics-test-v11.log) |
| Frozen workspace matrix, build-v8, both offline-field settings and all roles | All 25 phases qualified, 384 checks; identical product source hashes across the composed results | [Workspace summary](evidence/ui-modernization-20261018/workspace-final-summary.json) |
| Retained scanning-plan component compatibility | 13 checks; separate from the current production selection UI | [Compatibility proof](evidence/ui-modernization-20261018/workspace-corrections-v10/scanning-plan/proof.json) |
| Real API/PostGIS browser journeys, build-v8 | 60 scenarios in six engine/width contexts; current migrations, API-role persistence, idempotent recovery, retained drafts, notification resume and denied viewer mutations | [API summary](evidence/ui-modernization-20261018/integration-visible-v9/browser-api/summary.json) |
| Tablet layouts, build-v8 | 20 surfaces at 1024×768 English/light and 820×1180 Portuguese/dark; no axe violations or fixture errors | [Tablet summary](evidence/ui-modernization-20261018/tablet-visible-v9/summary.json) |
| Administration audit, build-v8 | Desktop and phone in all three engines; six surfaces, no axe violations or fixture errors | [Administration summary](evidence/ui-modernization-20261018/administration-visible-v9/summary.json) |
| Physical Pixel 7a, build-v8 | Five checks: native viewport and touch targets, Map/List touch, visible Android keyboard and search, path history, dark Portuguese reflow/accessibility | [Pixel summary](evidence/ui-modernization-20261018/pixel-final-v8/summary.json) |
| Waydroid Android/Jelly | Four native smoke checks on an earlier modernization build | [Waydroid summary](evidence/ui-modernization-20261018/waydroid-v4/summary.json) |
| Shared component gallery | 18 engine/width/theme contexts passed | [Gallery summary](evidence/ui-modernization-20261018/design-system-v1/summary.json) |
| Capability preservation inventory | 29 groups, 759 mapped handler sites, none unassigned | [Capability map](evidence/ui-modernization-20261018/capabilities-v8.json) |

The existing optional GPX 1.1 XSD validation test was skipped because `ROCKDEV_GPX_XSD_FILE` was not configured. Its other export tests passed; this report does not count the optional schema check as executed.

The earlier full production audit covered 116 surfaces in 12 contexts, including all roles, 320-pixel width and phone landscape, with no axe violations, horizontal overflow, page errors or fixture errors. Its [report](evidence/ui-modernization-20261018/browser-v4/summary.json) belongs to the earlier modernized build; the build-v8 navigation, tablet, phone and Administration checks qualify subsequent layout corrections.

The first frozen workspace matrix retained three failed phases. Targeted reruns corrected test readiness and input timing, then passed against identical product sources. In particular, a captured rename interaction pressed the input before a delayed dialog entrance animation, then released on the backdrop while the input was scaled. The driver now waits for the dialog's focus handoff and entrance lifecycle, while retaining the trusted-click delivery assertion. A separate legacy fixture build needed WOFF2 support. [Triage and evidence](evidence/ui-modernization-20261018/workspace-v9-triage.json) distinguish these test corrections from product changes; the original failed reports remain intact.

The focused suite also exposed a genuine update defect. Chromium's worker-update request remained pending while discarded API error bodies were unread. Controlled diagnostics isolated body handling, and the production cleanup fixed the unchanged failing case in all three engines. Five new stream-lifecycle regression tests preserve status errors and verify fallback responses are released. [Response-release triage](evidence/ui-modernization-20261018/response-release-triage.json) retains the original failure, causal controls and exact source patch. A separate Firefox map-access failure needed the fixture to wait for its camera animation before targeting moving controls; its existing assertions then passed.

The final targeted API run met all 18 persistence assertions but its strict error gate also recorded WebKit network-console diagnostics from the outgoing document during reload. The page's own error/unhandled-rejection listeners and the API proxy recorded no errors. Traces place every diagnostic before the replacement document commits, including during ordinary reloads. The runner now records only this narrow same-origin API/reload case separately; new-document failures, unexpected page errors and all DOM exceptions remain fatal. Four classification checks cover the accepted case and rejected lookalikes and run in CI. [Navigation diagnostic triage](evidence/ui-modernization-20261018/webkit-navigation-triage.json) preserves both original strict failures and the driver-only correction.

The initial visible review on 2026-10-18 was positive. The user specifically endorsed the desktop task rail for containing the growing number of buttons. Keep this navigation structure as the design direction; this feedback is distinct from completion of task-based usability testing.

Browser runners accept `ROCKDEV_BROWSER_HEADED=1`. Playwright runners also accept `ROCKDEV_BROWSER_SLOW_MO` in milliseconds; the workspace regression runner accepts `ROCKDEV_BROWSER_STEP_PAUSE` between recorded checks. After the user's request, qualification uses visible windows with one automated browser at a time. The separate interactive review window was closed by the user and cleaned up automatically. Performance measurements omit artificial delays.

On this Fedora host, the default headed WebKit GTK renderer crashed after opening the workspace. The same build successfully rendered and captured the workspace and Administration with `GDK_BACKEND=x11` and `WEBKIT_DMABUF_RENDERER_DISABLE_GBM=1`; subsequent headed checks use that environment. This is a test-runtime setting, with diagnostic evidence retained in `webkit-headed-diagnostic-v2.json`. WebKit on Linux remains distinct from Safari on an iPhone.

## Performance observations

Twenty headed Chromium samples alternated the captured pre-modernization build and final `build-v9`, with five samples per build and width. Other task browsers, builds and database containers had finished. The fixture used loopback synthetic API/map data, uncompressed responses and blocked service workers; the phone width was emulated on the host. [Measurements and environment](evidence/ui-modernization-20261018/performance-final-v9/summary.json) retain sample ranges and host load.

| Median measurement | Desktop 1440 px, before → after | Phone 390 px, before → after |
| --- | --- | --- |
| Connected-workspace readiness | 6.960 s → 1.737 s | 6.938 s → 1.683 s |
| Largest contentful paint | 1.375 s → 1.270 s | 1.251 s → 1.128 s |
| List visible after driver action | 200 ms → 183 ms | 231 ms → 198 ms |
| Cumulative layout shift | 0.00257 → 0.00052 | 0 → 0.00201 |

Readiness requires completed health, catalog and bootstrap responses, an online workspace and a finished initial refresh. List timing includes driver action delivery and two rendering frames. These are observational lab measurements; they do not establish physical-phone performance or field p75 values. The small phone layout shift increased while desktop layout shift decreased.

Entry HTML module scripts/preloads total 7,130,644 uncompressed JavaScript bytes, down from 7,226,352 (1.3%). Entry CSS increased from 135,454 to 147,589 bytes. [Asset comparison](evidence/ui-modernization-20261018/entry-assets-final-comparison.json) excludes later dynamic imports and provider resources. The font reduction is larger, as recorded above; further JavaScript bundle reduction remains useful release follow-up.

## Limits and release follow-up

Automated axe checks do not certify every WCAG requirement. A Pixel browser pass does not establish outdoor GPS accuracy, sunlight/glove usability, screen-reader usability, every Android browser or iOS Safari behavior. Waydroid does not replace physical-device checks. Human task-based usability review and representative field performance remain release follow-up work.

The capability inventory maps source handler sites into the existing 29 capability groups. It is a preservation/review aid, not a claim that every control or backend endpoint has an individually executed end-to-end test. Existing real-provider and external-publication limitations remain explicit in the earlier qualification reports.

## Resource ownership

`resources.json` records the exact task-owned scratch directory, test-device connections, browser forwards and retained evidence. All four disposable database runs keep exact creation/cleanup receipts. Only resources owned by this task are removed. [Final cleanup](evidence/ui-modernization-20261018/cleanup-final.json) records removal of task-installed dependencies, generated builds, browser profiles/binaries, diagnostic scratch and caches, plus restoration of the nine original `packages/web-ui/dist` files by hash.

The retained evidence directory is `/home/sidecar/rockdev-map-assets-20261003/docs/evidence/ui-modernization-20261018`, owned by RockDev UI modernization 20261018 for review and recovery; remove it when superseded or released by the project owner. Source files and licensed UI fonts remain as the requested implementation. No deployment or release image is created.

ADB daemon PID `2397576`, listening on `tcp:5037`, is retained for the host Android tooling / connected Samsung device user. Although started by this task, it now serves the preexisting USB device; stop it only after that owner releases all ADB sessions. Task Pixel/Waydroid connections, forwards and sessions are removed, and the preexisting Waydroid service is preserved.
