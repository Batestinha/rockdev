# Rockdev repository rules

## Ownership

Rockdev is the editor of Rockexplorer climbing records. Rockexplorer owns shared
identity, source claims, corrections, hierarchy, lifecycle, access, characteristics,
media/topo references and learning eligibility. This repository retains editor
workflows and specialist scanner, Mergin and Drawpile services. Existing tables
and endpoints remain migration compatibility until their checked authority
cutover; do not introduce another shared model here. Platform owns users,
credentials, browser sessions and grants.

- Never add IAM, Keycloak, Hub, Gallery/Piwigo, WABP, Rockingest, or canonical Catalog runtime.
- Never read another repository's database or introduce a shared database credential.
- Treat Platform user UUIDs as opaque subjects; do not recreate local user/grant tables.
- Submit reviewed facts and retained Catalog proposals only through the versioned RockDB HTTP boundary. Rockdev owns human review of its working facts; RockDB stores accepted revisions without another source-curation gate.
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
