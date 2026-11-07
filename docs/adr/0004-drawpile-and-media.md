# ADR 0004: Drawpile and protected working media

Status: accepted

The media gateway owns protected uploads and a physically separate append-only source-image CAS.
It independently validates byte hashes, formats, dimensions, canonical pixels, and decoder digest.
Starting a topo freezes the photo, creates a Drawpile document with a locked background, and maps
each semantic line to one Drawpile layer.

The Drawpile command agent is the only native-control bridge. The outbox worker sends idempotent
document/layer commands and records durable receipts. Only verified immutable PNG exports may
appear in a promotion snapshot. RockDB copies source bytes through the Rockdev source-provider
contract; published media never points at Rockdev storage.

Verified Drawpile PNG publication crosses a separate private producer boundary. The export
verifier authenticates to Rockdev with its dedicated ingress token and sends `image/png` bytes to
`PUT /internal/v1/drawpile-export-source/:exportArtifactId`. Rockdev derives—not the caller—the
strict `DRAWPILE_EXPORT_WRITE` request from immutable bundle, cutoff, line-map, and artifact rows.
Its request ID is exactly `drawing_export_artifacts.id`. A disjoint source-writer token reaches the
media gateway; response loss is reconciled against the gateway ledger before any byte replay.

The database stages the canonical request before the external write and permits only one exact
receipt transition. Promotion usability and Catalog evidence remain false until that receipt is
durably bound and revalidated against the artifact, bundle, line mapping, and source object. A
changed byte stream, request, binding, or receipt is a terminal conflict rather than a fallback.

Drawpile's reviewed public external-auth handoff is
`https://rockdevdraw.topomare.de/drawpile-auth/`; that browser handoff calls the session-protected
signer at `/api/v1/drawpile/auth`. Production Compose must receive the handoff as an explicit
reviewed value, and the release validator rejects any other URL. The signer key is the only API
secret allowed to contain multiple lines: it must be canonical Ed25519 PKCS#8 PEM in an owner-only
regular file. All other API secrets remain bounded single-line values.

Media authorities remain disjoint. The API's protected-media lifecycle client uses the gateway
service credential. Drawpile's outbox worker receives a separate token accepted only for
protected-photo read authorization, while its command token and the source-CAS export-write token
remain separate.

An export request is idempotent and snapshots the exact active semantic line set before it queues
`drawpile.export.freeze`. The native companion must durably synchronize the recording and return the
session ULID, sealed recording filename and digest, policy binding, reset-start ID, first/final
history positions, and seal timestamp. Editing is never reopened after an ambiguous or failed
freeze. The export worker reads only that immutable file and verifies all retained bindings before
it rejects ACL/annotation/untrusted-image drift,
stores raw history, filtered history, denial audit, ORA, DPCS, PNG, and signed manifest bytes in its
own append-only volume, then publishes only the verified PNG. Crash recovery replays the same claim
and bytes; changed cuts, mappings, bytes, or receipts are terminal conflicts.

Current presentation numbers are derived per topo photo from the left-to-right
order of the bottommost visible starting pixels. Undrawn problems follow drawn
ones in stable creation-code order. Creating, moving or erasing ink recalculates
this display order; problem UUIDs and recording layer identities never change.
Unnamed problems display as `Problem <number>`. Native canvas labels and verified
PNG labels seek nearby free space beside their own ink. Sampling and neighbour
counts are bounded. Presentation schema 4 records the start pixels and numbers;
schema 3 receipts and images remain readable with their original number binding.

Descriptions may contain stable `[[problem:<uuid>]]` references. Typing `@` in the
editor offers other active problems on the same boulder, including its other
photos. Shared presentation resolves each reference to its current display name;
renumbering never changes the referenced identity. Unknown or archived targets
are shown as unavailable. Stored descriptions remain plain text, not HTML.

An active verified photo, rather than a problem, starts early development. The
stage-based RockDB publication decision records its own immutable evidence and
uses the existing outbox. Photo admission and publication do not modify LiDAR
training evidence or the boulder's native identity.

Retained Drawpile sessions keep session and recording files open while sleeping.
Production therefore supplies a 65,536 file-descriptor limit. Its administration
server uses `poll()` so socket numbers above 1,023 also work; both allocated and
inherited listening sockets are tested after opening 1,100 files. See the
[libmicrohttpd polling flags](https://www.gnu.org/software/libmicrohttpd/manual/html_node/microhttpd_002dconst.html).
The command agent raises saved-session capacity to at least 1,024 on startup;
configuration supports up to 4,096 retained sessions. Editor activity accepts that
same bound and reads details only for connected sessions. No saved drawing is
removed to make room.

A verified outage can leave provisioning commands at their frozen retry limit.
The operator may grant one additional attempt per verified repair using
`grant-native-provision-retries.mjs`, with a retained evidence digest and reason.
Migrations 378–379 preserve the original policy, counters, failures and document
snapshots in an immutable journal. Only an exhausted `agent_unavailable` provision
with available canonical media is eligible. Each distinct repair requires fresh
evidence; duplicate evidence and grants while a retry is pending are rejected.
The newly authorized attempt is immediately eligible; ordinary retries retain
their frozen backoff.
Another failure is terminal until another explicit grant, and the total remains
bounded at 20 attempts. The original command identity and native idempotency
receipt remain authoritative.
