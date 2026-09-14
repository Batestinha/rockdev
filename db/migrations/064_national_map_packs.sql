CREATE TABLE rockdev.national_map_pack_requests (
  id uuid PRIMARY KEY, request_id uuid NOT NULL UNIQUE, actor_user_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
  plan jsonb NOT NULL CHECK(jsonb_typeof(plan)='object'),
  plan_sha256 text NOT NULL CHECK(plan_sha256=rockdev.canonical_json_sha256(plan)),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(plan->>'packId'=id::text AND plan->>'schemaVersion'='3')
);
CREATE TABLE rockdev.national_map_pack_work (
  pack_id uuid PRIMARY KEY REFERENCES rockdev.national_map_pack_requests(id) ON DELETE RESTRICT,
  state text NOT NULL DEFAULT 'QUEUED' CHECK(state IN ('QUEUED','BUILDING','READY','FAILED','EXPIRED')),
  attempt integer NOT NULL DEFAULT 0 CHECK(attempt BETWEEN 0 AND 20),
  retry_after timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_files integer NOT NULL DEFAULT 0 CHECK(completed_files BETWEEN 0 AND 56),
  failure_code text CHECK(failure_code ~ '^[a-z][a-z0-9_]{0,119}$'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.national_map_pack_file_receipts (
  pack_id uuid NOT NULL REFERENCES rockdev.national_map_pack_requests(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK(ordinal BETWEEN 0 AND 55),
  sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'), byte_size bigint NOT NULL CHECK(byte_size BETWEEN 1 AND 8589934592),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(pack_id,ordinal)
);
CREATE TABLE rockdev.national_map_pack_publications (
  pack_id uuid PRIMARY KEY REFERENCES rockdev.national_map_pack_requests(id) ON DELETE RESTRICT,
  manifest jsonb NOT NULL CHECK(jsonb_typeof(manifest)='object'),
  manifest_sha256 text NOT NULL CHECK(manifest_sha256=manifest->>'manifestSha256'),
  sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'), byte_size bigint NOT NULL CHECK(byte_size BETWEEN 1 AND 17179869184),
  file_name text NOT NULL CHECK(file_name='rockdev-portugal-'||sha256||'.rockdev-map-pack'),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '7 days',
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(manifest->'plan'->>'packId'=pack_id::text AND manifest->>'schemaVersion'='3')
);
CREATE TABLE rockdev.national_map_pack_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pack_id uuid NOT NULL REFERENCES rockdev.national_map_pack_requests(id) ON DELETE RESTRICT,
  event text NOT NULL CHECK(event IN ('QUEUED','BUILDING','FILE_READY','READY','RETRY','FAILED','EXPIRED','FILE_REMOVAL_AUTHORIZED','FILE_REMOVED')),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(detail)='object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION rockdev.retain_national_map_pack_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'national map-pack evidence is immutable'; END;
$$;
DO $$ DECLARE table_name text; BEGIN
  FOREACH table_name IN ARRAY ARRAY['national_map_pack_requests','national_map_pack_file_receipts','national_map_pack_publications','national_map_pack_events'] LOOP
    EXECUTE format('CREATE TRIGGER retain_national_map_pack_evidence BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.retain_national_map_pack_evidence()',table_name);
  END LOOP;
END $$;
CREATE FUNCTION rockdev.guard_national_map_pack_work() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR OLD.pack_id IS DISTINCT FROM NEW.pack_id OR NEW.completed_files<OLD.completed_files
    OR OLD.state IN ('FAILED','EXPIRED') OR (OLD.state='READY' AND NEW.state<>'EXPIRED') THEN
    RAISE EXCEPTION 'national map-pack identity and terminal states are retained';
  END IF;
  IF NEW.state='READY' AND NOT EXISTS(SELECT 1 FROM rockdev.national_map_pack_publications WHERE pack_id=NEW.pack_id) THEN
    RAISE EXCEPTION 'ready national map packs require immutable publication evidence';
  END IF;
  NEW.updated_at=clock_timestamp(); RETURN NEW;
END;
$$;
CREATE TRIGGER guard_national_map_pack_work BEFORE UPDATE OR DELETE ON rockdev.national_map_pack_work
FOR EACH ROW EXECUTE FUNCTION rockdev.guard_national_map_pack_work();
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT ON rockdev.national_map_pack_requests,rockdev.national_map_pack_work,rockdev.national_map_pack_publications,rockdev.national_map_pack_file_receipts,rockdev.national_map_pack_events TO rockdev_api;
    GRANT INSERT ON rockdev.national_map_pack_requests,rockdev.national_map_pack_work,rockdev.national_map_pack_events TO rockdev_api;
    GRANT USAGE,SELECT ON SEQUENCE rockdev.national_map_pack_events_id_seq TO rockdev_api;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_map_pack_worker') THEN
    GRANT SELECT ON rockdev.national_map_pack_requests,rockdev.national_map_pack_work,rockdev.national_map_pack_publications,rockdev.national_map_pack_file_receipts,rockdev.national_map_pack_events TO rockdev_map_pack_worker;
    GRANT UPDATE ON rockdev.national_map_pack_work TO rockdev_map_pack_worker;
    GRANT INSERT ON rockdev.national_map_pack_publications,rockdev.national_map_pack_file_receipts,rockdev.national_map_pack_events TO rockdev_map_pack_worker;
    GRANT USAGE,SELECT ON SEQUENCE rockdev.national_map_pack_events_id_seq TO rockdev_map_pack_worker;
  END IF;
END $$;
