-- Source-reviewed records enter ordinary Rockdev working tables. Source receipts
-- and conflict decisions remain immutable; no source update pretends to be a visit.
CREATE TABLE rockdev.catalog_import_state (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), after_sequence bigint NOT NULL DEFAULT 0 CHECK(after_sequence>=0),
 through_sequence bigint, last_success_at timestamptz, last_error text,
 CHECK(through_sequence IS NULL OR through_sequence>=after_sequence)
);
INSERT INTO rockdev.catalog_import_state(singleton) VALUES(true);
CREATE TABLE rockdev.catalog_import_receipts (
 sequence bigint PRIMARY KEY CHECK(sequence>0), source_id uuid NOT NULL, observation_id text NOT NULL,
 revision_id uuid NOT NULL, payload jsonb NOT NULL, sha256 text NOT NULL CHECK(sha256~'^[a-f0-9]{64}$'),
 received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.catalog_import_heads (
 source_id uuid NOT NULL, observation_id text NOT NULL, source_subject_id text,
 revision_id uuid NOT NULL, sequence bigint NOT NULL REFERENCES rockdev.catalog_import_receipts(sequence),
 fact jsonb, active boolean NOT NULL, PRIMARY KEY(source_id,observation_id),
 CHECK(NOT active OR fact IS NOT NULL)
);
CREATE INDEX catalog_import_subject ON rockdev.catalog_import_heads(source_id,source_subject_id);
CREATE TABLE rockdev.catalog_import_queue (
 source_id uuid NOT NULL, source_subject_id text NOT NULL, sequence bigint NOT NULL,
 PRIMARY KEY(source_id,source_subject_id)
);
CREATE TABLE rockdev.catalog_source_bindings (
 source_id uuid NOT NULL, source_subject_id text NOT NULL, record_id uuid NOT NULL UNIQUE,
 record_kind text NOT NULL CHECK(record_kind IN('REGION','AREA','SECTOR','BOULDER','PROBLEM')),
 source_parent_subject_id text, baseline jsonb NOT NULL DEFAULT '{}',
 scanner_derived boolean NOT NULL DEFAULT false, visibility text NOT NULL CHECK(visibility IN('PUBLIC','MEMBERS')),
 sequence bigint NOT NULL, withdrawn_at timestamptz, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(source_id,source_subject_id)
);
CREATE TABLE rockdev.catalog_import_conflicts (
 id uuid PRIMARY KEY, source_id uuid NOT NULL, source_subject_id text NOT NULL, field text NOT NULL,
 sequence bigint NOT NULL, baseline jsonb, local_value jsonb, incoming_value jsonb, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(source_id,source_subject_id,field,sequence)
);
CREATE TABLE rockdev.catalog_import_resolutions (
 conflict_id uuid PRIMARY KEY REFERENCES rockdev.catalog_import_conflicts(id), actor_user_id uuid NOT NULL,
 choice text NOT NULL CHECK(choice IN('LOCAL','INCOMING')), resolved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Problems may exist before a source photo or native drawing is available.
-- Their UUID is stable and is retained if later associated with an authored topo.
CREATE TABLE rockdev.undrawn_problems (
 id uuid PRIMARY KEY, boulder_id uuid REFERENCES rockdev.boulders(id), container_place_id uuid REFERENCES rockdev.development_place_containers(id),
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 240), description text NOT NULL DEFAULT '' CHECK(length(description)<=10000),
 grade text CHECK(length(grade)<=120), revision bigint NOT NULL DEFAULT 1 CHECK(revision>0),
 created_by uuid, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 local_edit_at timestamptz, archived_at timestamptz, CHECK(boulder_id IS NULL OR container_place_id IS NULL)
);
CREATE TABLE rockdev.undrawn_problem_actions (
 mutation_id uuid PRIMARY KEY, problem_id uuid NOT NULL REFERENCES rockdev.undrawn_problems(id), actor_user_id uuid NOT NULL,
 request_sha256 text NOT NULL, response jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE rockdev.boulders ALTER COLUMN created_by DROP NOT NULL,
 DROP CONSTRAINT boulders_creation_origin_check,
 ADD CONSTRAINT boulders_creation_origin_check CHECK(creation_origin IN('LEGACY','DIRECT','MERGIN','DETECTOR','CATALOG')),
 DROP CONSTRAINT boulders_position_source_check,
 ADD CONSTRAINT boulders_position_source_check CHECK(position_source IN('MANUAL','GPS','MERGIN','DETECTOR','CATALOG')),
 ADD COLUMN archived_service text,
 DROP CONSTRAINT rockdev_boulder_archive_complete,
 ADD CONSTRAINT rockdev_boulder_archive_complete CHECK(
  (archived_at IS NULL AND archived_by IS NULL AND archived_service IS NULL AND archive_reason IS NULL) OR
  (archived_at IS NOT NULL AND (archived_by IS NOT NULL)<>(archived_service IS NOT NULL)
   AND archive_reason IS NOT NULL AND length(btrim(archive_reason))>0));
ALTER TABLE rockdev.development_place_containers ALTER COLUMN created_by DROP NOT NULL,
 ALTER COLUMN label_point DROP NOT NULL, ALTER COLUMN footprint DROP NOT NULL,
 ADD COLUMN notes text NOT NULL DEFAULT '', ADD COLUMN catalog_archived_at timestamptz;
ALTER TABLE rockdev.place_geometry_revisions ALTER COLUMN label_point DROP NOT NULL,ALTER COLUMN footprint DROP NOT NULL;
-- Keep the existing source shape, extending only the machine-owned origin.
DO $$ DECLARE constraint_name text; BEGIN
 FOR constraint_name IN SELECT conname FROM pg_constraint WHERE conrelid='rockdev.development_place_containers'::regclass
  AND contype='c' AND pg_get_constraintdef(oid) LIKE '%source_kind%' LOOP
  EXECUTE format('ALTER TABLE rockdev.development_place_containers DROP CONSTRAINT %I',constraint_name);
 END LOOP;
END $$;
ALTER TABLE rockdev.development_place_containers ADD CONSTRAINT catalog_container_source_shape CHECK(
 (source_kind IN('DIRECT','CATALOG') AND source_project_id IS NULL AND source_feature_id IS NULL) OR
 (source_kind='MERGIN' AND source_project_id IS NOT NULL AND source_feature_id IS NOT NULL));
-- Service provenance for spatial associations and automatically recomputed groups.
ALTER TABLE rockdev.place_grouping_events ALTER COLUMN actor_user_id DROP NOT NULL,
 ADD COLUMN actor_service text, ADD CHECK((actor_user_id IS NULL)<>(actor_service IS NULL));
ALTER TABLE rockdev.discovery_observations ALTER COLUMN actor_user_id DROP NOT NULL,
 ADD COLUMN actor_service text,
 DROP CONSTRAINT discovery_observations_method_check,
 ADD CONSTRAINT discovery_observations_method_check CHECK(method IN('FIELD','IMAGERY','TERRAIN','REVIEW','PLACE_STAGE','CATALOG_SOURCE')),
 ADD CHECK((actor_user_id IS NULL)<>(actor_service IS NULL)),
 ADD CHECK(method<>'CATALOG_SOURCE' OR (actor_service='rockdev.catalog-import' AND presence='PRESENT'
  AND observation ? 'sourceRevisionId' AND observation ? 'placeId'));
CREATE TABLE rockdev.catalog_source_observation_withdrawals (
 observation_id uuid PRIMARY KEY REFERENCES rockdev.discovery_observations(id),
 sequence bigint NOT NULL, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE OR REPLACE VIEW rockdev.discovery_effective_observations WITH (security_invoker=true) AS
 SELECT DISTINCT ON(o.object_id) o.* FROM rockdev.discovery_observations o
 WHERE NOT EXISTS(SELECT 1 FROM rockdev.discovery_boulder_changes c WHERE c.object_id=o.object_id AND c.created_at>=o.created_at)
 AND NOT EXISTS(SELECT 1 FROM rockdev.catalog_source_observation_withdrawals w WHERE w.observation_id=o.id)
 ORDER BY o.object_id,o.revision DESC;
DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['catalog_import_receipts','catalog_import_conflicts','catalog_import_resolutions','catalog_source_observation_withdrawals','undrawn_problem_actions'] LOOP
  EXECUTE format('CREATE TRIGGER retained_record BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',name);
  EXECUTE format('CREATE TRIGGER retained_no_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',name);
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT,UPDATE ON rockdev.catalog_import_state,rockdev.catalog_import_heads,rockdev.catalog_import_queue,
   rockdev.catalog_source_bindings,rockdev.undrawn_problems TO rockdev_api;
  GRANT DELETE ON rockdev.catalog_import_queue TO rockdev_api;
  GRANT SELECT,INSERT ON rockdev.catalog_import_receipts,rockdev.catalog_import_conflicts,rockdev.catalog_import_resolutions,
   rockdev.catalog_source_observation_withdrawals,rockdev.undrawn_problem_actions TO rockdev_api;
 END IF;
END $$;

CREATE OR REPLACE FUNCTION rockdev.guard_generated_group_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.kind='SEARCH_AREA' OR NEW.source_kind='CATALOG' THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' AND (NEW.grouping_mode<>'AUTOMATIC' OR NEW.source_kind<>'DIRECT' OR NEW.footprint_mode<>'AUTOMATIC') THEN
  RAISE EXCEPTION 'manual group creation is retired'; END IF;
 IF TG_OP='UPDATE' AND NEW.footprint_mode<>'AUTOMATIC' THEN RAISE EXCEPTION 'manual group boundary editing is retired'; END IF;
 RETURN NEW;
END $$;
ALTER TABLE rockdev.development_place_containers DROP CONSTRAINT development_place_containers_footprint_check1,
 ADD CONSTRAINT development_place_containers_footprint_check1 CHECK(source_kind='CATALOG' OR kind='SEARCH_AREA' OR ST_NumInteriorRings(footprint)=0);
-- Existing structural transfers may run as part of an automatic import. The
-- service is recorded explicitly, never represented by an invented human UUID.
CREATE FUNCTION rockdev.catalog_structural_service_actor() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.actor_user_id IS NULL THEN
  NEW.actor_service:=nullif(current_setting('rockdev.actor_service',true),'');
  IF NEW.actor_service IS DISTINCT FROM 'rockdev.catalog-import' THEN RAISE EXCEPTION 'structural service actor required'; END IF;
 END IF; RETURN NEW;
END $$;
DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['shared_access_regroup_events','shared_approach_revisions','shared_approach_component_revisions','sector_approach_preference_revisions'] LOOP
  EXECUTE format('ALTER TABLE rockdev.%I ALTER COLUMN actor_user_id DROP NOT NULL, ADD COLUMN actor_service text, ADD CHECK((actor_user_id IS NULL)<>(actor_service IS NULL))',name);
  EXECUTE format('CREATE TRIGGER structural_service_actor BEFORE INSERT ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.catalog_structural_service_actor()',name);
 END LOOP;
END $$;
ALTER TABLE rockdev.development_place_containers ADD COLUMN tombstoned_service text,
 DROP CONSTRAINT automatic_group_retirement_reason;
ALTER TABLE rockdev.development_place_containers ADD CONSTRAINT automatic_group_retirement_reason CHECK(
 (tombstoned_at IS NULL AND tombstoned_by IS NULL AND tombstoned_service IS NULL AND tombstone_reason IS NULL) OR
 (tombstoned_at IS NOT NULL AND (tombstoned_by IS NULL)<>(tombstoned_service IS NULL) AND tombstone_reason IN
  ('user_confirmed_mistake','automatic_sector_retired','automatic_area_retired','automatic_region_retired','manual_group_rebuilt','group_merged')));
ALTER TABLE rockdev.access_parking_place_links ALTER COLUMN linked_by DROP NOT NULL,ADD COLUMN linked_service text,
 ADD CHECK((linked_by IS NULL)<>(linked_service IS NULL));
