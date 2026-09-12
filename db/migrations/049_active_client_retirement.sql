-- Additive preparation only. Activation is a separate, explicitly evidenced operation.
-- No legacy records or protected objects are rewritten or removed by this migration.
CREATE TABLE rockdev.active_client_retirements (
  id uuid PRIMARY KEY,
  client_epoch smallint NOT NULL UNIQUE CHECK (client_epoch = 2),
  hierarchy_cutover_id uuid NOT NULL REFERENCES rockdev.hierarchy_epoch_cutovers(id) ON DELETE RESTRICT,
  detector_retirement_id uuid NOT NULL REFERENCES rockdev.legacy_detector_epoch_retirements(id) ON DELETE RESTRICT,
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object' AND pg_column_size(evidence) <= 16384),
  evidence_sha256 text NOT NULL UNIQUE CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  inventory jsonb NOT NULL CHECK (jsonb_typeof(inventory) = 'object'),
  activated_by uuid NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  activated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (evidence_sha256 = encode(public.digest(convert_to(rockdev.canonical_json(evidence), 'UTF8'), 'sha256'), 'hex'))
);

-- A locked singleton closes the MVCC window, including transactions using an old
-- REPEATABLE READ snapshot. Such a writer must either finish before activation or
-- encounter the changed row and fail serialization; it cannot miss the cutoff.
CREATE TABLE rockdev.active_client_retirement_fence (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  retirement_id uuid UNIQUE REFERENCES rockdev.active_client_retirements(id) ON DELETE RESTRICT
);
INSERT INTO rockdev.active_client_retirement_fence(singleton) VALUES (true);
REVOKE ALL ON rockdev.active_client_retirement_fence FROM PUBLIC;

CREATE FUNCTION rockdev.protect_active_client_retirement_fence()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, rockdev AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.retirement_id IS NULL AND NEW.retirement_id IS NOT NULL AND NEW.singleton = OLD.singleton THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'active client retirement fence cannot be reset or removed';
END;
$$;
CREATE TRIGGER rockdev_active_client_fence_one_way BEFORE INSERT OR UPDATE OR DELETE
ON rockdev.active_client_retirement_fence FOR EACH ROW
EXECUTE FUNCTION rockdev.protect_active_client_retirement_fence();
CREATE TRIGGER rockdev_active_client_fence_reject_truncate BEFORE TRUNCATE
ON rockdev.active_client_retirement_fence FOR EACH STATEMENT
EXECUTE FUNCTION rockdev.protect_active_client_retirement_fence();

CREATE FUNCTION rockdev.is_legacy_drawpile_aggregate(p_aggregate_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, rockdev AS $$
  SELECT EXISTS (
    SELECT 1 FROM rockdev.drawing_documents AS document
    JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE boulder.place_epoch <> 2 AND (document.id = p_aggregate_id OR document.id = (
      SELECT job.drawing_document_id FROM rockdev.drawing_export_jobs AS job WHERE job.id = p_aggregate_id
    ))
  );
$$;

CREATE FUNCTION rockdev.active_client_retirement_readiness()
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, rockdev AS $$
  SELECT jsonb_build_object(
    'hierarchyEpoch2', EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch = 2),
    'detectorEpoch1Retired', EXISTS (SELECT 1 FROM rockdev.legacy_detector_epoch_retirements WHERE candidate_epoch = 1),
    'fieldV2Accepting', EXISTS (
      SELECT 1 FROM rockdev.current_field_project_route AS route
      JOIN rockdev.mergin_projects AS project ON project.id = route.project_id
      JOIN rockdev.field_projection_targets AS target ON target.project_id = project.id
      WHERE route.field_schema_version = 'rockdev-field-v2' AND route.accepts_new_work
        AND project.field_schema_version = 'rockdev-field-v2' AND project.enabled
        AND project.last_reconciled_version >= 0
    ),
    'fieldV1Rejected', NOT EXISTS (
      SELECT 1 FROM rockdev.current_field_project_route
      WHERE field_schema_version = 'rockdev-field-v1' AND accepts_new_work
    ) AND NOT EXISTS (
      SELECT 1 FROM rockdev.mergin_projects WHERE field_schema_version = 'rockdev-field-v1' AND enabled
    ),
    'pendingLegacyOffline', (
      SELECT count(*) FROM rockdev.offline_sync_batches
      WHERE sync_schema_version <> 3 AND submission_state <> 'CANCELLED'
        AND stage NOT IN ('APPLIED', 'QUARANTINED', 'FAILED')
    ),
    'pendingLegacyMergin', (
      SELECT count(*) FROM rockdev.intake_batches WHERE field_schema_version = 'rockdev-field-v1' AND finalized_at IS NULL
    ) + (
      SELECT count(*) FROM rockdev.mergin_poll_attempts AS attempt
      JOIN rockdev.mergin_projects AS project ON project.id = attempt.project_id
      WHERE project.field_schema_version = 'rockdev-field-v1' AND attempt.finalized_at IS NULL
    ) + (
      SELECT count(*) FROM rockdev.mergin_attachment_imports AS work
      JOIN rockdev.mergin_projects AS project ON project.id = work.local_project_id
      WHERE project.field_schema_version = 'rockdev-field-v1' AND work.state NOT IN ('COMPLETED', 'QUARANTINED')
    ),
    'pendingLegacyMapPacks', (
      SELECT count(*) FROM rockdev.map_pack_requests AS request
      LEFT JOIN LATERAL (
        SELECT event.state FROM rockdev.map_pack_status_events AS event
        WHERE event.pack_id = request.id ORDER BY event.id DESC LIMIT 1
      ) AS latest ON true
      WHERE latest.state IS NULL OR latest.state NOT IN ('READY', 'FAILED', 'EXPIRED', 'PURGED')
    ),
    'pendingLegacyDrawpile', (
      SELECT count(*) FROM rockdev.outbox AS work
      LEFT JOIN rockdev.adapter_command_executions AS execution ON execution.outbox_id = work.id
      LEFT JOIN rockdev.drawpile_command_controls AS control ON control.idempotency_key = execution.idempotency_key
      WHERE work.topic LIKE 'drawpile.%' AND work.delivered_at IS NULL
        AND NOT coalesce(control.terminal, false)
        AND rockdev.is_legacy_drawpile_aggregate(work.aggregate_id)
    ) + (
      SELECT count(*) FROM rockdev.drawing_export_jobs AS job
      WHERE job.state NOT IN ('SUCCEEDED', 'FAILED', 'CANCELLED')
        AND rockdev.is_legacy_drawpile_aggregate(job.id)
    ),
    -- Promotion submission is synchronous. A submitted receipt is terminal for
    -- Rockdev delivery; the independent Catalog review remains outside this DB.
    -- In-flight transactions are excluded by activation's NOWAIT table locks;
    -- uncertain external HTTP outcomes require the supplied drain evidence.
    'pendingLegacyPromotion', (
      SELECT count(*) FROM rockdev.promotion_state_events AS event
      WHERE event.to_state = 'SUBMITTED' AND NOT EXISTS (
        SELECT 1 FROM rockdev.catalog_submissions AS submission
        WHERE submission.snapshot_id = event.snapshot_id AND submission.proposal_id = event.catalog_proposal_id
      )
    ),
    'retainedLegacySites', (SELECT count(*) FROM rockdev.development_sites),
    'retainedLegacyBoulders', (SELECT count(*) FROM rockdev.boulders WHERE place_epoch <> 2),
    'retainedLegacyPromotionSnapshots', (SELECT count(*) FROM rockdev.promotion_snapshots)
  );
$$;

CREATE FUNCTION rockdev.activate_active_client_retirement(
  p_retirement_id uuid, p_activated_by uuid, p_reason text, p_evidence jsonb
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, rockdev AS $$
DECLARE
  existing rockdev.active_client_retirements%ROWTYPE;
  fence_id uuid;
  evidence_digest text;
  inventory jsonb;
  evidence_key text;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'active client retirement requires READ COMMITTED isolation';
  END IF;
  IF p_retirement_id IS NULL OR p_activated_by IS NULL OR p_reason IS NULL
    OR length(btrim(p_reason)) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'active client retirement identity or reason is invalid';
  END IF;
  IF p_evidence IS NULL OR jsonb_typeof(p_evidence) <> 'object' OR pg_column_size(p_evidence) > 16384
    OR rockdev.jsonb_object_length(p_evidence) <> 9
    OR p_evidence->'schemaVersion' IS DISTINCT FROM '1'::jsonb
    OR p_evidence->>'contract' IS DISTINCT FROM 'topomare.rockdev.active-client-retirement.v1'
    OR p_evidence->'ingressClosed' IS DISTINCT FROM 'true'::jsonb
    OR p_evidence->'browserQueuesAcknowledged' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'active client retirement requires exact evidence, closed ingress and browser queue acknowledgement';
  END IF;
  FOREACH evidence_key IN ARRAY ARRAY[
    'backupManifestSha256', 'drainedWorkEvidenceSha256', 'acceptedFieldV2EvidenceSha256',
    'rejectedFieldV1EvidenceSha256', 'releaseManifestSha256'
  ] LOOP
    IF p_evidence->>evidence_key IS NULL OR p_evidence->>evidence_key !~ '^[a-f0-9]{64}$'
      OR jsonb_typeof(p_evidence->evidence_key) <> 'string' THEN
      RAISE EXCEPTION 'active client retirement evidence digest % is invalid', evidence_key;
    END IF;
  END LOOP;
  evidence_digest := encode(public.digest(convert_to(rockdev.canonical_json(p_evidence), 'UTF8'), 'sha256'), 'hex');
  SELECT retirement_id INTO fence_id FROM rockdev.active_client_retirement_fence WHERE singleton FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'active client retirement fence is missing'; END IF;
  IF fence_id IS NOT NULL THEN
    SELECT * INTO STRICT existing FROM rockdev.active_client_retirements WHERE id = fence_id;
    IF existing.id <> p_retirement_id OR existing.activated_by <> p_activated_by
      OR existing.reason <> btrim(p_reason) OR existing.evidence_sha256 <> evidence_digest THEN
      RAISE EXCEPTION 'active clients are already retired with different evidence';
    END IF;
    RETURN existing.id;
  END IF;
  -- Fail instead of interrupting an in-flight legacy Catalog submission.
  LOCK TABLE rockdev.promotion_snapshots, rockdev.catalog_submissions IN EXCLUSIVE MODE NOWAIT;
  inventory := rockdev.active_client_retirement_readiness();
  IF NOT inventory @> '{"hierarchyEpoch2":true,"detectorEpoch1Retired":true,"fieldV2Accepting":true,
    "fieldV1Rejected":true,"pendingLegacyOffline":0,"pendingLegacyMergin":0,"pendingLegacyMapPacks":0,
    "pendingLegacyDrawpile":0,"pendingLegacyPromotion":0}'::jsonb THEN
    RAISE EXCEPTION 'active client retirement prerequisites are not satisfied: %', inventory;
  END IF;
  INSERT INTO rockdev.active_client_retirements (
    id, client_epoch, hierarchy_cutover_id, detector_retirement_id, evidence, evidence_sha256,
    inventory, activated_by, reason
  ) SELECT p_retirement_id, 2,
    (SELECT id FROM rockdev.hierarchy_epoch_cutovers WHERE epoch = 2),
    (SELECT id FROM rockdev.legacy_detector_epoch_retirements WHERE candidate_epoch = 1),
    p_evidence, evidence_digest, inventory, p_activated_by, btrim(p_reason);
  UPDATE rockdev.active_client_retirement_fence SET retirement_id = p_retirement_id WHERE singleton;
  INSERT INTO rockdev.audit_events(actor_user_id, action, target_type, target_id, detail)
  VALUES (p_activated_by, 'rockdev.active_clients.retired', 'rockdev.client_epoch', '2',
    jsonb_build_object('retirementId', p_retirement_id, 'evidenceSha256', evidence_digest, 'inventory', inventory, 'reason', btrim(p_reason)));
  INSERT INTO rockdev.outbox(topic, aggregate_id, payload)
  VALUES ('rockdev.active_clients.retired', p_retirement_id,
    jsonb_build_object('retirementId', p_retirement_id, 'clientEpoch', 2, 'evidenceSha256', evidence_digest));
  RETURN p_retirement_id;
END;
$$;

CREATE FUNCTION rockdev.guard_active_client_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, rockdev AS $$
DECLARE
  cutoff uuid;
  item jsonb;
  retired boolean;
BEGIN
  SELECT retirement_id INTO cutoff FROM rockdev.active_client_retirement_fence WHERE singleton FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'active client retirement fence is missing'; END IF;
  IF cutoff IS NOT NULL THEN
    FOREACH item IN ARRAY ARRAY[
      CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) ELSE NULL END,
      CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) ELSE NULL END
    ] LOOP
      IF item IS NULL THEN CONTINUE; END IF;
      CASE TG_ARGV[0]
        WHEN 'RETIRED' THEN retired := true;
        WHEN 'FIELD_SCHEMA' THEN retired := item->>'field_schema_version' IS DISTINCT FROM 'rockdev-field-v2';
        WHEN 'PROJECT' THEN
          SELECT project.field_schema_version <> 'rockdev-field-v2' INTO retired
          FROM rockdev.mergin_projects AS project WHERE project.id = item->>TG_ARGV[1];
        WHEN 'SYNC' THEN retired := item->>'sync_schema_version' IS DISTINCT FROM '3';
        WHEN 'BATCH' THEN
          SELECT batch.sync_schema_version <> 3 INTO retired FROM rockdev.offline_sync_batches AS batch
          WHERE batch.id = (item->>'batch_id')::uuid;
        WHEN 'REVIEW' THEN retired := item->>'review_policy_version' IS DISTINCT FROM '2' OR item->'potential' <> 'null'::jsonb;
        WHEN 'BOULDER' THEN retired := item->>'place_epoch' IS DISTINCT FROM '2';
        WHEN 'MAP_RETENTION' THEN retired := TG_OP <> 'INSERT' OR item->>'state' NOT IN ('EXPIRED', 'PURGED');
        WHEN 'DRAWING_JOB' THEN retired := rockdev.is_legacy_drawpile_aggregate((item->>'drawing_document_id')::uuid);
        WHEN 'DRAWING_BUNDLE' THEN
          SELECT rockdev.is_legacy_drawpile_aggregate(bundle.drawing_document_id) INTO retired
          FROM rockdev.drawing_export_bundles AS bundle WHERE bundle.id = (item->>'bundle_id')::uuid;
        WHEN 'DRAWING_EXECUTION' THEN
          SELECT rockdev.is_legacy_drawpile_aggregate(execution.aggregate_id) INTO retired
          FROM rockdev.adapter_command_executions AS execution WHERE execution.idempotency_key = item->>'idempotency_key';
        WHEN 'DRAWING_AGGREGATE' THEN retired := rockdev.is_legacy_drawpile_aggregate((item->>'aggregate_id')::uuid);
        WHEN 'DRAWING' THEN
          SELECT EXISTS (SELECT 1 FROM rockdev.protected_photos AS photo
            JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
            JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
            WHERE photo.id = (item->>'photo_id')::uuid AND boulder.place_epoch <> 2) INTO retired;
        WHEN 'OUTBOX' THEN retired := item->>'topic' LIKE 'drawpile.%'
          AND rockdev.is_legacy_drawpile_aggregate((item->>'aggregate_id')::uuid);
        ELSE RAISE EXCEPTION 'unknown active client retirement guard';
      END CASE;
      IF retired THEN RAISE EXCEPTION 'retired Rockdev client write: %', TG_TABLE_NAME; END IF;
    END LOOP;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION rockdev.guard_active_client_truncate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, rockdev AS $$
DECLARE cutoff uuid;
BEGIN
  SELECT retirement_id INTO cutoff FROM rockdev.active_client_retirement_fence WHERE singleton FOR SHARE;
  IF NOT FOUND OR cutoff IS NOT NULL THEN RAISE EXCEPTION 'retained client records cannot be truncated'; END IF;
  RETURN NULL;
END;
$$;

DO $guards$
DECLARE target record;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('areas','RETIRED',''), ('development_sites','RETIRED',''), ('site_state_events','RETIRED',''),
    ('site_actions','RETIRED',''), ('scouting_visits','RETIRED',''), ('field_assignments','RETIRED',''),
    ('mergin_projects','FIELD_SCHEMA',''), ('intake_batches','FIELD_SCHEMA',''),
    ('field_project_route_events','FIELD_SCHEMA',''), ('mergin_project_memberships','PROJECT','project_id'),
    ('mergin_poll_attempts','PROJECT','project_id'), ('mergin_attachment_imports','PROJECT','local_project_id'),
    ('place_field_assignments_v2','PROJECT','project_id'), ('offline_sync_batches','SYNC',''),
    ('offline_sync_objects','BATCH',''), ('offline_submission_attempt_evidence','BATCH',''),
    ('offline_sync_operations_v2','RETIRED',''), ('offline_sync_receipts_v2','RETIRED',''),
    ('offline_operation_cancellation_evidence','RETIRED',''), ('boulders','BOULDER',''),
    ('map_pack_requests','RETIRED',''), ('map_pack_outbox_work','RETIRED',''),
    ('map_pack_publication_intents','RETIRED',''), ('map_pack_status_events','MAP_RETENTION',''),
    ('promotion_snapshots','RETIRED',''), ('promotion_snapshot_blobs','RETIRED',''),
    ('promotion_snapshot_exports','RETIRED',''), ('promotion_state_events','RETIRED',''), ('catalog_submissions','RETIRED',''),
    ('drawing_documents','DRAWING',''), ('drawing_export_jobs','DRAWING_JOB',''), ('outbox','OUTBOX',''),
    ('topo_lines','DRAWING_JOB',''), ('drawing_export_bundles','DRAWING_JOB',''),
    ('drawing_controlled_resets','DRAWING_JOB',''), ('drawing_export_artifacts','DRAWING_BUNDLE',''),
    ('adapter_command_executions','DRAWING_AGGREGATE',''), ('drawpile_command_controls','DRAWING_EXECUTION',''),
    ('drawpile_command_events','DRAWING_EXECUTION',''),
    ('detector_runs','RETIRED',''), ('detector_activations','RETIRED',''), ('detector_candidates','RETIRED',''),
    ('detector_candidate_events','RETIRED',''), ('detector_feature_batches','RETIRED',''), ('detector_candidate_features','RETIRED',''),
    ('detector_candidate_reviews','RETIRED',''), ('detector_candidate_adjudications','RETIRED',''),
    ('detector_resolved_labels','RETIRED',''), ('detector_field_negative_suppressions','RETIRED',''),
    ('detector_field_confirmations','RETIRED',''), ('detector_label_corrections','RETIRED',''),
    ('detector_training_snapshots','RETIRED',''), ('detector_training_snapshot_items','RETIRED',''),
    ('detector_training_receipts','RETIRED',''), ('detector_training_events','RETIRED',''),
    ('detector_job_status_events','RETIRED',''), ('detector_job_publications','RETIRED',''),
    ('detector_candidate_reviews_v4','REVIEW',''), ('detector_resolved_labels_v4','REVIEW','')
  ) AS guards(table_name, mode, reference_column) LOOP
    EXECUTE format('CREATE TRIGGER rockdev_active_client_write_guard BEFORE INSERT OR UPDATE OR DELETE ON rockdev.%I '
      || 'FOR EACH ROW EXECUTE FUNCTION rockdev.guard_active_client_write(%L,%L)',
      target.table_name, target.mode, target.reference_column);
    EXECUTE format('CREATE TRIGGER rockdev_active_client_truncate_guard BEFORE TRUNCATE ON rockdev.%I '
      || 'FOR EACH STATEMENT EXECUTE FUNCTION rockdev.guard_active_client_truncate()', target.table_name);
  END LOOP;
END;
$guards$;

CREATE TRIGGER rockdev_active_client_retirements_immutable BEFORE UPDATE OR DELETE ON rockdev.active_client_retirements
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER rockdev_active_client_retirements_reject_truncate BEFORE TRUNCATE ON rockdev.active_client_retirements
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

-- Staging can contain the two <=8 GiB sources and the <=16 GiB bundle at once.
-- Preserve the applied migration and all existing evidence while widening only
-- this bounded ledger inventory; portable artifact limits stay unchanged.
ALTER TABLE rockdev.map_pack_retention_evidence_v2
  DROP CONSTRAINT map_pack_retention_evidence_v2_byte_size_check,
  ADD CONSTRAINT map_pack_retention_evidence_v2_byte_size_check CHECK (
    byte_size >= 0 AND byte_size <= CASE WHEN object_kind = 'STAGING' THEN 34359738368 ELSE 17179869184 END
  );

REVOKE ALL ON FUNCTION rockdev.is_legacy_drawpile_aggregate(uuid), rockdev.active_client_retirement_readiness(),
  rockdev.activate_active_client_retirement(uuid,uuid,text,jsonb), rockdev.guard_active_client_write(),
  rockdev.guard_active_client_truncate(), rockdev.protect_active_client_retirement_fence() FROM PUBLIC;
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rockdev_operator') THEN
    GRANT SELECT ON rockdev.active_client_retirements TO rockdev_operator;
    GRANT EXECUTE ON FUNCTION rockdev.active_client_retirement_readiness(),
      rockdev.activate_active_client_retirement(uuid,uuid,text,jsonb) TO rockdev_operator;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT ON rockdev.active_client_retirements TO rockdev_api;
    GRANT EXECUTE ON FUNCTION rockdev.active_client_retirement_readiness() TO rockdev_api;
  END IF;
END;
$grants$;
