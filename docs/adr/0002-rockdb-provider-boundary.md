# ADR 0002: RockDB proposal and provider boundary

Status: accepted

Rockdev seals a complete promotion snapshot and submits its derived proposal to RockDB over HTTP.
Submission is idempotent and binds the snapshot revision, payload, and SHA-256. Rockdev stores the
RockDB proposal receipt but never mutates published entities.

RockDB may request short-lived evidence for that exact proposal/payload/import request. Evidence
contains the protected photo source, verified Drawpile PNG source, and semantic-to-Drawpile line
mapping. RockDB subsequently requests each source by its copy-request UUID. Rockdev returns only
the exact retained bytes with a canonical, request-bound receipt. Separate opaque bearer tokens
protect evidence and source routes.

Current seals contain `topomare.rockdb.catalog-proposal.v2` and submit only to
`POST /v2/catalog/proposals`. Before each external submission, Rockdev checks
`GET /v2/catalog/capabilities` using the original human credential and requires
every exact family contract in its sealed envelope. Missing capabilities retain
the reviewed snapshot locally. Migration 057 prevents new V1 seals/receipts;
retained history is readable and cannot initiate a V1 submission.

The independently current media/provider V1 contracts retain their logical
subject identities. Accepted Catalog versions are bound by the V2 envelope digest
and checked by RockDB at publication; media evidence cannot choose those versions.
