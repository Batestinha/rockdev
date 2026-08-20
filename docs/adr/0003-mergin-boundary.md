# ADR 0003: Mergin reconciliation and provisioning

Status: accepted

Mergin is an offline field-sync satellite, not authoritative Rockdev state. Registered projects are
consumed strictly by immutable version. The adapter verifies project identity, manifest hashes,
GeoPackage bytes, native changes, author membership, and field schema before one transaction
records accepted effects, quarantines, audit, outbox, and cursor advancement.

Mergin user UUIDs are local projections of opaque Platform subjects. Runtime reconciliation does
not query Platform or IAM tables. A provisioned local role bounds accepted mutation classes.
Account/project provisioning is available only through the production operator container and the
dedicated `rockdev_operator` database login.
