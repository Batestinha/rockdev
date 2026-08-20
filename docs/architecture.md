# Rockdev architecture

Rockdev owns the development map, sites and boulders, reconciled Mergin field observations,
protected working photos, Drawpile documents/exports, and immutable Catalog proposal snapshots.
It does not own people, grants, browser sessions, or published climbing data.

## External boundaries

- Platform authorizes each browser or bearer request through
  `topomare.platform.rockdev-request-authorization.v1`. The API obtains its dedicated service
  token with OAuth client credentials for the sole `topomare-api` audience.
- RockDB accepts sealed proposals over HTTP. Rockdev has no RockDB database credential and no
  Catalog tables.
- RockDB obtains proposal evidence at
  `POST /internal/v1/catalog-evidence/:proposalId` using
  `topomare.rockdev.catalog-evidence.v1`.
- RockDB obtains exact source bytes at
  `POST /internal/v1/catalog-source/:objectKey` using
  `topomare.rockdev.catalog-source.v1`. The path value is the exact copy-request UUID; the response
  is raw bytes plus a request-bound receipt.

All provider payloads are strict and versioned. Canonical SHA-256 values use Unicode-scalar key
ordering, ordered arrays, finite numbers with expanded exponents, and strict Unicode.

## Local state

The fresh database contains only the `rockdev` schema. Topomare user UUIDs are opaque audit and
ownership subjects; no local user or entitlement table exists. Active Mergin account/project
memberships are local projections needed to attribute sequential field changes. Drawpile aliases,
working media, snapshots, audit events, and outbox records remain Rockdev domain data.

Protected objects and source artifacts are separate append-only namespaces in the media gateway.
The evidence provider describes immutable database evidence; the source provider independently
rehashes bytes and binds its receipt to RockDB's exact copy request.

## Execution model

Production uses only digest-pinned images from `ops/production/compose.yaml`. Migrations, role
bootstrap, and Mergin account/project provisioning run as explicit operator-profile containers;
there is no supported production host runner. `ops/development/compose.yaml` is the explicit local
build workflow and may use local secret files and loopback ports.

No production service may mount repository source. Persistent Postgres, media, Mergin, and
Drawpile volumes are independently backed up and restored as one release epoch.

## Release blockers after the source extraction milestone

The Compose definitions have not had their Mergin CE and Drawpile vendor image commands, TLS
topology, or persistent-volume behavior exercised. Development profiles are not self-contained:
they require separately supplied Mergin and Drawpile server/command-agent endpoints.

The retained code also has no Drawpile export producer that writes the verified PNG into the
source-image CAS under a source-write request ID equal to `drawing_export_artifacts.id` and records
that receipt. Evidence can describe an immutable export, but byte copying fails closed with a
provider conflict unless the exact source request, receipt, object, bundle, manifest, and line-map
binding are all present.
