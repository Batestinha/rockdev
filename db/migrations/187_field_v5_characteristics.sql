-- Field-v5 projects canonical place/problem characteristics without changing
-- the retained v2-v4 place projection ledger.

DO $$ DECLARE c record; definition text; BEGIN
  FOR c IN SELECT conrelid::regclass relation,conname,pg_get_constraintdef(oid) definition
    FROM pg_constraint WHERE connamespace='rockdev'::regnamespace AND contype='c'
      AND conrelid IN ('rockdev.field_projection_targets'::regclass,
        'rockdev.field_project_route_events'::regclass,
        'rockdev.field_template_publication_intents'::regclass)
  LOOP
    definition:=c.definition;
    IF definition LIKE '%rockdev-field-v4%' AND definition NOT LIKE '%rockdev-field-v5%' THEN
      definition:=replace(definition,'''rockdev-field-v4''::text','''rockdev-field-v4''::text, ''rockdev-field-v5''::text');
      IF definition LIKE '%= ''rockdev-field-v4''::text, %' THEN
        definition:=replace(c.definition,'= ''rockdev-field-v4''::text','= ANY (ARRAY[''rockdev-field-v4''::text, ''rockdev-field-v5''::text])');
      END IF;
    END IF;
    IF definition<>c.definition THEN
      EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',c.relation,c.conname);
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s',c.relation,c.conname,definition);
    END IF;
  END LOOP;
END $$;

INSERT INTO rockdev.field_projection_targets(project_id,project_path,field_schema_version)
VALUES('rockdev-field-v5','topomare/rockdev-field-v5','rockdev-field-v5');

ALTER TABLE rockdev.offline_sync_batches
  DROP CONSTRAINT rockdev_offline_sync_schema_version_check,
  DROP CONSTRAINT rockdev_offline_submission_state_complete,
  ADD CONSTRAINT rockdev_offline_sync_schema_version_check CHECK (sync_schema_version IN (1,2,3,4,5,6)),
  ADD CONSTRAINT rockdev_offline_submission_state_complete CHECK (
    (sync_schema_version=1 AND submission_state='LEGACY' AND submission_attempted_at IS NULL AND cancelled_at IS NULL)
    OR (sync_schema_version IN (2,3,4,5,6) AND submission_state='NEVER_ATTEMPTED' AND submission_attempted_at IS NULL AND cancelled_at IS NULL)
    OR (sync_schema_version IN (2,3,4,5,6) AND submission_state='SUBMISSION_ATTEMPTED' AND submission_attempted_at IS NOT NULL AND cancelled_at IS NULL)
    OR (sync_schema_version IN (2,3,4,5,6) AND submission_state='CANCELLED' AND submission_attempted_at IS NULL AND cancelled_at IS NOT NULL)
  );

ALTER TABLE rockdev.offline_sync_operations_v3
  DROP CONSTRAINT offline_sync_operations_v3_operation_kind_check,
  ADD CONSTRAINT offline_sync_operations_v3_operation_kind_check CHECK (operation_kind IN (
    'PLACE_CREATE','PLACE_RENAME','PLACE_TRANSITION','BOULDER_POSITION',
    'BOULDER_PHOTO_SUBMISSION','TOPO_CONTRIBUTION',
    'PLACE_CHARACTERISTICS_PATCH','PROBLEM_CHARACTERISTICS_PATCH'
  ));

CREATE OR REPLACE FUNCTION rockdev.validate_offline_batch_field_version()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE marker text;
BEGIN
  IF NEW.sync_schema_version NOT IN (3,4,5,6) THEN RETURN NEW; END IF;
  SELECT field_schema_version INTO marker FROM rockdev.mergin_projects WHERE id=NEW.project_id;
  IF NEW.payload->>'schemaVersion' IS DISTINCT FROM NEW.sync_schema_version::text
    OR NEW.payload->>'contract' IS DISTINCT FROM 'topomare.rockdev.offline-sync.v'||NEW.sync_schema_version::text
    OR marker IS DISTINCT FROM (CASE NEW.sync_schema_version WHEN 6 THEN 'rockdev-field-v5'
      WHEN 5 THEN 'rockdev-field-v4' WHEN 4 THEN 'rockdev-field-v3' ELSE 'rockdev-field-v2' END)
    OR (NEW.sync_schema_version IN (4,5,6) AND NEW.payload->>'fieldSchemaVersion' IS DISTINCT FROM marker) THEN
    RAISE EXCEPTION 'offline batch schema is not bound to its immutable field project';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.protect_offline_sync_batch()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE old_rank integer; new_rank integer;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'offline sync batches are retained and cannot be deleted'; END IF;
  IF OLD.id IS DISTINCT FROM NEW.id OR OLD.actor_user_id IS DISTINCT FROM NEW.actor_user_id
    OR OLD.device_id IS DISTINCT FROM NEW.device_id OR OLD.sequence IS DISTINCT FROM NEW.sequence
    OR OLD.project_id IS DISTINCT FROM NEW.project_id OR OLD.base_project_version IS DISTINCT FROM NEW.base_project_version
    OR OLD.request_sha256 IS DISTINCT FROM NEW.request_sha256 OR OLD.payload IS DISTINCT FROM NEW.payload
    OR OLD.accepted_at IS DISTINCT FROM NEW.accepted_at OR OLD.sync_schema_version IS DISTINCT FROM NEW.sync_schema_version THEN
    RAISE EXCEPTION 'offline sync batch identity and payload are immutable';
  END IF;
  IF OLD.submission_state IN ('LEGACY','SUBMISSION_ATTEMPTED','CANCELLED') AND NEW.submission_state IS DISTINCT FROM OLD.submission_state THEN
    RAISE EXCEPTION 'attempted, cancelled, and legacy offline batches are immutable';
  END IF;
  IF OLD.submission_state='NEVER_ATTEMPTED' AND NEW.submission_state NOT IN ('NEVER_ATTEMPTED','SUBMISSION_ATTEMPTED','CANCELLED') THEN
    RAISE EXCEPTION 'invalid offline submission-state transition';
  END IF;
  old_rank:=array_position(ARRAY['QUEUED','PUBLISHING','MERGIN_COMMITTED','INTAKING','APPLIED']::text[],OLD.stage::text);
  new_rank:=array_position(ARRAY['QUEUED','PUBLISHING','MERGIN_COMMITTED','INTAKING','APPLIED']::text[],NEW.stage::text);
  IF OLD.stage IN ('APPLIED','QUARANTINED','FAILED') OR (NEW.stage NOT IN ('QUARANTINED','FAILED')
    AND (old_rank IS NULL OR new_rank IS NULL OR new_rank<old_rank)) THEN RAISE EXCEPTION 'offline sync lifecycle is terminal or regressed'; END IF;
  IF NEW.sync_schema_version IN (2,3,4,5,6) AND OLD.stage='QUEUED' AND NEW.stage='PUBLISHING'
    AND NEW.submission_state<>'SUBMISSION_ATTEMPTED' THEN RAISE EXCEPTION 'versioned offline batch must be marked attempted before its first network call'; END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.validate_offline_v3_operation_order()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE creation_ordinal integer; batch_version smallint;
BEGIN
  SELECT sync_schema_version INTO batch_version FROM rockdev.offline_sync_batches WHERE id=NEW.batch_id FOR KEY SHARE;
  IF batch_version NOT IN (3,4,5,6) THEN RAISE EXCEPTION 'normalized ordered operations require an offline sync v3-v6 batch'; END IF;
  IF NEW.earlier_creation_operation_id IS NOT NULL OR NEW.parent_creation_operation_id IS NOT NULL THEN
    SELECT ordinal INTO creation_ordinal FROM rockdev.offline_sync_operations_v3
      WHERE batch_id=NEW.batch_id AND operation_id=coalesce(NEW.earlier_creation_operation_id,NEW.parent_creation_operation_id)
        AND operation_kind='PLACE_CREATE';
    IF NOT FOUND OR creation_ordinal>=NEW.ordinal THEN RAISE EXCEPTION 'offline reference must follow its place creation'; END IF;
  END IF;
  IF NEW.payload IS DISTINCT FROM (SELECT payload->'operations'->NEW.ordinal FROM rockdev.offline_sync_batches WHERE id=NEW.batch_id)
    OR NEW.operation_sha256 IS DISTINCT FROM rockdev.canonical_json_sha256(NEW.payload) THEN
    RAISE EXCEPTION 'ordered operation differs from its immutable batch payload';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TABLE rockdev.subject_projection_intents_v5 (
  id uuid PRIMARY KEY,
  enqueue_order bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  target_project_id text NOT NULL REFERENCES rockdev.field_projection_targets(project_id) ON DELETE RESTRICT,
  field_schema_version text NOT NULL CHECK (field_schema_version='rockdev-field-v5'),
  subject_kind text NOT NULL CHECK (subject_kind IN ('CONTAINER_PLACE','BOULDER','TOPO_LINE')),
  container_place_id uuid REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  boulder_id uuid REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  topo_line_id uuid REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  subject_revision bigint NOT NULL CHECK (subject_revision>0),
  geometry_revision bigint CHECK (geometry_revision>0),
  source_feature_id uuid NOT NULL,
  assigned_actor_user_id uuid NOT NULL,
  subject_snapshot jsonb NOT NULL CHECK (jsonb_typeof(subject_snapshot)='object'),
  intent_sha256 text NOT NULL UNIQUE CHECK (intent_sha256~'^[a-f0-9]{64}$' AND intent_sha256=rockdev.canonical_json_sha256(subject_snapshot)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((container_place_id IS NOT NULL)::integer+(boulder_id IS NOT NULL)::integer+(topo_line_id IS NOT NULL)::integer=1),
  CHECK ((subject_kind='CONTAINER_PLACE')=(container_place_id IS NOT NULL)),
  CHECK ((subject_kind='BOULDER')=(boulder_id IS NOT NULL)),
  CHECK ((subject_kind='TOPO_LINE')=(topo_line_id IS NOT NULL)),
  CHECK ((subject_kind='TOPO_LINE')=(geometry_revision IS NULL)),
  UNIQUE(target_project_id,subject_kind,source_feature_id,subject_revision)
);
CREATE INDEX subject_projection_intents_v5_subject_idx ON rockdev.subject_projection_intents_v5
  (subject_kind,coalesce(container_place_id,boulder_id,topo_line_id),subject_revision DESC);

CREATE TABLE rockdev.subject_projection_work_v5 (
  intent_id uuid PRIMARY KEY REFERENCES rockdev.subject_projection_intents_v5(id) ON DELETE RESTRICT,
  status rockdev.field_projection_status NOT NULL DEFAULT 'PENDING',
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 1000),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_owner text, lease_expires_at timestamptz,
  mergin_project_version bigint CHECK (mergin_project_version>=0),
  committed_at timestamptz, applied_at timestamptz,
  blocked_reason text CHECK (blocked_reason~'^[a-z0-9][a-z0-9._-]{0,127}$'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((lease_owner IS NULL)=(lease_expires_at IS NULL)),
  CHECK ((status='PUBLISHING')=(lease_owner IS NOT NULL)),
  CHECK (status NOT IN ('MERGIN_COMMITTED','APPLIED') OR mergin_project_version IS NOT NULL),
  CHECK ((status='APPLIED')=(applied_at IS NOT NULL)),
  CHECK ((status='BLOCKED')=(blocked_reason IS NOT NULL))
);
CREATE INDEX subject_projection_work_v5_pending_idx ON rockdev.subject_projection_work_v5(next_attempt_at,intent_id)
  WHERE status IN ('PENDING','PUBLISHING');

CREATE TABLE rockdev.subject_projection_attempts_v5 (
  id uuid PRIMARY KEY,
  intent_id uuid NOT NULL REFERENCES rockdev.subject_projection_intents_v5(id) ON DELETE RESTRICT,
  attempt_number integer NOT NULL CHECK (attempt_number BETWEEN 1 AND 1000),
  worker_instance_id text NOT NULL CHECK (length(btrim(worker_instance_id)) BETWEEN 1 AND 255),
  project_version_observed bigint NOT NULL CHECK (project_version_observed>=0),
  input_sha256 text NOT NULL CHECK (input_sha256~'^[a-f0-9]{64}$'),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(intent_id,attempt_number)
);
CREATE TABLE rockdev.subject_projection_receipts_v5 (
  id uuid PRIMARY KEY,
  attempt_id uuid NOT NULL REFERENCES rockdev.subject_projection_attempts_v5(id) ON DELETE RESTRICT,
  intent_id uuid NOT NULL REFERENCES rockdev.subject_projection_intents_v5(id) ON DELETE RESTRICT,
  outcome text NOT NULL CHECK (outcome IN ('RETRY','MERGIN_COMMITTED','APPLIED','BLOCKED')),
  mergin_project_version bigint CHECK (mergin_project_version>=0),
  sanitized_reason text,
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt)='object'),
  receipt_sha256 text NOT NULL CHECK (receipt_sha256~'^[a-f0-9]{64}$' AND receipt_sha256=rockdev.canonical_json_sha256(receipt)),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(attempt_id,outcome)
);
CREATE TRIGGER subject_projection_intents_v5_immutable BEFORE UPDATE OR DELETE ON rockdev.subject_projection_intents_v5
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER subject_projection_intents_v5_no_truncate BEFORE TRUNCATE ON rockdev.subject_projection_intents_v5
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER subject_projection_attempts_v5_immutable BEFORE UPDATE OR DELETE ON rockdev.subject_projection_attempts_v5
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER subject_projection_receipts_v5_immutable BEFORE UPDATE OR DELETE ON rockdev.subject_projection_receipts_v5
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

ALTER TABLE rockdev.place_field_assignments_v2
  ADD COLUMN subject_projection_intent_id_v5 uuid
    REFERENCES rockdev.subject_projection_intents_v5(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX rockdev_place_assignment_subject_projection_v5_actor_unique
  ON rockdev.place_field_assignments_v2(subject_projection_intent_id_v5,actor_user_id)
  WHERE revoked_at IS NULL AND subject_projection_intent_id_v5 IS NOT NULL;

CREATE OR REPLACE FUNCTION rockdev.protect_place_field_assignment_v2()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'v2 place assignments are retained'; END IF;
  IF OLD.id IS DISTINCT FROM NEW.id OR OLD.container_place_id IS DISTINCT FROM NEW.container_place_id
    OR OLD.boulder_id IS DISTINCT FROM NEW.boulder_id OR OLD.project_id IS DISTINCT FROM NEW.project_id
    OR OLD.source_feature_id IS DISTINCT FROM NEW.source_feature_id OR OLD.actor_user_id IS DISTINCT FROM NEW.actor_user_id
    OR OLD.assigned_by IS DISTINCT FROM NEW.assigned_by OR OLD.assigned_at IS DISTINCT FROM NEW.assigned_at
    OR OLD.expires_at IS DISTINCT FROM NEW.expires_at OR OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'v2 assignment identity and revocation are immutable';
  END IF;
  IF OLD.projection_intent_id IS DISTINCT FROM NEW.projection_intent_id
    OR OLD.subject_projection_intent_id_v5 IS DISTINCT FROM NEW.subject_projection_intent_id_v5 THEN
    IF (OLD.projection_intent_id IS NOT NULL OR OLD.subject_projection_intent_id_v5 IS NOT NULL)
      OR num_nonnulls(NEW.projection_intent_id,NEW.subject_projection_intent_id_v5)<>1
      OR OLD.revoked_at IS DISTINCT FROM NEW.revoked_at OR OLD.revoked_by IS DISTINCT FROM NEW.revoked_by
      OR OLD.revocation_reason IS DISTINCT FROM NEW.revocation_reason THEN
      RAISE EXCEPTION 'v2 assignment projection binding is immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.revoked_at IS NULL THEN RAISE EXCEPTION 'v2 active assignments may change only by projection binding or revocation'; END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.enqueue_subject_projection_v5(p_subject_kind text,p_subject_id uuid,p_actor uuid)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE intent_id uuid:=gen_random_uuid(); snapshot jsonb; feature_id uuid; parent_feature_id uuid;
  v_subject_revision bigint; v_geometry_revision bigint; actor_id uuid; characteristics jsonb;
  place record; problem record;
BEGIN
  IF current_user='rockdev_mergin_worker' AND (current_setting('rockdev.suppress_field_projection',true)='on'
    OR current_setting('rockdev.suppress_subject_projection',true)='on') THEN RETURN NULL; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('key',key,'valueSchemaVersion',value_schema_version,'value',payload) ORDER BY key),'[]'::jsonb)
    INTO characteristics FROM rockdev.subject_characteristics
    WHERE subject_kind=p_subject_kind AND subject_id=p_subject_id AND status='ACTIVE';
  IF p_subject_kind='CONTAINER_PLACE' THEN
    SELECT * INTO place FROM rockdev.development_place_containers WHERE id=p_subject_id;
    IF NOT FOUND OR place.tombstoned_at IS NOT NULL OR place.lifecycle='ARCHIVED' THEN RETURN NULL; END IF;
    feature_id:=CASE WHEN place.source_kind='MERGIN' THEN place.source_feature_id ELSE place.id END;
    SELECT CASE WHEN parent.source_kind='MERGIN' THEN parent.source_feature_id ELSE parent.id END
      INTO parent_feature_id FROM rockdev.development_place_containers parent WHERE parent.id=place.parent_id;
    v_subject_revision:=place.aggregate_revision; v_geometry_revision:=place.geometry_revision;
    actor_id:=coalesce(p_actor,place.created_by,place.projection_actor_user_id);
    snapshot:=jsonb_build_object('schemaVersion',5,'fieldSchemaVersion','rockdev-field-v5','projectionIntentId',intent_id,
      'subjectKind','PLACE','sourceFeatureId',feature_id,'kind',place.kind,'parentFeatureId',parent_feature_id,
      'name',place.name,'lifecycle',place.lifecycle,'aggregateRevision',v_subject_revision,'geometryRevision',v_geometry_revision,
      'notes',NULL,'characteristics',characteristics,'location',ST_AsGeoJSON(place.label_point,9,0)::jsonb,'observedAt',place.updated_at);
  ELSIF p_subject_kind='BOULDER' THEN
    SELECT * INTO place FROM rockdev.boulders WHERE id=p_subject_id;
    IF NOT FOUND OR place.place_epoch<>2 OR place.archived_at IS NOT NULL OR place.tombstoned_at IS NOT NULL THEN RETURN NULL; END IF;
    feature_id:=CASE WHEN place.creation_origin='MERGIN' THEN place.source_feature_id ELSE place.id END;
    SELECT CASE WHEN parent.source_kind='MERGIN' THEN parent.source_feature_id ELSE parent.id END
      INTO parent_feature_id FROM rockdev.development_place_containers parent WHERE parent.id=place.parent_place_id;
    v_subject_revision:=place.aggregate_revision; v_geometry_revision:=place.geometry_revision; actor_id:=coalesce(p_actor,place.created_by);
    snapshot:=jsonb_build_object('schemaVersion',5,'fieldSchemaVersion','rockdev-field-v5','projectionIntentId',intent_id,
      'subjectKind','PLACE','sourceFeatureId',feature_id,'kind','BOULDER','featureKind',place.feature_kind,
      'parentFeatureId',parent_feature_id,'name',place.name,'lifecycle',place.standalone_lifecycle,
      'aggregateRevision',v_subject_revision,'geometryRevision',v_geometry_revision,'notes',place.notes,
      'characteristics',characteristics,'location',CASE WHEN place.location IS NULL THEN NULL ELSE ST_AsGeoJSON(place.location,9,0)::jsonb END,
      'observedAt',place.updated_at);
  ELSIF p_subject_kind='TOPO_LINE' THEN
    SELECT line.*,submission.boulder_id,boulder.source_project_id,boulder.source_feature_id,boulder.creation_origin,
      boulder.archived_at boulder_archived_at,boulder.tombstoned_at boulder_tombstoned_at,
      document.state document_state,photo.deleted_at photo_deleted_at
      INTO problem FROM rockdev.topo_lines line JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
      JOIN rockdev.protected_photos photo ON photo.id=document.photo_id JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
      JOIN rockdev.boulders boulder ON boulder.id=submission.boulder_id WHERE line.id=p_subject_id;
    IF NOT FOUND OR problem.state<>'ACTIVE' OR problem.document_state NOT IN ('PENDING_PROVISION','ACTIVE')
      OR problem.photo_deleted_at IS NOT NULL OR problem.boulder_archived_at IS NOT NULL OR problem.boulder_tombstoned_at IS NOT NULL THEN RETURN NULL; END IF;
    feature_id:=problem.id; v_subject_revision:=problem.metadata_revision; v_geometry_revision:=NULL; actor_id:=coalesce(p_actor,problem.created_by);
    snapshot:=jsonb_build_object('schemaVersion',5,'fieldSchemaVersion','rockdev-field-v5','projectionIntentId',intent_id,
      'subjectKind','PROBLEM','sourceFeatureId',feature_id,
      'boulderFeatureId',CASE WHEN problem.creation_origin='MERGIN'
        THEN problem.source_feature_id ELSE problem.boulder_id END,'problemName',problem.problem_name,'stableCode',problem.stable_code,
      'metadataRevision',v_subject_revision,'characteristics',characteristics,
      'observedAt',coalesce((SELECT max(observed_at) FROM rockdev.subject_characteristics WHERE topo_line_id=problem.id),problem.created_at));
  ELSE RAISE EXCEPTION 'unsupported field-v5 projection subject'; END IF;
  INSERT INTO rockdev.subject_projection_intents_v5(id,target_project_id,field_schema_version,subject_kind,
    container_place_id,boulder_id,topo_line_id,subject_revision,geometry_revision,source_feature_id,assigned_actor_user_id,subject_snapshot,intent_sha256)
  VALUES(intent_id,'rockdev-field-v5','rockdev-field-v5',p_subject_kind,
    CASE WHEN p_subject_kind='CONTAINER_PLACE' THEN p_subject_id END,CASE WHEN p_subject_kind='BOULDER' THEN p_subject_id END,
    CASE WHEN p_subject_kind='TOPO_LINE' THEN p_subject_id END,v_subject_revision,v_geometry_revision,feature_id,actor_id,snapshot,rockdev.canonical_json_sha256(snapshot))
  ON CONFLICT(target_project_id,subject_kind,source_feature_id,subject_revision) DO NOTHING;
  INSERT INTO rockdev.subject_projection_work_v5(intent_id) SELECT id FROM rockdev.subject_projection_intents_v5
    WHERE target_project_id='rockdev-field-v5' AND subject_kind=p_subject_kind AND source_feature_id=feature_id AND subject_revision=v_subject_revision
    ON CONFLICT DO NOTHING;
  SELECT id INTO intent_id FROM rockdev.subject_projection_intents_v5
    WHERE target_project_id='rockdev-field-v5' AND subject_kind=p_subject_kind
      AND source_feature_id=feature_id AND subject_revision=v_subject_revision;
  RETURN intent_id;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.enqueue_container_field_projection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM rockdev.enqueue_subject_projection_v5('CONTAINER_PLACE',NEW.id,coalesce(NEW.created_by,NEW.projection_actor_user_id)); RETURN NEW; END $$;
CREATE OR REPLACE FUNCTION rockdev.enqueue_boulder_field_projection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM rockdev.enqueue_subject_projection_v5('BOULDER',NEW.id,NEW.created_by); RETURN NEW; END $$;
CREATE FUNCTION rockdev.enqueue_topo_line_field_projection_v5() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM rockdev.enqueue_subject_projection_v5('TOPO_LINE',NEW.id,NEW.created_by); RETURN NEW; END $$;
CREATE TRIGGER topo_line_field_projection_v5 AFTER UPDATE OF metadata_revision,state ON rockdev.topo_lines
  FOR EACH ROW EXECUTE FUNCTION rockdev.enqueue_topo_line_field_projection_v5();

DO $$ DECLARE item record; BEGIN
  FOR item IN SELECT id,coalesce(created_by,projection_actor_user_id) actor FROM rockdev.development_place_containers
    WHERE tombstoned_at IS NULL AND lifecycle<>'ARCHIVED'
  LOOP PERFORM rockdev.enqueue_subject_projection_v5('CONTAINER_PLACE',item.id,item.actor); END LOOP;
  FOR item IN SELECT id,created_by actor FROM rockdev.boulders WHERE place_epoch=2 AND archived_at IS NULL AND tombstoned_at IS NULL
  LOOP PERFORM rockdev.enqueue_subject_projection_v5('BOULDER',item.id,item.actor); END LOOP;
  FOR item IN SELECT id,created_by actor FROM rockdev.topo_lines WHERE state='ACTIVE'
  LOOP PERFORM rockdev.enqueue_subject_projection_v5('TOPO_LINE',item.id,item.actor); END LOOP;
END $$;

CREATE OR REPLACE FUNCTION rockdev.lock_place_command_source(project_id text,actor_id uuid,source_version bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,rockdev AS $$
DECLARE account_username text;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('rockdev:field-project-route',0));
  PERFORM 1 FROM rockdev.mergin_projects project JOIN rockdev.current_field_project_route route ON route.project_id=project.id
    AND route.field_schema_version=project.field_schema_version AND route.accepts_new_work
    WHERE project.id=lock_place_command_source.project_id AND project.enabled
      AND project.field_schema_version IN ('rockdev-field-v2','rockdev-field-v3','rockdev-field-v4','rockdev-field-v5')
      AND project.last_reconciled_version=source_version FOR SHARE OF project;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT mergin_username INTO account_username FROM rockdev.mergin_account_projections WHERE user_id=actor_id AND active FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM rockdev.mergin_project_memberships membership WHERE membership.project_id=lock_place_command_source.project_id
    AND membership.user_id=actor_id AND membership.mergin_username=account_username AND membership.active
    AND membership.role IN ('writer','editor') FOR SHARE;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.record_field_project_route(
  p_event_id uuid,p_project_id text,p_field_schema_version text,p_accepts_new_work boolean,
  p_actor_user_id uuid,p_reason text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,rockdev AS $$
DECLARE registered_schema text; registered_path text; registered_enabled boolean;
  previous_event uuid; event_time timestamptz:=clock_timestamp(); event_payload jsonb;
BEGIN
  IF p_event_id IS NULL OR p_actor_user_id IS NULL
    OR p_field_schema_version NOT IN ('rockdev-field-v1','rockdev-field-v2','rockdev-field-v3','rockdev-field-v4','rockdev-field-v5')
    OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'field project route request is invalid'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:field-project-route',0));
  SELECT field_schema_version,project_path,enabled INTO registered_schema,registered_path,registered_enabled
    FROM rockdev.mergin_projects WHERE id=p_project_id FOR SHARE;
  IF NOT FOUND OR registered_schema<>p_field_schema_version THEN RAISE EXCEPTION 'field project registration does not match the requested schema'; END IF;
  IF p_accepts_new_work AND NOT registered_enabled THEN RAISE EXCEPTION 'disabled field projects cannot accept new work'; END IF;
  IF p_field_schema_version='rockdev-field-v1' AND NOT p_accepts_new_work AND EXISTS(
    SELECT 1 FROM rockdev.offline_sync_batches WHERE project_id=p_project_id AND stage NOT IN ('APPLIED','QUARANTINED','FAILED')) THEN
    RAISE EXCEPTION 'field-v1 accepted work has not reached a terminal state'; END IF;
  IF p_field_schema_version IN ('rockdev-field-v2','rockdev-field-v3','rockdev-field-v4','rockdev-field-v5') AND NOT EXISTS(
    SELECT 1 FROM rockdev.field_projection_targets WHERE project_id=p_project_id AND project_path=registered_path
      AND field_schema_version=p_field_schema_version) THEN RAISE EXCEPTION 'field project does not match its immutable projection target'; END IF;
  IF p_accepts_new_work AND p_field_schema_version IN ('rockdev-field-v2','rockdev-field-v3','rockdev-field-v4') AND (
    EXISTS(SELECT 1 FROM rockdev.development_place_containers place
      WHERE place.lifecycle<>'ARCHIVED' AND place.tombstoned_at IS NULL AND NOT EXISTS(
        SELECT 1 FROM rockdev.field_projection_intents intent JOIN rockdev.field_projection_work work ON work.intent_id=intent.id
        WHERE intent.target_project_id=p_project_id AND intent.container_place_id=place.id
          AND intent.place_aggregate_revision=place.aggregate_revision AND intent.place_geometry_revision=place.geometry_revision AND work.status='APPLIED'))
    OR EXISTS(SELECT 1 FROM rockdev.boulders boulder WHERE boulder.place_epoch=2
      AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL AND NOT EXISTS(
        SELECT 1 FROM rockdev.field_projection_intents intent JOIN rockdev.field_projection_work work ON work.intent_id=intent.id
        WHERE intent.target_project_id=p_project_id AND intent.boulder_id=boulder.id
          AND intent.place_aggregate_revision=boulder.aggregate_revision AND intent.place_geometry_revision=boulder.geometry_revision AND work.status='APPLIED'))
  ) THEN RAISE EXCEPTION 'field active-place projection backfill is incomplete'; END IF;
  IF p_accepts_new_work AND p_field_schema_version='rockdev-field-v5' AND (
    EXISTS(SELECT 1 FROM rockdev.development_place_containers place WHERE place.source_kind='DIRECT'
      AND place.lifecycle<>'ARCHIVED' AND place.tombstoned_at IS NULL AND NOT EXISTS(
        SELECT 1 FROM rockdev.subject_projection_intents_v5 intent JOIN rockdev.subject_projection_work_v5 work ON work.intent_id=intent.id
        WHERE intent.container_place_id=place.id AND intent.subject_revision=place.aggregate_revision
          AND intent.geometry_revision=place.geometry_revision AND work.status='APPLIED'))
    OR EXISTS(SELECT 1 FROM rockdev.boulders boulder WHERE boulder.place_epoch=2 AND boulder.creation_origin='DIRECT'
      AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL AND NOT EXISTS(
        SELECT 1 FROM rockdev.subject_projection_intents_v5 intent JOIN rockdev.subject_projection_work_v5 work ON work.intent_id=intent.id
        WHERE intent.boulder_id=boulder.id AND intent.subject_revision=boulder.aggregate_revision
          AND intent.geometry_revision=boulder.geometry_revision AND work.status='APPLIED'))
    OR EXISTS(SELECT 1 FROM rockdev.topo_lines line WHERE line.state='ACTIVE' AND NOT EXISTS(
        SELECT 1 FROM rockdev.subject_projection_intents_v5 intent JOIN rockdev.subject_projection_work_v5 work ON work.intent_id=intent.id
        WHERE intent.topo_line_id=line.id AND intent.subject_revision=line.metadata_revision AND work.status='APPLIED'))
  ) THEN RAISE EXCEPTION 'field-v5 subject projection backfill is incomplete'; END IF;
  SELECT id INTO previous_event FROM rockdev.field_project_route_events WHERE field_schema_version=p_field_schema_version
    ORDER BY occurred_at DESC,id DESC LIMIT 1;
  event_payload:=jsonb_build_object('eventId',p_event_id,'projectId',p_project_id,'fieldSchemaVersion',p_field_schema_version,
    'acceptsNewWork',p_accepts_new_work,'actorUserId',p_actor_user_id,'reason',btrim(p_reason),
    'previousEventId',previous_event,'occurredAt',event_time);
  INSERT INTO rockdev.field_project_route_events(id,project_id,field_schema_version,accepts_new_work,actor_user_id,reason,
    previous_event_id,occurred_at,event_sha256) VALUES(p_event_id,p_project_id,p_field_schema_version,p_accepts_new_work,
    p_actor_user_id,btrim(p_reason),previous_event,event_time,rockdev.canonical_json_sha256(event_payload));
  RETURN p_event_id;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.national_field_template_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_TABLE_NAME='field_template_publication_intents' THEN
    IF NEW.manifest_sha256!~'^[a-f0-9]{64}$' OR NEW.manifest_sha256<>rockdev.canonical_json_sha256(NEW.manifest)
      OR NOT EXISTS(SELECT 1 FROM rockdev.mergin_projects p WHERE p.id=NEW.project_id
        AND p.id IN ('rockdev-field-v3','rockdev-field-v4','rockdev-field-v5') AND p.project_path='topomare/'||p.id
        AND p.upstream_project_id=NEW.upstream_project_id AND p.field_schema_version=NEW.field_schema_version AND p.enabled) THEN
      RAISE EXCEPTION 'field template intent differs from the distinct registered native project'; END IF;
  ELSE
    IF NEW.native_manifest_sha256!~'^[a-f0-9]{64}$' OR NOT EXISTS(SELECT 1 FROM rockdev.field_template_publication_intents i
      WHERE i.project_id=NEW.project_id AND i.manifest_sha256=NEW.manifest_sha256) THEN
      RAISE EXCEPTION 'field template publication differs from its immutable intent'; END IF;
  END IF;
  RETURN NEW;
END $$;

DO $$ DECLARE procedure_oid oid; definition text; BEGIN
  FOREACH procedure_oid IN ARRAY ARRAY[
    'rockdev.enqueue_mergin_attachment_import(uuid,uuid,bigint)'::regprocedure::oid,
    'rockdev.mergin_attachment_import_source_is_current(uuid)'::regprocedure::oid
  ] LOOP
    definition:=pg_get_functiondef(procedure_oid);
    definition:=replace(definition,
      '''rockdev-field-v4'')',
      '''rockdev-field-v4'',''rockdev-field-v5'')');
    EXECUTE definition;
  END LOOP;
END $$;

DO $$ DECLARE definition text; BEGIN
  definition:=pg_get_functiondef('rockdev.guard_active_client_write()'::regprocedure);
  definition:=replace(definition,$text$<> 'rockdev-field-v4'$text$,
    $text$NOT IN ('rockdev-field-v4','rockdev-field-v5')$text$);
  definition:=replace(definition,$text$<> '5'$text$,$text$NOT IN ('5','6')$text$);
  definition:=replace(definition,'<> 5','NOT IN (5,6)');
  EXECUTE definition;
END $$;

DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.subject_projection_intents_v5,rockdev.subject_projection_work_v5 TO rockdev_api;
    GRANT SELECT ON
      rockdev.subject_projection_attempts_v5,rockdev.subject_projection_receipts_v5 TO rockdev_api;
    GRANT USAGE,SELECT ON SEQUENCE rockdev.subject_projection_intents_v5_enqueue_order_seq TO rockdev_api;
    GRANT UPDATE(subject_projection_intent_id_v5) ON rockdev.place_field_assignments_v2 TO rockdev_api;
    GRANT EXECUTE ON FUNCTION rockdev.enqueue_subject_projection_v5(text,uuid,uuid) TO rockdev_api;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_mergin_worker') THEN
    GRANT SELECT,INSERT ON rockdev.subject_projection_intents_v5,rockdev.subject_projection_attempts_v5,
      rockdev.subject_projection_receipts_v5 TO rockdev_mergin_worker;
    GRANT SELECT,INSERT,UPDATE ON rockdev.subject_projection_work_v5 TO rockdev_mergin_worker;
    GRANT USAGE,SELECT ON SEQUENCE rockdev.subject_projection_intents_v5_enqueue_order_seq TO rockdev_mergin_worker;
  END IF;
END $$;
