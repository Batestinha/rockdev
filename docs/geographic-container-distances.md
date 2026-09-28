# Geographic container distances

Open **Map & layers → Container marker behavior**. Everyone can see the current
distances. An online administrator can edit them, preview membership changes,
then apply the reviewed values.

The initial distances preserve the existing policy: Sector **50 m**, Area
**500 m**, Region **5,000 m**. Sector distance measures between Boulder
positions. Area distance measures between Sector footprints; Region distance
measures between Area footprints. Each level forms connected groups of
neighbours, so a chain may extend farther than its configured distance.

Applying a policy recalculates current automatic containers for everyone in
one transaction. Existing identities are retained where members overlap;
empty containers become retained tombstones. Photos, drawings, problems and
older grouping/geometry evidence remain attached to the same Boulder IDs.
New place mutations use the latest policy. Saved offline snapshots retain
their downloaded hierarchy until refreshed.

The preview runs the same reconciler and rolls back all changes. Applying is
bound to the reviewed policy revision and place revisions; an intervening
change requires another preview. The UI retains its mutation ID on an uncertain
response, so retrying returns the original applied receipt. Policy revisions
and receipts are append-only, installed by migration 228.

The authenticated v1 endpoints are `GET /v1/rockdev/grouping-policy`,
`POST /v1/rockdev/grouping-policy/preview`, and
`POST /v1/rockdev/grouping-policy`. Reads require `rockdev.view`; preview/apply
require a current `rockdev.admin` grant. Offline permits do not authorize these
server writes. Sector distances accept 1–10,000 m, Areas 1–100,000 m, Regions
1–500,000 m, with Sector ≤ Area ≤ Region. Existing transaction size limits
still apply.
