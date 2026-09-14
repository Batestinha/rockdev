# Discovery interface verification

The current review and annotation components passed the Chromium development proof on
2026-09-14. Read responses and preview images come from the separately verified, actually issued
Praia da Califórnia LiDAR and visual jobs. The harness intercepts writes in memory; it creates no
human observations, training truth or production session. Persistence and authorization are
covered by the separate API/PostGIS checks.

The [retained receipt](evidence/discovery-ui-proof.json) binds the component source, checks and
screenshots. The checks cover:

- The selected physical object's coordinate is preserved by Locate.
- Presence cannot be confirmed without a current photo and GPS.
- An uncertain review creates no presence truth or geological assertion.
- Both orthophoto and LiDAR previews support pointer boxes and independently marked objects.
- Switching modalities hides the preceding scene's annotation controls until the new scene loads.
- Marking one object leaves unmarked background unknown; a whole-window review is explicit.
- The review fits a 390-pixel mobile viewport without horizontal overflow.
- Offline mode disables observation writes and removes or disables annotation writes.

The field form also exposes the observed feature kind, separate from climbing suitability, base
and access. Its confirmed field observation retains the selected kind; an uncertain desktop review
does not silently reclassify the prediction. Source annotations reset when the physical object
changes, so a box or selected source cannot carry over to a newly selected boulder.

Captures: [desktop review](evidence/discovery-review-desktop.png),
[mobile review](evidence/discovery-review-mobile.png),
[orthophoto annotation](evidence/discovery-annotation-visual.png),
[LiDAR annotation](evidence/discovery-annotation-lidar.png).

These checks establish interface behavior, not detection accuracy. The separate map proof covers
terrain rendering, names/POIs, geographic search and a current offline map bundle.
