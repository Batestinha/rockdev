-- Current field execution only. Deployed history and immutable receipts remain intact.
-- Apply with API ingress and workers stopped, after all old devices have synced.
LOCK TABLE rockdev.mergin_projects,rockdev.offline_sync_batches,rockdev.field_projection_work,
  rockdev.place_mergin_commands,rockdev.place_mergin_command_events,rockdev.intake_batches,
  rockdev.mergin_poll_attempts,rockdev.mergin_attachment_imports,rockdev.field_project_route_events IN EXCLUSIVE MODE NOWAIT;
CREATE FUNCTION rockdev.workflow_map_cutover_readiness()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,rockdev AS $$
 SELECT jsonb_build_object(
  'enabledRetiredProjects',(SELECT count(*) FROM rockdev.mergin_projects WHERE enabled AND field_schema_version<>'rockdev-field-v3'),
  'acceptingRetiredRoutes',(SELECT count(*) FROM rockdev.current_field_project_route WHERE accepts_new_work AND field_schema_version<>'rockdev-field-v3'),
  'pendingRetiredBatches',(SELECT count(*) FROM rockdev.offline_sync_batches WHERE sync_schema_version<>4 AND submission_state<>'CANCELLED' AND stage NOT IN ('APPLIED','QUARANTINED','FAILED')),
  'pendingRetiredIntake',(SELECT count(*) FROM rockdev.intake_batches WHERE field_schema_version<>'rockdev-field-v3' AND finalized_at IS NULL),
  'pendingRetiredPolls',(SELECT count(*) FROM rockdev.mergin_poll_attempts a JOIN rockdev.mergin_projects p ON p.id=a.project_id WHERE p.field_schema_version<>'rockdev-field-v3' AND a.finalized_at IS NULL),
  'pendingRetiredAttachments',(SELECT count(*) FROM rockdev.mergin_attachment_imports a JOIN rockdev.mergin_projects p ON p.id=a.local_project_id WHERE p.field_schema_version<>'rockdev-field-v3' AND a.state NOT IN ('COMPLETED','QUARANTINED')),
  'pendingRetiredProjection',(SELECT count(*) FROM rockdev.field_projection_work w JOIN rockdev.field_projection_intents i ON i.id=w.intent_id WHERE i.field_schema_version<>'rockdev-field-v3' AND w.status NOT IN ('APPLIED','BLOCKED')),
  'pendingRetiredCommands',(SELECT count(*) FROM rockdev.place_mergin_commands c JOIN rockdev.current_place_mergin_command_status s ON s.command_id=c.id WHERE c.field_schema_version<>'rockdev-field-v3' AND s.status IN ('queued','publishing','committed'))
 );
$$;
REVOKE ALL ON FUNCTION rockdev.workflow_map_cutover_readiness() FROM PUBLIC;
DO $$ DECLARE facts jsonb; BEGIN
 facts:=rockdev.workflow_map_cutover_readiness();
 IF EXISTS(SELECT 1 FROM jsonb_each_text(facts) f WHERE f.value::bigint<>0) THEN
   RAISE EXCEPTION 'Drain retired field work and close old routes before workflow/map cutover: %',facts;
 END IF;
END $$;

CREATE OR REPLACE FUNCTION rockdev.active_client_retirement_readiness()
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, rockdev AS $$
  SELECT jsonb_build_object(
    'hierarchyEpoch2', EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch = 2),
    'detectorEpoch1Retired', EXISTS (SELECT 1 FROM rockdev.legacy_detector_epoch_retirements WHERE candidate_epoch = 1),
    'fieldV3Accepting', EXISTS (
      SELECT 1 FROM rockdev.current_field_project_route AS route
      JOIN rockdev.mergin_projects AS project ON project.id = route.project_id
      JOIN rockdev.field_projection_targets AS target ON target.project_id = project.id
      WHERE route.field_schema_version = 'rockdev-field-v3' AND route.accepts_new_work
        AND project.field_schema_version = 'rockdev-field-v3' AND project.enabled
        AND project.last_reconciled_version >= 0
    ),
    'retiredFieldsRejected', NOT EXISTS (
      SELECT 1 FROM rockdev.current_field_project_route
      WHERE field_schema_version <> 'rockdev-field-v3' AND accepts_new_work
    ) AND NOT EXISTS (
      SELECT 1 FROM rockdev.mergin_projects WHERE field_schema_version <> 'rockdev-field-v3' AND enabled
    ),
    'pendingLegacyOffline', (
      SELECT count(*) FROM rockdev.offline_sync_batches
      WHERE sync_schema_version <> 4 AND submission_state <> 'CANCELLED'
        AND stage NOT IN ('APPLIED', 'QUARANTINED', 'FAILED')
    ),
    'pendingLegacyMergin', (
      SELECT count(*) FROM rockdev.intake_batches WHERE field_schema_version <> 'rockdev-field-v3' AND finalized_at IS NULL
    ) + (
      SELECT count(*) FROM rockdev.mergin_poll_attempts AS attempt
      JOIN rockdev.mergin_projects AS project ON project.id = attempt.project_id
      WHERE project.field_schema_version <> 'rockdev-field-v3' AND attempt.finalized_at IS NULL
    ) + (
      SELECT count(*) FROM rockdev.mergin_attachment_imports AS work
      JOIN rockdev.mergin_projects AS project ON project.id = work.local_project_id
      WHERE project.field_schema_version <> 'rockdev-field-v3' AND work.state NOT IN ('COMPLETED', 'QUARANTINED')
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


CREATE OR REPLACE FUNCTION rockdev.activate_active_client_retirement(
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
    'backupManifestSha256', 'drainedWorkEvidenceSha256', 'acceptedFieldV3EvidenceSha256',
    'rejectedRetiredFieldsEvidenceSha256', 'releaseManifestSha256'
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
  IF NOT inventory @> '{"hierarchyEpoch2":true,"detectorEpoch1Retired":true,"fieldV3Accepting":true,
    "retiredFieldsRejected":true,"pendingLegacyOffline":0,"pendingLegacyMergin":0,"pendingLegacyMapPacks":0,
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


CREATE OR REPLACE FUNCTION rockdev.guard_active_client_write()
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
        WHEN 'FIELD_SCHEMA' THEN retired := coalesce(item->>'field_schema_version','') <> 'rockdev-field-v3';
        WHEN 'PROJECT' THEN
          SELECT project.field_schema_version <> 'rockdev-field-v3' INTO retired
          FROM rockdev.mergin_projects AS project WHERE project.id = item->>TG_ARGV[1];
        WHEN 'SYNC' THEN retired := coalesce(item->>'sync_schema_version','') <> '4';
        WHEN 'BATCH' THEN
          SELECT batch.sync_schema_version <> 4 INTO retired FROM rockdev.offline_sync_batches AS batch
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

REVOKE ALL ON FUNCTION rockdev.guard_active_client_write() FROM PUBLIC;

DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
  GRANT EXECUTE ON FUNCTION rockdev.workflow_map_cutover_readiness() TO rockdev_operator;
 END IF;
END $$;
