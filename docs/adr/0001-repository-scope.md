# ADR 0001: Rockdev repository scope

Status: accepted

This repository contains only Rockdev development functionality and the local shared code it
needs. Platform owns identity and grants. RockDB owns the canonical Catalog. Gallery, Piwigo,
WABP, Rockingest, migration tooling, and general platform runtime are out of scope.

Cross-repository identities are opaque UUIDs. Cross-repository changes use authenticated,
versioned HTTP contracts; database access across repositories is forbidden.
