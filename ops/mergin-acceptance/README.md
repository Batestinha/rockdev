# Mergin CE native-version acceptance

This is an isolated, disposable acceptance target for the Rockdev field-editing
boundary. It runs the exact cached Mergin CE backend image and exercises the
native API with a small QGIS project and GeoPackage. It never connects to or
resets a deployed Mergin, Topomare, Piwigo, WABP, PostgreSQL, or media volume.

The target exists because the original Rockdev adapter was based on a
Topomare-authored JSON companion file. Stock QGIS and Mergin Maps clients do
not create that file. A service cannot add it to an already immutable version,
and merely placing it beside a GeoPackage would not prove that its semantic
claims match the GeoPackage. The permanent intake boundary must therefore be
derived from Mergin's immutable project version, exact file manifest, exact
historical GeoPackage bytes, and native GeoDiff data.

## Exact target

- Backend image tag: `2025.7.3`
- Backend image digest: `sha256:1d2982f32e14665814b254cc45caa467ef11b81f66368d0335279878c5263e40`
- PostgreSQL: `14.18` at the digest in `.env.example`
- Redis: `6.2.17` at the digest in `.env.example`

The pinned backend image reports application version `2025.6.2` and build hash
`8e650d6ba51695ba3071b0a7ed34e864e1773aa8`. That observed mismatch is part of
the acceptance contract. `compose.yaml` deliberately does not override
`VERSION`; the image digest, reported version, and build hash are recorded as
three distinct facts.

The Mergin browser frontend and reverse proxy are not involved. PostgreSQL,
Redis, Gunicorn, Celery worker, and Celery beat run on a unique internal Docker
network. Docker publishes no host ports. During the exercise, `run.sh` starts a
temporary host `socat` process that binds one ephemeral loopback port and
forwards only to Gunicorn's address on the internal test bridge. The process is
terminated by the same cleanup trap as the disposable Compose project.

## Run

Prerequisites are Docker Compose v2, Node.js 22+, OpenSSL, SQLite 3, `socat`,
and the three exact images already present locally. The exercise is
intentionally offline and never pulls a tag:

```bash
cd ops/mergin-acceptance
./run.sh
```

The disposable network uses `10.252.0.0/24` by default, so an exhausted Docker
automatic address pool does not prevent the exercise. Set
`MERGIN_ACCEPTANCE_NETWORK_SUBNET` to an unused canonical private IPv4 `/24`
through `/28` subnet when needed. Check local routes before the run; Docker
also rejects overlap with existing container networks. Concurrent exercises
must choose distinct subnets. Restore removes and recreates only its own
project network with the same selected subnet.

Every run creates fresh test credentials, uniquely named containers and
volumes, and a temporary project workspace. Cleanup removes only resources
whose generated Compose project starts with `topomare-mergin-acceptance-`.
The PostgreSQL readiness probe uses the final TCP listener rather than the
bootstrap-only Unix socket. If a run fails after Compose starts, `run.sh`
prints redacted service status, container state, and bounded logs before it
removes the disposable resources.

The wrapper records the current HEAD as its base, writes the complete tracked-and-untracked
working source into an isolated Git object directory, and archives that exact worktree tree into a
private read-only source tree. This permits pre-commit release verification without weakening
source identity: ignored build outputs remain excluded, and the current tree is recomputed after
the exercise. The retained report binds the base commit, exact worktree tree, and package-lock
digest and records the final unchanged-source attestation. A report is published exactly once, with
mode `0600`, only after the requested exercise, optional restore rehearsal,
source recheck, and resource teardown all succeed. A failed restore can never
leave an earlier non-restore report at the requested destination.

To retain the machine-readable evidence outside the disposable directory:

```bash
MERGIN_ACCEPTANCE_REPORT_PATH=/tmp/mergin-acceptance-report.json ./run.sh
```

The destination must be an absolute new path outside the checkout, below an
existing non-symlink directory. The runner refuses to overwrite an existing
file or follow a destination symlink.

The retained report contains no password or bearer token. In restore mode it
also records the backup-manifest digest and the exact successful quiescence,
empty-target, historical-evidence, and Redis-checkpoint assertions. Attachment
evidence records the exact `ADDED`/`UPDATED` classification, nullable vN-1
SHA-1, current SHA-1, and raw-byte SHA-256; restore mode re-proves the prior
path state and current change descriptor rather than trusting the report.

To exercise the same native-version acceptance and then prove a coordinated,
quiesced backup against empty replacement volumes, run:

```bash
MERGIN_ACCEPTANCE_BACKUP_RESTORE_REHEARSAL=1 ./run.sh
```

The restore mode stops Gunicorn and both Celery writers, records a non-vacuous
Redis checkpoint, writes a custom-format PostgreSQL dump and numeric-owner
archives of Mergin and Redis storage, and binds all artifacts plus the exact
image references into a SHA-256 manifest. It then removes the source
containers and volumes, refuses nonempty restore targets or unsafe archive
members, restores into newly created volumes, and re-reads the historical
project UUID, all three immutable manifests, the exact GeoPackage/attachment
digests, native GeoDiffs, Redis sentinel, and Mergin server check. Test secrets
are intentionally not copied into the backup; a production release stores its
configuration and secrets in the separately protected release epoch.

## What passing means

A pass establishes against the actual pinned backend that:

- project creation produces a stable UUID and empty `v0`;
- independent authenticated writers create sequential, attributed versions;
- exact historical manifests and raw bytes remain addressable;
- a normal GeoPackage edit produces native GeoDiff row changes;
- an attachment and its GeoPackage reference can share one atomic version,
  with the attachment path absent at vN-1 and exactly `ADDED` at vN;
- stale pushes fail instead of blending author attribution;
- a source deletion is observable for Rockdev quarantine; and
- no Topomare companion file is needed or present.

It does **not** certify QGIS or mobile UI behavior, offline conflict UX,
long-running storage operations, or production deployment. The optional
restore mode certifies the disposable backup/restore procedure, not a snapshot
of deployed data. Client UI exercises may be run as optional operational confidence checks; they
are not repository release gates. This harness also does not by itself certify
Topomare's deterministic GeoPackage extractor or reconciliation worker; those
components have their own contract and database tests. The rejected companion
contract is not retained as a fallback.
