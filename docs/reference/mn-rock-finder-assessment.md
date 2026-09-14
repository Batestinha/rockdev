# mn-rock-finder assessment

Reviewed [LoganJonesDevelopment/mn-rock-finder](https://github.com/LoganJonesDevelopment/mn-rock-finder) at commit `e250fd28c025ae4a6f41c3172af0ec717b009703`, on 2026-09-14. The project supplies useful terrain-processing ideas. It is not an independent visual detector or a human-feedback training system.

| Reviewed behavior | Rockdev implementation decision |
| --- | --- |
| Local terrain relief combined with slope identifies short steep rises. | Use native terrain morphology, with multiscale background removal and separate object watershed. Keep attached short faces distinct from objects. |
| Detector defaults use 50° slope and 3 m relief in a 3 m neighborhood. | Keep Rockdev's approximately 2 m object target. Short-face slope and base thresholds belong to their independent branch. |
| Invalid terrain boundaries are explicitly excluded from numerical detection. | Fill only for kernel evaluation; retain validity masks and source-boundary uncertainty. Test nodata seams. |
| Window processing limits memory consumption. | Preserve source-native pixels in bounded reads; overlapping analysis windows use half-open ownership and metric source receipts. |
| Region-focused acquisition and filtering reflect Minnesota scouting. | Reuse Rockdev's Portugal sources, territories, rights and scheduling. |
| Broad land-cover masks and separation radii can remove adjacent objects. | Reject verified structures separately; retain beach/deposit contexts and split nearby object footprints conservatively. |
| Aerial imagery supports inspection. | Independent visual discovery and trainable models are implemented by Rockdev's visual branch. |

The first three behaviors are visible in [detect.py](https://github.com/LoganJonesDevelopment/mn-rock-finder/blob/e250fd28c025ae4a6f41c3172af0ec717b009703/detect.py); bounded acquisition/processing is illustrated by [window_detect.py](https://github.com/LoganJonesDevelopment/mn-rock-finder/blob/e250fd28c025ae4a6f41c3172af0ec717b009703/window_detect.py). The upstream heuristics are not evidence of individual-boulder accuracy in Portugal.

Rockdev's implementation uses these processing concepts without copying application source. Its three branches, geological evidence gate, object identity, training records and evaluation remain Rockdev behavior. The upstream [MIT licence](https://github.com/LoganJonesDevelopment/mn-rock-finder/blob/e250fd28c025ae4a6f41c3172af0ec717b009703/LICENSE), copyright 2026 Logan Jones, is retained in [third-party/mn-rock-finder-LICENSE](third-party/mn-rock-finder-LICENSE). Preserve that notice if source portions are incorporated later.
