# Native client updater notice in Imports

The ordinary RockDev Imports administration workspace displays the optional
`nativeClientStatus` projection from its existing authorized Rockingest
provider-settings GET. This uses the existing configure capability and does not
grant access to provider accounts, model dispatch, deployment or source writes.

While that panel is visible, its existing settings refresh also updates the
notice (bounded to a 15-minute interval). Portuguese notices distinguish a
blocked or stale updater, a specific provider/model catalogue discrepancy, and
an otherwise inactive/unavailable state. An explicit unknown status before the first recorded check produces a
localized informational notice, not a release-failure alert; an absent
legacy status and a clean frozen state do not generate notices by themselves. A previous signal is
not suppressed merely because a subsequent catalogue is incomplete.

The status field is optional for rolling compatibility with older deployments.
The Rockingest web remains retired. No automatic import admissions or provider
assignments are changed by this frontend.

Regression: `npx vitest run apps/rockdev-web/test/native-client-banner.test.tsx`
in the normal RockDev dependency context. Deployment should separately witness
the actual authorized admin response and rendering in a hosted compiled browser,
including healthy/blocked, stale, and denied unprivileged requests.

The normal protected web hotfix also passes and verifies the already-live shared
approaches setting. A standalone image built with its default-off value must
not replace the current public configuration. The signed cutover must compare
all inherited frontend labels, not just this one.

The existing Imports administration controls (account enable/disable, cooldown
retry time, routing model, source category) also localize in Portuguese and
retain English when selected. A retry count uses one translated singular or
plural message rather than joining English fragments. Dynamic operation errors
use the existing localized `tm` fallback: a known detail is translated,
an unrecognized detail receives the ordinary safe Portuguese failure message;
English retains its supplied description. The notice's typed diagnostic code
remains intact. Run the existing full-source language coverage and focused
banner render regressions together; no change to API access or account action
semantics.

The protected hosted web hotfix's optimized web build uses the same
4096 MiB Node heap as the hosted UI browser qualification. The generic
Dockerfile web target retains its 1280 MiB shared-host default; the only
supported override in that stage is the protected 4096 MiB build value.
The complete source typecheck, web tests, release policy tests, Drawpile
browser test, production compilation and compiled-web validator remain
required. No application runtime or host memory limit is modified.

The protected image build checks the real nginx syntax without a running
Compose network. Its existing temporary localhost substitutions now also
cover the static `rockdev-explorer-api:3300` upstream alongside `api:3300`
and `map-acquisition:8080`. The variable-based ingestion resolver remains
unchanged. The ordinary stock `nginx -t` remains mandatory; successful
validation restores the exact original nginx configuration before the web
image layer completes. No runtime alias, upstream, routing or API change.
The release-contract regression executes the temporary copy/substitute/
restore shell block and compares every static upstream and the restored
bytes; the protected build separately runs the actual nginx binary.
