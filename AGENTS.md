# Rockdev repository rules

RockSuite is the official collective name for Rockingest, Rockexplorer, RockDev
and RockDB; no separate repository is added. The accepted
[climb delivery contract](https://github.com/Batestinha/rockingest/blob/main/docs/rocksuite-climb-delivery.md)
distinguishes internal **Raw Facts** from assembled **RockSuite Records** in the
**RockSuite Language**. Rockingest enforces the model before delivering one
**RockSuite Climb**, with no Raw Fact delivery or downstream assembly repair.
Rockexplorer retains boundary checks and authoritative records. One climb is an
import. Genuine omissions must remain visible; pending or failed processing must not be called
genuine absence. The v2 implementation uses the shared 2.0.0 artifact and migration 417. RockExplorer owns the record view and published topo renderer; this app supplies factual editing, native drawing work, authorized transport and offline storage. It may edit only a RockDev-created starting grade before consensus has ever existed, and never quality. Keep route/problem discipline independent of boulder/cliff physical form. Report runtime activation only with deployment evidence.

## Ownership

Rockdev is the editor of Rockexplorer climbing records. Rockexplorer owns shared
identity, source claims, corrections, hierarchy, lifecycle, access, characteristics,
media/topo references and learning eligibility. This repository retains editor
workflows and specialist scanner, Mergin and Drawpile services. The authority
cutover is live; former canonical writers are fenced and their tables and
receipts remain history. Do not introduce another shared model here. Platform owns users,
credentials, browser sessions and grants.

- Never add IAM, Keycloak, Hub, Gallery/Piwigo, WABP, Rockingest, or canonical Catalog runtime.
- Never read another repository's database or introduce a shared database credential.
- Treat Platform user UUIDs as opaque subjects; do not recreate local user/grant tables.
- Submit climbing edits through the authenticated Rockexplorer owner boundary.
  Rockingest owns internal Raw Fact review and validated RockSuite Climb delivery;
  RockDB reads canonical owner records. Historical Catalog proposal contracts do
  not authorize a second writer.
- Keep the evidence and source provider contracts strict, request-bound, and independently
  authenticated.

## Data and implementation

- Migrations are append-only after deployment and may create objects only in `rockdev`.
- Preserve immutable Mergin provenance, media evidence, Drawpile receipts, snapshots, audit, and
  outbox records.
- Physical media deletion uses the retention ledger; never delete inline with an API failure.
- Use Node.js 22+, strict TypeScript, Zod at external boundaries, parameterized SQL, and bounded
  HTTP/file reads.
- Production execution is container-only and image-only. Source mounts and host-run operator
  scripts belong only to explicit development workflows.
- Tests must not require production services or live accounts.

## Discovery and climbing-place distinction

Follow the shared [discovery lead contract](https://github.com/Batestinha/rockexplorer/blob/main/docs/discovery-leads.md). Boulders, cliffs and gyms are climbing places. Busted belongs only to opportunities and search areas. Successful area containment or direct conversion consumes the lead and retains provenance on the resulting place; successful leads have no map visibility toggle. Separate legend toggles expose only busted search areas and busted opportunities. Archived climbing places never appear on the map.
