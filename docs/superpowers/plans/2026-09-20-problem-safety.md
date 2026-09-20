# RockDev problem details and Drawpile workflow

## Goal
Creating a line must automatically open Drawpile in its own tab with the photo and new layer ready. Add editable problem constraints and safety below each photo and carry them into RockDB Catalog. Commit and deploy verified releases.

## Requirements
- Name required; derives layer label. Grade is Font only, optional.
- Required description labeled Start, top, and other constraints.
- Per-problem Safety: required fallZone, no default; 1 - obstructed and/or not flat; 2 - some obstructions and/or somewhat flat; 3 - flat and unobstructed.
- Number of crashpads needed optional positive whole integer. Sitpad required? checkbox beside it; reveals required positive whole integer Number of sitpads needed. Unchecking clears count.
- Persist safety={fallZone:1|2|3,crashpadCount:number|null,sitpadCount:number|null}; missing historical safety remains unassessed.
- Reusable create/edit form; name/Font grade/constraints/safety visible below photo. Large previews and no horizontal scrolling.
- Add line metadata revisions, idempotent audited update API using existing drawing permission. Editing after export allowed.
- Before export rename native Drawpile layer, preserve identity/artwork/permissions. Serialize after initial layer creation, retain acknowledged native label until success, block export while pending, reject overlapping rename requests.
- After export update name metadata only; frozen native titles and prior evidence/proposals unchanged.
- Old routes require fall-zone rating before new export.
- Reserve editor tab during valid create submission, wait for ready session/layer then navigate; handle failures/retry without duplicate lines; blocked popup fallback button; manual editor remains for existing editable drawings.
- Restore compiled production Drawpile origin https://rockdevdraw.topomare.de and all required frontend production inputs. Verify built artifact, not labels alone.
- Catalog optional structured safety in V2 problem contract, canonical storage, version snapshots, review/details. Omitted safety in old updates preserves current safety; explicit null counts clear. Deploy receiver first.

## Tasks
1. RockDev metadata: contracts, migration, service/update endpoint, export preflight, promotion mapping, behavior tests.
2. RockDB Catalog: optional safety receiver contract, persistence/history/read/review UI, backward compatibility tests.
3. Frontend: create/edit form and cards, auto-open lifecycle, polling/retry, narrow layout and real-browser tests.
4. Native rename: command schemas/agent/outbox/native integration and acknowledgment/serialization, tests.
5. Release: required checks, native/container tests, correct build env, independent review, commit and deploy RockDB then RockDev and verify live UI config.

## Verification
Safety validation, persistence and edit conflicts; native rename retries/freeze races; post-export metadata edits preserve snapshots; Catalog roundtrip and legacy payloads; Firefox/Chromium create to correct ready editor, slow provisioning, popup blocked, failure/retry; preview and no-overflow regression; repository tests/typecheck/migrations/container smoke.
