-- Admit the v5 route after verified v6 coverage and explicit old-work receipts.
-- The prior v5 APPLIED gate cannot represent a service-authored cutover.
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
    EXISTS(SELECT 1 FROM rockdev.development_place_containers place
      WHERE place.tombstoned_at IS NULL AND place.lifecycle<>'ARCHIVED'
        AND NOT EXISTS(SELECT 1 FROM rockdev.service_projection_ledger_v6 ledger
          WHERE ledger.target_project_id=p_project_id AND ledger.record_kind='PLACE'
            AND ledger.record_id=place.id AND ledger.aggregate_revision=place.aggregate_revision
            AND ledger.state='VERIFIED'))
    OR EXISTS(SELECT 1 FROM rockdev.boulders boulder
      WHERE boulder.place_epoch=2 AND boulder.tombstoned_at IS NULL AND boulder.archived_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM rockdev.service_projection_ledger_v6 ledger
          WHERE ledger.target_project_id=p_project_id AND ledger.record_kind='PLACE'
            AND ledger.record_id=boulder.id AND ledger.aggregate_revision=boulder.aggregate_revision
            AND ledger.state='VERIFIED'))
    OR EXISTS(SELECT 1 FROM rockdev.topo_lines line
      JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
      JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
      JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
      JOIN rockdev.boulders boulder ON boulder.id=submission.boulder_id
      WHERE line.state='ACTIVE' AND line.archived_at IS NULL
        AND document.state IN ('PENDING_PROVISION','ACTIVE') AND photo.deleted_at IS NULL
        AND boulder.tombstoned_at IS NULL AND boulder.archived_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM rockdev.service_projection_ledger_v6 ledger
          WHERE ledger.target_project_id=p_project_id AND ledger.record_kind='PROBLEM'
            AND ledger.record_id=line.id AND ledger.aggregate_revision=line.metadata_revision
            AND ledger.state='VERIFIED'))
    OR EXISTS(SELECT 1 FROM rockdev.subject_projection_work_v5 work
      LEFT JOIN rockdev.subject_projection_supersession_receipts_v6 receipt
        ON receipt.intent_id=work.intent_id
      WHERE work.status<>'APPLIED' AND receipt.intent_id IS NULL)
    OR EXISTS(SELECT 1 FROM rockdev.subject_projection_work_v5
      WHERE status IN ('PUBLISHING','MERGIN_COMMITTED'))
  ) THEN RAISE EXCEPTION 'field-v5 v6 coverage or old-work supersession is incomplete'; END IF;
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
