# Rockdev

Rockdev is Topomare's development workspace: map and hierarchy UI, sites and boulders, Mergin
field reconciliation/projects, protected working photos, Drawpile authoring, and immutable
proposal generation for RockDB.

It deliberately contains no IAM, Hub, Keycloak, canonical Catalog, Gallery/Piwigo, WABP,
Rockingest, legacy migration tools, or shared Platform runtime.

The important boundaries are:

- browser/bearer authorization is delegated to Platform's strict Rockdev v1 provider;
- sealed Catalog proposals are submitted to RockDB over HTTP, never SQL;
- RockDB reads proposal evidence and exact source bytes through Rockdev's two strict v1 provider
  routes; and
- only the fresh `rockdev` database schema and private working-media stores are local.

See [architecture](docs/architecture.md) for ownership and contract details.

## Development

Install Node.js 22+ dependencies, create private development secret files described by
[the example environment](.env.example), and use:

```sh
docker compose --env-file .env -f ops/development/compose.yaml up --build
```

The development Compose file is intentionally build-oriented and loopback-published. Platform and
RockDB must be reachable at the explicitly configured development origins.

## Production

Production is image-only:

```sh
docker compose --env-file /run/rockdev/release.env \
  -f ops/production/compose.yaml pull
docker compose --env-file /run/rockdev/release.env \
  -f ops/production/compose.yaml up -d
```

Every `ROCKDEV_*_IMAGE` must be digest-pinned. Secrets are external Compose secrets. Database role
bootstrap, migrations, and Mergin provisioning are explicit `operator` profile containers; running
the TypeScript provisioning scripts directly on a production host is unsupported.

## Source milestone release blockers

This extraction is not yet a deployable release:

- the development `mergin` and `drawpile` profiles describe retained Rockdev workers but do not yet
  provide a self-contained Mergin CE server or Drawpile server/command-agent topology; the
  production vendor-image commands and network/TLS assumptions likewise require a deployment
  acceptance pass; and
- no retained export producer currently writes a verified Drawpile PNG to the source-image CAS
  using the immutable `drawing_export_artifacts.id` as its source-write request ID and persists the
  matching receipt. The RockDB source provider deliberately returns a conflict until that exact
  binding exists.
