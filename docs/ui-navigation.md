# RockDev exploration modernization — 18 October 2026

> Superseded for navigation and task homes by the [workflow and organization redesign](workflow-redesign.md) of 19 October 2026.

This is the first workflow slice after the [confirmed UI repairs](ui-repairs.md): find a place, inspect or edit it, locate it on the map, and return to exploration. It preserves the current development, discovery, offline, media, approach and publication boundaries.

The later desktop task rail, phone navigation, visual system and device qualification are documented in [UI modernization](ui-modernization.md). The results below describe this earlier exploration slice.

## Behavior

- Searching from List keeps List open. Search text, record type, stage, characteristic filters, list mode, sorting and archive scope survive view changes and browser navigation. Shared URLs restore those criteria with bounded and validated input.
- List stays mounted after its first visit. Loaded pages, expanded tree rows and the results scroll position remain available when the map is active. Hidden lists defer new queries; a different account gets a fresh list instance.
- A record refresh revalidates the pages already loaded and replaces them together. Cached results remain visible during refresh, with an explicit busy state and retry on failure. A save no longer silently drops the second page.
- Selected records have a visible state in tree, table and phone cards. The list heading and controls sit outside the scrolling results.
- Detail navigation names its destination: Back to list, Back to map, or Previous object. Returning to exploration restores keyboard focus to the originating control. Locating a list record retains List as the return destination, including across browser Back/Forward and camera URL updates.
- Closing a place inspector leaves a clear exploration surface; an empty desktop inspector no longer remains open. Rename follows the existing location-write capability, including read-only viewers.
- New navigation, count and refresh text is translated into Portuguese.

## Qualification

The frontend type check and production build pass. The final unit gate passes **757 tests with zero failures**, with one pre-existing optional GPX-schema check skipped.

The strict production-App audit passes **48 changed surfaces across 12 contexts** in Chromium, Firefox and WebKit: map, list, place and media; roles, themes, English/Portuguese, desktop, portrait phone, 320-pixel phone and landscape. There are zero automated accessibility violations, horizontal overflows, fixture errors or uncaught page errors. This is scoped to the changed surfaces; the earlier broader assessment remains separate evidence.

The new frozen exploration journeys pass **48 named checks**: three roles, two offline-field configurations, desktop and phone. The complete workspace matrix passes **25 phases and 384 named browser checks** with both configurations. Its 73 focused unit checks also pass. Legacy component compatibility passes 13 separate checks.

The current-schema browser → HTTP → Fastify/AccessService → `rockdev_api` PostGIS lane passes **20 scenarios** in Chromium, desktop and phone, with zero page, DOM or proxy errors. It covers name saves, dropped acknowledgements and exact replay, reordered reads, conflict review, retained drafts, queue persistence, inbox actions, stale commands and viewer denial. Identity/grant decisions and the raster provider are synthetic. The database runs all 333 migrations through `328_acquisition_frontier_halo.sql`.

Focused desktop/phone search and browse recovery pass **42 checks** across four journeys. The browse fixture now scrolls the results container, requires actual scrolling, and verifies stationary list controls and a reachable side panel. Its original page-scroll assertion no longer describes the layout. Mobile browse recovery is also included in the focused suite entrypoint.

The [final receipt](evidence/ui-navigation-20261018/qualification-final.json) records the exact selected runs and source/build hashes. See the [desktop journey](evidence/ui-navigation-20261018/workspace-true-v8/browser-BEBsSI/exploration-admin-1440-permissions-and-edit-keeps-loaded-pages.png) and [phone journey](evidence/ui-navigation-20261018/workspace-true-v8/browser-BEBsSI/exploration-admin-390-map-list-focus-and-browser-history.png) for examples.

The initial aggregate was interrupted during fixture compilation; its diagnostic remains failed. The qualifying workspace matrix includes every current phase against the final frozen builds. An early disposable database preparation timed out before API scenarios began and removed its container/image; the final API lane ran independently after the workspace matrix completed. Earlier fixture iterations and the old browse-scroll assertion remain diagnostic evidence. No browser or API errors were filtered to establish the passing results.

Source receipts, a task-start product diff and exact resource ownership are recorded under `docs/evidence/ui-navigation-20261018/`.

The new workspace journey uses the real Workspace, list pagination, collaboration name editor, browser history, focus and MapLibre, with local schema-validated API responses and a held-open synthetic event stream. It runs desktop/light/English and phone/dark/Portuguese for viewer, operator and admin roles. The aggregate workspace command includes the journey with both offline-field configurations.

The fixture's event stream remains open so an intentional reconnect refresh cannot be mistaken for a view-switch refetch. Assertions distinguish cached loaded pages, successful revalidation, explicit map location, navigation entry counts and new-document reload restoration. Earlier fixture failures remain diagnostics; no product regression is classified as a passing test.

No deployment, external publishing, native Drawpile qualification or physical-device acceptance is claimed. Broader navigation and dense-workflow redesign, assistive-technology acceptance and representative field-performance budgets remain subsequent work. GitHub execution of the new workflow requires a published review branch; local source/build receipts do not establish that external check.

## Ownership

The RockDev navigation modernization task owns `docs/evidence/ui-navigation-20261018/`. Keep source/test receipts and screenshots for reproducibility until a superseding qualification explicitly archives or removes them. The [cleanup receipt](evidence/ui-navigation-20261018/cleanup.json) records removal of temporary dependencies, browser downloads, compatibility libraries, profiles, fixture builds and disposable database resources. The pre-existing shared UI build is restored from the task-start copy and its file hashes verified.
