# Geotagged proposals and rock types — 2026-09-29

The implementation is described in
[photo proposals and rock-type shading](../reference/photo-proposals-and-rock-types.md).
Propose now offers coordinates or a geotagged original; rock-type shading uses
the searchable parent/child taxonomy within the existing Map & layers control.
The shading resolves the finest available LNEG coverage before filtering and
uses the same rasterizer with frozen v7 polygons offline. Native 3D browsing
remains available; 3D geology is deferred. There is no database migration or
pack, workspace, or journal version change for these features.

## Source and images

Platform catalogue authorization was committed and released at
`dea61685272dfa97bd43a8653d522f4d44a2cb6e`.
Rockdev application source is
`bf0ac2e44f67d7b2d39bfa2031b2949064b27a94`
(tree `4a0d9afe418bb235ddf0ddeab16640a78be08a8c`).
The off-host build published digest-qualified images with provenance and SBOM:

| Component | SHA-256 |
| --- | --- |
| API | `95d952e5c23f8f61dcfb24bbfe25a5f503fc0334127f6345c2bdd867155328c0` |
| Enabled web | `ca5b2bf2be906a686d7229b9fc64f72dc8cec965f9d6ac533dc0eecab18c2442` |
| Operator | `c58fbb586c4e820edf628f982c4f9e25d3504fbde6b9d2ae105f3f10a5d0afd8` |
| Drawpile command agent | `dc4a9570d6b029f94fffae9493d48ef826646ad90c624573450bf2f28509ffef` |
| Qualification web | `b03167cac480589ac3001cb08d5cfd8e8eeef5cbdcf56a225fe83ece86c0e142` |

The signed initial deployment paired the new API and native agent with the
qualification web, whose new-field UI flag is false. Qualification uses the
exact enabled static assets and real public APIs through an explicit isolated
candidate proxy. The 273 static files are byte-identical to the preceding
`68e15c8` build; its five successful live geology role/mobile journeys therefore
apply to these same web bytes. Browser evidence and signing records are retained
in the private release directory; credentials and capability URLs are excluded
from this document.

## Repairs found during qualification

- Adjacent detail tiles originally multiplied LNEG requests and tripped the
  provider circuit breaker. They now share bounded zoom-11 source windows,
  opening one three-scale window at a time. A failed fine provider remains an
  error, rather than exposing a matching coarse unit underneath.
- The prior release build inherited development `NODE_ENV` and compiled out
  native service-worker initialization. Both image build paths now install
  dependencies before switching to production compilation. A compiled-byte
  check rejects development React output and missing offline-shell registration.
  An isolated fresh profile automatically registered and activated the native
  worker without manual registration or cache writes.
- Drawpile had reached its default 25 retained sessions. The signed Node agent
  now verifies a bounded minimum of 128 sessions through its private service
  account, preserving higher existing limits and every retained session. The
  native binary and serialized command execution remain unchanged. Readback
  confirmed 128 capacity and retention of all 25 earlier sessions; the original
  queued provisioning identity subsequently completed successfully.

## Focused verification

The GPS, taxonomy, raster precedence, LNEG/API authorization, map-layer and queue
checks passed, as did API/web type checking, the 11 release-contract checks,
Platform's 42 focused checks and four native-session capacity tests.
Synthetic Chromium, Firefox and mobile journeys passed original-byte integrity,
draft preservation, missing GPS, Short cliff proposals, parent filters, mapped
pixels, frozen inspection, account isolation and network-disabled cold restart.

Live geology passed viewer, both contributors, administrator and mobile roles.
Tests measured changed map pixels with controls closed, original mapped scales,
bilingual filtering, tri-state parents, unchanged camera/frame and read-only
viewer controls. Live Firefox passed GPS capture, protected-original digest,
native Drawpile route pixels, Done and persisted preview/revision under the
new session-capacity configuration.

The initial live Firefox pack wait expired after twenty minutes at 9/15 files;
its resumed forty-five-minute wait also expired during shared-lane queue delay.
Neither reported a browser or terminal pack error. National-archive verification
is paced and file stages yield the shared work lane. The suite now allows ninety
minutes for preparation while retaining immediate FAILED/EXPIRED rejection.
Both timeout reports are retained; recovery uses the same native profile,
encrypted workspace and pack ID.

## Native offline and recovery journeys

Firefox, Chromium and mobile Chromium passed all ten live offline steps with no
browser errors. Each used automatic native service-worker control, a signed live
permit, encrypted account storage and a network-disabled cold restart. Saved
orthophotos and frozen rock-type shading painted actual pixels; source inspection
retained the mapped scale and the frame and camera stayed fixed.

| Browser | Offline orthophoto changed pixels | Offline geology changed pixels | Visible problem number height |
| --- | ---: | ---: | ---: |
| Firefox | 560,126 | 550,527 | 32.03 px |
| Chromium | 559,553 | 550,462 | 33 px |
| Mobile Chromium | 99,938 | 97,704 | 33 px |

Firefox prepared and downloaded the real 15-file v7 area. The shared work queue
took about 71 minutes to reach READY. Chromium and mobile imported that exact
published map-only bundle through the ordinary Import file UI, independently
refreshing their account grants, snapshots and protected photos. The bundle was
45,373,440 bytes with SHA-256
`05e1f3a4f3c0e4ec4f7356db048ce9f50515c78b089909e61badc44cad2d8a2d`.
It contained no permit, IAM data or protected photograph. A helper initially used
a renamed filename; the product correctly rejected it. That failed helper run
is retained separately; the successful import used the canonical published name.

All three browsers drew numbered problems, removed the saved area while keeping
the draft, restarted offline and reconnected through attributed native Drawpile
replay. Each operation was APPLIED with an assigned number, persisted drawing
revision and visible protected preview. Chromium also passed duplicate-tab
coordination and an intentionally dropped actual successful commit response:
retry retained the original batch identity and verified receipt. The viewer
passed a fresh read-only offline restart.

The two-account concurrent-edit journey preserved both values in a STALE
receipt, required explicit recovery under a new identity, verified the Mergin
projection and retained both receipts after another offline restart. With zero
saved areas it then captured a geotagged Boulder and its protected original,
restarted offline and uploaded the dependent place/photo under the original
batch identity. The server original SHA-256 matched the supplied photo.

## Public deployment and cleanup

The signed enabled release is `rockdev-photo-rock-enabled-bf0ac2e-20260929`,
release-set SHA-256
`0d88aab7643c8ce8fb0a8a55b7a05bab8fde9f317b27a1db2db6350fe094ea60`.
Activation and signed verification succeeded with the exact qualified enabled
web image after all required candidate journeys passed. Direct public checks
passed viewer, contributor A, contributor B in Firefox, administrator and mobile
roles with zero browser errors. Every authoring role opened both Propose choices
and the coordinate form. Rock filters painted between 64,322 and 382,864 changed
pixels, retained mapped names/scales and left the camera and map frame fixed.
The public native editor also reopened the existing numbered revision and
persisted preview successfully.

Six exact labeled fixture plans were reviewed and applied through the signed
operator image. They retained six protected photographs and eight archived
problems, with drawing histories and receipts intact. All plans required zero
active problems, leases, promotion members and Catalog submissions. The sixth
fixture used the explicit photo-only mode and had no problem records. A cleanup
MFA timeout is retained separately; sequential fixture checks now wait for a
fresh TOTP interval, and the failed login was rerun successfully.

All six fixtures passed three public archived readback steps each: exact Browse
row, retained BUSTED identity/revision and decoded protected media with zero
active problems. This includes the photo-only fixture's original preview.

The four-account cohort was retired through the reviewed root-only Platform
consumer and retained operator digest. Readback confirmed four disabled and
SUSPENDED accounts, zero active cohort grants, zero sessions and four retirement
audit events. Before/after authority audits confirmed the exact human population
changed only by those four accounts, with one effective realm administrator and
zero non-owner management principals. The temporary recovery administrator,
its bearer and credential files were retired and removed. An initial read-only
audit hook expected a legacy manifest path and stopped before cohort changes;
that bounded failure is retained. The recovered audit reads the configured
owner's exact Platform-owned external identity from the captured deployment.

Post-retirement captured-production verification passed for both Platform and
Rockdev under the enabled signed release. Local cleanup removed 12 retained
native browser profiles, 62 generated candidate proxy private keys and the
cohort credential directory; no local test capabilities remained. Reports,
screenshots, signed release records and protected server media were retained.
Scanning pauses remained in place.
