# Discovery context and current scan selection

Only completed scans replace the previous result for the same source, modality,
native CRS and core cell. A completed empty scan retires its unreviewed proposals;
an incomplete, failed or cancelled scan does not. Request order prevents an older
delayed job from replacing a newer completed request. Raw candidates, receipts
and observations remain immutable. If a reviewed or linked human object loses
all current scan evidence, its historical evidence remains available with the
recorded human presence, absence or uncertainty.

Mapped artificial surfaces are unioned before calculating covered area, avoiding
both fragmented-building misses and double counting overlapping map features.
A boulder anchor inside a verified mapped building or paved surface is also an
exclusion. These checks do not apply a radius around a town or a geological veto.

Road corridors are a separate inferred review context. Known at-grade vehicle
roads use an explicitly recorded width when valid, otherwise a conservative
3 m total corridor. Trails, pedestrian ways, bridges, tunnels and nonzero layers
are excluded from this inference. Corridor provenance records the original OSM
way and tags, inferred width, packet digest and source extraction. A corridor at
the candidate anchor or intersecting a short cliff's base places that candidate
in review. It is not recorded as verified pavement, unsuitable geology or a
human-negative training label. An accepted human-positive observation overrides
inferred road context, while verified mapped-surface checks remain separate.

Standalone OWL-ViT bootstrap proposals remain accessible as review leads with
`BOOTSTRAP_VISUAL_REVIEW_REQUIRED`. Geometric corroboration or an accepted human
positive satisfies the bootstrap-presence check, while the exposed-height range
still applies independently. A qualified, activated trained visual model remains
an independent discovery source; a predicted image box does not measure height.

The native detector requires a connected summit cap and a supported steep flank;
isolated high pixels and smooth mounds do not establish a boulder. Measurements
use the actual connected published footprint. A short-cliff profile cannot cross
a resolved boulder footprint, preventing the same block from supplying both
objects. Both boulders and short cliffs require exposed height within **2–10 m
inclusive**. Oversized blocks retain their suppression footprint so their flanks
are not reclassified as short cliffs. Distinct neighboring objects are retained.

The effective-candidate view also enforces the boulder height range on retained,
learned and visual evidence. Unknown height, height below 2 m, or height above 10 m
keeps an object out of ordinary candidates, with an explicit reason available in
review. A human presence observation does not supply a missing height or bypass
the cap. Historical source evidence and human observations remain immutable.

Discovery is presented in two groups. **Direct boulder detection** contains
boulder candidates and short cliffs with gentle bases, both 2–10 m high.
**Plausible location to find boulders** contains **Rockfall from adjacent cliff**
opportunities (`CLIFF_TO_APRON` in stored evidence). These describe a source
cliff above receiving ground; they do not assert that a boulder was detected.

Rockfall sources require an actual crest-to-toe height **strictly greater than
20 m**, a supported steep face, and a connection to gentle ground below. Long
downhill runout cannot inflate a short source face's measured height. Recognized
individual blocks, including blocks excluded by the boulder height cap, cannot
supply an adjacent-cliff source. The current-candidate view independently rejects
unknown source heights and sources at or below 20 m; a human kind/presence change
does not substitute an unrelated object's height for a cliff measurement.

The apron is the edge-connected observed ground with slope at most 18°, bounded
within 12 m of its anchor. It must cover at least 9 m² and contain a resolved
2×2 m core. Its published footprint and slope measurements include that ground,
excluding adjacent steep faces and missing data. The radius bounds the search;
it is not a circle whose surrounding slopes are averaged into the apron.
Roughness of the measured base after removing its overall tilt contributes only
to ranking. Smooth receiving ground remains a valid search opportunity. These
terrain estimates do not establish rockfall occurrence or climbing suitability.

Competing image explanations can supply narrowly localized review context, with
their original source, scores and completed receipt retained. These are model
hypotheses, not verified surfaces or human training labels. The initial replay
did not demonstrate roof recognition: all queried urban objects remained below
the strict matching threshold. Extra prompts also did not remove the seven
open-beach bootstrap leads. The explicit bootstrap review gate, not those prompts,
is what withholds these unsupported proposals from the ordinary candidate map.

Mapped footprints may be incomplete, and bare-earth height data alone does not
establish rock material. Remaining candidates are unverified leads. Human review
and source-specific held-out evaluation remain necessary before claiming detector
precision or deploying a trained model. At this release, registered discovery
scans cover a single 512 m Sesimbra cell; national source acquisition counts are
not completed national discovery coverage.

## Additive road packet installation

`scripts/import-discovery-road-corridors.ts` consumes a strict
`topomare.rockdev.road-corridors.v1` JSON manifest and a separate NDJSON file of
unchanged raw OSM LineString features. The manifest binds the current geographic
snapshot, original PBF/source SHA, complete extraction SHA and size, spatial
coverage, corridor policy, and subset SHA/size/count. Limits are 256 MiB,
500,000 records and 2 MiB per record. The importer validates every record and the
complete digest before opening a database connection, then repeats the digest
check during insertion.

Within the released operator image, validate an immutable packet first:

```sh
node --import tsx scripts/import-discovery-road-corridors.ts \
  --validate-only --manifest /inputs/roads.json --features /inputs/roads.ndjson
```

After the additive migrations through 108, import under the existing coordinated
maintenance lock and the operator's existing Rockdev database-file binding:

```sh
node --import tsx scripts/import-discovery-road-corridors.ts \
  --manifest /inputs/roads.json --features /inputs/roads.ndjson
```

The database binding is `ROCKDEV_DATABASE_URL_FILE`. The importer changes only
the new corridor packet/features tables. It verifies the base snapshot is active
and its source/extraction matches; existing search entries, mapped exclusions and
snapshot metadata remain unchanged. Each packet is one transaction using at
most 250 records or 4 MiB per SQL batch, a 30 s statement limit and a 5 s lock
limit. A failure rolls back that packet; replaying an installed identical packet
returns its retained identity without another activation.

Packets for different spatial bounds are additive. A later packet for the same
exact bounds and base snapshot replaces that scope's previous corridor context;
the old packet and features remain retained. An empty replacement explicitly
clears that scope. Do not split one region into byte chunks with identical bounds,
because these are replacements. Split spatially instead and include ways crossing
the boundary in both inputs; the importer clips each corridor to its declared
coverage. Source snapshot changes deactivate associated old corridor packets.
Normal bounded context reconciliation applies each activation to current objects.
