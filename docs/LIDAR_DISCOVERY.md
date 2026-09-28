# LiDAR discovery

Rockdev scanning uses LiDAR terrain only. Geometry inference remains available;
trained terrain models can add predictions when activated. Image detectors, image
training, image scan scheduling and their UI choices are retired. DGT acquisition
for new scanner cells requests MDT50 only. Orthophoto basemaps, saved map imagery,
protected photos and historical scan receipts remain available.

Migration 229 cancels pending image scan, learning and publication jobs, prevents
new image jobs from running, and evaluates existing frozen scan selections using
LiDAR alone. It does not rewrite frozen plans or receipt hashes. New plans accept
only LiDAR. Completed image evidence is retained for provenance and does not enter
current candidate results. A new context epoch removes visual surface inference
from current assessments. National pause controls are preserved.

Migration 230 removes existing candidates outside the latest verified ARRABIDA
boundary snapshot from map, list and direct candidate reads. It uses ST_Covers on
candidate locations: polygon holes are outside and boundary points are inside.
Objects with retained candidate locations inside the park are kept. The immutable
removal ledger records the boundary snapshot and retained candidate IDs. Source
runs, receipts, annotations, evidence and developed places are preserved. This is
an existing-candidate cleanup; it does not change future scan selection areas.

Deployment requires the signed operator to apply migrations through
`230_arrabida_candidate_removal.sql` and pass release readiness. Coordinated image
activation does not apply database migrations. Operator Compose invocations need
the `heavy` profile to resolve the readiness dependency graph; use
`run --rm --no-deps` with the explicitly selected operator job.
