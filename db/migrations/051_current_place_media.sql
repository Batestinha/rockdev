-- Current place media and Drawpile authoring. Migration 050 is reserved for
-- detector tuning by the accepted plan. No historical rows or SQL objects are
-- removed; existing trigger/function identities acquire current-only policies.
-- The shared lock prevents an ancestor lifecycle/reparent change from committing
-- between media admission and the local domain commit. Worker network calls run
-- outside this transaction and their completion rechecks the same policy.
CREATE FUNCTION rockdev.lock_current_media_boulder(target_boulder_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  boulder rockdev.boulders%ROWTYPE;
  ancestor rockdev.development_place_containers%ROWTYPE;
  next_parent_id uuid;
  seen uuid[] := ARRAY[]::uuid[];
BEGIN
  SELECT * INTO boulder FROM rockdev.boulders
  WHERE id = target_boulder_id FOR UPDATE;
  IF NOT FOUND OR boulder.place_epoch <> 2 OR boulder.parent_place_id IS NULL
     OR boulder.archived_at IS NOT NULL OR boulder.tombstoned_at IS NOT NULL THEN
    RETURN false;
  END IF;
  next_parent_id := boulder.parent_place_id;
  WHILE next_parent_id IS NOT NULL LOOP
    IF cardinality(seen) >= 32 OR next_parent_id = ANY(seen) THEN RETURN false; END IF;
    SELECT * INTO ancestor FROM rockdev.development_place_containers
    WHERE id = next_parent_id FOR SHARE;
    IF NOT FOUND OR ancestor.lifecycle IN ('BUSTED','ARCHIVED')
       OR ancestor.tombstoned_at IS NOT NULL THEN RETURN false; END IF;
    seen := array_append(seen,next_parent_id);
    next_parent_id := ancestor.parent_id;
  END LOOP;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION rockdev.lock_current_media_boulder(uuid) FROM PUBLIC;


CREATE OR REPLACE FUNCTION rockdev.reject_boulder_work_on_busted_site()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.place_epoch <> 2 OR NEW.parent_place_id IS NULL
     OR rockdev.v2_place_has_blocked_ancestor(NEW.parent_place_id) THEN
    RAISE EXCEPTION 'retired or unavailable place cannot accept Boulder work' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.reject_media_work_on_busted_site()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT rockdev.lock_current_media_boulder(NEW.boulder_id) THEN
    RAISE EXCEPTION 'retired or unavailable Boulder cannot accept photos' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.reject_unavailable_topo_work()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target_photo_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'drawing_documents' THEN
    target_photo_id := NEW.photo_id;
  ELSE
    SELECT document.photo_id INTO target_photo_id
    FROM rockdev.drawing_documents AS document
    WHERE document.id = NEW.drawing_document_id;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.protected_photos AS photo
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
    WHERE photo.id = target_photo_id
      AND photo.deleted_at IS NULL
      AND photo.freeze_state = 'FROZEN'
      AND blob.purged_at IS NULL
      AND submission.archived_at IS NULL
      AND rockdev.lock_current_media_boulder(boulder.id)
  ) THEN
    RAISE EXCEPTION 'unavailable photo cannot accept topo work';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.start_topo(
  target_photo_id uuid,
  actor_user_id uuid,
  expected_background_pixel_sha256 text
)
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  photo rockdev.protected_photos%ROWTYPE;
  blob rockdev.media_blobs%ROWTYPE;
  document_id uuid;
  session_alias text;
  bootstrap_contract jsonb;
  bootstrap_contract_sha256 text;
  expected_admin_description text;
  expected_admin_description_sha256 text;
BEGIN
  IF actor_user_id IS NULL OR expected_background_pixel_sha256 IS NULL
     OR expected_background_pixel_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid background pixel SHA-256';
  END IF;

  SELECT * INTO photo
  FROM rockdev.protected_photos
  WHERE id = target_photo_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'protected photo not found';
  END IF;

  SELECT * INTO blob
  FROM rockdev.media_blobs
  WHERE id = photo.blob_id;
  IF photo.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'deleted photo cannot start a topo';
  END IF;
  IF blob.purged_at IS NOT NULL THEN
    RAISE EXCEPTION 'purged photo cannot start a topo';
  END IF;
  IF photo.canonical_pixel_sha256 <> expected_background_pixel_sha256 THEN
    RAISE EXCEPTION 'background pixel SHA-256 does not match protected photo';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.photo_submissions AS submission
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE submission.id = photo.submission_id
      AND submission.archived_at IS NULL
      AND rockdev.lock_current_media_boulder(boulder.id)
  ) THEN
    RAISE EXCEPTION 'retired or unavailable Boulder cannot start a topo';
  END IF;

  SELECT id INTO document_id
  FROM rockdev.drawing_documents
  WHERE photo_id = target_photo_id;

  IF document_id IS NOT NULL THEN
    RETURN document_id;
  END IF;

  document_id := gen_random_uuid();
  session_alias := 'topo-' || lpad(
    to_hex(nextval('rockdev.drawpile_session_alias_sequence')),
    19,
    '0'
  );
  expected_admin_description := format(
    'topomare-topo-v2 document=%s photo=%s backgroundPixelSha256=%s resetThreshold=0 lockedBackground=true',
    document_id,
    target_photo_id,
    photo.canonical_pixel_sha256
  );
  expected_admin_description_sha256 := encode(
    digest(convert_to(expected_admin_description, 'UTF8'), 'sha256'),
    'hex'
  );
  bootstrap_contract := jsonb_build_object(
    'schemaVersion', 2,
    'drawingDocumentId', document_id,
    'photoId', target_photo_id,
    'backgroundBlobId', blob.id,
    'backgroundBlobSha256', blob.sha256,
    'backgroundPixelSha256', photo.canonical_pixel_sha256,
    'sessionAlias', session_alias,
    'adminDescription', expected_admin_description,
    'adminDescriptionSha256', expected_admin_description_sha256,
    'resetThreshold', 0,
    'photoLayer', jsonb_build_object(
      'role', 'PHOTO',
      'position', 'BOTTOM',
      'writePolicy', 'OPERATOR_ONLY',
      'locked', true
    ),
    'routeLayerPolicy', 'AUTHENTICATED_ROUTE_BRUSH_ONLY',
    'annotationPolicy', 'REJECT_AT_EXPORT',
    'putImagePolicy', 'OPERATOR_ONLY'
  );
  bootstrap_contract_sha256 := encode(
    digest(convert_to(bootstrap_contract::text, 'UTF8'), 'sha256'),
    'hex'
  );

  -- This update and the one-per-photo document insert share one transaction.
  -- A provisioning or trigger failure therefore cannot leave an orphan freeze.
  UPDATE rockdev.protected_photos
  SET frozen_at = COALESCE(frozen_at, clock_timestamp()),
      freeze_state = 'FROZEN'
  WHERE id = target_photo_id;

  INSERT INTO rockdev.drawing_documents (
    id, photo_id, session_alias, background_blob_id,
    background_pixel_sha256, provisioning_idempotency_key,
    bootstrap_contract, bootstrap_contract_sha256,
    expected_admin_description, expected_admin_description_sha256,
    started_by
  ) VALUES (
    document_id, target_photo_id, session_alias, blob.id,
    expected_background_pixel_sha256,
    'drawpile-provision:' || document_id::text,
    bootstrap_contract, bootstrap_contract_sha256,
    expected_admin_description, expected_admin_description_sha256,
    actor_user_id
  );

  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES (
    'drawpile.document.provision',
    document_id,
    jsonb_build_object(
      'drawingDocumentId', document_id,
      'photoId', target_photo_id,
      'backgroundBlobId', blob.id,
      'backgroundBlobSha256', blob.sha256,
      'backgroundPixelSha256', photo.canonical_pixel_sha256,
      'idempotencyKey', 'drawpile-provision:' || document_id::text,
      'bootstrapContract', bootstrap_contract,
      'bootstrapContractSha256', bootstrap_contract_sha256
    )
  );

  RETURN document_id;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.complete_drawpile_document_provision(
  target_outbox_id bigint,
  target_idempotency_key text,
  target_payload_sha256 text,
  target_attempt integer,
  target_worker_instance_id text,
  target_claim_token uuid,
  target_session_ulid text,
  target_photo_layer_id bigint,
  target_result_payload jsonb
)
RETURNS TABLE (
  completion_outcome rockdev.drawpile_command_completion_outcome,
  failure_code rockdev.drawpile_command_failure_code
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  execution rockdev.adapter_command_executions%ROWTYPE;
  outbox_row rockdev.outbox%ROWTYPE;
  control rockdev.drawpile_command_controls%ROWTYPE;
  document rockdev.drawing_documents%ROWTYPE;
  expected_result_payload jsonb;
  result_sha256 text;
  domain_available boolean;
  orphan_code rockdev.drawpile_command_failure_code;
BEGIN
  IF target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
     OR target_payload_sha256 !~ '^[a-f0-9]{64}$'
     OR target_attempt NOT BETWEEN 1 AND 20
     OR target_session_ulid !~ '^[0-7][0-9a-hjkmnp-tv-z]{25}$'
     OR target_photo_layer_id NOT BETWEEN 1 AND 8388607
     OR jsonb_typeof(target_result_payload) IS DISTINCT FROM 'object'
     OR octet_length(convert_to(target_result_payload::text, 'UTF8')) > 65536 THEN
    RAISE EXCEPTION 'invalid Drawpile document completion input';
  END IF;

  SELECT * INTO STRICT outbox_row
  FROM rockdev.outbox
  WHERE id = target_outbox_id
  FOR UPDATE;
  SELECT * INTO STRICT execution
  FROM rockdev.adapter_command_executions
  WHERE idempotency_key = target_idempotency_key
  FOR UPDATE;
  SELECT * INTO STRICT control
  FROM rockdev.drawpile_command_controls
  WHERE idempotency_key = target_idempotency_key
  FOR UPDATE;
  SELECT * INTO STRICT document
  FROM rockdev.drawing_documents
  WHERE id = outbox_row.aggregate_id
  FOR UPDATE;

  IF outbox_row.topic IS DISTINCT FROM 'drawpile.document.provision'
     OR execution.outbox_id IS DISTINCT FROM outbox_row.id
     OR execution.adapter_key IS DISTINCT FROM 'drawpile'
     OR execution.command_topic IS DISTINCT FROM outbox_row.topic
     OR execution.aggregate_id IS DISTINCT FROM document.id
     OR execution.payload_sha256 IS DISTINCT FROM target_payload_sha256
     OR encode(public.digest(convert_to(outbox_row.payload::text, 'UTF8'), 'sha256'), 'hex')
        IS DISTINCT FROM target_payload_sha256
     OR outbox_row.payload ->> 'drawingDocumentId' IS DISTINCT FROM document.id::text
     OR outbox_row.payload ->> 'idempotencyKey' IS DISTINCT FROM
        document.provisioning_idempotency_key
     OR outbox_row.payload ->> 'bootstrapContractSha256' IS DISTINCT FROM
        document.bootstrap_contract_sha256
     OR outbox_row.payload -> 'bootstrapContract' IS DISTINCT FROM
        document.bootstrap_contract THEN
    RAISE EXCEPTION 'Drawpile document completion identity mismatch';
  END IF;

  expected_result_payload := jsonb_build_object(
    'schemaVersion', 1,
    'status', 'succeeded',
    'commandTopic', 'drawpile.document.provision',
    'idempotencyKey', target_idempotency_key,
    'payloadSha256', target_payload_sha256,
    'drawingDocumentId', document.id,
    'sessionAlias', document.session_alias,
    'drawpileSessionUlid', target_session_ulid,
    'photoLayerId', target_photo_layer_id,
    'bootstrapContractSha256', document.bootstrap_contract_sha256,
    'backgroundBlobSha256', document.bootstrap_contract ->> 'backgroundBlobSha256',
    'backgroundPixelSha256', document.background_pixel_sha256,
    'adminDescriptionSha256', document.expected_admin_description_sha256,
    'resetThreshold', 0,
    'verification', jsonb_build_object(
      'serverRelease', '2.3.0',
      'protocolVersion', '25.1',
      'sessionHosted', true,
      'photoLayerName', 'PHOTO',
      'photoLayerBottom', true,
      'photoLayerLocked', true,
      'photoLayerWritePolicy', 'OPERATOR_ONLY',
      'routeLayerPolicy', 'AUTHENTICATED_ROUTE_BRUSH_ONLY',
      'automaticHistoryReset', false
    )
  );
  IF target_result_payload IS DISTINCT FROM expected_result_payload THEN
    RAISE EXCEPTION 'Drawpile document completion result contract mismatch';
  END IF;
  result_sha256 := encode(
    public.digest(convert_to(target_result_payload::text, 'UTF8'), 'sha256'),
    'hex'
  );

  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.drawpile_command_events AS event
    WHERE event.idempotency_key = target_idempotency_key
      AND event.claim_token = target_claim_token
      AND event.attempt = target_attempt
      AND event.worker_instance_id = target_worker_instance_id
      AND event.kind = 'CLAIMED'
  ) THEN
    RAISE EXCEPTION 'Drawpile document completion claim identity mismatch';
  END IF;

  IF execution.state = 'SUCCEEDED' THEN
    IF execution.result_payload IS DISTINCT FROM target_result_payload
       OR document.state IS DISTINCT FROM 'ACTIVE'
       OR document.drawpile_session_ulid IS DISTINCT FROM target_session_ulid
       OR document.drawpile_photo_layer_id IS DISTINCT FROM target_photo_layer_id THEN
      RAISE EXCEPTION 'Drawpile document completion result conflict';
    END IF;
    completion_outcome := 'STALE';
    failure_code := NULL;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.result_payload IS NOT NULL THEN
    IF execution.result_payload IS DISTINCT FROM target_result_payload THEN
      RAISE EXCEPTION 'Drawpile document terminal result conflict';
    END IF;
    SELECT event.failure_code INTO STRICT orphan_code
    FROM rockdev.drawpile_command_events AS event
    WHERE event.idempotency_key = target_idempotency_key
      AND event.kind = 'ORPHANED'
      AND event.result_payload_sha256 = result_sha256;
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.state = 'FAILED' AND control.terminal THEN
    orphan_code := execution.last_error::rockdev.drawpile_command_failure_code;
    UPDATE rockdev.adapter_command_executions
    SET last_attempted_at = clock_timestamp(),
        result_payload = target_result_payload
    WHERE idempotency_key = target_idempotency_key;
    INSERT INTO rockdev.drawpile_command_events (
      idempotency_key, claim_token, attempt, worker_instance_id, kind,
      failure_code, terminal, result_payload_sha256
    ) VALUES (
      target_idempotency_key, target_claim_token, target_attempt,
      target_worker_instance_id, 'ORPHANED', orphan_code, true, result_sha256
    );
      INSERT INTO rockdev.audit_events (
      actor_service, action, target_type, target_id, detail
    ) VALUES (
      'topomare-drawpile-worker',
      'rockdev.drawpile.command.orphaned_result',
      'rockdev.drawing_document',
      document.id::text,
      jsonb_build_object(
        'schemaVersion', 1,
        'commandTopic', outbox_row.topic,
        'idempotencyKey', target_idempotency_key,
        'attempt', target_attempt,
        'failureCode', orphan_code::text,
        'drawpileSessionUlid', target_session_ulid,
        'drawpilePhotoLayerId', target_photo_layer_id,
        'payloadSha256', target_payload_sha256,
        'resultPayloadSha256', result_sha256,
        'lateAfterTerminal', true,
        'cleanupRequired', true
      )
    );
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.state NOT IN ('RUNNING', 'FAILED') OR control.terminal THEN
    completion_outcome := 'STALE';
    failure_code := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  PERFORM 1
  FROM rockdev.protected_photos AS photo
  JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
  JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
  JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
  WHERE photo.id = document.photo_id
    AND photo.freeze_state = 'FROZEN'
    AND photo.deleted_at IS NULL
    AND blob.id = document.background_blob_id
    AND blob.purged_at IS NULL
    AND submission.archived_at IS NULL
    AND rockdev.lock_current_media_boulder(boulder.id)
  FOR UPDATE OF photo, blob, submission, boulder;
  domain_available := FOUND;

  IF NOT domain_available THEN
    orphan_code := 'drawing_unavailable';
  ELSIF document.state IS DISTINCT FROM 'PENDING_PROVISION'
     OR document.export_freeze_state IS DISTINCT FROM 'EDITABLE'
     OR document.drawpile_session_ulid IS NOT NULL
     OR document.drawpile_photo_layer_id IS NOT NULL
     OR EXISTS (
       SELECT 1
       FROM rockdev.drawing_documents AS other_document
       WHERE other_document.drawpile_session_ulid = target_session_ulid
         AND other_document.id <> document.id
     )
     OR EXISTS (
       SELECT 1
       FROM rockdev.topo_lines AS line
       WHERE line.drawing_document_id = document.id
         AND line.drawpile_layer_id = target_photo_layer_id
     ) THEN
    orphan_code := 'command_identity_mismatch';
  ELSE
    orphan_code := NULL;
  END IF;

  IF orphan_code IS NOT NULL THEN
    UPDATE rockdev.adapter_command_executions
    SET state = 'FAILED',
        last_attempted_at = clock_timestamp(),
        last_error = orphan_code::text,
        result_payload = target_result_payload,
        completed_at = NULL
    WHERE idempotency_key = target_idempotency_key;
    UPDATE rockdev.drawpile_command_controls
    SET terminal = true,
        terminal_at = clock_timestamp()
    WHERE idempotency_key = target_idempotency_key;
    UPDATE rockdev.outbox
    SET attempts = greatest(attempts, target_attempt),
        last_error = orphan_code::text
    WHERE id = target_outbox_id;
    UPDATE rockdev.drawing_documents
    SET state = 'FAILED',
        failure_detail = orphan_code::text
    WHERE id = document.id
      AND state = 'PENDING_PROVISION';
    INSERT INTO rockdev.drawpile_command_events (
      idempotency_key, claim_token, attempt, worker_instance_id, kind,
      failure_code, terminal, result_payload_sha256
    ) VALUES (
      target_idempotency_key, target_claim_token, target_attempt,
      target_worker_instance_id, 'ORPHANED', orphan_code, true, result_sha256
    );
      INSERT INTO rockdev.audit_events (
      actor_service, action, target_type, target_id, detail
    ) VALUES (
      'topomare-drawpile-worker',
      'rockdev.drawpile.command.orphaned_result',
      'rockdev.drawing_document',
      document.id::text,
      jsonb_build_object(
        'schemaVersion', 1,
        'commandTopic', outbox_row.topic,
        'idempotencyKey', target_idempotency_key,
        'attempt', target_attempt,
        'failureCode', orphan_code::text,
        'drawpileSessionUlid', target_session_ulid,
        'drawpilePhotoLayerId', target_photo_layer_id,
        'payloadSha256', target_payload_sha256,
        'resultPayloadSha256', result_sha256,
        'cleanupRequired', true
      )
    );
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE rockdev.drawing_documents
  SET state = 'ACTIVE',
      drawpile_session_ulid = target_session_ulid,
      drawpile_photo_layer_id = target_photo_layer_id,
      provisioned_at = clock_timestamp(),
      failure_detail = NULL
  WHERE id = document.id;
  UPDATE rockdev.adapter_command_executions
  SET state = 'SUCCEEDED',
      completed_at = clock_timestamp(),
      last_error = NULL,
      result_payload = target_result_payload
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.drawpile_command_controls
  SET terminal = true,
      terminal_at = clock_timestamp()
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.outbox
  SET delivered_at = clock_timestamp(),
      attempts = greatest(attempts, target_attempt),
      last_error = NULL
  WHERE id = target_outbox_id;
  INSERT INTO rockdev.drawpile_command_events (
    idempotency_key, claim_token, attempt, worker_instance_id,
    kind, terminal, result_payload_sha256
  ) VALUES (
    target_idempotency_key, target_claim_token, target_attempt,
    target_worker_instance_id, 'SUCCEEDED', true, result_sha256
  );
      INSERT INTO rockdev.audit_events (
    actor_service, action, target_type, target_id, detail
  ) VALUES (
    'topomare-drawpile-worker',
    'rockdev.drawpile.document.provisioned',
    'rockdev.drawing_document',
    document.id::text,
    jsonb_build_object(
      'schemaVersion', 1,
      'idempotencyKey', target_idempotency_key,
      'attempt', target_attempt,
      'drawpileSessionUlid', target_session_ulid,
      'drawpilePhotoLayerId', target_photo_layer_id,
      'payloadSha256', target_payload_sha256,
      'resultPayloadSha256', result_sha256
    )
  );
  completion_outcome := 'APPLIED';
  failure_code := NULL;
  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION rockdev.complete_drawpile_route_layer(
  target_outbox_id bigint,
  target_idempotency_key text,
  target_payload_sha256 text,
  target_attempt integer,
  target_worker_instance_id text,
  target_claim_token uuid,
  target_line_id uuid,
  target_session_ulid text,
  target_drawpile_layer_id bigint,
  target_result_payload jsonb
)
RETURNS TABLE (
  completion_outcome rockdev.drawpile_command_completion_outcome,
  failure_code rockdev.drawpile_command_failure_code
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  execution rockdev.adapter_command_executions%ROWTYPE;
  outbox_row rockdev.outbox%ROWTYPE;
  control rockdev.drawpile_command_controls%ROWTYPE;
  document rockdev.drawing_documents%ROWTYPE;
  line rockdev.topo_lines%ROWTYPE;
  expected_result_payload jsonb;
  result_sha256 text;
  domain_available boolean;
  orphan_code rockdev.drawpile_command_failure_code;
BEGIN
  IF target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
     OR target_payload_sha256 !~ '^[a-f0-9]{64}$'
     OR target_attempt NOT BETWEEN 1 AND 20
     OR target_session_ulid !~ '^[0-7][0-9a-hjkmnp-tv-z]{25}$'
     OR target_drawpile_layer_id NOT BETWEEN 1 AND 8388607
     OR jsonb_typeof(target_result_payload) IS DISTINCT FROM 'object'
     OR octet_length(convert_to(target_result_payload::text, 'UTF8')) > 65536 THEN
    RAISE EXCEPTION 'invalid Drawpile route-layer completion input';
  END IF;

  SELECT * INTO STRICT outbox_row
  FROM rockdev.outbox
  WHERE id = target_outbox_id
  FOR UPDATE;
  SELECT * INTO STRICT execution
  FROM rockdev.adapter_command_executions
  WHERE idempotency_key = target_idempotency_key
  FOR UPDATE;
  SELECT * INTO STRICT control
  FROM rockdev.drawpile_command_controls
  WHERE idempotency_key = target_idempotency_key
  FOR UPDATE;
  SELECT * INTO STRICT document
  FROM rockdev.drawing_documents
  WHERE id = outbox_row.aggregate_id
  FOR UPDATE;
  SELECT * INTO STRICT line
  FROM rockdev.topo_lines
  WHERE id = target_line_id
  FOR UPDATE;

  IF outbox_row.topic IS DISTINCT FROM 'drawpile.route_layer.create'
     OR execution.outbox_id IS DISTINCT FROM outbox_row.id
     OR execution.adapter_key IS DISTINCT FROM 'drawpile'
     OR execution.command_topic IS DISTINCT FROM outbox_row.topic
     OR execution.aggregate_id IS DISTINCT FROM document.id
     OR execution.payload_sha256 IS DISTINCT FROM target_payload_sha256
     OR encode(public.digest(convert_to(outbox_row.payload::text, 'UTF8'), 'sha256'), 'hex')
        IS DISTINCT FROM target_payload_sha256
     OR outbox_row.payload ->> 'drawingDocumentId' IS DISTINCT FROM document.id::text
     OR outbox_row.payload ->> 'lineId' IS DISTINCT FROM line.id::text
     OR outbox_row.payload ->> 'semanticLayerId' IS DISTINCT FROM line.semantic_layer_id::text
     OR outbox_row.payload ->> 'stableCode' IS DISTINCT FROM line.stable_code
     OR outbox_row.payload ->> 'label' IS DISTINCT FROM line.label
     OR outbox_row.payload ->> 'brushPolicy' IS DISTINCT FROM line.brush_policy
     OR outbox_row.payload ->> 'layerName' IS DISTINCT FROM
        rockdev.drawpile_route_layer_name(line.stable_code, line.label)
     OR outbox_row.payload ->> 'idempotencyKey' IS DISTINCT FROM target_idempotency_key
     OR target_idempotency_key IS DISTINCT FROM 'drawpile-layer:' || line.id::text
     OR line.drawing_document_id IS DISTINCT FROM document.id THEN
    RAISE EXCEPTION 'Drawpile route-layer completion identity mismatch';
  END IF;

  expected_result_payload := jsonb_build_object(
    'schemaVersion', 1,
    'status', 'succeeded',
    'commandTopic', 'drawpile.route_layer.create',
    'idempotencyKey', target_idempotency_key,
    'payloadSha256', target_payload_sha256,
    'drawingDocumentId', document.id,
    'drawpileSessionUlid', target_session_ulid,
    'lineId', line.id,
    'semanticLayerId', line.semantic_layer_id,
    'stableCode', line.stable_code,
    'layerName', outbox_row.payload ->> 'layerName',
    'drawpileLayerId', target_drawpile_layer_id,
    'verification', jsonb_build_object(
      'serverRelease', '2.3.0',
      'protocolVersion', '25.1',
      'layerIdUnique', true,
      'photoLayerUnchanged', true,
      'brushPolicy', 'AUTHENTICATED_ROUTE_BRUSH_ONLY',
      'structuralWritesOperatorOnly', true,
      'automaticHistoryReset', false
    )
  );
  IF target_result_payload IS DISTINCT FROM expected_result_payload THEN
    RAISE EXCEPTION 'Drawpile route-layer completion result contract mismatch';
  END IF;
  result_sha256 := encode(
    public.digest(convert_to(target_result_payload::text, 'UTF8'), 'sha256'),
    'hex'
  );

  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.drawpile_command_events AS event
    WHERE event.idempotency_key = target_idempotency_key
      AND event.claim_token = target_claim_token
      AND event.attempt = target_attempt
      AND event.worker_instance_id = target_worker_instance_id
      AND event.kind = 'CLAIMED'
  ) THEN
    RAISE EXCEPTION 'Drawpile route-layer completion claim identity mismatch';
  END IF;

  IF execution.state = 'SUCCEEDED' THEN
    IF execution.result_payload IS DISTINCT FROM target_result_payload
       OR line.drawpile_layer_id IS DISTINCT FROM target_drawpile_layer_id
       OR document.drawpile_session_ulid IS DISTINCT FROM target_session_ulid THEN
      RAISE EXCEPTION 'Drawpile route-layer completion result conflict';
    END IF;
    completion_outcome := 'STALE';
    failure_code := NULL;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.result_payload IS NOT NULL THEN
    IF execution.result_payload IS DISTINCT FROM target_result_payload THEN
      RAISE EXCEPTION 'Drawpile route-layer terminal result conflict';
    END IF;
    SELECT event.failure_code INTO STRICT orphan_code
    FROM rockdev.drawpile_command_events AS event
    WHERE event.idempotency_key = target_idempotency_key
      AND event.kind = 'ORPHANED'
      AND event.result_payload_sha256 = result_sha256;
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.state = 'FAILED' AND control.terminal THEN
    orphan_code := execution.last_error::rockdev.drawpile_command_failure_code;
    UPDATE rockdev.adapter_command_executions
    SET last_attempted_at = clock_timestamp(),
        result_payload = target_result_payload
    WHERE idempotency_key = target_idempotency_key;
    INSERT INTO rockdev.drawpile_command_events (
      idempotency_key, claim_token, attempt, worker_instance_id, kind,
      failure_code, terminal, result_payload_sha256
    ) VALUES (
      target_idempotency_key, target_claim_token, target_attempt,
      target_worker_instance_id, 'ORPHANED', orphan_code, true, result_sha256
    );
      INSERT INTO rockdev.audit_events (
      actor_service, action, target_type, target_id, detail
    ) VALUES (
      'topomare-drawpile-worker',
      'rockdev.drawpile.command.orphaned_result',
      'rockdev.topo_line',
      line.id::text,
      jsonb_build_object(
        'schemaVersion', 1,
        'commandTopic', outbox_row.topic,
        'drawingDocumentId', document.id,
        'semanticLayerId', line.semantic_layer_id,
        'idempotencyKey', target_idempotency_key,
        'attempt', target_attempt,
        'failureCode', orphan_code::text,
        'drawpileSessionUlid', target_session_ulid,
        'drawpileLayerId', target_drawpile_layer_id,
        'payloadSha256', target_payload_sha256,
        'resultPayloadSha256', result_sha256,
        'lateAfterTerminal', true,
        'cleanupRequired', true
      )
    );
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.state NOT IN ('RUNNING', 'FAILED') OR control.terminal THEN
    completion_outcome := 'STALE';
    failure_code := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  PERFORM 1
  FROM rockdev.protected_photos AS photo
  JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
  JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
  JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
  WHERE photo.id = document.photo_id
    AND photo.freeze_state = 'FROZEN'
    AND photo.deleted_at IS NULL
    AND blob.id = document.background_blob_id
    AND blob.purged_at IS NULL
    AND submission.archived_at IS NULL
    AND rockdev.lock_current_media_boulder(boulder.id)
  FOR UPDATE OF photo, blob, submission, boulder;
  domain_available := FOUND;

  IF NOT domain_available THEN
    orphan_code := 'drawing_unavailable';
  ELSIF document.state IS DISTINCT FROM 'ACTIVE'
     OR document.export_freeze_state IS DISTINCT FROM 'EDITABLE'
     OR document.drawpile_session_ulid IS DISTINCT FROM target_session_ulid
     OR document.drawpile_photo_layer_id IS NULL
     OR document.drawpile_photo_layer_id = target_drawpile_layer_id
     OR line.state IS DISTINCT FROM 'ACTIVE'
     OR line.brush_policy IS DISTINCT FROM 'AUTHENTICATED_ROUTE_BRUSH_ONLY'
     OR line.drawpile_layer_id IS NOT NULL
     OR EXISTS (
       SELECT 1
       FROM rockdev.topo_lines AS other_line
       WHERE other_line.drawing_document_id = document.id
         AND other_line.drawpile_layer_id = target_drawpile_layer_id
         AND other_line.id <> line.id
     ) THEN
    orphan_code := 'command_identity_mismatch';
  ELSE
    orphan_code := NULL;
  END IF;

  IF orphan_code IS NOT NULL THEN
    UPDATE rockdev.adapter_command_executions
    SET state = 'FAILED',
        last_attempted_at = clock_timestamp(),
        last_error = orphan_code::text,
        result_payload = target_result_payload,
        completed_at = NULL
    WHERE idempotency_key = target_idempotency_key;
    UPDATE rockdev.drawpile_command_controls
    SET terminal = true,
        terminal_at = clock_timestamp()
    WHERE idempotency_key = target_idempotency_key;
    UPDATE rockdev.outbox
    SET attempts = greatest(attempts, target_attempt),
        last_error = orphan_code::text
    WHERE id = target_outbox_id;
    INSERT INTO rockdev.drawpile_command_events (
      idempotency_key, claim_token, attempt, worker_instance_id, kind,
      failure_code, terminal, result_payload_sha256
    ) VALUES (
      target_idempotency_key, target_claim_token, target_attempt,
      target_worker_instance_id, 'ORPHANED', orphan_code, true, result_sha256
    );
      INSERT INTO rockdev.audit_events (
      actor_service, action, target_type, target_id, detail
    ) VALUES (
      'topomare-drawpile-worker',
      'rockdev.drawpile.command.orphaned_result',
      'rockdev.topo_line',
      line.id::text,
      jsonb_build_object(
        'schemaVersion', 1,
        'commandTopic', outbox_row.topic,
        'drawingDocumentId', document.id,
        'semanticLayerId', line.semantic_layer_id,
        'idempotencyKey', target_idempotency_key,
        'attempt', target_attempt,
        'failureCode', orphan_code::text,
        'drawpileSessionUlid', target_session_ulid,
        'drawpileLayerId', target_drawpile_layer_id,
        'payloadSha256', target_payload_sha256,
        'resultPayloadSha256', result_sha256,
        'cleanupRequired', true
      )
    );
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE rockdev.topo_lines
  SET drawpile_layer_id = target_drawpile_layer_id
  WHERE id = line.id;
  UPDATE rockdev.adapter_command_executions
  SET state = 'SUCCEEDED',
      completed_at = clock_timestamp(),
      last_error = NULL,
      result_payload = target_result_payload
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.drawpile_command_controls
  SET terminal = true,
      terminal_at = clock_timestamp()
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.outbox
  SET delivered_at = clock_timestamp(),
      attempts = greatest(attempts, target_attempt),
      last_error = NULL
  WHERE id = target_outbox_id;
  INSERT INTO rockdev.drawpile_command_events (
    idempotency_key, claim_token, attempt, worker_instance_id,
    kind, terminal, result_payload_sha256
  ) VALUES (
    target_idempotency_key, target_claim_token, target_attempt,
    target_worker_instance_id, 'SUCCEEDED', true, result_sha256
  );
      INSERT INTO rockdev.audit_events (
    actor_service, action, target_type, target_id, detail
  ) VALUES (
    'topomare-drawpile-worker',
    'rockdev.drawpile.route_layer.provisioned',
    'rockdev.topo_line',
    line.id::text,
    jsonb_build_object(
      'schemaVersion', 1,
      'drawingDocumentId', document.id,
      'semanticLayerId', line.semantic_layer_id,
      'idempotencyKey', target_idempotency_key,
      'attempt', target_attempt,
      'drawpileSessionUlid', target_session_ulid,
      'drawpileLayerId', target_drawpile_layer_id,
      'payloadSha256', target_payload_sha256,
      'resultPayloadSha256', result_sha256
    )
  );
  completion_outcome := 'APPLIED';
  failure_code := NULL;
  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION rockdev.complete_drawpile_topo_contribution(
  target_outbox_id bigint,
  target_idempotency_key text,
  target_payload_sha256 text,
  target_attempt integer,
  target_worker_instance_id text,
  target_claim_token uuid,
  target_contribution_id uuid,
  target_drawpile_layer_id bigint,
  target_result_payload jsonb
)
RETURNS TABLE (
  completion_outcome rockdev.drawpile_command_completion_outcome,
  failure_code rockdev.drawpile_command_failure_code
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  execution rockdev.adapter_command_executions%ROWTYPE;
  outbox_row rockdev.outbox%ROWTYPE;
  control rockdev.drawpile_command_controls%ROWTYPE;
  contribution rockdev.topo_line_contributions%ROWTYPE;
  line rockdev.topo_lines%ROWTYPE;
  document rockdev.drawing_documents%ROWTYPE;
  object_row rockdev.offline_sync_objects%ROWTYPE;
  expected_result jsonb;
  result_sha256 text;
  orphan_code rockdev.drawpile_command_failure_code;
  domain_available boolean;
  replayed_count integer;
BEGIN
  IF target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
     OR target_payload_sha256 !~ '^[a-f0-9]{64}$'
     OR target_attempt NOT BETWEEN 1 AND 20
     OR target_drawpile_layer_id NOT BETWEEN 1 AND 8388607
     OR jsonb_typeof(target_result_payload) IS DISTINCT FROM 'object'
     OR octet_length(convert_to(target_result_payload::text, 'UTF8')) > 65536
     OR jsonb_typeof(target_result_payload -> 'replayedMessageCount')
       IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'invalid Drawpile contribution completion input';
  END IF;
  replayed_count := (target_result_payload ->> 'replayedMessageCount')::integer;
  IF replayed_count NOT BETWEEN 1 AND 5000000 THEN
    RAISE EXCEPTION 'invalid Drawpile contribution replay count';
  END IF;
  SELECT * INTO STRICT outbox_row FROM rockdev.outbox
  WHERE id = target_outbox_id FOR UPDATE;
  SELECT * INTO STRICT execution FROM rockdev.adapter_command_executions
  WHERE idempotency_key = target_idempotency_key FOR UPDATE;
  SELECT * INTO STRICT control FROM rockdev.drawpile_command_controls
  WHERE idempotency_key = target_idempotency_key FOR UPDATE;
  SELECT * INTO STRICT contribution FROM rockdev.topo_line_contributions
  WHERE id = target_contribution_id FOR UPDATE;
  SELECT * INTO STRICT line FROM rockdev.topo_lines
  WHERE id = contribution.line_id FOR UPDATE;
  SELECT * INTO STRICT document FROM rockdev.drawing_documents
  WHERE id = line.drawing_document_id FOR UPDATE;
  SELECT * INTO STRICT object_row FROM rockdev.offline_sync_objects
  WHERE batch_id = contribution.offline_batch_id
    AND object_id = contribution.recording_object_id FOR UPDATE;

  IF outbox_row.topic IS DISTINCT FROM 'drawpile.topo_contribution.replay'
     OR outbox_row.aggregate_id IS DISTINCT FROM contribution.id
     OR execution.outbox_id IS DISTINCT FROM outbox_row.id
     OR execution.adapter_key IS DISTINCT FROM 'drawpile'
     OR execution.command_topic IS DISTINCT FROM outbox_row.topic
     OR execution.aggregate_id IS DISTINCT FROM contribution.id
     OR execution.payload_sha256 IS DISTINCT FROM target_payload_sha256
     OR encode(public.digest(convert_to(outbox_row.payload::text, 'UTF8'), 'sha256'), 'hex')
       IS DISTINCT FROM target_payload_sha256
     OR outbox_row.payload ->> 'contributionId' IS DISTINCT FROM contribution.id::text
     OR outbox_row.payload ->> 'lineId' IS DISTINCT FROM line.id::text
     OR outbox_row.payload ->> 'drawingDocumentId' IS DISTINCT FROM document.id::text
     OR outbox_row.payload ->> 'idempotencyKey' IS DISTINCT FROM target_idempotency_key
     OR target_idempotency_key IS DISTINCT FROM
       'drawpile-contribution:' || contribution.id::text THEN
    RAISE EXCEPTION 'Drawpile contribution completion identity mismatch';
  END IF;

  expected_result := jsonb_build_object(
    'schemaVersion', 1,
    'status', 'succeeded',
    'commandTopic', 'drawpile.topo_contribution.replay',
    'idempotencyKey', target_idempotency_key,
    'payloadSha256', target_payload_sha256,
    'contributionId', contribution.id,
    'drawingDocumentId', document.id,
    'drawpileSessionUlid', document.drawpile_session_ulid,
    'lineId', line.id,
    'actorUserId', contribution.actor_user_id,
    'recordingSha256', contribution.recording_sha256,
    'layerName', rockdev.drawpile_contribution_layer_name(
      line.stable_code, contribution.actor_user_id, contribution.id
    ),
    'drawpileLayerId', target_drawpile_layer_id,
    'replayedMessageCount', replayed_count,
    'verification', jsonb_build_object(
      'serverRelease', '2.3.0',
      'protocolVersion', '25.1',
      'recordingDigestVerified', true,
      'baseSessionAndResetMatched', true,
      'laterLiveHistoryAccepted', true,
      'brushMessagesOnly', true,
      'contributionLayerImmutable', true,
      'durableSynchronized', true
    )
  );
  IF target_result_payload IS DISTINCT FROM expected_result THEN
    RAISE EXCEPTION 'Drawpile contribution completion result contract mismatch';
  END IF;
  result_sha256 := encode(
    public.digest(convert_to(target_result_payload::text, 'UTF8'), 'sha256'), 'hex'
  );
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.drawpile_command_events AS event
    WHERE event.idempotency_key = target_idempotency_key
      AND event.claim_token = target_claim_token
      AND event.attempt = target_attempt
      AND event.worker_instance_id = target_worker_instance_id
      AND event.kind = 'CLAIMED'
  ) THEN
    RAISE EXCEPTION 'Drawpile contribution completion claim identity mismatch';
  END IF;
  IF execution.state = 'SUCCEEDED' THEN
    IF execution.result_payload IS DISTINCT FROM target_result_payload
       OR contribution.state IS DISTINCT FROM 'APPLIED'
       OR contribution.drawpile_layer_id IS DISTINCT FROM target_drawpile_layer_id THEN
      RAISE EXCEPTION 'Drawpile contribution completion result conflict';
    END IF;
    completion_outcome := 'STALE';
    failure_code := NULL;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.result_payload IS NOT NULL THEN
    IF execution.result_payload IS DISTINCT FROM target_result_payload THEN
      RAISE EXCEPTION 'Drawpile contribution terminal result conflict';
    END IF;
    SELECT event.failure_code INTO STRICT orphan_code
    FROM rockdev.drawpile_command_events AS event
    WHERE event.idempotency_key = target_idempotency_key
      AND event.kind = 'ORPHANED'
      AND event.result_payload_sha256 = result_sha256;
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.state = 'FAILED' AND control.terminal THEN
    orphan_code := execution.last_error::rockdev.drawpile_command_failure_code;
  ELSIF execution.state NOT IN ('RUNNING', 'FAILED') OR control.terminal THEN
    completion_outcome := 'STALE';
    failure_code := NULL;
    RETURN NEXT;
    RETURN;
  ELSE
    PERFORM 1
    FROM rockdev.protected_photos AS photo
    JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE photo.id = document.photo_id
      AND photo.deleted_at IS NULL AND blob.purged_at IS NULL
      AND photo.freeze_state = 'FROZEN'
      AND blob.id = document.background_blob_id
      AND submission.archived_at IS NULL
      AND rockdev.lock_current_media_boulder(boulder.id)
    FOR UPDATE OF photo, blob, submission, boulder;
    domain_available := FOUND;
    IF NOT domain_available
       OR contribution.state IS DISTINCT FROM 'LAYER_PENDING'
       OR contribution.drawpile_layer_id IS NOT NULL
       OR line.state IS DISTINCT FROM 'ACTIVE'
       OR document.state IS DISTINCT FROM 'ACTIVE'
       OR document.export_freeze_state IS DISTINCT FROM 'EDITABLE' THEN
      orphan_code := 'drawing_unavailable';
    ELSIF document.drawpile_session_ulid IS DISTINCT FROM contribution.base_session_ulid
       OR contribution.background_pixel_sha256 IS DISTINCT FROM document.background_pixel_sha256
       OR object_row.kind IS DISTINCT FROM 'DRAWPILE_RECORDING'
       OR object_row.mime_type IS DISTINCT FROM 'application/x-drawpile-recording'
       OR object_row.sha256 IS DISTINCT FROM contribution.recording_sha256
       OR object_row.bytes IS NULL
       OR octet_length(object_row.bytes) IS DISTINCT FROM object_row.byte_size
       OR EXISTS (
         SELECT 1 FROM rockdev.topo_lines AS other_line
         WHERE other_line.drawing_document_id = document.id
           AND other_line.drawpile_layer_id = target_drawpile_layer_id
       )
       OR EXISTS (
         SELECT 1
         FROM rockdev.topo_line_contributions AS other_contribution
         JOIN rockdev.topo_lines AS other_line
           ON other_line.id = other_contribution.line_id
         WHERE other_line.drawing_document_id = document.id
           AND other_contribution.id <> contribution.id
           AND other_contribution.drawpile_layer_id = target_drawpile_layer_id
       ) THEN
      orphan_code := 'command_identity_mismatch';
    ELSE
      orphan_code := NULL;
    END IF;
  END IF;

  IF orphan_code IS NOT NULL THEN
    UPDATE rockdev.adapter_command_executions
    SET state = 'FAILED', last_attempted_at = clock_timestamp(),
        last_error = orphan_code::text, result_payload = target_result_payload,
        completed_at = NULL
    WHERE idempotency_key = target_idempotency_key;
    UPDATE rockdev.drawpile_command_controls
    SET terminal = true, terminal_at = clock_timestamp()
    WHERE idempotency_key = target_idempotency_key;
    UPDATE rockdev.outbox
    SET attempts = greatest(attempts, target_attempt),
        last_error = orphan_code::text
    WHERE id = target_outbox_id;
    UPDATE rockdev.topo_line_contributions
    SET state = 'REJECTED', rejection_code = orphan_code::text,
        drawpile_layer_id = target_drawpile_layer_id
    WHERE id = contribution.id AND state = 'LAYER_PENDING';
    INSERT INTO rockdev.drawpile_command_events (
      idempotency_key, claim_token, attempt, worker_instance_id, kind,
      failure_code, terminal, result_payload_sha256
    ) VALUES (
      target_idempotency_key, target_claim_token, target_attempt,
      target_worker_instance_id, 'ORPHANED', orphan_code, true, result_sha256
    );
    INSERT INTO rockdev.audit_events (
      actor_service, action, target_type, target_id, detail
    ) VALUES (
      'topomare-drawpile-worker',
      'rockdev.drawpile.contribution.orphaned_result',
      'rockdev.topo_line_contribution', contribution.id::text,
      jsonb_build_object(
        'schemaVersion', 1, 'idempotencyKey', target_idempotency_key,
        'attempt', target_attempt, 'failureCode', orphan_code::text,
        'drawpileLayerId', target_drawpile_layer_id,
        'payloadSha256', target_payload_sha256,
        'resultPayloadSha256', result_sha256, 'cleanupRequired', true
      )
    );
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE rockdev.topo_line_contributions
  SET state = 'APPLIED', drawpile_layer_id = target_drawpile_layer_id,
      applied_at = clock_timestamp(), rejection_code = NULL
  WHERE id = contribution.id;
  UPDATE rockdev.adapter_command_executions
  SET state = 'SUCCEEDED', completed_at = clock_timestamp(),
      last_error = NULL, result_payload = target_result_payload
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.drawpile_command_controls
  SET terminal = true, terminal_at = clock_timestamp()
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.outbox
  SET delivered_at = clock_timestamp(), attempts = greatest(attempts, target_attempt),
      last_error = NULL
  WHERE id = target_outbox_id;
  INSERT INTO rockdev.drawpile_command_events (
    idempotency_key, claim_token, attempt, worker_instance_id,
    kind, terminal, result_payload_sha256
  ) VALUES (
    target_idempotency_key, target_claim_token, target_attempt,
    target_worker_instance_id, 'SUCCEEDED', true, result_sha256
  );
  INSERT INTO rockdev.audit_events (
    actor_user_id, actor_service, action, target_type, target_id, detail
  ) VALUES (
    contribution.actor_user_id, 'topomare-drawpile-worker',
    'rockdev.drawpile.contribution.applied',
    'rockdev.topo_line_contribution', contribution.id::text,
    jsonb_build_object(
      'schemaVersion', 1, 'lineId', line.id,
      'idempotencyKey', target_idempotency_key,
      'drawpileLayerId', target_drawpile_layer_id,
      'recordingSha256', contribution.recording_sha256,
      'replayedMessageCount', replayed_count,
      'payloadSha256', target_payload_sha256,
      'resultPayloadSha256', result_sha256
    )
  );
  completion_outcome := 'APPLIED';
  failure_code := NULL;
  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION rockdev.request_drawpile_export(
  target_drawing_document_id uuid,
  target_actor_user_id uuid
)
RETURNS TABLE (export_job_id uuid, replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  document rockdev.drawing_documents%ROWTYPE;
  retained_job_id uuid;
  active_line_count integer;
  request_key text;
  command_key text;
BEGIN
  IF target_drawing_document_id IS NULL OR target_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'drawing document and actor UUID are required';
  END IF;
  SELECT * INTO document
  FROM rockdev.drawing_documents
  WHERE id = target_drawing_document_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'drawing document not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT job.id INTO retained_job_id
  FROM rockdev.drawing_export_jobs AS job
  WHERE job.drawing_document_id = document.id
  ORDER BY job.requested_at, job.id
  LIMIT 1;
  IF retained_job_id IS NOT NULL THEN
    RETURN QUERY SELECT retained_job_id, true;
    RETURN;
  END IF;

  -- Completed/requested export replays above preserve their immutable receipt.
  -- New authoring work requires a current, available protected background.
  PERFORM 1
  FROM rockdev.protected_photos AS photo
  JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
  JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
  WHERE photo.id = document.photo_id AND photo.freeze_state = 'FROZEN'
    AND photo.deleted_at IS NULL AND blob.purged_at IS NULL
    AND blob.id = document.background_blob_id AND submission.archived_at IS NULL
    AND rockdev.lock_current_media_boulder(submission.boulder_id)
  FOR UPDATE OF photo, blob, submission;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'drawing background is retired or unavailable' USING ERRCODE = '23514';
  END IF;

  IF document.state <> 'ACTIVE'
     OR document.drawpile_session_ulid IS NULL
     OR document.drawpile_photo_layer_id IS NULL
     OR document.export_freeze_state <> 'EDITABLE' THEN
    RAISE EXCEPTION 'drawing document is not exportable' USING ERRCODE = '23514';
  END IF;
  SELECT count(*)::integer INTO active_line_count
  FROM rockdev.topo_lines AS line
  WHERE line.drawing_document_id = document.id
    AND line.state = 'ACTIVE';
  IF active_line_count NOT BETWEEN 1 AND 256 OR EXISTS (
    SELECT 1
    FROM rockdev.topo_lines AS line
    WHERE line.drawing_document_id = document.id
      AND line.state = 'ACTIVE'
      AND (
        line.drawpile_layer_id IS NULL
        OR line.brush_policy <> 'AUTHENTICATED_ROUTE_BRUSH_ONLY'
      )
  ) THEN
    RAISE EXCEPTION 'active Drawpile line set is incomplete' USING ERRCODE = '23514';
  END IF;

  retained_job_id := public.gen_random_uuid();
  request_key := 'drawpile-export:' || document.id::text;
  command_key := 'drawpile-export:' || retained_job_id::text;
  INSERT INTO rockdev.drawing_export_jobs (
    id, drawing_document_id, idempotency_key, requested_by
  ) VALUES (
    retained_job_id, document.id, request_key, target_actor_user_id
  );
  INSERT INTO rockdev.drawing_export_job_lines (
    export_job_id, line_id, semantic_layer_id, drawpile_layer_id,
    stable_code, layer_name, brush_policy
  )
  SELECT
    retained_job_id, line.id, line.semantic_layer_id, line.drawpile_layer_id,
    line.stable_code,
    rockdev.drawpile_route_layer_name(line.stable_code, line.label),
    line.brush_policy
  FROM rockdev.topo_lines AS line
  WHERE line.drawing_document_id = document.id
    AND line.state = 'ACTIVE'
  ORDER BY line.stable_code, line.id;

  UPDATE rockdev.drawing_documents
  SET export_freeze_state = 'FREEZING',
      export_lease_job_id = retained_job_id,
      export_lease_expires_at = 'infinity'::timestamptz
  WHERE id = document.id;

  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES (
    'drawpile.export.freeze',
    document.id,
    pg_catalog.jsonb_build_object(
      'drawingDocumentId', document.id,
      'exportJobId', retained_job_id,
      'drawpileSessionUlid', document.drawpile_session_ulid,
      'idempotencyKey', command_key
    )
  );
  INSERT INTO rockdev.drawpile_export_events (export_job_id, event_type, detail)
  VALUES (
    retained_job_id,
    'REQUESTED',
    pg_catalog.jsonb_build_object(
      'actorUserId', target_actor_user_id,
      'activeLineCount', active_line_count,
      'idempotencyKey', request_key
    )
  );
  INSERT INTO rockdev.audit_events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'drawpile.export.requested',
    'drawing.export',
    retained_job_id::text,
    pg_catalog.jsonb_build_object(
      'drawingDocumentId', document.id,
      'activeLineCount', active_line_count
    )
  );
  RETURN QUERY SELECT retained_job_id, false;
END;
$$;

DO $grants$
DECLARE target_role text;
BEGIN
  FOREACH target_role IN ARRAY ARRAY['rockdev_api','rockdev_operator',
      'rockdev_mergin_worker','rockdev_mergin_attachment_worker','rockdev_drawpile_worker'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = target_role) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.lock_current_media_boulder(uuid) TO %I',target_role);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_drawpile_worker') THEN
    REVOKE SELECT ON rockdev.development_sites FROM rockdev_drawpile_worker;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT USAGE ON SEQUENCE rockdev.topo_line_code_sequence TO rockdev_api;
  END IF;
END;
$grants$;
