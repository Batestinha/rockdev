# Public live Rockdev verification, 2026-09-27

**Historical gate for source `76dba65`: passed after recovery.** The current
signed release and its complete live gate are recorded in
[the `64adec0` report](live-rockdev-final-64adec0-20260927.md). This is a
public-stack browser result, not an isolated-service result. One shared-host
pressure incident interrupted an earlier Firefox run; its failed trace is
retained. The affected roles passed fresh runs after the host guard recovered.
Shared-host I/O pressure remains an operational availability risk.

## Deployed release and test access

- Signed Rockdev release set: `cd15dd5e4b1fdba4376c4ed96ec195872e7aab4126abc499964f2e152bd6c286`.
  Source commit `76dba656e4ce2095d546f44490df483f8761c319`, tree
  `b877ac3bd51ce5d5c7b143697a08e6c78c7d1d71`.
- Running API image: `sha256:6b1e0b30a4db2753fbad6f4ba9118ab580e0e5786c138a2f23936f2a5eb76f36`;
  web image: `sha256:51392a92f51df2b88d9da4f7a4b34546c336af742a7c86b96d59d02e69202816`;
  release operator: `sha256:fb92e0e767ced812f06908ec89cf41c54985bfc9df9b6429f9de4f7b136e02a7`.
  The running API and web references were read back from Docker on 2026-09-26
  at 23:15 UTC. Rockdev's production migration target is 219.
- Platform's unattended machine path provisions four admitted, expiring
  Keycloak/Platform identities with real browser login, MFA, and bounded
  Rockdev grants. See the Platform repository's
  `ops/platform-runtime/ROCKDEV-MACHINE-E2E.md`. The cohort used here was
  `29156b08-aa42-4c96-a33c-90f5b50208a4`. Credentials and browser profiles
  stayed in private directories and were excluded from traces. The same host
  runner retired the cohort after verification. Its private receipt is
  `/srv/topomare-private/rockdev-machine-e2e/2026-09-26T23-17-51-211Z-67860396-07b2-4e9e-be0d-d10386b7a50e/operation.json`:
  four retired, backup SHA-256
  `4c31489a456c3136bed6a2e84c636fc950781147794765d42f3a09592584e512`.
  Read-only database checks found all four Platform accounts suspended and all
  four Keycloak users disabled. Host and off-host cohort credentials were
  removed; public Rockdev and auth both returned 200 after retirement.

## Live browser results

All paths below are under `/home/sidecar/.codex-private/rockdev-e2e/`. Each
`trace.json` is paired with per-action screenshots in its directory. The tests
used public `https://rockdev.topomare.de` and the real Platform login. No
local Rockdev server or service-response mock participated.

| Journey | Evidence directory | Result |
| --- | --- | --- |
| Chromium viewer, contributor A, contributor B, admin | `evidence-final-roles-chromium-76dba65/` | All passed; Map/Browse read p95 809, 1068, 700, 563 ms respectively |
| Firefox viewer, contributor A | `evidence-final-roles-firefox-76dba65/` | Both passed; p95 763, 517 ms |
| Firefox contributor B, admin after host recovery | `evidence-final-firefox-contributor-b-76dba65-recovery/`, `evidence-final-firefox-admin-76dba65-recovery/` | Both passed; p95 883, 479 ms |
| Chromium mobile viewer | `evidence-final-mobile-chromium-76dba65/` | Passed; p95 1218 ms |
| Fresh photo, protected preview, Drawpile socket/drawing/Done/reopen | `evidence-final-place-chromium-76dba65/`, `evidence-final-place-firefox-76dba65/` | Both passed with persisted drawing pixels and released editor tabs |
| Two-contributor collaboration, interrupted draft recovery, Mergin projection | `evidence-final-collab-chromium-76dba65-v2/`, `evidence-final-collab-firefox-76dba65/` | Both passed; recovered field values and VERIFIED projections after refresh |
| Photo replacement and candidate drawing | `evidence-final-replace-chromium-76dba65/`, `evidence-final-replace-firefox-76dba65/` | Both passed with confirmed replacements and visible line pixels |
| Problem archive, restore, rearchive, lifecycle transition | `evidence-final-archive-problem-chromium-76dba65/`, `evidence-final-restore-problem-chromium-76dba65/`, `evidence-final-rearchive-problem-chromium-76dba65/`, `evidence-final-archive-problem-firefox-76dba65/`, `evidence-final-stage-chromium-76dba65/`, `evidence-final-stage-firefox-76dba65/` | Passed |
| Archived Browse, v6 media, decoded protected preview after refresh | `evidence-final-archive-new-chromium-76dba65/`, `evidence-final-archive-new-firefox-76dba65/`, `evidence-final-archive-read-chromium-76dba65-v2/`, `evidence-final-archive-read-firefox-76dba65/` | Passed for two new and three earlier archived fixtures |
| Discovery candidate map, detail, source raster, admin views | `evidence-final-discovery-viewer-chromium-76dba65-v2/`, `evidence-final-discovery-viewer-firefox-76dba65-v2/`, `evidence-final-discovery-admin-chromium-76dba65/`, `evidence-final-discovery-admin-firefox-76dba65/` | All passed |

The viewer raster gate queried every offered layer at known covered points and
transparent gaps: 24 decoded PNG probes reported zero defects. It also checked
visible LNEG 1:50k, 1:200k, and 1:1m pixels after pan and zoom, terrain,
LiDAR, orthophotos, and attribution. The retained 80-map LNEG release is
active; the production catalog has 81 maps. The candidate layer painted over
25,000 changed pixels in both desktop browsers. The largest Map/Browse read in
the passing role traces was below 7 seconds; no read reached 30 seconds. Viewer
denials and the required 410 responses for retired workspace routes passed.

New test Boulders `c6c9fa56-9672-4e08-89e8-12c6fe037224` and
`918f0e32-348d-47fa-b71d-acb5d7ea6563` were archived through the signed
Rockdev fixture operator. The exact fixture plans, apply receipts, and manifest
are in `final-fixture-archive-76dba65/` (mode 0600). Plan hashes are
`440a5aea1ddac699f20fdba9b80448b17acd65337973d2ceb64bae893ca818e5`
and `b5445dbcfd8e66f2fc66a0d9c64f239c2aeff10d5afe4df1ec085e904fd34fb9`;
receipt hashes are
`dcbed3846b1a6f5aaa091f3123fa0ea04453d8b1425f2d9647bb276b0fed6906`
and `7273be8d60b58de65644788ecc91cba9f05dc856ae47ca77abb8a12ab03b5b04`.
Each archive retained two protected photos and two archived problems with no
active problem, editor lease, catalog link, or promotion.

## Failures retained and limits

- An earlier Firefox role run met the host I/O pressure guard at about
  22:34 UTC and received public 503s. Rockdev's API container remained healthy.
  The guard reopened public routes after pressure fell; contributor B and admin
  then passed fresh runs. The failed trace remains in
  `evidence-final-roles-firefox-76dba65/`.
- New Drawpile drawings briefly returned `409 drawing_unavailable` while their
  native sessions were being provisioned. The browser retried, connected, saved,
  and reopened them. These exact transient responses are listed separately in
  the place and replacement traces; no unexpected API error or uncaught browser
  error occurred in passing runs. Drawpile activity reconciliation returned
  regular 200s after 22:41 UTC with no further command-agent failure log through
  the final log check at 23:16 UTC. The last warning at 22:39 coincided with
  the host pressure incident.
- Google 3D is an optional view and is disabled on the live build because its
  provider configuration has not been activated. Its disabled explanation was
  visible in the map controls; no live Google map load was claimed.

The later source commit `a1400d6` changes only browser-runner locators for the
visible retained-draft message and the expanded raster panel. It does not
change the deployed application images or their release gate.
