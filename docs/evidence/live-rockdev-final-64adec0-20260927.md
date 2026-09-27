# Public live Rockdev verification — 2026-09-27

**Gate: passed for the enabled public stack on the signed release below.**
The tests used `https://rockdev.topomare.de`, real Platform browser login and MFA,
real Rockdev and Mergin data, protected media, and the live Drawpile server.
Browser profiles were separate for the viewer, two contributors, and admin.
No local Rockdev service or intercepted response participated. Per-action
screenshots and sanitized request traces are retained in the private evidence
directory `/home/sidecar/.codex-private/rockdev-e2e/`.

## Release and machine access

- Active signed inventory SHA-256:
  `1b2fff14d040418be4d0789798f5a1ee781c199b7adeae8de205726699d31ba8`.
  `verify-service` passed after cohort retirement. Rockdev source commit
  `64adec07e0bfef502ca739e99f66a1b661734ce9`, tree
  `bb43e7f76febe61b7f0ca7af7dcc44930e1583cf`.
- Deployed Rockdev image digests: API
  `sha256:42548b7f889beb0d93db3272c8b8419b2532d5c4a4801919a4e74105ddc4b196`,
  web `sha256:225a438befac33d6049ed84e9db506094140651b657d18dc6e9f9fc7bb597f80`,
  release operator `sha256:e869f060faf4ec66218abcb2f2b9a075fb49de53a6f47e63806050578fd78fe2`,
  Drawpile export worker
  `sha256:989cf8a1c3538de5e32f1d463cdb04abe9cc9f54faf34953aff8088efc701a35`,
  and Mergin offline publisher
  `sha256:5236efdc8f63225892eda8bca34c666922aaee8bcf2cb316f4004c509af3d56b`.
- Platform's unattended runner created cohort
  `5c0ba675-5331-4f9d-8f05-3246a6e387a2` with four admitted, expiring
  role identities. It retired all four after the live suite. Its root-private
  receipt is
  `/srv/topomare-private/rockdev-machine-e2e/2026-09-27T02-54-48-058Z-d1fca410-910a-47b5-8250-8711a17f118c/operation.json`;
  Keycloak backup SHA-256 is
  `18bf25769b1805fc9b295ed039e2451314525bdba17c72cc82bf19a10739d849`.
  Host and off-host credential copies and browser profiles were removed.
  Rockdev and OIDC discovery returned 200 after retirement.

## Public browser results

All named directories below are under the private evidence root above. Each
passing directory contains `trace.json` and step screenshots.

| Journey | Evidence directories | Result |
| --- | --- | --- |
| Chromium viewer, contributor A, contributor B, admin | `evidence-final-roles-chromium-64adec0/` | All pass; Map/Browse GET p95 793, 726, 700, 632 ms |
| Firefox viewer, contributor A, contributor B, admin | `evidence-final-roles-firefox-64adec0/` | All pass; p95 430, 455, 411, 451 ms |
| Chromium mobile viewer | `evidence-final-mobile-chromium-64adec0-v2/` | Pass; p95 720 ms, no horizontal overflow |
| Parent/child coalescence | `evidence-final-coalescence-chromium-64adec0/`, `evidence-final-coalescence-firefox-64adec0/` | Both pass: normal zoom to 17 reveals the child, parent selection at 18 keeps the camera, zoom out regroups |
| Fresh protected photo, native Drawpile, Done, preview and drawing after refresh | `evidence-final-place-chromium-64adec0/`, `evidence-final-place-firefox-64adec0/` | Both pass; saved line and generated route number appear on the protected photo composite; editor closes and revision persists |
| Two contributors, interrupted draft recovery, Mergin | `evidence-final-collab-chromium-64adec0/`, `evidence-final-collab-firefox-64adec0/` | Both pass; cross-contributor values and recovered draft persist with `VERIFIED` projections |
| Photo replacement and candidate Drawpile redraw | `evidence-final-replace-chromium-64adec0-v2/`, `evidence-final-replace-firefox-64adec0/` | Both pass; candidate photo, preview revision, and carried drawn problem persist |
| Replacement problem archive, restore, rearchive | `evidence-final-archive-candidate-*-64adec0/`, `evidence-final-restore-candidate-*-64adec0/`, `evidence-final-rearchive-candidate-*-64adec0/` | Chromium and Firefox pass |
| Discovery viewer and administration | `evidence-final-discovery-viewer-*-64adec0/`, `evidence-final-discovery-admin-*-64adec0/` | Both browsers pass; candidate layer changes 25,522 and 25,423 visible pixels |
| Six archived Boulders in Browse with retained media after refresh | `evidence-final-archive-read-chromium-64adec0/`, `evidence-final-archive-read-firefox-64adec0/` | Both pass; p95 641 and 358 ms |

The viewer probes decoded **24 PNG tiles across all eight offered raster layers**
at covered points and gaps. LNEG 1:50k and 1:200k covered tiles each had
65,536 opaque pixels; the sampled 1:1m tile had 12,257 opaque and 1,845
partial pixels. The separately checked transparent gap had zero painted
pixels. LNEG at all three scales, elevation, slope, hillshade, LiDAR coverage,
and orthophotos rendered visibly with attribution, pan, and zoom; the source
imagery layers passed decoded-pixel probes. The retained 80-map LNEG release
was imported before this source change; the live catalog has 81 maps. The
largest passing role-suite GET was 6,367 ms;
none reached 30 seconds. Viewer denials and retired workspace-route rejection
passed. Passing traces have no uncaught browser errors or unexpected API 4xx/5xx.

## Mergin repair and fixture receipts

The growing Mergin `push/finish` JSON exceeded Rockdev's old 16 KiB response
bound after the remote commit, yielding `publication_commit_uncertain` and a
300-second publishing lease. Source `64adec0` raises all three finish-response
bounds to the existing 8 MiB project JSON bound and includes a 19 KiB commit
response regression test. The first signed candidate changed the API image but
missed the separately deployed offline publisher image; its failed receipt is
retained. The follow-up signed inventory above changed that publisher image.
The prior backlog reconciled, and new browser mutations reached `VERIFIED`
without the commit-uncertain lease cycle.
The final Rockdev ledger has **155 VERIFIED, zero pending or publishing**.
One later mutation had two `retry_error` attempts and then verified at Mergin
project version 157; it left no backlog or lost value.

All six cohort Boulders were moved to BUSTED after their problems were archived.
The signed Rockdev operator archived them with zero active problems or editor
leases, retaining photos, drawings, audit, and Mergin history. Exact plans,
apply receipts, and the viewer readback manifest are in
`final-fixture-archive-64adec0/` (mode 0600). Receipt SHA-256 values by Boulder
prefix are:

| Boulder | Archive receipt SHA-256 |
| --- | --- |
| `0e918485` | `67eed8a5ba59719480d5576aeecbeba1cc6a75cdfaa154100d9f968f3ca68c20` |
| `ed7a7772` | `d2e2fa553d2c62b20e0e2689ffc20b1b6fecbe5a54d7585d16d0e9d057c90ea8` |
| `9230c747` | `9ad83edd972cc9316679bb95ee7ce281afadf37801ca23a971c15f2e24b2f64a` |
| `181dccc2` | `7d44ddc2a6d99b9967559cfd83b7f9b5dcb98b0ab3c0fb5ee3a81dae518de4fc` |
| `5571813b` | `9842e1016cf92bc1ecf7a12d84042ab3204717ca59cc7a676dc164deb90aaa4a` |
| `f2d08a36` | `1c1ee882cbeb96ff44c45d4f835b9595f1d5978862990f86723b8e658e6e314b` |

## Retained failures and limits

- The first Chromium mobile and first Chromium replacement attempts lost their
  local browser process. Failed traces remain in
  `evidence-final-mobile-chromium-64adec0/` and
  `evidence-final-replace-chromium-64adec0/`; fresh profiles passed the same
  complete journeys. Neither failed trace recorded an unexpected API response.
- Native editor provisioning returned transient `409 drawing_unavailable` on
  some launch attempts. The browser retried to `201`, connected, saved, and
  reopened; these responses are recorded as expected transients in the passing
  place and replacement traces.
- Google 3D remains an optional, disabled view because its provider
  configuration is not activated on the live stack. This report does not claim
  a live Google map render.

The later evidence-only source commit containing this report does not change
the deployed application images or the signed release gate.
