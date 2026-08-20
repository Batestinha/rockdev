#!/usr/bin/env bash
set -euo pipefail

project_name="${ROCKDEV_TEST_COMPOSE_PROJECT:-rockdev-integration}"
database_port="${ROCKDEV_TEST_DATABASE_PORT:-55432}"
postgres_image="${ROCKDEV_TEST_POSTGRES_IMAGE:-postgis/postgis:17-3.5-alpine}"
database_url="postgresql://rockdev_owner:rockdev-integration-password-only-0001@127.0.0.1:${database_port}/rockdev"
secret_root="$(mktemp -d)"
database_url_file="${secret_root}/database-url"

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
  compose_down
  rm -rf -- "$secret_root"
  exit "$status"
}
trap finish EXIT

compose_down
ROCKDEV_TEST_POSTGRES_IMAGE="$postgres_image" \
  ROCKDEV_TEST_DATABASE_PORT="$database_port" \
  docker compose --project-name "$project_name" -f compose.test.yaml up -d --wait

ROCKDEV_DATABASE_URL_FILE="$database_url_file" npm run db:migrate
ROCKDEV_DATABASE_URL_FILE="$database_url_file" npm run db:verify
docker compose --project-name "$project_name" -f compose.test.yaml exec -T database-test \
  psql --username rockdev_owner --dbname rockdev --no-psqlrc \
  < db/tests/001_rockdev_schema_invariants.sql
ROCKDEV_DRAWPILE_AGENT_TEST_DATABASE_URL="$database_url" \
  npm --workspace @topomare/rockdev-drawpile-command-agent run test:integration
