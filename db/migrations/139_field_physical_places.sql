-- Field-v4 owns physical subtype and per-object lifecycle. Retained v2/v3 evidence is untouched.
DO $$ DECLARE c record; definition text; BEGIN
 FOR c IN SELECT conrelid::regclass relation,conname,pg_get_constraintdef(oid) definition FROM pg_constraint
   WHERE connamespace='rockdev'::regnamespace AND contype='c' AND (
     pg_get_constraintdef(oid) LIKE '%field_schema_version%' OR pg_get_constraintdef(oid) LIKE '%sync_schema_version%'
     OR (pg_get_constraintdef(oid) LIKE '%place_kind%' AND pg_get_constraintdef(oid) LIKE '%BOULDER%'))
 LOOP
   definition:=c.definition;
   IF definition LIKE '%rockdev-field-v3%' THEN
     definition:=replace(definition,'''rockdev-field-v3''::text','''rockdev-field-v3''::text, ''rockdev-field-v4''::text');
     -- A singleton equality is converted to an IN check explicitly below if needed.
     IF definition LIKE '%= ''rockdev-field-v3''::text, %' THEN
       definition:=replace(c.definition,'= ''rockdev-field-v3''::text','= ANY (ARRAY[''rockdev-field-v3''::text, ''rockdev-field-v4''::text])');
     END IF;
   END IF;
   IF definition LIKE '%sync_schema_version%' THEN definition:=replace(definition,'ARRAY[3, 4]','ARRAY[3, 4, 5]'); END IF;
   IF definition LIKE '%place_kind%' AND definition LIKE '%BOULDER%' THEN
     definition:=replace(definition,'''BOULDER''::text]))','''BOULDER''::text, ''SEARCH_AREA''::text]))');
   END IF;
   IF definition<>c.definition THEN
     EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',c.relation,c.conname);
     EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s',c.relation,c.conname,definition);
   END IF;
 END LOOP;
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='rockdev.place_mergin_commands'::regclass
   AND contype='c' AND pg_get_constraintdef(oid) LIKE '%operation%LIFECYCLE%' AND pg_get_constraintdef(oid) LIKE '%parentId%'
 LOOP EXECUTE format('ALTER TABLE rockdev.place_mergin_commands DROP CONSTRAINT %I',c.conname); END LOOP;
END $$;
ALTER TABLE rockdev.place_mergin_commands ADD CHECK(
 (operation<>'BOULDER_POSITION' OR boulder_id IS NOT NULL) AND
 (operation<>'CONTAINER_GEOMETRY' OR container_place_id IS NOT NULL) AND
 (operation<>'LIFECYCLE' OR place_kind IN ('BOULDER','SEARCH_AREA')));
INSERT INTO rockdev.field_projection_targets(project_id,project_path,field_schema_version)
 VALUES('rockdev-field-v4','topomare/rockdev-field-v4','rockdev-field-v4');
CREATE OR REPLACE FUNCTION rockdev.enqueue_container_field_projection()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  intent_id uuid := gen_random_uuid();
  snapshot jsonb;
  parent_feature_id uuid;
BEGIN
  IF current_user = 'rockdev_mergin_worker'
     AND current_setting('rockdev.suppress_field_projection', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF NEW.source_kind <> 'DIRECT' OR NEW.tombstoned_at IS NOT NULL THEN RETURN NEW; END IF;
  SELECT CASE
    WHEN parent.source_kind = 'MERGIN'
      AND parent.source_project_id = 'rockdev-field-v4'
      THEN parent.source_feature_id
    ELSE parent.id
  END INTO parent_feature_id
  FROM rockdev.development_place_containers AS parent
  WHERE parent.id = NEW.parent_id;
  snapshot := jsonb_build_object(
    'schemaVersion', 4,
    'fieldSchemaVersion', 'rockdev-field-v4',
    'projectionIntentId', intent_id,
    'sourceFeatureId', NEW.id,
    'kind', NEW.kind,
    'parentFeatureId', parent_feature_id,
    'name', NEW.name,
    'lifecycle', NEW.lifecycle,
    'aggregateRevision', NEW.aggregate_revision,
    'geometryRevision', NEW.geometry_revision,
    'notes', NULL,
    'location', ST_AsGeoJSON(NEW.label_point, 9, 0)::jsonb,
    'observedAt', NEW.updated_at
  );
  INSERT INTO rockdev.field_projection_intents (
    id, target_project_id, field_schema_version, container_place_id,
    place_kind, place_aggregate_revision, place_geometry_revision,
    source_feature_id, assigned_actor_user_id, place_snapshot, intent_sha256
  ) VALUES (
    intent_id, 'rockdev-field-v4', 'rockdev-field-v4', NEW.id,
    NEW.kind::text, NEW.aggregate_revision, NEW.geometry_revision,
    NEW.id, coalesce(NEW.created_by,NEW.projection_actor_user_id), snapshot, rockdev.canonical_json_sha256(snapshot)
  ) ON CONFLICT (target_project_id, source_feature_id, place_aggregate_revision) DO NOTHING;
  INSERT INTO rockdev.field_projection_work (intent_id)
  SELECT id FROM rockdev.field_projection_intents
  WHERE target_project_id = 'rockdev-field-v4'
    AND source_feature_id = NEW.id
    AND place_aggregate_revision = NEW.aggregate_revision
  ON CONFLICT ON CONSTRAINT field_projection_work_pkey DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.enqueue_boulder_field_projection()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  intent_id uuid := gen_random_uuid();
  snapshot jsonb;
  parent_feature_id uuid;
BEGIN
  IF current_user = 'rockdev_mergin_worker'
     AND current_setting('rockdev.suppress_field_projection', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF NEW.place_epoch <> 2 OR NEW.creation_origin <> 'DIRECT'
     OR NEW.tombstoned_at IS NOT NULL THEN RETURN NEW; END IF;
  SELECT CASE
    WHEN parent.source_kind = 'MERGIN'
      AND parent.source_project_id = 'rockdev-field-v4'
      THEN parent.source_feature_id
    ELSE parent.id
  END INTO parent_feature_id
  FROM rockdev.development_place_containers AS parent
  WHERE parent.id = NEW.parent_place_id;
  snapshot := jsonb_build_object(
    'schemaVersion', 4,
    'fieldSchemaVersion', 'rockdev-field-v4',
    'projectionIntentId', intent_id,
    'sourceFeatureId', NEW.id,
    'kind', 'BOULDER',
    'parentFeatureId', parent_feature_id,
    'name', NEW.name,
    'lifecycle', NEW.standalone_lifecycle::text,
    'featureKind', NEW.feature_kind,
    'aggregateRevision', NEW.aggregate_revision,
    'geometryRevision', NEW.geometry_revision,
    'notes', NEW.notes,
    'location', CASE WHEN NEW.location IS NULL THEN NULL
      ELSE ST_AsGeoJSON(NEW.location, 9, 0)::jsonb END,
    'observedAt', NEW.updated_at
  );
  INSERT INTO rockdev.field_projection_intents (
    id, target_project_id, field_schema_version, boulder_id,
    place_kind, place_aggregate_revision, place_geometry_revision,
    source_feature_id, assigned_actor_user_id, place_snapshot, intent_sha256
  ) VALUES (
    intent_id, 'rockdev-field-v4', 'rockdev-field-v4', NEW.id,
    'BOULDER', NEW.aggregate_revision, NEW.geometry_revision,
    NEW.id, NEW.created_by, snapshot, rockdev.canonical_json_sha256(snapshot)
  ) ON CONFLICT (target_project_id, source_feature_id, place_aggregate_revision) DO NOTHING;
  INSERT INTO rockdev.field_projection_work (intent_id)
  SELECT id FROM rockdev.field_projection_intents
  WHERE target_project_id = 'rockdev-field-v4'
    AND source_feature_id = NEW.id
    AND place_aggregate_revision = NEW.aggregate_revision
  ON CONFLICT ON CONSTRAINT field_projection_work_pkey DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.lock_place_command_source(project_id text, actor_id uuid, source_version bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, rockdev AS $$
DECLARE account_username text;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('rockdev:field-project-route',0));
  PERFORM 1 FROM rockdev.mergin_projects AS project
    JOIN rockdev.current_field_project_route AS route ON route.project_id=project.id
      AND route.field_schema_version=project.field_schema_version AND route.accepts_new_work
    WHERE project.id=lock_place_command_source.project_id AND project.enabled
      AND project.field_schema_version IN ('rockdev-field-v2','rockdev-field-v3','rockdev-field-v4') AND project.last_reconciled_version=source_version
    FOR SHARE OF project;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT mergin_username INTO account_username FROM rockdev.mergin_account_projections
    WHERE user_id=actor_id AND active FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM rockdev.mergin_project_memberships AS membership
    WHERE membership.project_id=lock_place_command_source.project_id AND membership.user_id=actor_id
      AND membership.mergin_username=account_username AND membership.active AND membership.role IN ('writer','editor') FOR SHARE;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.validate_place_mergin_command_receipt()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, rockdev, public AS $$
DECLARE command rockdev.place_mergin_commands%ROWTYPE; event rockdev.place_mergin_command_events%ROWTYPE;
  intake rockdev.intake_batches%ROWTYPE; publication rockdev.place_mergin_command_receipts%ROWTYPE;
  expected_result jsonb; marker_bytes bytea; accepted_payload jsonb;
BEGIN
  SELECT * INTO STRICT command FROM rockdev.place_mergin_commands WHERE id = NEW.command_id;
  SELECT * INTO STRICT event FROM rockdev.place_mergin_command_events WHERE id = NEW.event_id AND command_id = NEW.command_id;
  IF NEW.source_project_version IS DISTINCT FROM event.source_project_version
    OR (NEW.stage = 'PUBLICATION' AND event.status <> 'committed')
    OR (NEW.stage = 'RECONCILIATION' AND event.status NOT IN ('applied','quarantined')) THEN
    RAISE EXCEPTION 'command receipt does not bind its exact status event and source version';
  END IF;
  expected_result := rockdev.place_mergin_command_expected_result(command);
  marker_bytes := convert_to(rockdev.canonical_json(rockdev.place_mergin_command_marker(command)),'UTF8');
  IF NEW.source_project_version IS DISTINCT FROM command.expected_source_project_version+1
    OR NEW.marker_sha256 IS DISTINCT FROM encode(digest(marker_bytes,'sha256'),'hex')
    OR (event.status IN ('committed','applied') AND NEW.observed_state IS DISTINCT FROM expected_result) THEN
    RAISE EXCEPTION 'command receipt must retain the exact requested result and immutable marker';
  END IF;
  IF NEW.stage = 'RECONCILIATION' THEN
    SELECT * INTO STRICT publication FROM rockdev.place_mergin_command_receipts WHERE command_id = NEW.command_id AND stage = 'PUBLICATION';
    SELECT * INTO STRICT intake FROM rockdev.intake_batches WHERE id = NEW.intake_batch_id;
    IF intake.project_id IS DISTINCT FROM command.source_project_id OR intake.actor_user_id IS DISTINCT FROM command.actor_user_id
      OR intake.project_version IS DISTINCT FROM publication.source_project_version
      OR intake.source_geopackage_sha256 IS DISTINCT FROM publication.source_geopackage_sha256
      OR NEW.source_geopackage_sha256 IS DISTINCT FROM publication.source_geopackage_sha256
      OR NEW.marker_sha256 IS DISTINCT FROM publication.marker_sha256 THEN
      RAISE EXCEPTION 'command reconciliation does not bind its actual retained native intake';
    END IF;
    IF (jsonb_typeof(intake.payload->'publicationMarkers') = 'array'
      AND intake.payload->'publicationMarkers' = jsonb_build_array(jsonb_build_object(
        'kind','PLACE_COMMAND','ledgerId',command.id,'path','place-commands/'||command.id::text||'.json',
        'size',octet_length(marker_bytes),'sha1',encode(digest(marker_bytes,'sha1'),'hex'),
        'sha256',encode(digest(marker_bytes,'sha256'),'hex')))) IS NOT TRUE THEN
      RAISE EXCEPTION 'command marker is absent from the retained native version';
    END IF;
    IF (intake.provenance_kind='MERGIN_NATIVE_GPKG_V1' AND intake.field_schema_version IN ('rockdev-field-v2','rockdev-field-v3','rockdev-field-v4')
      AND intake.source_change_kind='UPDATED' AND intake.change_count=1
      AND jsonb_typeof(intake.payload->'changes')='array' AND jsonb_array_length(intake.payload->'changes')=1
      AND intake.payload->'changes'->0 @> jsonb_build_object('operation','UPSERT','entityKind','DEVELOPMENT_PLACE','featureId',command.source_feature_id)) IS NOT TRUE THEN
      RAISE EXCEPTION 'command reconciliation requires its one actual native place update';
    END IF;
    IF event.status = 'applied' THEN
      accepted_payload := jsonb_build_object('sourceProjectId',command.source_project_id,
        'sourceProjectVersion',NEW.source_project_version,'change',jsonb_build_object(
          'operation','UPSERT','entityKind','DEVELOPMENT_PLACE','featureId',command.source_feature_id,
          'payload',jsonb_build_object('kind',command.place_kind,'name',expected_result->'name',
            'aggregateRevision',expected_result->'aggregateRevision','geometryRevision',expected_result->'geometryRevision',
            'location',CASE WHEN command.boulder_id IS NOT NULL THEN expected_result->'location' ELSE expected_result->'labelPoint' END)
            || CASE WHEN command.container_place_id IS NOT NULL THEN jsonb_build_object('lifecycle',expected_result->'lifecycle') ELSE '{}'::jsonb END));
      IF NOT EXISTS (SELECT 1 FROM rockdev.accepted_events
        WHERE intake_batch_id = intake.id AND entity_id = coalesce(command.container_place_id, command.boulder_id)
          AND entity_type = CASE WHEN command.boulder_id IS NULL THEN 'development_place' ELSE 'boulder' END
          AND actor_user_id = command.actor_user_id AND payload->'change'=intake.payload->'changes'->0
          AND jsonb_set(payload,'{change,payload,location}',CASE WHEN payload#>'{change,payload,location}'='null'::jsonb THEN 'null'::jsonb ELSE
            ST_AsGeoJSON(rockdev.place_command_geometry(payload#>'{change,payload,location}','Point'),9,0)::jsonb END) @> accepted_payload
          AND payload_sha256 = rockdev.canonical_json_sha256(payload))
        OR rockdev.place_mergin_command_basis(command.container_place_id,command.boulder_id) IS DISTINCT FROM expected_result THEN
        RAISE EXCEPTION 'applied command has no exact accepted and reconciled place change';
      END IF;
    ELSIF NOT EXISTS(SELECT 1 FROM rockdev.quarantined_changes
      WHERE intake_batch_id=intake.id AND entity_kind='DEVELOPMENT_PLACE' AND operation='UPSERT'
        AND feature_id=command.source_feature_id AND payload=intake.payload->'changes'->0
        AND reason_code=event.failure_code) THEN
      RAISE EXCEPTION 'quarantined command has no exact retained native change and reason';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.is_retained_place_command_intake(intake rockdev.intake_batches)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,rockdev,public AS $$
  SELECT EXISTS(SELECT 1 FROM rockdev.place_mergin_commands command
    JOIN rockdev.place_mergin_command_receipts receipt ON receipt.command_id=command.id AND receipt.stage='PUBLICATION'
    JOIN rockdev.mergin_account_projections account ON account.user_id=command.actor_user_id
    WHERE intake.provenance_kind='MERGIN_NATIVE_GPKG_V1' AND intake.field_schema_version IN ('rockdev-field-v2','rockdev-field-v3','rockdev-field-v4')
      AND intake.source_change_kind='UPDATED' AND intake.change_count=1
      AND command.source_project_id=intake.project_id AND command.actor_user_id=intake.actor_user_id
      AND account.mergin_username=intake.mergin_author
      AND intake.project_version=command.expected_source_project_version+1 AND receipt.source_project_version=intake.project_version
      AND receipt.source_geopackage_sha256=intake.source_geopackage_sha256
      AND intake.payload->'publicationMarkers'=jsonb_build_array(jsonb_build_object('kind','PLACE_COMMAND','ledgerId',command.id,
        'path','place-commands/'||command.id::text||'.json',
        'size',octet_length(convert_to(rockdev.canonical_json(rockdev.place_mergin_command_marker(command)),'UTF8')),
        'sha1',encode(digest(convert_to(rockdev.canonical_json(rockdev.place_mergin_command_marker(command)),'UTF8'),'sha1'),'hex'),
        'sha256',receipt.marker_sha256))
      AND jsonb_typeof(intake.payload->'changes')='array' AND jsonb_array_length(intake.payload->'changes')=1
      AND intake.payload->'changes'->0 @> jsonb_build_object('operation','UPSERT','entityKind','DEVELOPMENT_PLACE','featureId',command.source_feature_id))
$$;

CREATE OR REPLACE FUNCTION rockdev.enqueue_mergin_attachment_import(
  target_submission_id uuid,
  target_source_intake_batch_id uuid,
  target_source_accepted_event_id bigint
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev
AS $$
DECLARE
  submission rockdev.photo_submissions%ROWTYPE;
  batch rockdev.intake_batches%ROWTYPE;
  project rockdev.mergin_projects%ROWTYPE;
  boulder rockdev.boulders%ROWTYPE;
  source_boulder_feature_id uuid;
  accepted rockdev.accepted_events%ROWTYPE;
  target_id uuid;
  binding jsonb;
  newly_inserted boolean := false;
BEGIN
  IF target_source_accepted_event_id > 9007199254740991 THEN
    RAISE EXCEPTION 'accepted source event identifier exceeds the worker contract';
  END IF;

  SELECT * INTO STRICT submission
  FROM rockdev.photo_submissions
  WHERE id = target_submission_id
  FOR UPDATE;
  SELECT * INTO STRICT batch
  FROM rockdev.intake_batches
  WHERE id = target_source_intake_batch_id;
  SELECT * INTO STRICT project
  FROM rockdev.mergin_projects
  WHERE id = submission.source_project_id;
  SELECT * INTO STRICT boulder
  FROM rockdev.boulders
  WHERE id = submission.boulder_id;
  source_boulder_feature_id := CASE WHEN boulder.creation_origin = 'DIRECT'
    THEN boulder.id ELSE boulder.source_feature_id END;
  SELECT * INTO STRICT accepted
  FROM rockdev.accepted_events
  WHERE id = target_source_accepted_event_id;

  IF submission.source_kind <> 'MERGIN'
     OR submission.source_feature_id IS NULL
     OR submission.source_version IS NULL
     OR submission.relative_path IS NULL
     OR submission.archived_at IS NOT NULL
     OR project.field_schema_version NOT IN ('rockdev-field-v2','rockdev-field-v3','rockdev-field-v4')
     OR batch.field_schema_version NOT IN ('rockdev-field-v2','rockdev-field-v3','rockdev-field-v4')
     OR (boulder.creation_origin <> 'DIRECT' AND boulder.source_project_id IS DISTINCT FROM project.id)
     OR source_boulder_feature_id IS NULL
     OR NOT rockdev.lock_current_media_boulder(boulder.id)
     OR batch.project_id <> project.id
     OR batch.project_version <> submission.source_version
     OR batch.project_version <= 0
     OR batch.provenance_kind <> 'MERGIN_NATIVE_GPKG_V1'
     OR batch.actor_user_id <> submission.uploader_user_id
     OR batch.payload ->> 'providerNamespace' IS DISTINCT FROM project.provider_namespace
     OR batch.payload ->> 'upstreamProjectId' IS DISTINCT FROM project.upstream_project_id::text
     OR batch.payload ->> 'projectPath' IS DISTINCT FROM project.project_path
     OR batch.payload ->> 'projectVersion' IS DISTINCT FROM batch.project_version::text
     OR batch.payload ->> 'versionManifestSha256' IS DISTINCT FROM batch.version_manifest_sha256
     OR batch.payload ->> 'merginAuthor' IS DISTINCT FROM batch.mergin_author
     OR accepted.intake_batch_id <> batch.id
     OR accepted.entity_type <> 'photo_submission'
     OR accepted.entity_id <> submission.id
     OR accepted.event_type NOT IN (
          'mergin.photo_submission.created', 'mergin.photo_submission.updated'
        )
     OR accepted.actor_user_id <> submission.uploader_user_id
     OR accepted.occurred_at <> submission.captured_at
     OR accepted.payload ->> 'sourceProjectId' IS DISTINCT FROM project.id
     OR accepted.payload ->> 'sourceProjectVersion' IS DISTINCT FROM batch.project_version::text
     OR accepted.payload #>> '{change,entityKind}' IS DISTINCT FROM 'PHOTO_SUBMISSION'
     OR accepted.payload #>> '{change,featureId}' IS DISTINCT FROM submission.source_feature_id::text
     OR accepted.payload #>> '{change,payload,boulderFeatureId}' IS DISTINCT FROM source_boulder_feature_id::text
     OR accepted.payload #>> '{change,payload,relativePath}' IS DISTINCT FROM submission.relative_path
     OR accepted.payload #>> '{change,payload,capturedAt}' IS NULL
     OR (accepted.payload #>> '{change,payload,capturedAt}')::timestamptz <> submission.captured_at
     OR accepted.payload #>> '{change,payload,sha256}' IS DISTINCT FROM submission.submitted_sha256
     OR accepted.payload #>> '{change,payload,byteSize}' IS DISTINCT FROM submission.submitted_byte_size::text
     OR accepted.payload #>> '{change,payload,mimeType}' IS DISTINCT FROM submission.submitted_mime_type
     OR accepted.payload #>> '{change,payload,width}' IS DISTINCT FROM submission.submitted_width::text
     OR accepted.payload #>> '{change,payload,height}' IS DISTINCT FROM submission.submitted_height::text
     OR accepted.payload_sha256 <> rockdev.canonical_json_sha256(accepted.payload) THEN
    RAISE EXCEPTION 'Mergin attachment source event/row/path binding is inconsistent';
  END IF;

  binding := jsonb_build_object(
    'schemaVersion', 1,
    'kind', 'MERGIN_ATTACHMENT_SOURCE_EVENT_ROW_PATH',
    'sourceIntakeBatchId', batch.id,
    'sourceAcceptedEventId', accepted.id,
    'photoSubmissionId', submission.id,
    'sourceFeatureId', submission.source_feature_id,
    'sourceBoulderId', boulder.id,
    'sourceBoulderFeatureId', source_boulder_feature_id,
    'uploaderUserId', submission.uploader_user_id,
    'providerNamespace', project.provider_namespace,
    'localProjectId', project.id,
    'upstreamProjectId', project.upstream_project_id,
    'projectPath', project.project_path,
    'projectVersion', batch.project_version,
    'versionManifestSha256', batch.version_manifest_sha256,
    'merginAuthor', batch.mergin_author,
    'relativePath', submission.relative_path,
    'capturedAt', submission.captured_at,
    'hints', jsonb_build_object(
      'sha256', submission.submitted_sha256,
      'byteSize', submission.submitted_byte_size,
      'mimeType', submission.submitted_mime_type,
      'width', submission.submitted_width,
      'height', submission.submitted_height
    )
  );
  target_id := rockdev.mergin_attachment_request_uuid(
    submission.id, accepted.id, batch.version_manifest_sha256, submission.relative_path
  );

  INSERT INTO rockdev.mergin_attachment_imports (
    id, photo_submission_id, source_intake_batch_id, source_accepted_event_id,
    source_feature_id, source_boulder_id, source_boulder_feature_id,
    uploader_user_id, provider_namespace, local_project_id,
    upstream_project_id, project_path, project_version, version_manifest_sha256,
    mergin_author, relative_path, captured_at, submitted_sha256,
    submitted_byte_size, submitted_mime_type, submitted_width, submitted_height,
    source_binding, source_binding_sha256
  ) VALUES (
    target_id, submission.id, batch.id, accepted.id,
    submission.source_feature_id, boulder.id, source_boulder_feature_id,
    submission.uploader_user_id,
    project.provider_namespace, project.id, project.upstream_project_id,
    project.project_path, batch.project_version, batch.version_manifest_sha256,
    batch.mergin_author, submission.relative_path, submission.captured_at,
    submission.submitted_sha256, submission.submitted_byte_size,
    submission.submitted_mime_type, submission.submitted_width,
    submission.submitted_height, binding, rockdev.canonical_json_sha256(binding)
  )
  ON CONFLICT (id) DO NOTHING
  RETURNING true INTO newly_inserted;

  IF NOT EXISTS (
    SELECT 1 FROM rockdev.mergin_attachment_imports AS request
    WHERE request.id = target_id
      AND request.photo_submission_id = submission.id
      AND request.source_intake_batch_id = batch.id
      AND request.source_accepted_event_id = accepted.id
      AND request.source_binding = binding
      AND request.source_binding_sha256 = rockdev.canonical_json_sha256(binding)
  ) THEN
    RAISE EXCEPTION 'Mergin attachment enqueue replay conflicts with retained identity';
  END IF;

  PERFORM rockdev.record_mergin_attachment_import_event(
    target_id, 'REQUESTED', NULL, NULL,
    jsonb_build_object(
      'schemaVersion', 1,
      'sourceIntakeBatchId', batch.id,
      'sourceAcceptedEventId', accepted.id,
      'photoSubmissionId', submission.id,
      'sourceFeatureId', submission.source_feature_id,
      'sourceBoulderId', boulder.id,
      'sourceBoulderFeatureId', source_boulder_feature_id,
      'relativePath', submission.relative_path,
      'sourceBindingSha256', rockdev.canonical_json_sha256(binding)
    )
  );
  IF NOT coalesce(newly_inserted, false) THEN
    RETURN target_id;
  END IF;
  INSERT INTO rockdev.audit_events (
    actor_user_id, actor_service, action, target_type, target_id, detail
  ) VALUES (
    submission.uploader_user_id, 'mergin-ce-2025.7.3-reconciler',
    'rockdev.mergin.attachment_import.requested',
    'rockdev.mergin_attachment_import', target_id::text,
    jsonb_build_object(
      'sourceIntakeBatchId', batch.id,
      'sourceAcceptedEventId', accepted.id,
      'photoSubmissionId', submission.id,
      'sourceBindingSha256', rockdev.canonical_json_sha256(binding)
    )
  );
  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES (
    'rockdev.mergin.attachment_import.requested', target_id,
    jsonb_build_object(
      'importId', target_id,
      'photoSubmissionId', submission.id,
      'sourceIntakeBatchId', batch.id,
      'sourceAcceptedEventId', accepted.id,
      'sourceBindingSha256', rockdev.canonical_json_sha256(binding)
    )
  );
  RETURN target_id;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.mergin_attachment_import_source_is_current(target_import_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM rockdev.mergin_attachment_imports AS request
    JOIN rockdev.photo_submissions AS submission
      ON submission.id = request.photo_submission_id
    JOIN rockdev.intake_batches AS batch
      ON batch.id = request.source_intake_batch_id
    JOIN rockdev.accepted_events AS accepted
      ON accepted.id = request.source_accepted_event_id
    JOIN rockdev.mergin_projects AS project
      ON project.id = request.local_project_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE request.id = target_import_id
      AND request.state NOT IN ('STALE', 'QUARANTINED')
      AND submission.source_kind = 'MERGIN'
      AND submission.source_project_id = request.local_project_id
      AND submission.source_feature_id = request.source_feature_id
      AND submission.boulder_id = request.source_boulder_id
      AND submission.source_version = request.project_version
      AND submission.relative_path = request.relative_path
      AND submission.captured_at = request.captured_at
      AND submission.uploader_user_id = request.uploader_user_id
      AND submission.submitted_sha256 IS NOT DISTINCT FROM request.submitted_sha256
      AND submission.submitted_byte_size IS NOT DISTINCT FROM request.submitted_byte_size
      AND submission.submitted_mime_type IS NOT DISTINCT FROM request.submitted_mime_type
      AND submission.submitted_width IS NOT DISTINCT FROM request.submitted_width
      AND submission.submitted_height IS NOT DISTINCT FROM request.submitted_height
      AND submission.archived_at IS NULL
      AND boulder.id = request.source_boulder_id
      AND (boulder.creation_origin = 'DIRECT' OR boulder.source_project_id = request.local_project_id)
      AND CASE WHEN boulder.creation_origin = 'DIRECT' THEN boulder.id
          ELSE boulder.source_feature_id END = request.source_boulder_feature_id
      AND boulder.place_epoch = 2 AND boulder.parent_place_id IS NOT NULL
      AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL
      AND NOT rockdev.v2_place_has_blocked_ancestor(boulder.parent_place_id)
      AND project.field_schema_version IN ('rockdev-field-v2','rockdev-field-v3','rockdev-field-v4')
      AND batch.field_schema_version IN ('rockdev-field-v2','rockdev-field-v3','rockdev-field-v4')
      AND project.provider_namespace = request.provider_namespace
      AND project.upstream_project_id = request.upstream_project_id
      AND project.project_path = request.project_path
      AND batch.project_id = request.local_project_id
      AND batch.project_version = request.project_version
      AND batch.version_manifest_sha256 = request.version_manifest_sha256
      AND batch.mergin_author = request.mergin_author
      AND batch.actor_user_id = request.uploader_user_id
      AND batch.finalized_at IS NOT NULL
      AND batch.provenance_kind = 'MERGIN_NATIVE_GPKG_V1'
      AND batch.payload ->> 'providerNamespace' = request.provider_namespace
      AND batch.payload ->> 'upstreamProjectId' = request.upstream_project_id::text
      AND batch.payload ->> 'projectPath' = request.project_path
      AND batch.payload ->> 'projectVersion' = request.project_version::text
      AND batch.payload ->> 'versionManifestSha256' = request.version_manifest_sha256
      AND batch.payload ->> 'merginAuthor' = request.mergin_author
      AND accepted.intake_batch_id = batch.id
      AND accepted.entity_type = 'photo_submission'
      AND accepted.entity_id = submission.id
      AND accepted.event_type IN (
        'mergin.photo_submission.created', 'mergin.photo_submission.updated'
      )
      AND accepted.actor_user_id = request.uploader_user_id
      AND accepted.occurred_at = request.captured_at
      AND accepted.payload ->> 'sourceProjectId' = request.local_project_id
      AND accepted.payload ->> 'sourceProjectVersion' = request.project_version::text
      AND accepted.payload #>> '{change,entityKind}' = 'PHOTO_SUBMISSION'
      AND accepted.payload #>> '{change,featureId}' = request.source_feature_id::text
      AND accepted.payload #>> '{change,payload,boulderFeatureId}' =
          request.source_boulder_feature_id::text
      AND accepted.payload #>> '{change,payload,relativePath}' = request.relative_path
      AND accepted.payload #>> '{change,payload,capturedAt}' IS NOT NULL
      AND (accepted.payload #>> '{change,payload,capturedAt}')::timestamptz =
          request.captured_at
      AND accepted.payload #>> '{change,payload,sha256}' IS NOT DISTINCT FROM
          request.submitted_sha256
      AND accepted.payload #>> '{change,payload,byteSize}' IS NOT DISTINCT FROM
          request.submitted_byte_size::text
      AND accepted.payload #>> '{change,payload,mimeType}' IS NOT DISTINCT FROM
          request.submitted_mime_type
      AND accepted.payload #>> '{change,payload,width}' IS NOT DISTINCT FROM
          request.submitted_width::text
      AND accepted.payload #>> '{change,payload,height}' IS NOT DISTINCT FROM
          request.submitted_height::text
      AND accepted.payload_sha256 = rockdev.canonical_json_sha256(accepted.payload)
      AND NOT EXISTS (
        SELECT 1 FROM rockdev.protected_photos AS photo
        WHERE photo.submission_id = submission.id
      )
  );
$$;

CREATE OR REPLACE FUNCTION rockdev.place_mergin_command_basis(target_container_id uuid, target_boulder_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = pg_catalog, rockdev, public AS $$
DECLARE result jsonb;
BEGIN
  IF (target_container_id IS NULL) = (target_boulder_id IS NULL) THEN
    RAISE EXCEPTION 'one current source-owned place is required';
  END IF;
  IF target_container_id IS NOT NULL THEN
    SELECT jsonb_build_object('placeId', id, 'kind', kind, 'parentId', parent_id, 'name', name,
      'lifecycle', lifecycle, 'labelPoint', ST_AsGeoJSON(label_point,9,0)::jsonb,
      'footprint', ST_AsGeoJSON(footprint,9,0)::jsonb, 'footprintMode', footprint_mode,
      'aggregateRevision', aggregate_revision, 'geometryRevision', geometry_revision,
      'sourceProjectId', source_project_id, 'sourceFeatureId', source_feature_id)
    INTO result FROM rockdev.development_place_containers
    WHERE id = target_container_id AND source_kind = 'MERGIN' AND tombstoned_at IS NULL;
  ELSE
    SELECT jsonb_build_object('placeId', id, 'kind', 'BOULDER', 'parentId', parent_place_id, 'name', name,
      'location', ST_AsGeoJSON(location,9,0)::jsonb, 'positionSource', position_source,
      'aggregateRevision', aggregate_revision, 'geometryRevision', geometry_revision,
      'sourceProjectId', source_project_id, 'sourceFeatureId', source_feature_id)
    || jsonb_build_object('lifecycle',standalone_lifecycle,'featureKind',feature_kind)
    INTO result FROM rockdev.boulders
    WHERE id = target_boulder_id AND place_epoch = 2 AND source_kind = 'MERGIN'
      AND tombstoned_at IS NULL AND (archived_at IS NULL OR parent_place_id IS NULL);
  END IF;
  IF result IS NULL THEN RAISE EXCEPTION 'one active field-v2 source-owned place is required'; END IF;
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.validate_place_mergin_command()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, rockdev, public AS $$
DECLARE
  expected_basis jsonb;
  request_keys text[];
  target_point geometry;
  target_footprint geometry;
BEGIN
  IF NOT rockdev.lock_place_command_source(NEW.source_project_id,NEW.actor_user_id,NEW.expected_source_project_version) THEN
    RAISE EXCEPTION 'place command needs a current accepted field-v2 membership and source version';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM rockdev.mergin_projects WHERE id=NEW.source_project_id AND field_schema_version=NEW.field_schema_version) THEN
    RAISE EXCEPTION 'command field marker differs from source registration';
  END IF;
  -- Serialize enqueue and terminal decisions by target. Canonical row locks also
  -- prevent a direct/intake edit from changing the captured basis mid-enqueue.
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:place-mergin-command:' || coalesce(NEW.container_place_id, NEW.boulder_id)::text, 0));
  IF NEW.container_place_id IS NOT NULL THEN
    PERFORM 1 FROM rockdev.development_place_containers WHERE id = NEW.container_place_id FOR UPDATE;
  ELSE
    PERFORM 1 FROM rockdev.boulders WHERE id = NEW.boulder_id FOR UPDATE;
  END IF;
  expected_basis := rockdev.place_mergin_command_basis(NEW.container_place_id, NEW.boulder_id);
  IF expected_basis IS DISTINCT FROM NEW.basis
    OR (expected_basis->>'kind') IS DISTINCT FROM NEW.place_kind
    OR (expected_basis->>'sourceProjectId') IS DISTINCT FROM NEW.source_project_id
    OR (expected_basis->>'sourceFeatureId') IS DISTINCT FROM NEW.source_feature_id::text
    OR (expected_basis->>'aggregateRevision')::bigint IS DISTINCT FROM NEW.expected_aggregate_revision
    OR (expected_basis->>'geometryRevision')::bigint IS DISTINCT FROM NEW.expected_geometry_revision THEN
    RAISE EXCEPTION 'place command source binding or expected revisions are stale';
  END IF;
  IF EXISTS (SELECT 1 FROM rockdev.place_mergin_commands AS command
    JOIN rockdev.current_place_mergin_command_status AS state ON state.command_id = command.id
    WHERE coalesce(command.container_place_id, command.boulder_id) = coalesce(NEW.container_place_id, NEW.boulder_id)
      AND state.status NOT IN ('applied', 'quarantined', 'failed')) THEN
    RAISE EXCEPTION 'a non-terminal command already owns this place';
  END IF;
  request_keys := ARRAY['mutationId','expectedAggregateRevision','expectedGeometryRevision','expectedSourceProjectVersion','operation'];
  IF NEW.operation <> 'LIFECYCLE' OR NEW.request ? 'reason' THEN request_keys := request_keys || ARRAY['reason']; END IF;
  request_keys := request_keys || CASE NEW.operation
    WHEN 'RENAME' THEN ARRAY['name'] WHEN 'LIFECYCLE' THEN ARRAY['lifecycle']
    WHEN 'BOULDER_POSITION' THEN ARRAY['location','positionSource'] ELSE ARRAY['labelPoint','footprint'] END;
  IF NEW.operation = 'BOULDER_POSITION' THEN
    IF NEW.request ? 'accuracyMetres' THEN request_keys := request_keys || ARRAY['accuracyMetres']; END IF;
    IF NEW.request ? 'observedAt' THEN request_keys := request_keys || ARRAY['observedAt']; END IF;
  END IF;
  IF NOT (NEW.request ?& request_keys) OR NEW.request - request_keys <> '{}'::jsonb
    OR NEW.request->>'mutationId' IS DISTINCT FROM NEW.mutation_id::text
    OR NEW.request->'expectedAggregateRevision' IS DISTINCT FROM to_jsonb(NEW.expected_aggregate_revision)
    OR NEW.request->'expectedGeometryRevision' IS DISTINCT FROM to_jsonb(NEW.expected_geometry_revision)
    OR NEW.request->'expectedSourceProjectVersion' IS DISTINCT FROM to_jsonb(NEW.expected_source_project_version)
    OR NEW.request->>'operation' IS DISTINCT FROM NEW.operation
    OR ((NEW.operation <> 'LIFECYCLE' OR NEW.request ? 'reason') AND (jsonb_typeof(NEW.request->'reason') IS DISTINCT FROM 'string'
    OR NEW.request->>'reason' IS DISTINCT FROM btrim(NEW.request->>'reason')
    OR length(btrim(NEW.request->>'reason')) NOT BETWEEN 1 AND 2000)) THEN
    RAISE EXCEPTION 'place command requires its strict canonical request';
  END IF;
  IF NEW.operation = 'RENAME' THEN
    IF jsonb_typeof(NEW.request->'name') IS DISTINCT FROM 'string'
      OR length(btrim(NEW.request->>'name')) NOT BETWEEN 1 AND 240
      OR NEW.request->>'name' <> btrim(NEW.request->>'name')
      OR NEW.request->>'name' = expected_basis->>'name' THEN
      RAISE EXCEPTION 'rename requires a different nonempty name';
    END IF;
  ELSIF NEW.operation = 'LIFECYCLE' THEN
    IF NEW.place_kind NOT IN ('BOULDER','SEARCH_AREA') THEN RAISE EXCEPTION 'group stage is derived'; END IF;
    IF NEW.place_kind='SEARCH_AREA' AND NEW.request->>'lifecycle' NOT IN ('POTENTIAL_UNVISITED','BUSTED') THEN RAISE EXCEPTION 'invalid search area stage'; END IF;
    IF jsonb_typeof(NEW.request->'lifecycle') IS DISTINCT FROM 'string'
      OR NEW.request->>'lifecycle' NOT IN ('POTENTIAL_UNVISITED','SCOUTED','BUSTED','DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED','ARCHIVED')
      OR NEW.request->>'lifecycle' = expected_basis->>'lifecycle' THEN
      RAISE EXCEPTION 'lifecycle requires a different supported state';
    END IF;
  ELSIF NEW.operation = 'BOULDER_POSITION' THEN
    IF (NEW.request->>'positionSource' IN ('MANUAL','GPS')) IS NOT TRUE THEN RAISE EXCEPTION 'invalid position source'; END IF;
    IF NEW.request ? 'accuracyMetres' AND (jsonb_typeof(NEW.request->'accuracyMetres') = 'number'
      AND (NEW.request->>'accuracyMetres')::numeric BETWEEN 0 AND 100) IS NOT TRUE THEN
      RAISE EXCEPTION 'invalid position accuracy';
    END IF;
    IF NEW.request ? 'observedAt' THEN
      IF jsonb_typeof(NEW.request->'observedAt') IS DISTINCT FROM 'string'
        OR (NEW.request->>'observedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9]([.][0-9]+)?)?(Z|[+-][0-9]{2}:?[0-9]{2})$') IS NOT TRUE
        THEN RAISE EXCEPTION 'invalid position observation timestamp'; END IF;
      IF NOT isfinite((NEW.request->>'observedAt')::timestamptz) THEN RAISE EXCEPTION 'invalid position observation timestamp'; END IF;
    END IF;
    target_point := rockdev.place_command_geometry(NEW.request->'location','Point');
    IF ST_AsGeoJSON(target_point,9,0)::jsonb = expected_basis->'location' THEN
      RAISE EXCEPTION 'position requires a different bounded point';
    END IF;
  ELSE
    target_point := rockdev.place_command_geometry(NEW.request->'labelPoint','Point');
    target_footprint := rockdev.place_command_geometry(NEW.request->'footprint','Polygon');
    IF NOT ST_Covers(target_footprint, target_point)
      OR (ST_AsGeoJSON(target_point,9,0)::jsonb = expected_basis->'labelPoint'
        AND ST_Equals(target_footprint, ST_GeomFromGeoJSON(expected_basis->'footprint'))) THEN
      RAISE EXCEPTION 'geometry requires a different bounded exterior polygon and covered label point';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
