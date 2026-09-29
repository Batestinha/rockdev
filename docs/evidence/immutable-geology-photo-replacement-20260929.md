# Immutable geology and photo replacement — public qualification

Completed 2026-09-29T15:23:18.155Z. Runtime source is `06ddcb35fcaa02b70aedd4c7652eb8a33ef86029`;
compiler source is `a01c64940cea7fb41ff05b0cb01b884ba260ab29`. Later
compiler commits changed only the off-host CLI. Runtime images retained their
original source binding.

## Signed production release

Application release `rockdev-immutable-geology-photo-06ddcb3-20260929`
was activated and verified through Platform's coordinated signed procedure.
Migration `231_geology_data_releases.sql` is append-only. Narrow database
and runtime backups and the previous signed application release are retained.
Configured Google build parameters, scanning pauses and other application
images were preserved.

Data release `6afd077e-4ccd-46b5-b06a-a41593e4d9df` was installed and activated through the
signed, digest-qualified data image and the owned one-shot operator boundary.
It contains **55,045 official polygon units**, **183,712 tiles at zooms 8–15**,
and the original 222 acquisition pages. The canonical manifest checksum is
`4eb4611e22ac464fd02fd592c7636ba82fe73558f18827d9c49d26f49294a2f6`.

All required tile coordinates and packet size bounds were verified. SQLite
integrity, original-source checksums and the sparse cover passed. Five mainland
and island samples passed context, frozen-region and pixel comparisons; their
zoom 11 and 15 packets were bit identical to the canonical renderer. Zoom 8
packets were read and bounded; the individual pixel comparison was omitted at
that zoom under the qualification heap budget. Cold/warm 64-tile local reads
took 159/13 ms,
and point reads left 90 MiB of heap under the 256 MiB limit.

## Public browser and saved-area journeys

| Engine | Role | Result |
|---|---|---|
| chromium | contributor_a | Passed |
| firefox | contributor_b | Passed |
| chromium mobile | admin | Passed |
| chromium | viewer | Passed |

All journeys used native public authentication and real APIs. They checked
visible Sintra granite pixels, All/None and parent/child filtering, bilingual
search, tri-state parents, original-scale inspection and right-click context
with an outline pinned to the same retained revision. Filters kept the map
frame and camera stable. Viewer write controls remained unavailable.

A real v7 saved area retained the activated geology manifest and frozen
polygons. After a native cold reload with networking disabled, granite shading,
layer inspection, right-click context and the mapped outline remained usable.
Workspace refresh used v12; protected photos remained a separate selection.
The host pressure guard temporarily entered maintenance during data import.
After normal pressure, storage and maintenance checks, the work timer was
restored using the existing admission policy. The map pack then used the
normal shared scheduler without cancelling another member's processing job.

The separately qualified worker source is `a44ff1a166a5ecf4459eeb9da3aa2f12f12388e6`.
Its signed release `rockdev-map-pack-quantum-a44ff1a-20260929` changes only the map worker
image. It preserves native tools, locks and receipts while using the existing
780-second admission for successive checkpoints, with a 60-second reserve and
a 64-checkpoint limit. Twenty focused tests, five image tests and strict
typechecking passed. The first public pack runner reached its 30-minute wait
limit while the shared queue was busy; a fresh native browser recovered the
original request and completed the saved-area journey. The pixel check waits for native saved-area reopening and integrity verification;
earlier attempts sampled before mounting was complete. Failed runner evidence
is retained.

## Permanent proposal photo replacement

The unsaved proposal sidepanel keeps **Choose geotagged photo** / **Replace
geotagged photo** visible. Public Chromium, Firefox and mobile journeys verified
that replacement keeps form fields and other attachments and offers explicit
Keep current / Use photo coordinates. The native offline journey used different
original/replacement bytes and GPS positions outside saved areas. Reconnection
applied the original v9 batch identities and uploaded one correct protected
original, with its pixels and checksum verified.

Six labeled field fixtures were archived at revision 5 and independently read
back through public APIs. Their protected originals and evidence remain retained.
The four-member temporary Platform cohort was retired; grants and sessions
closed, credentials and temporary administration were removed, and the existing
human inventory and sole owner administrator remained unchanged.

Credential-free receipts, image SBOMs/provenance, checksums, browser reports and
pixel artifacts are retained in the private `legend-rock-sintra` release
artifact directory.
