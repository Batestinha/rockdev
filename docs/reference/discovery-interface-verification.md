# Discovery interface verification

The current Chromium proofs exercise candidate review through the physical-place workflow. They
use retained read fixtures and intercept writes in memory; they create no production session or
field data. Persistence and authorization remain covered by the API/PostGIS checks.

`scripts/tests/discovery-lifecycle-browser.mjs` verifies that the detector panel offers optional
place photos without the retired field-observation form, permits an early development place to be
saved without a photo, preserves Locate, fits a 390-pixel viewport, and keeps discovery feedback
administration available. `scripts/tests/workspace-discovery-browser.mjs` verifies the complete
workflow: save without photos, add multiple photos later, retry an interrupted upload completion,
provision named Drawpile layers, open the exact native session, verify the export receipt, and use
the same multi-photo flow for manual boulder creation.

The [2026-09-14 retained receipt](evidence/discovery-ui-proof.json) and its linked screenshots bind
the former field-observation and manual source-annotation interface. They remain historical release
evidence; those write controls and their browser harness have been retired.

These checks establish interface behavior, not detection accuracy. The separate map proof covers
terrain rendering, names/POIs, geographic search and a current offline map bundle.
