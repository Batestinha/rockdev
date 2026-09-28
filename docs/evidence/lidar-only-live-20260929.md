# LiDAR-only discovery and Arrábida cleanup — 2026-09-29

## Deployed behavior

Image inference, training, evaluation, publication and scanner source acquisition
are retired. New acquisition requests obtain terrain only. The worker rejects
image and mixed scan work before native execution. The native runtime contains
no visual detector packages or bundled visual model weights. Scanning and
learning controls offer LiDAR only. Historical image receipts and source
evidence remain immutable; orthophoto basemaps and protected photos are retained.

Migration 230 removes existing candidate objects whose retained locations are
all outside the verified official Parque Natural da Arrábida boundary. Map,
list, effective-candidate and direct-detail reads all honor the immutable
removal ledger. Polygon holes are outside and boundary points are inside.
Developed places, annotations, media and original source evidence are preserved.
Future scan area selection is unchanged; national scanning stays paused.

## Signed application release

Release `rockdev-lidar-only-6316a60-bound-20260928` activated source
`6316a60b41fa0d9b261473e47276dd62e657653f`, tree
`a8842ddc9e2f9e6cb74e567918366a9db946ad0f`. Signed inventory SHA-256:
`fe941473d77fb520536ceb5a25c2174607410c39d628854106c6bc89fbb08e18`.

| Role | Immutable image digest |
| --- | --- |
| API | `sha256:e68ce10cd50be48ebc0ee33384130e1368403f331fdbd936b75567051ed512ba` |
| Web | `sha256:640b11121cbedbca7e95a8fd9506d64f47449b249f58c8625ce43a7a787d4b78` |
| Operator | `sha256:dba58795b08a8a98fbe62ef7bf44ccc00157e1d283a0743d9cacd8735861ab7a` |
| Native worker | `sha256:8d53ca90ac4725ffc50210e0689b3e953db7c548c0a675c5d913f004cb32877a` |

Images were built off host with provenance and SBOM, published and verified by
digest, then signed, staged and activated through Platform's coordinated release
procedure. Activation passed four probes. Service verification confirmed the
signed release. Only Rockdev changed.

The first live database read caught unapplied migrations after image activation:
coordinated activation does not execute operator jobs. The signed operator then
applied migrations 229 and 230, and runtime configuration advanced atomically
from migration target 228 to 230. Operator readiness passed with 232 immutable
migration entries and no Mergin, Drawpile or map-pack backlog. The deployment
gates and example now accept and require the current target; documentation
makes the explicit migration/readiness step and Compose profiles visible.

## Production readback

Read-only queries use Rockdev's API role and a ten-second statement timeout.
The actual compiled candidate service was used to check both removed and
retained candidate details. No test accounts or synthetic field records were
created on production.

| Check | Result |
| --- | ---: |
| Existing candidate objects removed from active results | 8,502 |
| Original candidate evidence records retained for those objects | 11,503 |
| Image jobs cancelled with `IMAGE_SCANNER_RETIRED` | 180 |
| Queued or running retired image work | 0 |
| Active image evidence | 0 |
| Active evidence outside the official park polygon | 0 |
| Remaining active LiDAR evidence records | 28,300 |
| Removed candidate detail | Hidden |
| Retained candidate detail | Readable, LiDAR only |
| MAINLAND, AZORES and MADEIRA pause controls | All paused |

Boundary snapshot: `db570c1d-e4fa-818b-d119-6d776c749af7`, named
Parque Natural da Arrábida. Preflight also found no active outside LiDAR
locations belonging to objects with an inside historical location.

## Verification

- API, web and worker typechecks passed.
- Worker unit tests: 16 passed, including image/mixed execution refusals.
- Scan validation: 10 passed; historical evaluation contract: 16 passed.
- Native terrain/source/map/mask tests: 48 passed; terrain learning: 17 passed.
- The actual final native worker image passed all 65 native tests with network
  disabled, read-only filesystem, non-root user and bounded CPU/memory.
- Isolated PostGIS applied every migration through 230 and passed schema,
  grants and readiness checks. Scanning plan: 11 passed; progress: four passed,
  one intentionally skipped; admission: 13 passed; current evidence: 10 passed.
- Scanner retirement and polygon edge/hole/removal integration: two passed.
- Native publication integration: two passed using a tempfs test directory.
- Isolated browser journey: eight passed, including LiDAR-only scanner choice,
  preview validation, notification persistence and role controls.
- Updated production deployment validation: 40 passed.

Failed attempts remain as evidence. Publication fixtures initially hit the real
20% disk reserve and passed on tempfs without weakening the reserve. Native
fixture mounts needed readable permissions and complete WKT fixtures. Native
packaging initially cleaned the wrong Docker stage and expected an empty model
directory instead of its required empty manifest; both were corrected before
activation. Initial staging rejected mismatched source labels and was replaced
with correctly rebuilt API/web/operator artifacts. That rejected candidate was
never activated.

Private evidence root:
`/home/sidecar/rockdev-release-artifacts-20260927/scanning-assessment-20260928`.

| Evidence | SHA-256 |
| --- | --- |
| `release/worker-native-tests.log` | `4d8cfba8a2d10e6652a9ab75a31a213f8a5f9dcd4241fb68a385b2f0d6d6fab5` |
| `lidar-only-ui-4.log` | `8efb886ff0aab0ca55caa1b8bb5f6b79ec49488893cff529edde750b813298ab` |
| `release-bound/activate.log` | `91847566439618a23802d50094c144bd9df0f70db38d4ddab2434472eefb4e91` |
| `release-bound/migrate.log` | `937a56debe37fa19b142f440af9527cf4b62af5e73ac4b7df6c8f39234b7baca` |
| `release-bound/operator-readiness.log` | `3b91b74dd55d8452311d6c713f6d91e898025733b841dda644165829882a2b37` |
| `release-bound/live-readback-final.json` | `75cbe708bf3b8e757a922ec764d6878a44cffdec39468faad430d52d88f05336` |
| `deployment-gates.log` | `b627482b4b3dba6727523d39788b3cd2317a6ba109b64339de9656a4ac335917` |

## Final deployment configuration release

Release `rockdev-lidar-only-bdf9f48-20260929` activated source
`bdf9f4839ea50cb9f01dda0eb4f2618da8c14d8c`, tree
`a91508fb378cc39c3d4d9cc765b0c60d8db743a4`. Signed inventory SHA-256:
`41711159ce33aab53bcc334ba12fad0baa6608ac9981acb54fa6b33739300a6b`.

This source delta contains only deployment configuration, packaging and evidence.
The API and web images reuse the qualified application bytes and carry the new
signed source identity. Both OCI archives were checked against the preceding
release: rootfs layers are identical, and runtime configuration is identical
except for source labels. The operator overlays the reviewed deployment gates
onto the qualified immutable operator base. The tested native worker digest
remains unchanged.

| Role | Final immutable image digest |
| --- | --- |
| API | `sha256:56abaf47b95ab88e78b86317353601cc1855805808fc3b851e4383a3ce31a3dd` |
| Web | `sha256:5d97cf41e0f0bf45f4affa2200a79c46a79eb316ee328b7b4ac3b3df800ea69e` |
| Operator | `sha256:6f3c11c432253233fe1e9d6aa7299e71b0dc51013e107fbfb4d2fd9d8a106670` |
| Native worker (retained) | `sha256:8d53ca90ac4725ffc50210e0689b3e953db7c548c0a675c5d913f004cb32877a` |

All three updated images were built off host with provenance and SBOM and
published with preserved, verified digests. Planning, signing and staging
passed. The new signed operator passed production readiness before activation.
Guarded activation passed all four probes, and service verification confirmed
the final source/release identity. Production image readback at
`2026-09-28T23:28:16Z` confirmed the API and web digests and source labels, schema
target 230 and the restored active host work timer. The final read-only database
and compiled-service checks repeated every result in the production table
above, including zero outside-park evidence, zero image evidence/jobs and
preserved national pauses.

The first source transfer attempt used an unwritable remote home path; it made
no release change. The source bundle was subsequently streamed into the private,
root-owned candidate directory and its Git origin set to the canonical repository.

| Final evidence | SHA-256 |
| --- | --- |
| `release-gates/rockdev-api.runtime-equivalence.json` | `123dd1188384e3061b74ddc1da79209561331f02698d874e45e49e80752a3d57` |
| `release-gates/rockdev-web.runtime-equivalence.json` | `123dd1188384e3061b74ddc1da79209561331f02698d874e45e49e80752a3d57` |
| `release-gates/prepare-stage.log` | `7abd2f065cbe6406f620895017e9b02acbc03833ae4292a20883230678a0eab6` |
| `release-gates/operator-readiness-before-activation.log` | `28a75accbfee8263c68ff3e5f0ae02bb934a384280eee5305fe2ad5e5447463c` |
| `release-gates/activate.log` | `ea6573fec3e1ccce33be8b809da801c60f9b91d654d294d05a3fb778db87e245` |
| `release-gates/verify-service.log` | `c9fff5bfb5d548763c1bd3b9bc2110c788947570b4bd521d007729aaac032d91` |
| `release-gates/live-readback.json` | `75cbe708bf3b8e757a922ec764d6878a44cffdec39468faad430d52d88f05336` |
| `release-gates/live-images.log` | `e85b700e1a6375c1fc80eec56650b733dae5f01cd528429181e4df27c46cbb6b` |
