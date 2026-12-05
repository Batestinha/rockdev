#!/usr/bin/env bash
set -euo pipefail

project_name="${ROCKDEV_TEST_COMPOSE_PROJECT:-rockdev-integration-$$}"
database_port="${ROCKDEV_TEST_DATABASE_PORT:-55487}"
database_memory_limit="${ROCKDEV_TEST_DATABASE_MEMORY_LIMIT:-2g}"
postgres_image="${ROCKDEV_TEST_POSTGRES_IMAGE:-docker.io/postgis/postgis@sha256:894f570c0cf0664ed5576a8fd5d5bfb8fb1b19d592885b686c3a88c8bd90c41f}"
export ROCKDEV_TEST_POSTGRES_IMAGE="$postgres_image"
export ROCKDEV_TEST_DATABASE_PORT="$database_port"
export ROCKDEV_TEST_DATABASE_MEMORY_LIMIT="$database_memory_limit"
database_url="postgresql://rockdev_owner:rockdev-integration-password-only-0001@127.0.0.1:${database_port}/rockdev"
engine="${ROCKDEV_TEST_CONTAINER_ENGINE:-docker}"
case "$engine" in docker|podman) ;; *) printf 'Expected docker or podman\n' >&2; exit 1 ;; esac
container="${project_name}-database-test-1"
if "$engine" container inspect "$container" >/dev/null 2>&1; then
  printf 'Refusing to adopt pre-existing container %s\n' "$container" >&2
  exit 1
fi
python="${ROCKDEV_MAP_TEST_PYTHON:-python3}"
"$python" -c 'import numpy, rasterio, PIL, mercantile, pmtiles, shapely, pyproj'
export ROCKDEV_MAP_TEST_PYTHON="$python"
npm run build:backend-test-dependencies
secret_root="$(mktemp -d)"
database_url_file="${secret_root}/database-url"
container_created=0
printf '{"owner":"rockdev-isolated-integration","engine":"%s","container":"%s","secretRoot":"%s","removalCondition":"EXIT trap unless explicit KEEP_DATABASE=1"}\n' "$engine" "$container" "$secret_root"
printf '%s\n' "$database_url" > "$database_url_file"
chmod 0600 "$database_url_file"
finish() {
  status=$?
  trap - EXIT
  if (( container_created )); then
    if (( status != 0 )); then "$engine" logs --tail 80 "$container" || true; fi
    if [[ "${ROCKDEV_TEST_KEEP_DATABASE:-0}" != "1" ]]; then
      "$engine" rm --force "$container" || status=1
    else
      printf 'Retained owned fixture container: %s; remove with %s rm --force %s\n' "$container" "$engine" "$container"
    fi
  fi
  rm -rf -- "$secret_root"
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"$engine" create --name "$container" --memory "$database_memory_limit" --memory-swap "$database_memory_limit" \
  --cpus 1 --pids-limit 128 --tmpfs /var/lib/postgresql/data \
  -p "127.0.0.1:${database_port}:5432" \
  -e POSTGRES_USER=rockdev_owner -e POSTGRES_PASSWORD=rockdev-integration-password-only-0001 \
  -e POSTGRES_DB=rockdev "$postgres_image"
container_created=1
"$engine" start "$container"
ready=0
for (( attempt=0; attempt<60; attempt++ )); do
  if "$engine" exec "$container" pg_isready -h 127.0.0.1 -U rockdev_owner -d rockdev >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
if (( ! ready )); then printf 'Isolated PostGIS did not start\n' >&2; exit 1; fi
db_exec() { "$engine" exec -i "$container" "$@"; }
db_exec \
  psql --username rockdev_owner --dbname rockdev --no-psqlrc --set ON_ERROR_STOP=1 <<'SQL'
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
db_exec \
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
db_exec \
  psql --username rockdev_owner --dbname rockdev --no-psqlrc --set ON_ERROR_STOP=1 \
  < scripts/tests/migration-boundary-fixture.sql
ROCKDEV_DATABASE_URL_FILE="$database_url_file" \
  ROCKDEV_MIGRATION_TARGET=247_drawpile_committed_work_and_readiness_events.sql npm run db:migrate
db_exec psql --username rockdev_owner --dbname postgres --no-psqlrc --set ON_ERROR_STOP=1 \
  --command 'CREATE DATABASE rockdev_integration_upgrade_247 OWNER rockdev_owner TEMPLATE rockdev;'
ROCKDEV_DATABASE_URL_FILE="$database_url_file" \
  ROCKDEV_MIGRATION_TARGET=267_map_pack_v10_entry_free_workspace.sql npm run db:migrate
db_exec psql --username rockdev_owner --dbname postgres --no-psqlrc --set ON_ERROR_STOP=1 \
  --command 'CREATE DATABASE rockdev_integration_upgrade_267 OWNER rockdev_owner TEMPLATE rockdev;'
# Migration 421 is a live-safe, exact concurrent prebuild on the deployed
# chain. Exercise the same operator boundary in this isolated full schema;
# the normal transactional migration then verifies/adopts the exact index.
ROCKDEV_DATABASE_URL_FILE="$database_url_file" \
  ROCKDEV_MIGRATION_TARGET=420_discovery_import_evidence_object_index.sql npm run db:migrate
ROCKDEV_DATABASE_URL_FILE="$database_url_file" node --import tsx scripts/prebuild-source-topo-photo-index.ts plan
ROCKDEV_DATABASE_URL_FILE="$database_url_file" node --import tsx scripts/prebuild-source-topo-photo-index.ts build
ROCKDEV_DATABASE_URL_FILE="$database_url_file" npm run db:migrate
if ROCKDEV_DATABASE_URL_FILE="$database_url_file" \
  ROCKDEV_MIGRATION_TARGET=037_dgt_acquisition.sql npm run db:migrate; then
  printf '%s\n' 'migration runner accepted a target behind the database ledger' >&2
  exit 1
fi
ROCKDEV_DATABASE_URL_FILE="$database_url_file" npm run db:verify
db_exec \
  psql --username rockdev_owner --dbname rockdev --no-psqlrc --set ON_ERROR_STOP=1 \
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
db_exec \
  psql --username rockdev_owner --dbname rockdev --no-psqlrc --set ON_ERROR_STOP=1 <<'SQL'
SELECT rockdev.activate_hierarchy_epoch_v2(
  repeat('a', 64), repeat('b', 64), repeat('c', 64), '2025.7.3',
  '10000000-0000-4000-8000-000000000001'::uuid
);
SQL
# Some integration fixtures deliberately commit immutable queue/publication
# evidence. Clone the verified schema for each file so a previous fixture's work
# cannot be claimed by the next fixture's real worker.
db_exec \
  psql --username rockdev_owner --dbname postgres --no-psqlrc --set ON_ERROR_STOP=1 \
  --command 'CREATE DATABASE rockdev_integration_template OWNER rockdev_owner TEMPLATE rockdev;'
export ROCKDEV_INTEGRATION_ISOLATED=1
export ROCKDEV_TEST_DATABASE_URL="$database_url"
export ROCKDEV_DISCOVERY_TEST_DATABASE_FILE="$database_url_file"
export ROCKDEV_DISCOVERY_TEST_DATABASE_PORT="$database_port"
export ROCKDEV_NATIONAL_TEST_DATABASE_FILE="$database_url_file"
export ROCKDEV_GOOGLE_3D_TEST_DATABASE_FILE="$database_url_file"
export ROCKDEV_GOOGLE_3D_TEST_DATABASE_PORT="$database_port"
export ROCKDEV_SCANNING_UPGRADE_TEST_DATABASE_FILE="$database_url_file"
export ROCKDEV_DRAWPILE_AGENT_TEST_DATABASE_URL="$database_url"
status=0
node scripts/run-backend-integration.mjs || status=$?
npm run test:lneg-removal || status=1
exit "$status"
