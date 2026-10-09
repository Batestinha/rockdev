#!/usr/bin/env bash
set -euo pipefail

project_name="${ROCKDEV_TEST_COMPOSE_PROJECT:-rockdev-integration-$$}"
database_port="${ROCKDEV_TEST_DATABASE_PORT:-55487}"
database_memory_limit="${ROCKDEV_TEST_DATABASE_MEMORY_LIMIT:-1g}"
postgres_image="${ROCKDEV_TEST_POSTGRES_IMAGE:-postgis/postgis@sha256:894f570c0cf0664ed5576a8fd5d5bfb8fb1b19d592885b686c3a88c8bd90c41f}"
export ROCKDEV_TEST_POSTGRES_IMAGE="$postgres_image"
export ROCKDEV_TEST_DATABASE_PORT="$database_port"
export ROCKDEV_TEST_DATABASE_MEMORY_LIMIT="$database_memory_limit"
database_url="postgresql://rockdev_owner:rockdev-integration-password-only-0001@127.0.0.1:${database_port}/rockdev"
if docker inspect "${project_name}-database-test-1" >/dev/null 2>&1 || docker network inspect "${project_name}_default" >/dev/null 2>&1; then
  printf 'Refusing to adopt pre-existing test resources for project %s\n' "$project_name" >&2
  exit 1
fi
secret_root="$(mktemp -d)"
database_url_file="${secret_root}/database-url"
printf '{"owner":"rockdev-isolated-integration","project":"%s","container":"%s-database-test-1","network":"%s_default","secretRoot":"%s","removalCondition":"EXIT trap"}\n' "$project_name" "$project_name" "$project_name" "$secret_root"

printf '%s\n' "$database_url" > "$database_url_file"
chmod 0600 "$database_url_file"

compose_down() {
  ROCKDEV_TEST_POSTGRES_IMAGE="$postgres_image" \
    ROCKDEV_TEST_DATABASE_PORT="$database_port" \
    docker compose --project-name "$project_name" -f compose.test.yaml \
      down --remove-orphans >/dev/null 2>&1 || true
}

finish() {
  status=$?
  if (( status != 0 )); then
    ROCKDEV_TEST_POSTGRES_IMAGE="$postgres_image" \
      ROCKDEV_TEST_DATABASE_PORT="$database_port" \
      docker compose --project-name "$project_name" -f compose.test.yaml \
        logs database-test || true
  fi
  if [[ "${ROCKDEV_TEST_KEEP_DATABASE:-0}" != "1" ]]; then compose_down; fi
  rm -rf -- "$secret_root"
  exit "$status"
}
trap finish EXIT

ROCKDEV_TEST_POSTGRES_IMAGE="$postgres_image" \
  ROCKDEV_TEST_DATABASE_PORT="$database_port" \
  docker compose --project-name "$project_name" -f compose.test.yaml up -d --wait

docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username rockdev_owner --dbname rockdev --no-psqlrc <<'SQL'
REVOKE CONNECT, CREATE, TEMPORARY ON DATABASE rockdev FROM PUBLIC;
CREATE ROLE rockdev_api LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 16;
CREATE ROLE rockdev_operator LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2;
CREATE ROLE rockdev_media_retention_worker LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4;
CREATE ROLE rockdev_map_pack_worker LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2;
CREATE ROLE rockdev_mergin_worker LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4;
CREATE ROLE rockdev_mergin_attachment_worker LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4;
CREATE ROLE rockdev_drawpile_worker LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4;
CREATE ROLE rockdev_drawpile_export_worker LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4;
CREATE ROLE rockdev_recording_provider LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2;
GRANT CONNECT ON DATABASE rockdev TO
  rockdev_api,
  rockdev_operator,
  rockdev_media_retention_worker,
  rockdev_map_pack_worker,
  rockdev_mergin_worker,
  rockdev_mergin_attachment_worker,
  rockdev_drawpile_worker,
  rockdev_drawpile_export_worker,
  rockdev_recording_provider;
SQL

ROCKDEV_DATABASE_URL_FILE="$database_url_file" \
  ROCKDEV_MIGRATION_TARGET=037_dgt_acquisition.sql npm run db:migrate
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username rockdev_owner --dbname rockdev --no-psqlrc \
  --tuples-only --no-align --command \
  "SELECT count(*) = 37 AND max(version) = '037_dgt_acquisition.sql' FROM rockdev.schema_migrations;" |
  grep -qx t
ROCKDEV_DATABASE_URL_FILE="$database_url_file" \
  ROCKDEV_MIGRATION_TARGET=037_dgt_acquisition.sql npm run db:migrate
ROCKDEV_DATABASE_URL_FILE="$database_url_file" \
  ROCKDEV_MIGRATION_TARGET=235_archived_drawing_presentation_revisions.sql npm run db:migrate
# Migration 236 has a historical, externally prepared boundary precondition.
# Supply a conspicuously synthetic fixture ONLY in this disposable database;
# never rewrite that deployed migration or fetch production state for tests.
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username rockdev_owner --dbname rockdev --no-psqlrc --set ON_ERROR_STOP=1 \
  < scripts/tests/migration-boundary-fixture.sql
ROCKDEV_DATABASE_URL_FILE="$database_url_file" npm run db:migrate
if ROCKDEV_DATABASE_URL_FILE="$database_url_file" \
  ROCKDEV_MIGRATION_TARGET=037_dgt_acquisition.sql npm run db:migrate; then
  printf '%s\n' 'migration runner accepted a target behind the database ledger' >&2
  exit 1
fi
ROCKDEV_DATABASE_URL_FILE="$database_url_file" npm run db:verify
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username rockdev_owner --dbname rockdev --no-psqlrc \
  < db/tests/001_rockdev_schema_invariants.sql
ROCKDEV_READINESS_TEST_DATABASE_URL="$database_url" \
  node --import tsx --input-type=module <<'NODE'
import pg from "pg";
import { readMigrationFiles } from "./scripts/migration-files.ts";
import {
  migrationLedgerBlockers,
  PRODUCTION_READINESS_QUERY,
  productionReadinessBacklogBlockers,
  ProductionReadinessSnapshotSchema,
} from "./scripts/lib/production-readiness.ts";

const client = new pg.Client({
  connectionString: process.env.ROCKDEV_READINESS_TEST_DATABASE_URL,
});
try {
  await client.connect();
  await client.query("SET ROLE rockdev_api");
  const snapshot = ProductionReadinessSnapshotSchema.parse(
    (await client.query(PRODUCTION_READINESS_QUERY)).rows[0],
  );
  const actualRows = await client.query(
    "SELECT version, sha256 FROM rockdev.schema_migrations ORDER BY version",
  );
  const expected = new Map(
    (await readMigrationFiles()).map(({ version, sha256 }) => [version, sha256]),
  );
  const actual = new Map(
    actualRows.rows.map(({ version, sha256 }) => [version, sha256]),
  );
  const blockers = [
    ...migrationLedgerBlockers(expected, actual),
    ...productionReadinessBacklogBlockers(snapshot),
  ];
  if (blockers.length > 0) throw new Error(`readiness blockers: ${blockers.join(",")}`);
  process.stdout.write("production readiness database contract passed\n");
} finally {
  await client.end().catch(() => undefined);
}
NODE
ROCKDEV_DRAWPILE_AGENT_TEST_DATABASE_URL="$database_url" \
  npm --workspace @topomare/rockdev-drawpile-command-agent run test:integration
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username rockdev_owner --dbname rockdev --no-psqlrc <<'SQL'
SELECT rockdev.activate_hierarchy_epoch_v2(
  repeat('a', 64), repeat('b', 64), repeat('c', 64), '2025.7.3',
  '10000000-0000-4000-8000-000000000001'::uuid
);
SQL
# Some integration fixtures deliberately commit immutable queue/publication
# evidence. Clone the verified schema for each file so a previous fixture's work
# cannot be claimed by the next fixture's real worker.
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username rockdev_owner --dbname postgres --no-psqlrc --set ON_ERROR_STOP=1 \
  --command 'CREATE DATABASE rockdev_integration_template OWNER rockdev_owner TEMPLATE rockdev;'
failed_fixtures=()
for fixture in services/api/test/*.integration.test.ts services/api/test/*.postgis.test.ts; do
  if [[ -n "${ROCKDEV_INTEGRATION_FIXTURE_FILTER:-}" && ",${ROCKDEV_INTEGRATION_FIXTURE_FILTER}," != *",${fixture##*/},"* ]]; then
    continue
  fi
  docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
    psql --username rockdev_owner --dbname postgres --no-psqlrc --set ON_ERROR_STOP=1 <<'SQL'
DROP DATABASE rockdev;
CREATE DATABASE rockdev OWNER rockdev_owner TEMPLATE rockdev_integration_template;
REVOKE CONNECT, CREATE, TEMPORARY ON DATABASE rockdev FROM PUBLIC;
GRANT CONNECT ON DATABASE rockdev TO
  rockdev_api, rockdev_operator, rockdev_media_retention_worker,
  rockdev_map_pack_worker, rockdev_mergin_worker, rockdev_mergin_attachment_worker,
  rockdev_drawpile_worker, rockdev_drawpile_export_worker, rockdev_recording_provider;
SQL
  if (
    cd services/api
    ROCKDEV_TEST_DATABASE_URL="$database_url" \
    ROCKDEV_DISCOVERY_TEST_DATABASE_FILE="$database_url_file" \
    ROCKDEV_DISCOVERY_TEST_DATABASE_PORT="$database_port" \
    ROCKDEV_NATIONAL_TEST_DATABASE_FILE="$database_url_file" \
    ROCKDEV_GOOGLE_3D_TEST_DATABASE_FILE="$database_url_file" \
    ROCKDEV_GOOGLE_3D_TEST_DATABASE_PORT="$database_port" \
    node ../../node_modules/vitest/vitest.mjs run --no-file-parallelism "test/${fixture##*/}"
  ); then :; else failed_fixtures+=("$fixture"); fi
done
ROCKDEV_TEST_DATABASE_URL="$database_url" npm run test:lneg-removal
if (( ${#failed_fixtures[@]} > 0 )); then
  printf 'failed isolated fixtures: %s\n' "${failed_fixtures[*]}" >&2
  exit 1
fi
