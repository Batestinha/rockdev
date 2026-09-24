-- Apply only after the frozen v5 publisher has no uncertain in-flight work,
-- current state is VERIFIED in v6, and every unresolved v5 intent has a
-- supersession receipt. The migration refuses an incomplete cutover.
DO $gate$ DECLARE active_project text; BEGIN
  SELECT route.project_id INTO active_project FROM rockdev.current_field_project_route route
    JOIN rockdev.mergin_projects project ON project.id=route.project_id
    WHERE route.accepts_new_work AND project.enabled AND project.field_schema_version='rockdev-field-v5'
    ORDER BY route.occurred_at DESC,route.id DESC LIMIT 1;
  IF EXISTS(SELECT 1 FROM rockdev.development_place_containers place
      WHERE place.tombstoned_at IS NULL AND place.lifecycle<>'ARCHIVED'
        AND NOT EXISTS(SELECT 1 FROM rockdev.service_projection_ledger_v6 ledger
          WHERE ledger.target_project_id=active_project AND ledger.record_kind='PLACE'
            AND ledger.record_id=place.id AND ledger.aggregate_revision=place.aggregate_revision
            AND ledger.state='VERIFIED'))
    OR EXISTS(SELECT 1 FROM rockdev.boulders boulder
      WHERE boulder.place_epoch=2 AND boulder.tombstoned_at IS NULL AND boulder.archived_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM rockdev.service_projection_ledger_v6 ledger
          WHERE ledger.target_project_id=active_project AND ledger.record_kind='PLACE'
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
          WHERE ledger.target_project_id=active_project AND ledger.record_kind='PROBLEM'
            AND ledger.record_id=line.id AND ledger.aggregate_revision=line.metadata_revision
            AND ledger.state='VERIFIED')) THEN
    RAISE EXCEPTION 'current Rockdev subjects lack verified v6 projection coverage';
  END IF;
  IF EXISTS(SELECT 1 FROM rockdev.subject_projection_work_v5 work
    LEFT JOIN rockdev.subject_projection_supersession_receipts_v6 receipt
      ON receipt.intent_id=work.intent_id
    WHERE work.status<>'APPLIED' AND receipt.intent_id IS NULL) THEN
    RAISE EXCEPTION 'unresolved v5 projection work prevents assignment removal';
  END IF;
  IF EXISTS(SELECT 1 FROM rockdev.subject_projection_work_v5
    WHERE status IN ('PUBLISHING','MERGIN_COMMITTED')) THEN
    RAISE EXCEPTION 'in-flight v5 projection work prevents assignment removal';
  END IF;
  IF EXISTS(SELECT 1 FROM rockdev.offline_sync_batches
    WHERE stage IN ('PUBLISHING','MERGIN_COMMITTED','INTAKING')) THEN
    RAISE EXCEPTION 'in-flight legacy offline batch prevents assignment removal';
  END IF;
  IF EXISTS(SELECT 1 FROM rockdev.current_place_mergin_command_status
    WHERE status NOT IN ('applied','quarantined','failed')) THEN
    RAISE EXCEPTION 'unresolved human Mergin command prevents assignment removal';
  END IF;
END $gate$;

DROP TRIGGER IF EXISTS rockdev_container_field_projection_enqueue ON rockdev.development_place_containers;
DROP TRIGGER IF EXISTS rockdev_boulder_field_projection_enqueue ON rockdev.boulders;
DROP TRIGGER IF EXISTS topo_line_field_projection_v5 ON rockdev.topo_lines;

ALTER TABLE rockdev.place_geometry_previews DROP COLUMN assignment_ids;
DELETE FROM rockdev.audit_events WHERE action IN
  ('rockdev.place_assignment.created','rockdev.place_assignment.revoked')
  AND target_type='rockdev.place_assignment';
DELETE FROM rockdev.outbox WHERE topic IN
  ('rockdev.place_assignment.created','rockdev.place_assignment.revoked');
DROP TABLE rockdev.field_assignments;
DROP TABLE rockdev.place_field_assignments_v2;
DROP FUNCTION rockdev.protect_field_assignment();
DROP FUNCTION rockdev.protect_place_field_assignment_v2();
