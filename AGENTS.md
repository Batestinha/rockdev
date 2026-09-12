# Rockdev repository rules

## Ownership

This repository owns only Rockdev development state, protected working media, Mergin projections,
Drawpile authoring state, and RockDB proposal/evidence/source boundaries. Platform owns users,
credentials, browser sessions, and grants. RockDB owns canonical Catalog state.

- Never add IAM, Keycloak, Hub, Gallery/Piwigo, WABP, Rockingest, or canonical Catalog runtime.
- Never read another repository's database or introduce a shared database credential.
- Treat Platform user UUIDs as opaque subjects; do not recreate local user/grant tables.
- Submit Catalog proposals only through the versioned RockDB HTTP boundary.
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

## Brand wording

User-facing Portuguese uses “Topo & Maré” without an article: “de Topo & Maré”,
“em Topo & Maré”, and “para Topo & Maré”. Use “Hub” as the Hub header subtitle.
Presentation names do not change stable application identifiers.
