-- Bind each verified Drawpile PNG artifact to the exact append-only source-CAS
-- request and receipt used by RockDB's catalog-source provider.  Artifact rows
-- remain immutable; the publication ledger records the one permitted
-- PENDING -> RECEIPTED transition after the gateway has durably accepted bytes.

CREATE FUNCTION rockdev.drawpile_export_line_mapping_sha256(target_bundle_id uuid)
RETURNS text
LANGUAGE sql
STABLE
STRICT
SET search_path = pg_catalog
AS $$
  WITH ordered_mapping AS (
    SELECT
      row_number() OVER (ORDER BY line.id) - 1 AS sort_order,
      line.id::text AS line_id,
      line.semantic_layer_id::text AS semantic_layer_id,
      mapping.drawpile_layer_id::text AS drawpile_layer_id,
      'SOURCE'::text AS problem_kind,
      'line:' || line.id::text || ':problem' AS problem_reference,
      line.label
    FROM rockdev.drawing_export_line_mappings AS mapping
    JOIN rockdev.topo_lines AS line ON line.id = mapping.line_id
    WHERE mapping.bundle_id = target_bundle_id
      AND line.state = 'ACTIVE'
      AND line.semantic_layer_id = mapping.semantic_layer_id
      AND line.drawpile_layer_id = mapping.drawpile_layer_id
  ), encoded_rows AS (
    SELECT sort_order, concat_ws('|',
      pg_catalog.octet_length(sort_order::text) || ':' || sort_order::text,
      pg_catalog.octet_length(line_id) || ':' || line_id,
      pg_catalog.octet_length(semantic_layer_id) || ':' || semantic_layer_id,
      pg_catalog.octet_length(drawpile_layer_id) || ':' || drawpile_layer_id,
      pg_catalog.octet_length(problem_kind) || ':' || problem_kind,
      pg_catalog.octet_length(problem_reference) || ':' || problem_reference,
      pg_catalog.octet_length(line.label) || ':' || line.label
    ) AS encoded_row
    FROM ordered_mapping AS line
  )
  SELECT pg_catalog.encode(
    public.digest(
      pg_catalog.convert_to(
        'TOPOMARE_CATALOG_TOPO_LINE_MAPPING_V1' || E'\n' ||
        coalesce(pg_catalog.string_agg(encoded_row, E'\n' ORDER BY sort_order), ''),
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  )
  FROM encoded_rows;
$$;

CREATE FUNCTION rockdev.export_bundle_is_source_publishable(target_bundle_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
STRICT
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM rockdev.drawing_export_bundles AS bundle
    JOIN rockdev.drawing_export_jobs AS job ON job.id = bundle.export_job_id
    WHERE bundle.id = target_bundle_id
      AND job.state = 'SUCCEEDED'
      AND bundle.annotation_message_count = 0
      AND bundle.untrusted_put_image_count = 0
      AND bundle.route_brush_policy_verified
      AND bundle.acl_verified
      AND bundle.replay_verified
      AND rockdev.export_bundle_has_exact_line_mapping(bundle.id)
      AND EXISTS (
        SELECT 1 FROM rockdev.drawing_export_artifacts
        WHERE bundle_id = bundle.id AND kind = 'RAW_DPREC'
      )
      AND EXISTS (
        SELECT 1 FROM rockdev.drawing_export_artifacts
        WHERE bundle_id = bundle.id AND kind = 'ACL_FILTERED_DPREC'
      )
      AND EXISTS (
        SELECT 1 FROM rockdev.drawing_export_artifacts
        WHERE bundle_id = bundle.id AND kind = 'DENIED_MESSAGE_AUDIT'
      )
      AND EXISTS (
        SELECT 1 FROM rockdev.drawing_export_artifacts
        WHERE bundle_id = bundle.id AND kind IN ('DPCS', 'ORA', 'PNG')
      )
  );
$$;

CREATE TABLE rockdev.drawpile_export_source_publications (
  export_artifact_id uuid PRIMARY KEY
    REFERENCES rockdev.drawing_export_artifacts(id) ON DELETE RESTRICT,
  source_request jsonb NOT NULL,
  source_request_sha256 text NOT NULL CHECK (source_request_sha256 ~ '^[a-f0-9]{64}$'),
  source_binding_sha256 text NOT NULL CHECK (source_binding_sha256 ~ '^[a-f0-9]{64}$'),
  source_receipt jsonb,
  source_receipt_sha256 text CHECK (source_receipt_sha256 ~ '^[a-f0-9]{64}$'),
  staged_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz,
  CHECK (source_request_sha256 = rockdev.canonical_json_sha256(source_request)),
  CHECK (
    source_binding_sha256 =
      rockdev.canonical_json_sha256(source_request -> 'sourceBinding')
  ),
  CHECK (
    (source_receipt IS NULL AND source_receipt_sha256 IS NULL AND published_at IS NULL)
    OR
    (
      source_receipt IS NOT NULL
      AND source_receipt_sha256 IS NOT NULL
      AND published_at IS NOT NULL
      AND source_receipt_sha256 = source_receipt ->> 'receiptSha256'
      AND source_receipt_sha256 =
        rockdev.canonical_json_sha256(source_receipt - 'receiptSha256')
    )
  )
);

COMMENT ON TABLE rockdev.drawpile_export_source_publications IS
  'Durable exact request/receipt binding for verified Drawpile PNG publication into the source CAS.';

CREATE FUNCTION rockdev.prevent_drawpile_source_publication_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Drawpile source publication evidence is immutable';
  END IF;
  IF NEW.export_artifact_id <> OLD.export_artifact_id
     OR NEW.source_request IS DISTINCT FROM OLD.source_request
     OR NEW.source_request_sha256 <> OLD.source_request_sha256
     OR NEW.source_binding_sha256 <> OLD.source_binding_sha256
     OR NEW.staged_at <> OLD.staged_at
     OR OLD.source_receipt IS NOT NULL
     OR NEW.source_receipt IS NULL
     OR NEW.source_receipt_sha256 IS NULL
     OR NEW.published_at IS NULL THEN
    RAISE EXCEPTION 'Drawpile source publication evidence is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_drawpile_source_publication_immutable
BEFORE UPDATE OR DELETE ON rockdev.drawpile_export_source_publications
FOR EACH ROW EXECUTE FUNCTION rockdev.prevent_drawpile_source_publication_mutation();

CREATE FUNCTION rockdev.jsonb_has_exact_keys(target jsonb, expected text[])
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $$
  SELECT pg_catalog.jsonb_typeof(target) = 'object'
    AND NOT EXISTS (
      SELECT 1
      FROM pg_catalog.jsonb_object_keys(target) AS actual(key)
      WHERE NOT (actual.key = ANY(expected))
    )
    AND NOT EXISTS (
      SELECT 1
      FROM pg_catalog.unnest(expected) AS required(key)
      WHERE NOT (target ? required.key)
    );
$$;

CREATE FUNCTION rockdev.prepare_drawpile_export_source_publication(
  target_export_artifact_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  artifact record;
  source_request_value jsonb;
  retained rockdev.drawpile_export_source_publications%ROWTYPE;
BEGIN
  SELECT
    artifact_row.id AS export_artifact_id,
    artifact_row.bundle_id,
    artifact_row.object_key,
    artifact_row.sha256,
    artifact_row.byte_size,
    artifact_row.mime_type,
    bundle.drawing_document_id,
    bundle.cut_session_ulid,
    bundle.cut_reset_start_id,
    bundle.cut_history_position,
    bundle.bundle_sha256,
    bundle.manifest_sha256
  INTO artifact
  FROM rockdev.drawing_export_artifacts AS artifact_row
  JOIN rockdev.drawing_export_bundles AS bundle ON bundle.id = artifact_row.bundle_id
  WHERE artifact_row.id = target_export_artifact_id
    AND artifact_row.kind = 'PNG'
  FOR SHARE OF artifact_row, bundle;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'verified Drawpile PNG artifact not found' USING ERRCODE = 'P0002';
  END IF;
  IF artifact.mime_type <> 'image/png'
     OR artifact.byte_size > 9007199254740991
     OR artifact.object_key <>
       'sha256/' || left(artifact.sha256, 2) || '/' || artifact.sha256
     OR NOT rockdev.export_bundle_is_source_publishable(artifact.bundle_id) THEN
    RAISE EXCEPTION 'Drawpile PNG artifact is not source-publishable' USING ERRCODE = '23514';
  END IF;

  source_request_value := pg_catalog.jsonb_build_object(
    'schemaVersion', 1,
    'authority', 'DRAWPILE_EXPORT_WRITE',
    'requestId', artifact.export_artifact_id,
    'sourceBinding', pg_catalog.jsonb_build_object(
      'schemaVersion', 1,
      'kind', 'DRAWPILE_EXPORT',
      'drawingDocumentId', artifact.drawing_document_id,
      'drawingExportBundleId', artifact.bundle_id,
      'exportArtifactId', artifact.export_artifact_id,
      'artifactRole', 'TOPO_PNG',
      'sessionUlid', artifact.cut_session_ulid,
      'resetStartId', artifact.cut_reset_start_id,
      'historyPosition', artifact.cut_history_position,
      'exportBundleSha256', artifact.bundle_sha256,
      'exportManifestSha256', artifact.manifest_sha256,
      'lineMappingSha256',
        rockdev.drawpile_export_line_mapping_sha256(artifact.bundle_id)
    ),
    'expectedSha256', artifact.sha256,
    'expectedByteSize', artifact.byte_size
  );

  INSERT INTO rockdev.drawpile_export_source_publications (
    export_artifact_id,
    source_request,
    source_request_sha256,
    source_binding_sha256
  ) VALUES (
    artifact.export_artifact_id,
    source_request_value,
    rockdev.canonical_json_sha256(source_request_value),
    rockdev.canonical_json_sha256(source_request_value -> 'sourceBinding')
  )
  ON CONFLICT (export_artifact_id) DO NOTHING;

  SELECT * INTO STRICT retained
  FROM rockdev.drawpile_export_source_publications
  WHERE export_artifact_id = artifact.export_artifact_id;
  IF retained.source_request <> source_request_value THEN
    RAISE EXCEPTION 'Drawpile source publication request conflicts with retained evidence'
      USING ERRCODE = '23505';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'schemaVersion', 1,
    'exportArtifactId', retained.export_artifact_id,
    'sourceRequest', retained.source_request,
    'sourceReceipt', retained.source_receipt
  );
END;
$$;

CREATE FUNCTION rockdev.bind_drawpile_export_source_receipt(
  target_export_artifact_id uuid,
  source_receipt_value jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  publication rockdev.drawpile_export_source_publications%ROWTYPE;
  artifact rockdev.drawing_export_artifacts%ROWTYPE;
  object_value jsonb;
BEGIN
  SELECT * INTO publication
  FROM rockdev.drawpile_export_source_publications
  WHERE export_artifact_id = target_export_artifact_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Drawpile source publication was not prepared' USING ERRCODE = 'P0002';
  END IF;
  IF publication.source_receipt IS NOT NULL THEN
    IF publication.source_receipt <> source_receipt_value THEN
      RAISE EXCEPTION 'Drawpile source receipt conflicts with retained evidence'
        USING ERRCODE = '23505';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'schemaVersion', 1,
      'exportArtifactId', publication.export_artifact_id,
      'sourceRequest', publication.source_request,
      'sourceReceipt', publication.source_receipt
    );
  END IF;

  SELECT * INTO STRICT artifact
  FROM rockdev.drawing_export_artifacts
  WHERE id = target_export_artifact_id;
  object_value := source_receipt_value -> 'object';
  IF NOT rockdev.export_bundle_is_source_publishable(artifact.bundle_id)
     OR publication.source_request #>> '{sourceBinding,lineMappingSha256}' <>
       rockdev.drawpile_export_line_mapping_sha256(artifact.bundle_id)
     OR source_receipt_value IS NULL
     OR NOT rockdev.jsonb_has_exact_keys(
       source_receipt_value,
       ARRAY[
         'schemaVersion', 'authority', 'requestId', 'requestSha256',
         'sourceBindingSha256', 'object', 'receiptSha256'
       ]
     )
     OR NOT rockdev.jsonb_has_exact_keys(
       object_value,
       ARRAY[
         'schemaVersion', 'objectKey', 'sha256', 'byteSize', 'mimeType',
         'width', 'height', 'canonicalPixelSha256', 'pixelDecoderSha256',
         'verifiedAt'
       ]
     )
     OR source_receipt_value -> 'schemaVersion' <> '1'::jsonb
     OR source_receipt_value ->> 'authority' <> 'DRAWPILE_EXPORT_WRITE'
     OR source_receipt_value ->> 'requestId' <> target_export_artifact_id::text
     OR source_receipt_value ->> 'requestSha256' <> publication.source_request_sha256
     OR source_receipt_value ->> 'sourceBindingSha256' <>
       publication.source_binding_sha256
     OR object_value -> 'schemaVersion' <> '1'::jsonb
     OR object_value ->> 'objectKey' <> artifact.object_key
     OR object_value ->> 'sha256' <> artifact.sha256
     OR pg_catalog.jsonb_typeof(object_value -> 'byteSize') <> 'number'
     OR (object_value ->> 'byteSize')::numeric <> artifact.byte_size
     OR object_value ->> 'mimeType' <> 'image/png'
     OR pg_catalog.jsonb_typeof(object_value -> 'width') <> 'number'
     OR (object_value ->> 'width')::numeric NOT BETWEEN 1 AND 2147483647
     OR pg_catalog.jsonb_typeof(object_value -> 'height') <> 'number'
     OR (object_value ->> 'height')::numeric NOT BETWEEN 1 AND 2147483647
     OR object_value ->> 'canonicalPixelSha256' !~ '^[a-f0-9]{64}$'
     OR object_value ->> 'pixelDecoderSha256' !~ '^[a-f0-9]{64}$'
     OR (object_value ->> 'verifiedAt')::timestamptz IS NULL
     OR source_receipt_value ->> 'receiptSha256' !~ '^[a-f0-9]{64}$'
     OR source_receipt_value ->> 'receiptSha256' <>
       rockdev.canonical_json_sha256(source_receipt_value - 'receiptSha256') THEN
    RAISE EXCEPTION 'Drawpile source receipt does not match its immutable artifact request'
      USING ERRCODE = '23514';
  END IF;

  UPDATE rockdev.drawpile_export_source_publications
  SET source_receipt = source_receipt_value,
      source_receipt_sha256 = source_receipt_value ->> 'receiptSha256',
      published_at = clock_timestamp()
  WHERE export_artifact_id = target_export_artifact_id;

  SELECT * INTO STRICT publication
  FROM rockdev.drawpile_export_source_publications
  WHERE export_artifact_id = target_export_artifact_id;
  RETURN pg_catalog.jsonb_build_object(
    'schemaVersion', 1,
    'exportArtifactId', publication.export_artifact_id,
    'sourceRequest', publication.source_request,
    'sourceReceipt', publication.source_receipt
  );
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.export_bundle_is_promotion_usable(target_bundle_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
STRICT
SET search_path = pg_catalog
AS $$
  SELECT rockdev.export_bundle_is_source_publishable(target_bundle_id)
    AND EXISTS (
      SELECT 1
      FROM rockdev.drawing_export_artifacts AS artifact
      JOIN rockdev.drawpile_export_source_publications AS publication
        ON publication.export_artifact_id = artifact.id
      WHERE artifact.bundle_id = target_bundle_id
        AND artifact.kind = 'PNG'
        AND publication.source_receipt IS NOT NULL
    );
$$;

DO $grant_drawpile_source_publication$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT ON TABLE rockdev.drawpile_export_source_publications TO rockdev_api;
    GRANT EXECUTE ON FUNCTION
      rockdev.prepare_drawpile_export_source_publication(uuid),
      rockdev.bind_drawpile_export_source_receipt(uuid,jsonb),
      rockdev.drawpile_export_line_mapping_sha256(uuid),
      rockdev.export_bundle_has_exact_line_mapping(uuid),
      rockdev.export_bundle_is_source_publishable(uuid),
      rockdev.export_bundle_is_promotion_usable(uuid)
    TO rockdev_api;
  END IF;
END;
$grant_drawpile_source_publication$;

COMMENT ON FUNCTION rockdev.prepare_drawpile_export_source_publication(uuid) IS
  'Stages the one exact DRAWPILE_EXPORT_WRITE request; requestId is always drawing_export_artifacts.id.';
COMMENT ON FUNCTION rockdev.bind_drawpile_export_source_receipt(uuid,jsonb) IS
  'Idempotently binds the gateway-derived immutable source receipt after exact artifact verification.';
