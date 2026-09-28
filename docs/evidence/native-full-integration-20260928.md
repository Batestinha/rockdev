# Full native Drawpile integration — 2026-09-28

The complete disposable native integration fixture passed, including provision,
route creation, crash recovery, rename, sealed export, operator-root proof,
bounded replay, export release, attributed contribution replay, and rejection
of policy drift and non-durable storage. Contribution replay retained its layer
identity, kept one permission-filtered stroke, locked the completed layer and
recovered the injected post-ACL cut.

The earlier release/join failure was reproducible with shared fixture state
mounted using private SELinux labels. Helper containers relabeled the running
server's state, producing SQLite protocol failures. Shared `:z` labels preserve
access for these disposable containers; SELinux remains enforcing. The fixture
also now uses the strict central known answer's `drawpile-srv` hostname, a
loopback host entry within its isolated network, and matching disposable TLS
certificate names. Certificate pinning and the different-key rejection remain
active.

## Reproduction and evidence

[The fixture preparation script](../../scripts/tests/prepare-native-integration-fixture.mjs)
adapts a reviewed, hash-bound development fixture into a new private file. It
changes only these shared-state and canonical-host boundaries. Its output was
compared byte for byte with the fixture used in the successful full run.
Production overlay patches and their frozen source identity remain unchanged.

- Frozen native source: `15017463bcc74a71a0062b72ff9462f0b9fb39ac`.
- Disposable diagnostic/test-hook image: `rockdev-native-release-phase-diagnostic:1501746`.
  It adds static phase logging and test hooks; it is not a production image.
- Actual server: `ghcr.io/batestinha/rockdev-drawpile-server@sha256:62c1e730bb4753dbdc17a0b7c2c1efbca2c3c4c18d133345ea275065b16e6cdd`.
- Original fixture SHA-256: `41aee8ccdc49696a25e7db4222f62cf37c4fa3df2d8e62e796e6a5b1a651e45b`.
- Executed fixture SHA-256: `5986d9756f39169470c32a4dd5de5376128f58c8b7ae52f3e36b2344ee32be2d`.
- Successful integration log SHA-256: `34c2fff4f047a7de86b17d179d050fdd4e2ed0dbd25eb53183b0eddc8eccdb2a`.

Private evidence is retained under
`/home/sidecar/rockdev-release-artifacts-20260927/native-release-shared-label-canonical-tls-diagnostic/`,
including original and prepared fixtures, the successful integration log,
server state, and native/server diagnostic logs. Failed earlier attempts remain
separate. The fixture uses the checked central known-answer JSON and its actual
compiled generator, and the real contribution replay gate. It does not replace
any production receipt, revision, background, or recording.

This establishes the full disposable native gate. Public offline drawing
revisions, native assigned-number pixels, Mergin verification and the remaining
provider/browser rollout gates are recorded separately.
