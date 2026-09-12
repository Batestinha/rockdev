-- Current field-v2 attachment intake and promotion. Keep immutable source,
-- receipt, lease and recovery bindings while retiring Site-dependent admission.
-- Function identities and grants are unchanged; the restricted attachment role
-- reaches the current ancestry lock only through these definer functions.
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
     OR project.field_schema_version <> 'rockdev-field-v2'
     OR batch.field_schema_version <> 'rockdev-field-v2'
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
      AND project.field_schema_version = 'rockdev-field-v2'
      AND batch.field_schema_version = 'rockdev-field-v2'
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

CREATE OR REPLACE FUNCTION rockdev.stage_mergin_attachment_import(
  target_import_id uuid,
  target_lease_token uuid,
  target_evidence jsonb,
  target_gateway_request jsonb
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev
AS $$
DECLARE
  boulder_available boolean;
  request rockdev.mergin_attachment_imports%ROWTYPE;
  source_project_id rockdev.mergin_projects.id%TYPE;
  expected_gateway_request jsonb;
  evidence_key_count integer;
  evidence_version_created_at timestamptz;
BEGIN
  SELECT local_project_id INTO STRICT source_project_id
  FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id;
  PERFORM project.id
  FROM rockdev.mergin_projects AS project
  WHERE project.id = source_project_id
  FOR UPDATE;
  SELECT * INTO STRICT request
  FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id
  FOR UPDATE;
  IF request.state NOT IN ('CLAIMED', 'PUBLISHING')
     OR target_lease_token IS NULL
     OR request.active_lease_token IS DISTINCT FROM target_lease_token
     OR request.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Mergin attachment stage lease is not active';
  END IF;
  boulder_available := rockdev.lock_current_media_boulder(request.source_boulder_id);
  PERFORM submission.id
  FROM rockdev.photo_submissions AS submission
  WHERE submission.id = request.photo_submission_id
  FOR UPDATE;
  IF NOT boulder_available OR NOT rockdev.mergin_attachment_import_source_is_current(target_import_id) THEN
    PERFORM rockdev.mark_mergin_attachment_import_stale(
      request.id, request.active_worker_instance_id, target_lease_token
    );
    RETURN false;
  END IF;
  IF jsonb_typeof(target_evidence) IS DISTINCT FROM 'object'
     OR octet_length(target_evidence::text) > 65536 THEN
    RAISE EXCEPTION 'Mergin attachment derived evidence is invalid';
  END IF;
  SELECT count(*) INTO evidence_key_count FROM jsonb_object_keys(target_evidence);
  IF jsonb_typeof(target_evidence -> 'versionCreatedAt') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'Mergin attachment versionCreatedAt is invalid';
  END IF;
  BEGIN
    evidence_version_created_at := (target_evidence ->> 'versionCreatedAt')::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Mergin attachment versionCreatedAt is invalid';
  END;
  IF NOT isfinite(evidence_version_created_at)
     OR target_evidence ->> 'versionCreatedAt' IS DISTINCT FROM to_char(
       evidence_version_created_at AT TIME ZONE 'UTC',
       'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
     ) THEN
    RAISE EXCEPTION 'Mergin attachment versionCreatedAt is not canonical UTC milliseconds';
  END IF;
  IF evidence_key_count <> 13
     OR jsonb_typeof(target_evidence -> 'schemaVersion') IS DISTINCT FROM 'number'
     OR jsonb_typeof(target_evidence -> 'versionCreatedAt') IS DISTINCT FROM 'string'
     OR jsonb_typeof(target_evidence -> 'manifestFileChangeKind') IS DISTINCT FROM 'string'
     OR jsonb_typeof(target_evidence -> 'manifestFileSha1') IS DISTINCT FROM 'string'
     OR jsonb_typeof(target_evidence -> 'manifestFileByteSize') IS DISTINCT FROM 'number'
     OR jsonb_typeof(target_evidence -> 'observedSha256') IS DISTINCT FROM 'string'
     OR jsonb_typeof(target_evidence -> 'observedByteSize') IS DISTINCT FROM 'number'
     OR jsonb_typeof(target_evidence -> 'mimeType') IS DISTINCT FROM 'string'
     OR jsonb_typeof(target_evidence -> 'width') IS DISTINCT FROM 'number'
     OR jsonb_typeof(target_evidence -> 'height') IS DISTINCT FROM 'number'
     OR jsonb_typeof(target_evidence -> 'canonicalPixelSha256') IS DISTINCT FROM 'string'
     OR jsonb_typeof(target_evidence -> 'pixelDecoderSha256') IS DISTINCT FROM 'string'
     OR target_evidence ->> 'schemaVersion' <> '1'
     OR target_evidence ->> 'manifestFileChangeKind' NOT IN ('ADDED', 'UPDATED')
     OR target_evidence ->> 'manifestFileSha1' !~ '^[a-f0-9]{40}$'
     OR target_evidence ->> 'observedSha256' !~ '^[a-f0-9]{64}$'
     OR target_evidence ->> 'canonicalPixelSha256' !~ '^[a-f0-9]{64}$'
     OR target_evidence ->> 'pixelDecoderSha256' !~ '^[a-f0-9]{64}$'
     OR target_evidence ->> 'mimeType' NOT IN ('image/jpeg', 'image/png', 'image/webp')
     OR (target_evidence ->> 'manifestFileByteSize')::bigint NOT BETWEEN 1 AND 9007199254740991
     OR (target_evidence ->> 'observedByteSize')::bigint NOT BETWEEN 1 AND 9007199254740991
     OR (target_evidence ->> 'width')::integer <= 0
     OR (target_evidence ->> 'height')::integer <= 0
     OR (
       target_evidence ->> 'manifestFileChangeKind' = 'ADDED'
       AND jsonb_typeof(target_evidence -> 'previousManifestFileSha1')
         IS DISTINCT FROM 'null'
     )
     OR (
       target_evidence ->> 'manifestFileChangeKind' = 'UPDATED'
       AND (
         jsonb_typeof(target_evidence -> 'previousManifestFileSha1')
           IS DISTINCT FROM 'string'
         OR target_evidence ->> 'previousManifestFileSha1' !~ '^[a-f0-9]{40}$'
         OR target_evidence ->> 'previousManifestFileSha1' =
              target_evidence ->> 'manifestFileSha1'
       )
     )
     OR (target_evidence ->> 'manifestFileByteSize')::bigint <>
          (target_evidence ->> 'observedByteSize')::bigint
     OR (request.submitted_sha256 IS NOT NULL AND
          request.submitted_sha256 <> target_evidence ->> 'observedSha256')
     OR (request.submitted_byte_size IS NOT NULL AND
          request.submitted_byte_size <> (target_evidence ->> 'observedByteSize')::bigint)
     OR (request.submitted_mime_type IS NOT NULL AND
          request.submitted_mime_type <> target_evidence ->> 'mimeType')
     OR (request.submitted_width IS NOT NULL AND
          request.submitted_width <> (target_evidence ->> 'width')::integer)
     OR (request.submitted_height IS NOT NULL AND
          request.submitted_height <> (target_evidence ->> 'height')::integer) THEN
    RAISE EXCEPTION 'Mergin attachment evidence conflicts with source binding';
  END IF;

  expected_gateway_request := jsonb_build_object(
    'schemaVersion', 1,
    'authority', 'MERGIN_IMPORT',
    'requestId', request.id,
    'sourceBinding', jsonb_build_object(
      'schemaVersion', 1,
      'kind', 'MERGIN_ATTACHMENT',
      'providerNamespace', request.provider_namespace,
      'upstreamProjectId', request.upstream_project_id,
      'projectPath', request.project_path,
      'projectVersion', request.project_version,
      'versionManifestSha256', request.version_manifest_sha256,
      'relativePath', request.relative_path,
      'manifestFileChangeKind', target_evidence ->> 'manifestFileChangeKind',
      'previousManifestFileSha1', target_evidence -> 'previousManifestFileSha1',
      'manifestFileSha1', target_evidence ->> 'manifestFileSha1',
      'manifestFileByteSize', (target_evidence ->> 'manifestFileByteSize')::bigint
    ),
    'expectedSha256', target_evidence ->> 'observedSha256',
    'expectedByteSize', (target_evidence ->> 'observedByteSize')::bigint
  );
  IF target_gateway_request IS DISTINCT FROM expected_gateway_request THEN
    RAISE EXCEPTION 'Mergin attachment gateway request is not the exact derived binding';
  END IF;

  IF request.gateway_request IS NOT NULL THEN
    IF request.gateway_request <> target_gateway_request
       OR request.gateway_request_sha256 <>
          rockdev.canonical_json_sha256(target_gateway_request)
       OR request.version_created_at <> evidence_version_created_at
       OR request.manifest_file_change_kind IS DISTINCT FROM
          (target_evidence ->> 'manifestFileChangeKind')::rockdev.mergin_source_change_kind
       OR request.previous_manifest_file_sha1 IS DISTINCT FROM
          target_evidence ->> 'previousManifestFileSha1'
       OR request.manifest_file_sha1 <> target_evidence ->> 'manifestFileSha1'
       OR request.manifest_file_byte_size <>
          (target_evidence ->> 'manifestFileByteSize')::bigint
       OR request.derived_sha256 <> target_evidence ->> 'observedSha256'
       OR request.derived_byte_size <>
          (target_evidence ->> 'observedByteSize')::bigint
       OR request.derived_mime_type <> target_evidence ->> 'mimeType'
       OR request.derived_width <> (target_evidence ->> 'width')::integer
       OR request.derived_height <> (target_evidence ->> 'height')::integer
       OR request.canonical_pixel_sha256 <>
          target_evidence ->> 'canonicalPixelSha256'
       OR request.pixel_decoder_sha256 <>
          target_evidence ->> 'pixelDecoderSha256' THEN
      RAISE EXCEPTION 'Mergin attachment staged evidence replay conflicts';
    END IF;
  ELSE
    UPDATE rockdev.mergin_attachment_imports
    SET state = 'PUBLISHING',
        version_created_at = evidence_version_created_at,
        manifest_file_change_kind =
          (target_evidence ->> 'manifestFileChangeKind')::rockdev.mergin_source_change_kind,
        previous_manifest_file_sha1 =
          target_evidence ->> 'previousManifestFileSha1',
        manifest_file_sha1 = target_evidence ->> 'manifestFileSha1',
        manifest_file_byte_size =
          (target_evidence ->> 'manifestFileByteSize')::bigint,
        derived_sha256 = target_evidence ->> 'observedSha256',
        derived_byte_size = (target_evidence ->> 'observedByteSize')::bigint,
        derived_mime_type = target_evidence ->> 'mimeType',
        derived_width = (target_evidence ->> 'width')::integer,
        derived_height = (target_evidence ->> 'height')::integer,
        canonical_pixel_sha256 = target_evidence ->> 'canonicalPixelSha256',
        pixel_decoder_sha256 = target_evidence ->> 'pixelDecoderSha256',
        gateway_request = target_gateway_request,
        gateway_request_sha256 = rockdev.canonical_json_sha256(target_gateway_request)
    WHERE id = target_import_id;
  END IF;
  PERFORM rockdev.record_mergin_attachment_import_event(
    target_import_id, 'STAGED', request.active_worker_instance_id,
    target_lease_token,
    jsonb_build_object(
      'schemaVersion', 1,
      'gatewayRequestSha256', rockdev.canonical_json_sha256(target_gateway_request),
      'manifestFileChangeKind', target_evidence ->> 'manifestFileChangeKind',
      'previousManifestFileSha1', target_evidence -> 'previousManifestFileSha1',
      'derivedSha256', target_evidence ->> 'observedSha256',
      'derivedByteSize', (target_evidence ->> 'observedByteSize')::bigint,
      'canonicalPixelSha256', target_evidence ->> 'canonicalPixelSha256',
      'pixelDecoderSha256', target_evidence ->> 'pixelDecoderSha256'
    )
  );
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.bind_mergin_attachment_source_receipt(
  target_import_id uuid,
  target_lease_token uuid,
  target_receipt jsonb
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev
AS $$
DECLARE
  boulder_available boolean;
  request rockdev.mergin_attachment_imports%ROWTYPE;
  source_project_id rockdev.mergin_projects.id%TYPE;
  receipt_body jsonb;
  expected_receipt jsonb;
  receipt_digest text;
  top_key_count integer;
  object_key_count integer;
  receipt_verified_at timestamptz;
BEGIN
  SELECT local_project_id INTO STRICT source_project_id
  FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id;
  PERFORM project.id
  FROM rockdev.mergin_projects AS project
  WHERE project.id = source_project_id
  FOR UPDATE;
  SELECT * INTO STRICT request FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id FOR UPDATE;
  IF request.state <> 'PUBLISHING'
     OR target_lease_token IS NULL
     OR request.active_lease_token IS DISTINCT FROM target_lease_token
     OR request.lease_expires_at <= clock_timestamp()
     OR request.gateway_request IS NULL THEN
    RAISE EXCEPTION 'Mergin attachment receipt lease is not active and staged';
  END IF;
  IF jsonb_typeof(target_receipt) IS DISTINCT FROM 'object'
     OR jsonb_typeof(target_receipt -> 'object') IS DISTINCT FROM 'object'
     OR octet_length(target_receipt::text) > 65536 THEN
    RAISE EXCEPTION 'Mergin attachment gateway receipt is invalid';
  END IF;
  SELECT count(*) INTO top_key_count FROM jsonb_object_keys(target_receipt);
  SELECT count(*) INTO object_key_count FROM jsonb_object_keys(target_receipt -> 'object');
  IF jsonb_typeof(target_receipt #> '{object,verifiedAt}') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'Mergin attachment gateway receipt verifiedAt is invalid';
  END IF;
  BEGIN
    receipt_verified_at := (target_receipt #>> '{object,verifiedAt}')::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Mergin attachment gateway receipt verifiedAt is invalid';
  END;
  IF NOT isfinite(receipt_verified_at)
     OR target_receipt #>> '{object,verifiedAt}' IS DISTINCT FROM to_char(
       receipt_verified_at AT TIME ZONE 'UTC',
       'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
     ) THEN
    RAISE EXCEPTION 'Mergin attachment gateway receipt verifiedAt is not canonical UTC milliseconds';
  END IF;
  receipt_body := target_receipt - 'receiptSha256';
  receipt_digest := rockdev.canonical_json_sha256(receipt_body);
  expected_receipt := jsonb_build_object(
    'schemaVersion', 1,
    'authority', 'MERGIN_IMPORT',
    'requestId', request.id,
    'requestSha256', request.gateway_request_sha256,
    'sourceBindingSha256',
      rockdev.canonical_json_sha256(request.gateway_request -> 'sourceBinding'),
    'object', jsonb_build_object(
      'schemaVersion', 1,
      'objectKey', 'sha256/' || left(request.derived_sha256, 2) || '/' || request.derived_sha256,
      'sha256', request.derived_sha256,
      'byteSize', request.derived_byte_size,
      'mimeType', request.derived_mime_type,
      'width', request.derived_width,
      'height', request.derived_height,
      'canonicalPixelSha256', request.canonical_pixel_sha256,
      'pixelDecoderSha256', request.pixel_decoder_sha256,
      'verifiedAt', target_receipt #> '{object,verifiedAt}'
    ),
    'receiptSha256', receipt_digest
  );
  IF top_key_count <> 7 OR object_key_count <> 10
     OR target_receipt IS DISTINCT FROM expected_receipt
     OR target_receipt ->> 'receiptSha256' IS DISTINCT FROM receipt_digest THEN
    RAISE EXCEPTION 'Mergin attachment receipt conflicts with staged evidence';
  END IF;
  IF request.source_gateway_receipt IS NOT NULL THEN
    IF request.source_gateway_receipt IS DISTINCT FROM target_receipt
       OR request.source_gateway_receipt_sha256 IS DISTINCT FROM receipt_digest THEN
      RAISE EXCEPTION 'Mergin attachment stable source receipt replay conflicts';
    END IF;
  ELSE
    UPDATE rockdev.mergin_attachment_imports
    SET source_gateway_receipt = target_receipt,
        source_gateway_receipt_sha256 = receipt_digest
    WHERE id = target_import_id;
  END IF;
  PERFORM rockdev.record_mergin_attachment_import_event(
    target_import_id, 'SOURCE_RECEIPT_BOUND', request.active_worker_instance_id,
    target_lease_token,
    jsonb_build_object(
      'schemaVersion', 1, 'receiptSha256', receipt_digest,
      'gatewayRequestSha256', request.gateway_request_sha256,
      'objectKey', target_receipt #>> '{object,objectKey}',
      'objectSha256', request.derived_sha256
    )
  );
  boulder_available := rockdev.lock_current_media_boulder(request.source_boulder_id);
  PERFORM submission.id
  FROM rockdev.photo_submissions AS submission
  WHERE submission.id = request.photo_submission_id
  FOR UPDATE;
  IF request.promotion_intent IS NULL
     AND (NOT boulder_available OR NOT rockdev.mergin_attachment_import_source_is_current(target_import_id)) THEN
    PERFORM rockdev.mark_mergin_attachment_import_stale(
      request.id, request.active_worker_instance_id, target_lease_token
    );
    RETURN false;
  END IF;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.begin_mergin_attachment_promotion(
  target_import_id uuid,
  target_lease_token uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev
AS $$
DECLARE
  boulder_available boolean;
  request rockdev.mergin_attachment_imports%ROWTYPE;
  source_project_id rockdev.mergin_projects.id%TYPE;
  blob rockdev.media_blobs%ROWTYPE;
  intent jsonb;
  detail jsonb;
BEGIN
  SELECT local_project_id INTO STRICT source_project_id
  FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id;
  PERFORM project.id
  FROM rockdev.mergin_projects AS project
  WHERE project.id = source_project_id
  FOR UPDATE;
  SELECT * INTO STRICT request FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id FOR UPDATE;
  IF request.state <> 'PUBLISHING'
     OR target_lease_token IS NULL
     OR request.active_lease_token IS DISTINCT FROM target_lease_token
     OR request.lease_expires_at <= clock_timestamp()
     OR request.gateway_request IS NULL
     OR request.source_gateway_receipt IS NULL THEN
    RAISE EXCEPTION 'Mergin attachment promotion requires an active source-receipt lease';
  END IF;
  intent := jsonb_build_object(
    'schemaVersion', 1,
    'authority', 'MERGIN_PROTECTED_PROMOTION',
    'requestId', request.id,
    'sourceRequestSha256', request.gateway_request_sha256,
    'sourceBindingSha256',
      rockdev.canonical_json_sha256(request.gateway_request -> 'sourceBinding'),
    'sourceReceiptSha256', request.source_gateway_receipt_sha256,
    'sourceObjectSha256', request.derived_sha256,
    'sourceObjectByteSize', request.derived_byte_size
  );
  IF request.promotion_intent IS NOT NULL THEN
    IF request.promotion_intent <> intent
       OR request.promotion_intent_sha256 <>
          rockdev.canonical_json_sha256(intent) THEN
      RAISE EXCEPTION 'Mergin attachment promotion intent replay conflicts';
    END IF;
    RETURN request.promotion_intent;
  END IF;

  boulder_available := rockdev.lock_current_media_boulder(request.source_boulder_id);
  PERFORM submission.id
  FROM rockdev.photo_submissions AS submission
  WHERE submission.id = request.photo_submission_id
  FOR UPDATE;
  IF NOT boulder_available OR NOT rockdev.mergin_attachment_import_source_is_current(target_import_id) THEN
    PERFORM rockdev.mark_mergin_attachment_import_stale(
      request.id, request.active_worker_instance_id, target_lease_token
    );
    RETURN NULL;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('rockdev.media-blob:' || request.derived_sha256, 0)
  );
  SELECT * INTO blob FROM rockdev.media_blobs
  WHERE sha256 = request.derived_sha256
  FOR UPDATE;
  IF FOUND AND (
    blob.purged_at IS NOT NULL
    OR blob.object_key <> request.source_gateway_receipt #>> '{object,objectKey}'
    OR blob.byte_size <> request.derived_byte_size
    OR blob.mime_type <> request.derived_mime_type
    OR blob.width <> request.derived_width
    OR blob.height <> request.derived_height
    OR EXISTS (
      SELECT 1 FROM rockdev.media_cleanup_requests AS cleanup
      WHERE cleanup.blob_id = blob.id
        AND cleanup.state IN (
          'APPROVED', 'CLAIMED', 'RECONCILIATION_REQUIRED',
          'COMPLETED', 'INTEGRITY_INCIDENT'
        )
    )
  ) THEN
    detail := jsonb_build_object(
      'schemaVersion', 1,
      'quarantineCode', 'storage_binding_conflict',
      'reason', 'protected_digest_unavailable_before_promotion_intent',
      'sourceReceiptSha256', request.source_gateway_receipt_sha256,
      'derivedSha256', request.derived_sha256
    );
    UPDATE rockdev.mergin_attachment_imports
    SET state = 'QUARANTINED', quarantine_code = 'storage_binding_conflict',
        terminal_evidence = detail,
        terminal_evidence_sha256 = rockdev.canonical_json_sha256(detail),
        last_result_lease_token = target_lease_token,
        active_lease_token = NULL, active_worker_instance_id = NULL,
        lease_expires_at = NULL, next_attempt_at = NULL,
        terminal_at = clock_timestamp()
    WHERE id = target_import_id;
    PERFORM rockdev.record_mergin_attachment_import_event(
      target_import_id, 'QUARANTINED', request.active_worker_instance_id,
      target_lease_token, detail
    );
    INSERT INTO rockdev.audit_events (
      actor_user_id, actor_service, action, target_type, target_id, detail
    ) VALUES (
      request.uploader_user_id, 'mergin-attachment-worker',
      'rockdev.mergin.attachment_import.quarantined',
      'rockdev.mergin_attachment_import', target_import_id::text, detail
    );
    INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
    VALUES ('rockdev.mergin.attachment_import.quarantined', target_import_id, detail);
    RETURN NULL;
  END IF;

  UPDATE rockdev.mergin_attachment_imports
  SET promotion_intent = intent,
      promotion_intent_sha256 = rockdev.canonical_json_sha256(intent)
  WHERE id = target_import_id;
  PERFORM rockdev.record_mergin_attachment_import_event(
    target_import_id, 'PROMOTION_INTENT_STARTED', request.active_worker_instance_id,
    target_lease_token,
    jsonb_build_object(
      'schemaVersion', 1,
      'promotionIntentSha256', rockdev.canonical_json_sha256(intent),
      'sourceReceiptSha256', request.source_gateway_receipt_sha256,
      'derivedSha256', request.derived_sha256
    )
  );
  RETURN intent;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.resolve_mergin_attachment_import(
  target_import_id uuid,
  target_lease_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev
AS $$
DECLARE
  boulder_available boolean;
  request rockdev.mergin_attachment_imports%ROWTYPE;
  source_project_id rockdev.mergin_projects.id%TYPE;
  blob rockdev.media_blobs%ROWTYPE;
  cleanup rockdev.media_cleanup_requests%ROWTYPE;
  blob_id uuid;
  cleanup_request_id uuid;
  cleanup_binding_sha256 text;
  cleanup_detail jsonb;
  source_current boolean;
  cleanup_found boolean := false;
  cleanup_locked boolean := false;
  cleanup_binding_exact boolean := false;
  cleanup_terminal_purge_exact boolean := false;
  cleanup_receipt_byte_size bigint;
  cleanup_prepared_at timestamptz;
  cleanup_gateway_completed_at timestamptz;
  blob_inserted boolean := false;
  detail jsonb;
BEGIN
  SELECT local_project_id INTO STRICT source_project_id
  FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id;
  PERFORM project.id
  FROM rockdev.mergin_projects AS project
  WHERE project.id = source_project_id
  FOR UPDATE;
  SELECT * INTO STRICT request FROM rockdev.mergin_attachment_imports
  WHERE id = target_import_id FOR UPDATE;
  IF request.state IN ('STALE', 'QUARANTINED', 'COMPLETED') THEN
    IF target_lease_token IS NULL
       OR request.last_result_lease_token IS DISTINCT FROM target_lease_token THEN
      RAISE EXCEPTION 'resolved Mergin attachment replay uses an unknown lease';
    END IF;
    PERFORM rockdev.record_mergin_attachment_import_event(
      target_import_id, 'REPLAYED', NULL, target_lease_token,
      jsonb_build_object(
        'schemaVersion', 1,
        'protectedReceiptSha256', request.protected_gateway_receipt_sha256,
        'promotionRejectionSha256', request.promotion_rejection_sha256
      )
    );
    RETURN true;
  END IF;
  IF request.state <> 'PUBLISHING'
     OR target_lease_token IS NULL
     OR request.active_lease_token IS DISTINCT FROM target_lease_token
     OR request.lease_expires_at <= clock_timestamp()
     OR request.promotion_intent IS NULL
     OR ((request.protected_gateway_receipt IS NULL) =
         (request.promotion_rejection IS NULL)) THEN
    RAISE EXCEPTION 'Mergin attachment resolution requires one durable promotion outcome';
  END IF;

  -- Resolve currentness under the same source-row lock order used by
  -- reconciliation before classifying either promotion outcome.
  boulder_available := rockdev.lock_current_media_boulder(request.source_boulder_id);
  PERFORM submission.id
  FROM rockdev.photo_submissions AS submission
  WHERE submission.id = request.photo_submission_id
  FOR UPDATE;
  source_current := boulder_available AND rockdev.mergin_attachment_import_source_is_current(target_import_id);

  IF request.promotion_rejection IS NOT NULL THEN
    detail := jsonb_build_object(
      'schemaVersion', 1,
      'terminalKind', CASE WHEN source_current THEN 'QUARANTINED' ELSE 'STALE' END,
      'quarantineCode', CASE WHEN source_current THEN 'storage_binding_conflict' ELSE NULL END,
      'reason', 'protected_digest_tombstoned',
      'promotionIntentSha256', request.promotion_intent_sha256,
      'promotionRejectionSha256', request.promotion_rejection_sha256,
      'derivedSha256', request.derived_sha256,
      'cleanupRequestId', request.promotion_rejection ->> 'cleanupRequestId',
      'targetBindingSha256', request.promotion_rejection ->> 'targetBindingSha256',
      'sourceCurrent', source_current
    );
    UPDATE rockdev.mergin_attachment_imports
    SET state = CASE
          WHEN source_current THEN 'QUARANTINED'::rockdev.mergin_attachment_import_state
          ELSE 'STALE'::rockdev.mergin_attachment_import_state
        END,
        quarantine_code = CASE
          WHEN source_current THEN 'storage_binding_conflict'::rockdev.mergin_attachment_quarantine_code
          ELSE NULL::rockdev.mergin_attachment_quarantine_code
        END,
        terminal_evidence = detail,
        terminal_evidence_sha256 = rockdev.canonical_json_sha256(detail),
        last_result_lease_token = target_lease_token,
        active_lease_token = NULL, active_worker_instance_id = NULL,
        lease_expires_at = NULL, next_attempt_at = NULL,
        terminal_at = clock_timestamp()
    WHERE id = target_import_id;
    PERFORM rockdev.record_mergin_attachment_import_event(
      target_import_id,
      (CASE WHEN source_current THEN 'QUARANTINED' ELSE 'STALE' END)::rockdev.mergin_attachment_import_event_kind,
      request.active_worker_instance_id,
      target_lease_token, detail
    );
    INSERT INTO rockdev.audit_events (
      actor_user_id, actor_service, action, target_type, target_id, detail
    ) VALUES (
      request.uploader_user_id, 'mergin-attachment-worker',
      CASE WHEN source_current
        THEN 'rockdev.mergin.attachment_import.quarantined'
        ELSE 'rockdev.mergin.attachment_import.stale'
      END,
      'rockdev.mergin_attachment_import', target_import_id::text, detail
    );
    INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
    VALUES (
      CASE WHEN source_current
        THEN 'rockdev.mergin.attachment_import.quarantined'
        ELSE 'rockdev.mergin.attachment_import.stale'
      END,
      target_import_id, detail
    );
    RETURN true;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('rockdev.media-blob:' || request.derived_sha256, 0)
  );
  SELECT * INTO blob FROM rockdev.media_blobs
  WHERE sha256 = request.derived_sha256
  FOR UPDATE;
  IF FOUND THEN
    -- The blob row is the shared serialization point with cleanup review,
    -- claim, and completion. Do not lock cleanup rows here: migration 014
    -- deliberately takes cleanup before blob, so reversing that order would
    -- introduce a deadlock.
    SELECT cleanup_row.* INTO cleanup
    FROM rockdev.media_cleanup_requests AS cleanup_row
    WHERE cleanup_row.blob_id = blob.id
      AND cleanup_row.state <> 'CANCELLED';
    cleanup_found := FOUND;
    cleanup_locked := cleanup_found AND cleanup.state IN (
      'APPROVED', 'CLAIMED', 'RECONCILIATION_REQUIRED',
      'COMPLETED', 'INTEGRITY_INCIDENT'
    );
    cleanup_binding_exact := cleanup_found AND COALESCE(
      cleanup.target_kind = 'PROTECTED_OBJECT'
      AND cleanup.blob_id = blob.id
      AND cleanup.storage_key = blob.object_key
      AND cleanup.expected_sha256 = blob.sha256
      AND cleanup.expected_byte_size = blob.byte_size
      AND cleanup.expected_mime_type = blob.mime_type
      AND cleanup.expected_width = blob.width
      AND cleanup.expected_height = blob.height
      AND cleanup.expected_verified_at = blob.verified_at
      AND cleanup.target_binding_sha256 =
        rockdev.compute_media_cleanup_target_binding_sha256(
          'PROTECTED_OBJECT', blob.id, blob.object_key, blob.sha256,
          blob.byte_size, blob.mime_type, blob.width, blob.height,
          blob.verified_at, NULL, NULL, NULL, NULL
        ),
      false
    );
    IF cleanup_binding_exact
       AND cleanup.state IN ('COMPLETED', 'INTEGRITY_INCIDENT')
       AND jsonb_typeof(cleanup.completion_receipt) = 'object'
       AND jsonb_typeof(cleanup.completion_receipt -> 'byteSize') = 'number'
       AND jsonb_typeof(cleanup.completion_receipt -> 'preparedAt') = 'string'
       AND jsonb_typeof(cleanup.completion_receipt -> 'completedAt') = 'string'
       AND jsonb_typeof(cleanup.completion_receipt -> 'workerInstanceId') = 'string' THEN
      BEGIN
        cleanup_receipt_byte_size :=
          (cleanup.completion_receipt ->> 'byteSize')::bigint;
        cleanup_prepared_at :=
          (cleanup.completion_receipt ->> 'preparedAt')::timestamptz;
        cleanup_gateway_completed_at :=
          (cleanup.completion_receipt ->> 'completedAt')::timestamptz;
        cleanup_terminal_purge_exact := COALESCE(
          cleanup.completed_at IS NOT NULL
          AND cleanup.completed_at = blob.purged_at
          AND cleanup.completion_lease_token IS NOT NULL
          AND cleanup.completion_receipt_sha256 = encode(
            public.digest(
              convert_to(cleanup.completion_receipt::text, 'UTF8'),
              'sha256'
            ),
            'hex'
          )
          AND cleanup.completion_receipt = jsonb_build_object(
            'schemaVersion', 1,
            'cleanupRequestId', cleanup.id,
            'leaseToken', cleanup.completion_lease_token,
            'workerInstanceId', cleanup.completion_receipt -> 'workerInstanceId',
            'targetBindingSha256', cleanup.target_binding_sha256,
            'targetKind', 'PROTECTED_OBJECT',
            'storageKey', cleanup.storage_key,
            'sha256', cleanup.expected_sha256,
            'byteSize', cleanup.expected_byte_size,
            'outcome', 'DELETED',
            'preparedAt', cleanup.completion_receipt -> 'preparedAt',
            'completedAt', cleanup.completion_receipt -> 'completedAt'
          )
          AND cleanup_receipt_byte_size = cleanup.expected_byte_size
          AND isfinite(cleanup_prepared_at)
          AND isfinite(cleanup_gateway_completed_at)
          AND cleanup_prepared_at <= cleanup_gateway_completed_at
          AND cleanup_gateway_completed_at <= cleanup.completed_at
          AND (
            (cleanup.state = 'COMPLETED'
             AND cleanup.completion_disposition IN ('ON_TIME', 'LATE_RECONCILED'))
            OR
            (cleanup.state = 'INTEGRITY_INCIDENT'
             AND cleanup.completion_disposition = 'INTEGRITY_INCIDENT')
          )
          AND rockdev.media_cleanup_has_exact_approval(cleanup.id)
          AND EXISTS (
            SELECT 1
            FROM rockdev.media_cleanup_events AS claim_event
            WHERE claim_event.request_id = cleanup.id
              AND claim_event.lease_token = cleanup.completion_lease_token
              AND claim_event.worker_instance_id::text =
                cleanup.completion_receipt ->> 'workerInstanceId'
              AND claim_event.event_kind IN ('CLAIMED', 'LEASE_RECLAIMED')
          ),
          false
        );
      EXCEPTION WHEN OTHERS THEN
        cleanup_terminal_purge_exact := false;
      END;
    END IF;
    IF blob.object_key <> request.protected_gateway_receipt #>> '{object,objectKey}'
       OR blob.byte_size <>
          (request.protected_gateway_receipt #>> '{object,byteSize}')::bigint
       OR blob.mime_type <> request.protected_gateway_receipt #>> '{object,mimeType}'
       OR blob.width <>
          (request.protected_gateway_receipt #>> '{object,width}')::integer
       OR blob.height <>
          (request.protected_gateway_receipt #>> '{object,height}')::integer
       OR blob.verified_at <>
          (request.protected_gateway_receipt #>> '{object,verifiedAt}')::timestamptz
       OR (cleanup_found AND NOT cleanup_binding_exact)
       OR (source_current AND (blob.purged_at IS NOT NULL OR cleanup_locked))
       OR (
         NOT source_current
         AND blob.purged_at IS NOT NULL
         AND NOT cleanup_terminal_purge_exact
       )
       OR (
         NOT source_current
         AND cleanup.state IN ('COMPLETED', 'INTEGRITY_INCIDENT')
         AND NOT cleanup_terminal_purge_exact
       ) THEN
      detail := jsonb_build_object(
        'schemaVersion', 1, 'quarantineCode', 'storage_binding_conflict',
        'reason', 'protected_blob_binding_or_cleanup_conflict',
        'protectedReceiptSha256', request.protected_gateway_receipt_sha256,
        'derivedSha256', request.derived_sha256,
        'sourceCurrent', source_current,
        'cleanupLocked', cleanup_locked,
        'cleanupRequestId', CASE WHEN cleanup_found THEN cleanup.id ELSE NULL END,
        'cleanupBindingExact', cleanup_binding_exact,
        'cleanupTerminalPurgeExact', cleanup_terminal_purge_exact
      );
      UPDATE rockdev.mergin_attachment_imports
      SET state = 'QUARANTINED', quarantine_code = 'storage_binding_conflict',
          terminal_evidence = detail,
          terminal_evidence_sha256 = rockdev.canonical_json_sha256(detail),
          last_result_lease_token = target_lease_token,
          active_lease_token = NULL, active_worker_instance_id = NULL,
          lease_expires_at = NULL, next_attempt_at = NULL,
          terminal_at = clock_timestamp()
      WHERE id = target_import_id;
      PERFORM rockdev.record_mergin_attachment_import_event(
        target_import_id, 'QUARANTINED', request.active_worker_instance_id,
        target_lease_token, detail
      );
      INSERT INTO rockdev.audit_events (
        actor_user_id, actor_service, action, target_type, target_id, detail
      ) VALUES (
        request.uploader_user_id, 'mergin-attachment-worker',
        'rockdev.mergin.attachment_import.quarantined',
        'rockdev.mergin_attachment_import', target_import_id::text, detail
      );
      INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
      VALUES ('rockdev.mergin.attachment_import.quarantined', target_import_id, detail);
      RETURN true;
    END IF;
    blob_id := blob.id;
  ELSE
    blob_id := gen_random_uuid();
    INSERT INTO rockdev.media_blobs (
      id, object_key, sha256, byte_size, mime_type,
      width, height, verified_at
    ) VALUES (
      blob_id, request.protected_gateway_receipt #>> '{object,objectKey}',
      request.protected_gateway_receipt #>> '{object,sha256}',
      (request.protected_gateway_receipt #>> '{object,byteSize}')::bigint,
      request.protected_gateway_receipt #>> '{object,mimeType}',
      (request.protected_gateway_receipt #>> '{object,width}')::integer,
      (request.protected_gateway_receipt #>> '{object,height}')::integer,
      (request.protected_gateway_receipt #>> '{object,verifiedAt}')::timestamptz
    );
    blob_inserted := true;
  END IF;

  IF NOT source_current THEN
    IF cleanup_found THEN
      cleanup_request_id := cleanup.id;
      cleanup_binding_sha256 := cleanup.target_binding_sha256;
    END IF;
    IF cleanup_request_id IS NULL AND blob_inserted THEN
      cleanup_request_id := gen_random_uuid();
      cleanup_binding_sha256 := rockdev.compute_media_cleanup_target_binding_sha256(
        'PROTECTED_OBJECT', blob_id,
        request.protected_gateway_receipt #>> '{object,objectKey}',
        request.protected_gateway_receipt #>> '{object,sha256}',
        (request.protected_gateway_receipt #>> '{object,byteSize}')::bigint,
        request.protected_gateway_receipt #>> '{object,mimeType}',
        (request.protected_gateway_receipt #>> '{object,width}')::integer,
        (request.protected_gateway_receipt #>> '{object,height}')::integer,
        (request.protected_gateway_receipt #>> '{object,verifiedAt}')::timestamptz,
        NULL, NULL, NULL, NULL
      );
      INSERT INTO rockdev.media_cleanup_requests (
        id, target_kind, blob_id, storage_key, expected_sha256,
        expected_byte_size, expected_mime_type, expected_width, expected_height,
        expected_verified_at, target_binding_sha256, requested_by,
        request_reason, minimum_retention
      ) VALUES (
        cleanup_request_id, 'PROTECTED_OBJECT', blob_id,
        request.protected_gateway_receipt #>> '{object,objectKey}',
        request.protected_gateway_receipt #>> '{object,sha256}',
        (request.protected_gateway_receipt #>> '{object,byteSize}')::bigint,
        request.protected_gateway_receipt #>> '{object,mimeType}',
        (request.protected_gateway_receipt #>> '{object,width}')::integer,
        (request.protected_gateway_receipt #>> '{object,height}')::integer,
        (request.protected_gateway_receipt #>> '{object,verifiedAt}')::timestamptz,
        cleanup_binding_sha256, request.uploader_user_id,
        'stale Mergin attachment protected promotion', interval '30 days'
      );
      cleanup_detail := jsonb_build_object(
        'schemaVersion', 1,
        'cleanupRequestId', cleanup_request_id,
        'targetKind', 'PROTECTED_OBJECT',
        'blobId', blob_id,
        'targetBindingSha256', cleanup_binding_sha256,
        'minimumRetentionSeconds', 2592000,
        'sourceImportId', request.id
      );
      PERFORM rockdev.record_media_cleanup_evidence(
        cleanup_request_id, 'REQUESTED', request.uploader_user_id,
        NULL, NULL, NULL, cleanup_detail
      );
    END IF;
    detail := jsonb_build_object(
      'schemaVersion', 1,
      'reason', 'source_event_row_path_no_longer_current_after_promotion_intent',
      'sourceBindingSha256', request.source_binding_sha256,
      'promotionIntentSha256', request.promotion_intent_sha256,
      'protectedReceiptSha256', request.protected_gateway_receipt_sha256,
      'blobId', blob_id,
      'cleanupRequestId', cleanup_request_id,
      'cleanupTargetBindingSha256', cleanup_binding_sha256
    );
    UPDATE rockdev.mergin_attachment_imports
    SET state = 'STALE', last_result_lease_token = target_lease_token,
        active_lease_token = NULL, active_worker_instance_id = NULL,
        lease_expires_at = NULL, next_attempt_at = NULL,
        terminal_evidence = detail,
        terminal_evidence_sha256 = rockdev.canonical_json_sha256(detail),
        terminal_at = clock_timestamp()
    WHERE id = target_import_id;
    PERFORM rockdev.record_mergin_attachment_import_event(
      target_import_id, 'STALE', request.active_worker_instance_id,
      target_lease_token, detail
    );
    INSERT INTO rockdev.audit_events (
      actor_user_id, actor_service, action, target_type, target_id, detail
    ) VALUES (
      request.uploader_user_id, 'mergin-attachment-worker',
      'rockdev.mergin.attachment_import.stale',
      'rockdev.mergin_attachment_import', target_import_id::text, detail
    );
    INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
    VALUES ('rockdev.mergin.attachment_import.stale', target_import_id, detail);
    RETURN true;
  END IF;

  INSERT INTO rockdev.protected_photos (
    id, submission_id, blob_id, uploader_user_id,
    canonical_pixel_sha256, pixel_decoder_sha256
  ) VALUES (
    request.id, request.photo_submission_id, blob_id,
    request.uploader_user_id,
    request.protected_gateway_receipt #>> '{object,canonicalPixelSha256}',
    request.protected_gateway_receipt #>> '{object,pixelDecoderSha256}'
  );
  detail := jsonb_build_object(
    'schemaVersion', 1,
    'photoId', request.id,
    'blobId', blob_id,
    'sourceReceiptSha256', request.source_gateway_receipt_sha256,
    'promotionIntentSha256', request.promotion_intent_sha256,
    'protectedReceiptSha256', request.protected_gateway_receipt_sha256,
    'sourceBindingSha256', request.source_binding_sha256,
    'derivedSha256', request.derived_sha256,
    'canonicalPixelSha256',
      request.protected_gateway_receipt #>> '{object,canonicalPixelSha256}',
    'pixelDecoderSha256',
      request.protected_gateway_receipt #>> '{object,pixelDecoderSha256}'
  );
  UPDATE rockdev.mergin_attachment_imports
  SET state = 'COMPLETED', last_result_lease_token = target_lease_token,
      active_lease_token = NULL, active_worker_instance_id = NULL,
      lease_expires_at = NULL, next_attempt_at = NULL,
      completed_at = clock_timestamp(), terminal_at = clock_timestamp()
  WHERE id = target_import_id;
  PERFORM rockdev.record_mergin_attachment_import_event(
    target_import_id, 'COMPLETED', request.active_worker_instance_id,
    target_lease_token, detail
  );
  INSERT INTO rockdev.audit_events (
    actor_user_id, actor_service, action, target_type, target_id, detail
  ) VALUES (
    request.uploader_user_id, 'mergin-attachment-worker',
    'rockdev.mergin.attachment_import.completed',
    'rockdev.protected_photo', target_import_id::text, detail
  );
  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES ('rockdev.mergin.attachment_import.completed', target_import_id, detail);
  RETURN true;
END;
$$;
