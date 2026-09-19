# LNEG 1:50,000 sheet legends

The mainland index contains 174 positions, including `25-CD_29-A` and `44-CD`.
LNEG provides a map PDF for 136 positions; the other 38 are marked `UNPUBLISHED`.
Its 2026-09-19 snapshot is `services/api/src/rockdev/lneg-sheet-inventory.json`.
RockDev shows an available sheet PDF inside the app while its structured legend is pending review.
The sheet PDF is loaded from LNEG; RockDev does not store or redistribute it.

Prepare one private OCR packet with `python3 scripts/prepare-lneg-sheet-legend.py 34-B --output /tmp/lneg-34-b-review`.
OCR is only a transcription aid. A reviewer must compare **every** unit, structural symbol,
and cartographic symbol with the original PDF, record the source symbol count, preserve the
Portuguese text, and check the English term and symbol description. The PDF hash binds that
review to an exact source version. Check and cite reuse rights for the exact printed sheet;
rights for a different LNEG vector dataset do not establish rights for this PDF.

Add a reviewed version to `services/api/src/rockdev/lneg-reviewed-legends.ts` only after those
checks. `LnegSheetLegendVersionSchema` rejects incomplete counts, repeated IDs, missing unit
entries, and missing review or rights evidence. Each sheet has at most one active version in
that file. A corrected sheet gets a new version and a fresh PDF hash and review. The API
returns `PENDING_REVIEW` until this gate passes, so OCR text is never presented as geological
fact. A raster sheet has no authoritative point-unit geometry; point context uses separately
verified vectors at their stated source scale.

Source index: https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp50k/
