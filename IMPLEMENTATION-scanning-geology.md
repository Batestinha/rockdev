# Scanning and local geology implementation evidence

The implementation is based on deployed RockDev commit `65ef5d6`, including the
concurrent boulder saving fixes. The named “Fix boulder saving issue” session
recorded successful commit and deployment at 2026-09-20 16:02 UTC, clearing the
user's commit/deploy hold. Migrations 155–156 are preserved; this change adds
157–184. Runtime rollout follows [the operator procedure](ops/discovery/LOCAL-GEOLOGY-SCANNING.md).

The change provides immutable local carta originals, sheet-specific legends,
spatial derivation and qualification, local coordinate context, portable geology
packets with v5 import compatibility, conservative partial geology/urban masks,
editable frozen scanning stages, finite manual requests, atomic completion and
pause decisions, and persistent per-user notifications. Workers and host hints
share stage eligibility; leased work and historical receipts are preserved.

## Retained evidence, 2026-09-20

Acquisition directory on strongsidecar:
`/home/strongsidecar/rockdev-geology-acquisition-20260920`.

- 174 carta inventory entries: 136 public PDFs retained with hashes and OCR,
  38 unpublished. The complete official sheet index contains 184 features and
  binds its count, identifiers and pages. Index footprints are discovery metadata.
- Pilot sheets 38-B and 34-B have 31 assisted legend entries each, with separate
  Portuguese/English text, original swatches and retained full legend images.
  Shared printed symbol groups remain grouped. Conventional signs and remaining
  sheets still need structured extraction and independent review.
- Initial imported document manifest: `6604e53484078f4e3dbe7211cadd168c17fe4cadb39b1470855d3e681d8c2aee.json`.
  Its exact file SHA-256 is `65c7b4472cf9b2666e00efa6f7172a6cbfaeee4804f17ce75e211c75474dc67b`.
  It is DOCUMENTS, with neither ranking nor exclusion qualification.
- The user supplied the statistics-form details. All 136 published ZIP/JPG
  originals and 130 explanatory booklets are now retained, including 133 JGW
  files. Three approximate JGWX files are separately retained as metadata and
  require alignment review. The ordinary two-step LNEG download flow is supported.
- The two pilots provide full-resolution local raster tiles and more than 14,000
  provisional, unknown or conflicting regions. Classification resolution is
  bounded independently of the raster tiles, and its uncertainty is recorded.
  Neither pilot is qualified to rank or exclude scanning work.
- Complete official imports: SNAC 236, REFLOA-RF 211, REFLOA-AICNF 196.
  Arrábida is derived from the official park geometry. REN remains FAILED and
  required after bounded official endpoint timeouts. Partial and failed sources
  are never represented as complete or silently omitted.

## Isolated qualification

The dedicated PostGIS container uses loopback port 55488 and separate disposable
fixtures; it contains no production writes or live accounts. The retained
mainland boundary creates 342,742 land cells, independent of the old partially
seeded priority grid. Its full preview completed in 1,047 seconds. Applying it
completed in 6.4 seconds and selected Arrábida as ACTIVE with 585 assigned cells
and pause-after-completion enabled. Counts are calculated from frozen snapshots.
The native park centroid is approximately [-9.043492716, 38.475527047], with 8 km
bands. Missing REN leaves 200,981 cells unresolved in this rehearsal; these are
not silently assigned to the final mainland stage.

Retained proof files include `seeded-preview-progress.json`,
`seeded-activation-proof.json`, and `pilot-legend-offline-proof.json` in the
acquisition directory. The offline pilot proof includes seven sheets, 71 retained
assets and all 62 pilot swatches. A separate 360,000-cell scheduling fixture kept
all seven probes below 1.5 seconds; the slowest was 465 ms.

Validation includes strict types, PostgreSQL lifecycle and authorization tests,
concurrent completion/claim transactions, seven real Chromium UI checks, real
raster/ML partial masks, source-bound PDF/swatches and offline tamper rejection,
and importer fixtures for interrupted or incomplete inventories. The legacy
adjoining-geology precision failure was fixed without filling real gaps. A
historical intentionally skipped integration case is not counted as passing.

Production import and plan activation must record their actual image/source and
operation receipts. The document release must remain unqualified until spatial
originals and independent controls are available. Keep REN required while its
source issue is unresolved, and preserve the existing global stop and pause state.

The production preview evaluated all 342,742 selected cells: 141,761 assigned,
200,981 unresolved, 5,160 partially excluded and 5,198 fully excluded. Its retained
SHA-256 is `18ab199e78eedbd9d1dc8bc301e23291e1a40a8f8aaf273ff3ab3b64289b43d5`.
Revision 1 was applied as execution `fa31a228-62ae-4c30-98da-fa520f663789`, with
Arrábida active and the existing global processing stop preserved.

The production preview exposed a settlement lookup sharing its spatial index
with approximately 2.26 million exclusion features. Migration 181 adds indexes
restricted to verified settlement footprints without changing masks or selection
inputs. An isolated 100,000-building regression retained the identical partial
mask while reducing the lookup from approximately 649 ms to 2.3 ms; 25 subsequent
lookups stayed below 2.7 ms. The API database role was also verified.

Migrations 182–183 resolve indexed cell membership before source and payload
compatibility, retaining query plans across publication backlogs. Plan application
reuses the frozen preview counts instead of rereading every large policy mask.
Pilot geometry is normalized on a shared precision grid across GEOS versions;
coverage residuals are densified and measured in the native projected CRS, with
the one-square-metre completeness limit preserved.

Migration 184 adds narrow indexes for maintenance admission over immutable
candidate, receipt and assessment records. This keeps host hints from reading
large evidence bodies just to check status and identity under storage load.
