# Backend qualification

The **current backend qualification gate passes**, providing a basis to proceed with UI requalification and modernization. The complete repair run executed all 104 integration fixtures and passed all 313 integration assertions with no skips. All 32 previously failing fixtures are resolved. This qualifies the local gate described here; the separate acceptance limits below still apply.

## Run the gate

Use Node 22+, the locked npm dependencies, Docker or rootless Podman, and a private Python environment. Install `scripts/test/backend-requirements.txt` into that environment. The native `pmtiles` executable must also be on its `bin` path: version 1.31.2, Linux x86_64 archive SHA-256 `3ed7dbf4ec2e6dfe5e25b6f70d1ffc932729f93c86db353bf514dd71010a312f`, matching `ops/geospatial/Containerfile`. The CI workflow contains the complete installation commands.

```sh
npm ci
export ROCKDEV_MAP_TEST_PYTHON=/absolute/path/to/test-venv/bin/python
export ROCKDEV_INTEGRATION_REQUIRE_FULL=1
npm run test:backend
```

`test:backend` runs backend workspace tests, the registered Python suites, script tests, focused approach/frontend regressions, release-policy checks, and isolated integration tests. It continues to subsequent phases after a failure and returns nonzero if any phase fails. Workspace tests retain their own working directory for TLS fixtures and native runtime manifests. Python qualification fails on skipped tests. The frontend phase requires local Chromium (`CHROMIUM_BINARY` can select it); all requests are intercepted synthetic fixtures and require no account.

`npm run test:integration` and `npm run test:integration:isolated` both run the comprehensive isolated integration gate. For Podman, set `ROCKDEV_TEST_CONTAINER_ENGINE=podman`. The default database port is 55487; `ROCKDEV_TEST_DATABASE_PORT` can choose another dedicated localhost port. No production database or account is needed.

The runner creates an owned PostGIS container with temporary database storage. It refuses an existing container, binds only to localhost, records its exact name, and removes it on exit. `ROCKDEV_TEST_KEEP_DATABASE=1` is an explicit debugging hold; the printed container name must be removed when that investigation finishes. Shared images are not pruned.

To debug a subset, unset `ROCKDEV_INTEGRATION_REQUIRE_FULL` and set `ROCKDEV_INTEGRATION_FIXTURE_FILTER` to comma-separated exact paths or unique basenames. Unknown and ambiguous names fail. Filtered reports are explicitly marked partial and cannot qualify the backend.

Set `ROCKDEV_INTEGRATION_REPORT_FILE` or `ROCKDEV_BACKEND_UNIT_REPORT_FILE` to a new file in an existing directory to retain JSON evidence. Existing files are never overwritten. Integration receipts identify the source commit, dirty working tree, runtime, discovered/executed fixtures, passed/failed/skipped assertions, and failure details. Retain qualification receipts until superseded by another complete run; remove disposable debug receipts after investigation.

## What the expanded integration gate executes

| Area | Execution and evidence |
| --- | --- |
| Database lifecycle | Production migration runner, historical boundary precondition with conspicuously synthetic geography, migration replay, backwards-target rejection, immutable migration hashes, schema invariants, and the API-role readiness query. |
| Registered service and script integration tests | Recursive discovery of `*.integration.test.*` and `*.postgis.test.*` in every service and `scripts/test`, including worker `src` directories and JavaScript fixtures. A fresh database clone per file isolates committed immutable records. Empty, skipped, todo, failed, and focused Vitest runs fail qualification. |
| Historical upgrades | Separate templates stopped at migration 247 for retained Sector approaches and at migration 267 for scanning selections. Fixtures seed committed historical records and exercise the actual upgrade to the current schema; approach service calls use the API role. |
| Activity and inventory | Activity pagination/filtering uses the owned database; the place-inventory SQL fixture has a discoverable integration filename. Scanner and reviewed-fact fixtures use the same restricted localhost fixture identity instead of an old machine-specific database. |
| Map budgets and delivery | Existing 3D allowance/concurrency tests use the fully migrated shared fixture; both map-pack worker fixtures and the JavaScript map-retirement test are included. |
| Geographic workloads | Mainland-sized progress and priority workloads use explicit synthetic polygons, removing dependencies on private geographic files. The raster-publication test receives the pinned Python interpreter and cannot silently skip. |
| Media retention | New real database → restricted worker login → HTTP gateway → protected filesystem tests cover reviewed eligibility, credentials, competing claims, mismatched receipts, immutable completion/audit/outbox evidence, corrupt storage, and recovery after lost database completion and gateway restart. Only fixture clock fields are aged to simulate retention/lease expiry. |
| Explorer media provider | New HTTP and PostGIS test requires an independent credential and immutable projection proof; exercises successful content, unavailable/disconnected upstream, rejected redirects, short/oversized/hash-mismatched bytes, and subsequent recovery. The upstream media endpoint is a local fixture. |
| Trail and OSM lifecycle | Existing path/network and OSM-origin assertion scripts now run against the same disposable database. They retain their conflict, lost-acknowledgement, origin-binding, concurrency, and immutable-evidence assertions. OSM HTTP is simulated; no public edits occur. |
| Dataset refresh | Existing refresh-request and geographic snapshot import/copy/activation scripts run automatically. Staging databases and filesystem fixtures are created and removed by exact names. |
| Acquisition worker checkpoints | Updated unit fixtures cover the current status, storage-admission, claim-checkpoint and claim-clearing contract, including yield, completion and transient dependency outages. |
| Approach metrics and current symbols | Shared SAC/elevation models, real PNG decoding and missing-data handling, offline exposure projection, real PostGIS exposure persistence/replay, and Chromium checks of real PMTiles hill/range reads, mobile/desktop layout, both themes, current legend and shared map/SVG symbols. |

`.github/workflows/backend-qualification.yml` adds pull-request, main-branch push, and manual execution. It uses read-only repository permissions and no deployment credentials. Making its status a required branch-protection check is a separate repository setting; adding the workflow does not change that setting.

## Limits of this evidence

This is a test inventory and executable gate, not a measured claim of 100% route, branch, or fault coverage. The `land-data-worker` workspace currently declares no unit tests; its related refresh/database paths have separate integration coverage. The optional native Drawpile decoder oracle remains a separately reported unit-test skip when its pinned image is unavailable.

Real Drawpile client/server/export compatibility, Mergin/QGIS synchronization, independently qualified detector field data, and deployed Platform/RockDB/provider interoperability remain separate acceptance gates. Local HTTP fault fixtures do not establish that the deployed peers are currently interoperable. Full UI/browser requalification remains separate from the focused frontend regressions included here.

The standalone `test:current-place-workflows:postgres` command requires remote,
digest-pinned API/operator images and is not part of this source-only gate; its
historical migration assumptions also need reconciliation. The image-backed
`test:access-v3-upgrade` command remains a separate atomic rollback/retired-record
upgrade acceptance check. The local gate exercises migration replay, the
247→current retained-approach upgrade and the 267→current scanning upgrade.
Those separate image checks have not run.

The accompanying implementation adds approach metrics, human exposure and
current UI symbols. Earlier fixes corrected retention timestamps and photo
replacement's current drawing-line schema. This repair adds migration 328 for
acquisition boundaries and fixes runnable-work ordering and selected raw-input
recovery. Synthetic detector qualification is confined to test fixtures.
No deployed service or public OSM data was changed.

## Recorded validation

`npm run test:backend` exited **0** on 17 October 2026 in the dirty working tree
on `test/backend-qualification-20261017`, based on
`7a98ab4d5cc6dfb57df264947cf92f44d587fd00`. The complete integration phase ran
from 21:44:20 to 21:57:16 UTC. Source hashes were captured before the gate and
verified unchanged afterward.

[The repair qualification receipt](evidence/backend-repair-qualification-20261017.json)
retains the complete integration and workspace results, source hashes, closure
matrix for every previously failing fixture and assertion, and resource cleanup.
Its owner is Rockdev backend repair qualification. Retain it with this repair
until superseded by a complete qualification run and its failure reconciliation.

| Check | Result |
| --- | --- |
| Complete isolated integration gate | **104/104 fixtures passed**: 313/313 Vitest assertions, zero failures or skips, and all four additional assertion scripts passed. |
| Backend workspace tests | **1,248 passed**, zero failures; one optional native Drawpile decoder oracle skipped because its pinned image was unavailable. |
| Python geometry/raster/detector suites | **139 passed**, zero skipped. |
| Backend script suites | **53 Node + 103 Vitest tests passed**, zero skipped. |
| Runner guard tests | **4 passed**, including rejection of skipped, empty, inconsistent and partial qualification reports. |
| Release policy | **86 Node tests passed**, plus pinned Mergin Compose and field-project policy checks. |
| LNEG retirement | **2 passed**, exercising fresh and upgrade databases with retained evidence. |
| Approach/frontend regressions | **9 contract + 23 web tests passed**; four Chromium scenarios passed across desktop/mobile widths and light/dark themes, with real terrain range reads and current symbols. |
| Static validation | API type check, shell syntax and diff whitespace checks passed. |

The fresh fixture applied all 333 immutable migrations through
`328_acquisition_frontier_halo.sql`, replayed the chain, verified hashes and
schema invariants, checked readiness using the API role, and rejected a backwards
target. Both historical templates were exercised. All database and HTTP fixture
services were local.

## Failure reconciliation

The [baseline complete exercise](evidence/backend-integration-exercise-20261017.json)
recorded 72 passing and 32 failing fixtures, with 188 passing and 114 failing
assertions. The repair receipt names all 114 former failures and maps each of
the 32 fixtures to its current passing result and repair rationale. All 104
baseline fixtures still execute.

Three runtime corrections were required:

- Probe admitted runnable jobs before potentially expensive maintenance reads;
  retry, lease and pause rules still govern admission.
- Recover missing raw files needed by an active selected scan or source
  registration, including the period before a native download plan exists.
- Align the scheduler frontier with authoritative acquisition admission:
  native batches need a 256 m neighbourhood, while retained raster batches
  preserve their core acquisition footprint. Migration 328 is append-only.

The remaining changes repair stale fixtures and expand their replacement
coverage. Current scanning tests now create persistent selections, retain
mandatory masks and qualify synthetic native detectors through the real
activation flow. Retired automatic scheduling and raster/visual publication
paths have explicit rejection and historical-evidence preservation checks.
Native completion tests verify artifact bytes, source identity, admission,
spatial receipts and immutable replay.

Historical approach conversion starts at its actual migration boundary and
upgrades committed records using the migration CLI. Current approaches use V3
Sector boundary destinations and retain their mutation, fork, regrouping and
publication checks. Queue and retention fixtures use proper lease transitions,
completion evidence and explicit storage pressure.

The evidence-selection instability was a fixture revision mismatch: it created
random distinct scanner revisions while expecting a single cross-revision
winner. Single-winner cases now share an explicit revision. Ten deterministic
UUID/insertion-order cases and a separate cross-revision filtering case passed
in both the focused and complete runs. Historical inference and human evidence
remain covered separately.

The [initial qualification receipt](evidence/backend-qualification-20261017.json)
and baseline exercise remain retained as historical evidence. Earlier failures
are superseded by this complete passing run; they are not hidden by a filter or
skip.
