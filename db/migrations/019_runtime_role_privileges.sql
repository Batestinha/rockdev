-- Runtime roles are created by the containerized role bootstrap before this
-- migration runs. Conditional grants keep schema-only tooling deterministic
-- without weakening the production role boundary.

DO $grant_rockdev_api$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT USAGE ON SCHEMA rockdev TO rockdev_api;
    GRANT SELECT ON ALL TABLES IN SCHEMA rockdev TO rockdev_api;
    GRANT INSERT, UPDATE ON TABLE
      rockdev.audit_events,
      rockdev.outbox,
      rockdev.development_sites,
      rockdev.site_actions,
      rockdev.site_state_events,
      rockdev.scouting_visits,
      rockdev.boulders,
      rockdev.boulder_actions,
      rockdev.photo_upload_intents,
      rockdev.media_blobs,
      rockdev.photo_submissions,
      rockdev.protected_photos,
      rockdev.drawing_documents,
      rockdev.topo_lines,
      rockdev.promotion_snapshots,
      rockdev.promotion_snapshot_blobs,
      rockdev.promotion_snapshot_exports,
      rockdev.promotion_state_events,
      rockdev.catalog_submissions
    TO rockdev_api;
    GRANT USAGE, SELECT ON SEQUENCE
      rockdev.audit_events_id_seq,
      rockdev.outbox_id_seq,
      rockdev.promotion_state_events_id_seq,
      rockdev.drawpile_session_alias_sequence
    TO rockdev_api;
    GRANT EXECUTE ON FUNCTION
      rockdev.start_topo(uuid,uuid,text),
      rockdev.media_blob_is_purgeable(uuid),
      rockdev.schedule_media_blob_purge(uuid,uuid,text,interval),
      rockdev.export_bundle_is_promotion_usable(uuid)
    TO rockdev_api;
  END IF;
END;
$grant_rockdev_api$;

DO $grant_rockdev_mergin_worker$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_mergin_worker'
  ) THEN
    GRANT USAGE ON SCHEMA rockdev TO rockdev_mergin_worker;
    GRANT SELECT ON TABLE
      rockdev.mergin_projects,
      rockdev.mergin_poll_attempts,
      rockdev.mergin_project_memberships,
      rockdev.mergin_account_projections,
      rockdev.intake_batches,
      rockdev.areas,
      rockdev.development_sites,
      rockdev.site_state_events,
      rockdev.scouting_visits,
      rockdev.boulders,
      rockdev.photo_submissions,
      rockdev.protected_photos,
      rockdev.media_blobs,
      rockdev.accepted_events,
      rockdev.quarantined_changes,
      rockdev.audit_events,
      rockdev.outbox
    TO rockdev_mergin_worker;
    GRANT INSERT, UPDATE ON TABLE
      rockdev.mergin_poll_attempts,
      rockdev.intake_batches,
      rockdev.areas,
      rockdev.development_sites,
      rockdev.site_state_events,
      rockdev.scouting_visits,
      rockdev.boulders,
      rockdev.photo_submissions,
      rockdev.accepted_events,
      rockdev.quarantined_changes,
      rockdev.audit_events,
      rockdev.outbox
    TO rockdev_mergin_worker;
    GRANT USAGE, SELECT ON SEQUENCE
      rockdev.accepted_events_id_seq,
      rockdev.audit_events_id_seq,
      rockdev.outbox_id_seq
    TO rockdev_mergin_worker;
    GRANT EXECUTE ON FUNCTION
      rockdev.enqueue_mergin_attachment_import(uuid,uuid,bigint)
    TO rockdev_mergin_worker;
  END IF;
END;
$grant_rockdev_mergin_worker$;
