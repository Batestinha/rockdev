-- Fresh Rockdev database foundation. Platform owns identities and grants;
-- Rockdev stores only opaque actor UUIDs and immutable local evidence.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE SCHEMA IF NOT EXISTS rockdev;

-- Functions are privileged boundaries in this database. New functions start
-- closed and later migrations grant only the dedicated callers they retain.
ALTER DEFAULT PRIVILEGES IN SCHEMA rockdev
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE TABLE IF NOT EXISTS rockdev.schema_migrations (
  version text PRIMARY KEY,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE OR REPLACE FUNCTION rockdev.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = clock_timestamp();
  RETURN NEW;
END;
$$;

-- Actor UUIDs are opaque Platform identifiers. They deliberately have no
-- foreign key to a local identity projection.
CREATE TABLE rockdev.audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_user_id uuid,
  actor_service text CHECK (
    actor_service IS NULL OR length(btrim(actor_service)) BETWEEN 1 AND 255
  ),
  action text NOT NULL CHECK (action ~ '^[a-z0-9][a-z0-9._-]*$'),
  target_type text NOT NULL CHECK (target_type ~ '^[a-z0-9][a-z0-9._-]*$'),
  target_id text NOT NULL CHECK (length(target_id) BETWEEN 1 AND 512),
  request_id uuid,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (actor_user_id IS NOT NULL OR actor_service IS NOT NULL)
);

CREATE INDEX rockdev_audit_events_target_idx
ON rockdev.audit_events (target_type, target_id, occurred_at DESC);

CREATE INDEX rockdev_audit_events_actor_idx
ON rockdev.audit_events (actor_user_id, occurred_at DESC)
WHERE actor_user_id IS NOT NULL;

CREATE FUNCTION rockdev.reject_immutable_row_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% rows are append-only and immutable', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER rockdev_audit_events_immutable
BEFORE UPDATE OR DELETE ON rockdev.audit_events
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_audit_events_reject_truncate
BEFORE TRUNCATE ON rockdev.audit_events
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

-- This is byte-compatible with packages/contracts canonicalJson for the
-- strict JSON evidence shapes stored by Rockdev.
CREATE FUNCTION rockdev.canonical_json(value jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  result text;
BEGIN
  CASE jsonb_typeof(value)
    WHEN 'null' THEN
      RETURN 'null';
    WHEN 'boolean' THEN
      RETURN value::text;
    WHEN 'number' THEN
      RETURN trim_scale((value #>> '{}')::numeric)::text;
    WHEN 'string' THEN
      RETURN to_json(value #>> '{}')::text;
    WHEN 'array' THEN
      SELECT '[' || coalesce(
        string_agg(rockdev.canonical_json(element.value), ',' ORDER BY element.ordinal),
        ''
      ) || ']'
      INTO result
      FROM jsonb_array_elements(value) WITH ORDINALITY AS element(value, ordinal);
      RETURN result;
    WHEN 'object' THEN
      SELECT '{' || coalesce(
        string_agg(
          to_json(entry.key)::text || ':' || rockdev.canonical_json(entry.value),
          ',' ORDER BY entry.key COLLATE "C"
        ),
        ''
      ) || '}'
      INTO result
      FROM jsonb_each(value) AS entry(key, value);
      RETURN result;
    ELSE
      RAISE EXCEPTION 'unsupported JSON value';
  END CASE;
END;
$$;

CREATE FUNCTION rockdev.canonical_json_sha256(value jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $$
  SELECT pg_catalog.encode(
    public.digest(
      pg_catalog.convert_to(rockdev.canonical_json(value), 'UTF8'),
      'sha256'
    ),
    'hex'
  );
$$;

COMMENT ON SCHEMA rockdev IS
  'Rockdev-owned working data, immutable evidence, local audit, and delivery ledgers.';
COMMENT ON TABLE rockdev.audit_events IS
  'Append-only local audit; actor_user_id is an opaque Platform UUID without cross-database authority.';
