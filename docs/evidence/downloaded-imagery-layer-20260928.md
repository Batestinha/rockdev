# Downloaded imagery outside candidate inspection — 2026-09-28

The normal Map & layers → Raster maps list now includes **Downloaded imagery**.
Previously, retained source imagery was exposed only while inspecting a pinned
scan candidate. The candidate view keeps its existing source-specific label
and binding. The normal view uses the existing versioned local publication
API and native PNG tiles, with their source attribution, licence and coverage.
It remains an optional layer and retains the user's visibility choice.

This makes already retained cells available independently of the national
imagery endpoint. It does not acquire new imagery or claim national coverage.
Outside retained coverage, the panel reports no published data in that view.
Transparent pixels remain uncovered pixels. No source receipt was changed and
no new raw download, media deletion or production database write was performed.

Chromium and Firefox each passed four real public browser checks with candidate
static UI files and the deployed authentication, API and publications:

1. The public catalog supplied one retained cell at revision 602, native 25 cm
   DGT 2025 imagery with CC BY 4.0 attribution and immutable offline eligibility.
2. With national orthophotos switched off, downloaded PNGs contained visible
   source pixels and painted over 411,000 changed map pixels in each browser.
3. Reload retained the downloaded layer's visibility and painted imagery while
   national orthophotos remained off.
4. A nearby location outside the retained cell showed unavailable coverage.

Both journeys had no page errors or field writes. These checks qualify online
delivery of retained imagery, rather than a fresh national imagery download or
a complete offline imagery pack. The full offline UI remains gated separately.

Private evidence is retained under
`/home/sidecar/rockdev-release-artifacts-20260927/`:

| Browser report | SHA-256 |
| --- | --- |
| `downloaded-imagery-live-chromium-candidate-raster-control-5e1b0cf/report.json` | `6afedaa3db3279e9b231a97cedf4aca8db3dbcddaeda1b5a56c4a6c39271d08f` |
| `downloaded-imagery-live-firefox-candidate-5e1b0cf/report.json` | `254cf240bb536310f1b7cd3d27a1cbe066d031ff82482b91f9d0a87e2b435d45` |

Production journeys are recorded after signed image deployment.

## Deployed-site qualification

After signed release `rockdev-map-frame-d6e0b25-20260928`, Chromium and Firefox
each passed all four checks against the deployed public assets and API, without
a candidate proxy. Each decoded 65,536 opaque pixels in the tile containing
the known covered map center and painted over 420,000 changed map pixels.
Reload kept the visibility settings, and the nearby uncovered view reported
unavailable coverage. There were no page errors or field writes.

An initial Chromium assertion selected the first arriving tile, which was an
uncovered edge tile and correctly transparent. That failed report is retained
as `downloaded-imagery-live-chromium-d6e0b25/report.json`. The journey now
selects the actual tile containing the known covered center, independent of
network arrival order. Transparent edge coverage remains unchanged.

| Deployed report | SHA-256 |
| --- | --- |
| `downloaded-imagery-live-chromium-covered-tile-d6e0b25/report.json` | `dcf8eec9669a47fd5583df84469317f7f28bb9878b3c96d03d3bdce5a30285ed` |
| `downloaded-imagery-live-firefox-covered-tile-d6e0b25/report.json` | `26a29ca6e09047ee7a7ab8776c4bfb2d2ffbf19958c62c4b927cb5b7b249ddf8` |
