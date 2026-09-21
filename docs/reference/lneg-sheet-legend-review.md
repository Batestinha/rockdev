# LNEG 1:50,000 sheet legends

The mainland index contains 174 positions, including `25-CD_29-A` and `44-CD`.
LNEG provides a map PDF for 136 positions; the other 38 are marked `UNPUBLISHED`.
Its 2026-09-19 snapshot is `services/api/src/rockdev/lneg-sheet-inventory.json`.
The operator retains the official PDF and georeferenced ZIP outside Git and imports immutable,
content-addressed derivatives. RockDev reads the active release locally; map display, legend text,
point context and offline packs do not call LNEG at request time.

The literal printed legend and map image come from the retained sheet raster. Point context,
priority and exclusion use the separately retained complete official CGP50k vector inventory.
That vector snapshot is qualified at its stated 1:50,000 scale and can exclude only the unsuitable
part of a cell after contact uncertainty is removed; it does not turn OCR or raster colours into
material evidence.

Run `prepare-lneg-carta-profiles.py` against the retained complete index before digestion. It binds
each JPG/world file to its exact source digest, checks the printed frame against the official index,
records missing controls and alignment uncertainty, and selects a side-margin legend crop. JGWX
files remain a distinct source kind with their declared CRS and auxiliary control evidence. A
raster-first profile produces one explicit `UNKNOWN` region over the map frame, so it supplies the
original map and literal OCR legend without making a geological unit claim.

Prepare one private OCR packet with `python3 scripts/prepare-lneg-sheet-legend.py 34-B --output /tmp/lneg-34-b-review`.
OCR is only a transcription aid. Generated legend lines use synthetic `ocr-*` identifiers and are
never associated with a colour swatch or map polygon. A reviewer must compare **every** unit, structural symbol,
and cartographic symbol with the original PDF, record the source symbol count, preserve the
Portuguese text, and check the English term and symbol description. The PDF hash binds that
review to an exact source version. Check and cite reuse rights for the exact printed sheet;
rights for a different LNEG vector dataset do not establish rights for this PDF.

Add a reviewed version to `services/api/src/rockdev/lneg-reviewed-legends.ts` only after those
checks. `LnegSheetLegendVersionSchema` rejects incomplete counts, repeated IDs, missing unit
entries, and missing review or rights evidence. Each sheet has at most one active version in
that file. A corrected sheet gets a new version and a fresh PDF hash and review. The API
returns `PENDING_REVIEW` until this gate passes, so OCR text is never presented as geological
fact. A raster-only sheet returns `UNKNOWN` point interpretation with its map and uncertainty;
qualified point-unit geometry continues to use separately verified vectors at their stated scale.

Source index: https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp50k/
