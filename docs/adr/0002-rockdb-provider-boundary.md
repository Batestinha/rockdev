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
