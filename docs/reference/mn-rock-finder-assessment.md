# mn-rock-finder assessment

Reviewed [LoganJonesDevelopment/mn-rock-finder](https://github.com/LoganJonesDevelopment/mn-rock-finder) at commit `e250fd28c025ae4a6f41c3172af0ec717b009703`, on 2026-09-14. The project supplies useful terrain-processing ideas. It is not an independent visual detector or a human-feedback training system.

| Reviewed behavior | Rockdev implementation decision |
| --- | --- |
| Local terrain relief combined with slope identifies short steep rises. | Use native terrain morphology, with multiscale background removal and separate object watershed. Keep attached short faces distinct from objects. |
| Detector defaults use 50° slope and 3 m relief in a 3 m neighborhood. | Keep Rockdev's approximately 2 m object target. Base slope is optional evidence and never an eligibility threshold. |
| Invalid terrain boundaries are explicitly excluded from numerical detection. | Use actual native point neighbours; do not interpolate missing elevations. Retain source-boundary uncertainty and mandatory polygon masks. |
| Window processing limits memory consumption. | Preserve source-native point coordinates in bounded reads; overlapping analysis windows use half-open ownership and metric source receipts. |
| Region-focused acquisition and filtering reflect Minnesota scouting. | Reuse Rockdev's Portugal sources, territories, rights and scheduling. |
| Broad land-cover masks and separation radii can remove adjacent objects. | Reject verified structures separately; retain beach/deposit contexts and split nearby object footprints conservatively. |
| Aerial imagery supports inspection. | Imagery remains inspection context. Current discovery is exclusively point-cloud based. |

The first three behaviors are visible in [detect.py](https://github.com/LoganJonesDevelopment/mn-rock-finder/blob/e250fd28c025ae4a6f41c3172af0ec717b009703/detect.py); bounded acquisition/processing is illustrated by [window_detect.py](https://github.com/LoganJonesDevelopment/mn-rock-finder/blob/e250fd28c025ae4a6f41c3172af0ec717b009703/window_detect.py). The upstream heuristics are not evidence of individual-boulder accuracy in Portugal.

Rockdev's implementation uses these processing concepts without copying application source. Its three branches, geological evidence gate, object identity, training records and evaluation remain Rockdev behavior. The upstream [MIT licence](https://github.com/LoganJonesDevelopment/mn-rock-finder/blob/e250fd28c025ae4a6f41c3172af0ec717b009703/LICENSE), copyright 2026 Logan Jones, is retained in [third-party/mn-rock-finder-LICENSE](third-party/mn-rock-finder-LICENSE). Preserve that notice if source portions are incorporated later.

## Native point revision, 2026-10-14

`point-prominence-faces-v2` implements multiscale relief and watershed proposals
on a graph of actual point coordinates. Independent connected-face proposals
retain short faces and large cliffs crossing processing windows. No raster
fallback, flat-base gate, landing-surface gate or candidate score cutoff applies.
Height estimates, observed lower bounds, partial extents, uncertain material and
unobserved bases are explicitly distinguished. Geology, urban and open/inland
water exclusions remain mandatory. This restores useful proposal mechanisms
from the earlier detector without treating upstream heuristics as field accuracy.
