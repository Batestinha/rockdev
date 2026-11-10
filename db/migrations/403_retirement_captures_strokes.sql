-- Save a drawing's strokes before its Drawpile session is retired (user decision 2026-11-10).
--
-- Retirement (399) closes the session through the Drawpile admin API, which removes the session's files.
-- Rockdev stores no stroke geometry, so afterwards a drawing's strokes survive only in a stored revision's raw
-- recording (RAW_DPREC in the export store; its retention keeps each drawing's latest revision, platform #67).
-- Until 2026-11-10, 277 of 305 retired drawings had no stored revision and kept only their published PNG.
--
-- A session is now retired only after a revision whose cut was requested after the drawing's last stroke:
-- the last time a person held its editor, or the last Drawpile command that drew on it (route layers,
-- contribution replays). Revisions requested before 2026-11-10 04:38 UTC do not count: the export store's
-- daily retention had already removed their raw recordings. When the capture is missing, the claim requests
-- one revision (an ordinary drawing.revision.reconcile, which the revision worker renders for archived
-- drawings too) and the retirement waits. A capture that ended without a revision blocks the retirement as
-- FINAL_REVISION_FAILED: it waits instead of deleting strokes or re-requesting forever.

-- The latest moment anything could have drawn on the drawing.
CREATE FUNCTION rockdev.drawpile_retirement_last_stroke(target_document uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT greatest(
    (SELECT max(greatest(lease.acquired_at, lease.connected_at, lease.released_at))
       FROM rockdev.topo_editor_leases lease WHERE lease.drawing_document_id = target_document),
    (SELECT max(command.delivered_at) FROM rockdev.outbox command
       WHERE command.topic IN ('drawpile.route_layer.create','drawpile.route_layer.rename','drawpile.topo_contribution.replay')
         AND rockdev.outbox_drawpile_document(command.aggregate_id, command.payload) = target_document))
$$;
REVOKE ALL ON FUNCTION rockdev.drawpile_retirement_last_stroke(uuid) FROM PUBLIC;

-- A stored revision was requested after the last stroke (and after the store kept raw recordings).
CREATE FUNCTION rockdev.drawpile_retirement_strokes_captured(target_document uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (SELECT 1 FROM rockdev.drawing_revisions revision
    WHERE revision.drawing_document_id = target_document
      AND revision.requested_at >= greatest(timestamptz '2026-11-10 04:38:00+00',
        rockdev.drawpile_retirement_last_stroke(target_document)))
$$;
REVOKE ALL ON FUNCTION rockdev.drawpile_retirement_strokes_captured(uuid) FROM PUBLIC;

-- A capture request ended (delivered or settled) without producing a counting revision.
CREATE FUNCTION rockdev.drawpile_retirement_capture_failed(target_document uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (SELECT 1 FROM rockdev.outbox capture
    WHERE capture.topic = 'drawing.revision.reconcile' AND capture.aggregate_id = target_document
      AND capture.payload ->> 'idempotencyKey' LIKE 'retirement-capture:%'
      AND (capture.delivered_at IS NOT NULL OR capture.settled_at IS NOT NULL)
      AND coalesce(capture.settled_at, capture.delivered_at)
        >= greatest(timestamptz '2026-11-10 04:38:00+00', rockdev.drawpile_retirement_last_stroke(target_document)))
$$;
REVOKE ALL ON FUNCTION rockdev.drawpile_retirement_capture_failed(uuid) FROM PUBLIC;

-- Queue the capture revision once: nothing is queued while a revision request is pending.
CREATE FUNCTION rockdev.request_drawpile_retirement_capture(target_document uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE requested integer;
BEGIN
  IF EXISTS (SELECT 1 FROM rockdev.outbox pending WHERE pending.topic = 'drawing.revision.reconcile'
             AND pending.aggregate_id = target_document AND pending.delivered_at IS NULL AND pending.settled_at IS NULL)
  THEN RETURN false; END IF;
  SELECT count(*) INTO requested FROM rockdev.outbox capture
    WHERE capture.topic = 'drawing.revision.reconcile' AND capture.aggregate_id = target_document
      AND capture.payload ->> 'idempotencyKey' LIKE 'retirement-capture:%';
  INSERT INTO rockdev.outbox(topic, aggregate_id, payload)
  SELECT 'drawing.revision.reconcile', document.id, jsonb_build_object('drawingDocumentId', document.id,
      'requestedBy', document.started_by, 'reason', 'LIFECYCLE_CHANGED',
      'idempotencyKey', 'retirement-capture:' || document.id || ':' || (requested + 1))
    FROM rockdev.drawing_documents document WHERE document.id = target_document;
  INSERT INTO rockdev.audit_events(actor_service, action, target_type, target_id, detail)
  VALUES ('drawpile-session-retirement', 'rockdev.drawpile.retirement_capture_requested', 'rockdev.drawing_document',
    target_document::text, jsonb_build_object('capture', requested + 1));
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION rockdev.request_drawpile_retirement_capture(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION rockdev.drawpile_session_retirement_status(target_document uuid)
RETURNS TABLE(drawing_document_id uuid, drawpile_session_ulid text, archive_reason text,
  archived_since timestamptz, blocked_reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT document.id, document.drawpile_session_ulid, reason.archive_reason, reason.archived_since,
    CASE
      WHEN reason.archive_reason IS NULL THEN 'PHOTO_ACTIVE'
      -- An archived topo on a listed photo can be restored by its author for a while.
      WHEN reason.archive_reason = 'DRAWING_ARCHIVED'
           AND coalesce(document.archived_at, '-infinity') > clock_timestamp() - interval '7 days'
        THEN 'RESTORE_WINDOW'
      WHEN document.export_freeze_state::text <> 'EDITABLE' THEN 'EXPORT_FROZEN'
      WHEN EXISTS (SELECT 1 FROM rockdev.drawing_export_jobs job
                   WHERE job.drawing_document_id = document.id
                     AND job.state::text IN ('QUEUED','RUNNING','VERIFYING')) THEN 'EXPORT_PENDING'
      WHEN EXISTS (SELECT 1 FROM rockdev.outbox pending
                   WHERE pending.topic = 'drawing.revision.reconcile'
                     AND pending.aggregate_id = document.id AND pending.delivered_at IS NULL
                     AND pending.settled_at IS NULL)
        OR EXISTS (SELECT 1 FROM rockdev.drawing_revision_attempts attempt
                   WHERE attempt.drawing_document_id = document.id AND attempt.state = 'PROCESSING')
        THEN 'REVISION_UNDELIVERED'
      WHEN EXISTS (SELECT 1 FROM rockdev.outbox pending
                   LEFT JOIN rockdev.drawpile_command_controls control
                     ON control.idempotency_key = pending.payload ->> 'idempotencyKey'
                   WHERE pending.topic LIKE 'drawpile.%' AND pending.delivered_at IS NULL
                     AND pending.payload ->> 'drawingDocumentId' = document.id::text
                     AND NOT coalesce(control.terminal, false)) THEN 'COMMAND_IN_FLIGHT'
      WHEN EXISTS (SELECT 1 FROM rockdev.topo_editor_leases lease
                   WHERE lease.drawing_document_id = document.id AND lease.released_at IS NULL)
        THEN 'EDITOR_CONNECTED'
      WHEN EXISTS (SELECT 1 FROM rockdev.photo_replacements replacement
                   WHERE (replacement.source_photo_id = document.photo_id
                          OR replacement.candidate_drawing_id = document.id)
                     AND replacement.state NOT IN ('COMPLETED','CANCELLED')) THEN 'REPLACEMENT_IN_PROGRESS'
      -- Retirement deletes the session, and Rockdev keeps no stroke geometry: the drawing's strokes survive
      -- only in a stored revision's raw recording. So a session is retired only once a revision cut after its
      -- last stroke exists (403).
      WHEN NOT rockdev.drawpile_retirement_strokes_captured(document.id)
           AND rockdev.drawpile_retirement_capture_failed(document.id) THEN 'FINAL_REVISION_FAILED'
      WHEN NOT rockdev.drawpile_retirement_strokes_captured(document.id) THEN 'FINAL_REVISION_PENDING'
      ELSE NULL
    END
  FROM rockdev.drawing_documents document
  JOIN rockdev.protected_photos photo ON photo.id = document.photo_id
  JOIN rockdev.photo_submissions submission ON submission.id = photo.submission_id
  CROSS JOIN LATERAL (SELECT
    CASE
      WHEN submission.archived_at IS NOT NULL THEN 'PHOTO_SUBMISSION_ARCHIVED'
      WHEN photo.deleted_at IS NOT NULL THEN 'PHOTO_DELETED'
      WHEN photo.publication_state = 'CANCELLED_REPLACEMENT' THEN 'PHOTO_REPLACEMENT_CANCELLED'
      WHEN document.archived_at IS NOT NULL OR document.state = 'ARCHIVED' THEN 'DRAWING_ARCHIVED'
    END AS archive_reason,
    coalesce(submission.archived_at, photo.deleted_at, document.archived_at) AS archived_since) reason
  WHERE document.id = target_document AND document.drawpile_session_ulid IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION rockdev.claim_next_drawpile_session_retirement(
  worker_instance_id text, recovery_after_seconds integer, minimum_interval_seconds integer,
  maximum_attempts integer, retry_base_seconds integer, retry_max_seconds integer)
RETURNS TABLE(retirement_id uuid, drawing_document_id uuid, drawpile_session_ulid text,
  idempotency_key text, payload jsonb, payload_sha256 text, attempt integer, claim_token uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
DECLARE candidate rockdev.drawpile_session_retirements%ROWTYPE; status record; token uuid;
BEGIN
  IF worker_instance_id IS NULL OR worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
     OR recovery_after_seconds NOT BETWEEN 30 AND 86400 OR minimum_interval_seconds NOT BETWEEN 0 AND 3600
     OR maximum_attempts NOT BETWEEN 1 AND 20 OR retry_base_seconds NOT BETWEEN 1 AND 86400
     OR retry_max_seconds NOT BETWEEN retry_base_seconds AND 604800 THEN
    RAISE EXCEPTION 'invalid Drawpile session retirement claim policy';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:drawpile-session-retirement', 0));
  -- A claim whose worker vanished is retried; DELETE of an absent session is a success.
  UPDATE rockdev.drawpile_session_retirements stale
    SET state = 'PENDING', claim_token = NULL, last_error = 'claim_recovered',
        next_attempt_at = clock_timestamp()
    WHERE stale.state = 'CLAIMED'
      AND stale.claimed_at <= clock_timestamp() - make_interval(secs => recovery_after_seconds);
  IF EXISTS (SELECT 1 FROM rockdev.drawpile_session_retirements busy WHERE busy.state = 'CLAIMED')
     OR EXISTS (SELECT 1 FROM rockdev.drawpile_session_retirements recent
                WHERE recent.claimed_at > clock_timestamp() - make_interval(secs => minimum_interval_seconds)) THEN
    RETURN;
  END IF;
  FOR candidate IN
    SELECT * FROM rockdev.drawpile_session_retirements due
    WHERE due.state = 'PENDING' AND due.next_attempt_at <= clock_timestamp()
    ORDER BY due.next_attempt_at, due.created_at
    LIMIT 25 FOR UPDATE SKIP LOCKED
  LOOP
    -- Never wait on the drawing row while holding the retirement row: a restore
    -- locks them in the other order. A busy drawing is simply tried next cycle.
    PERFORM 1 FROM rockdev.drawing_documents document WHERE document.id = candidate.drawing_document_id
      FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;
    SELECT * INTO status FROM rockdev.drawpile_session_retirement_status(candidate.drawing_document_id);
    IF status.drawing_document_id IS NULL OR status.archive_reason IS NULL THEN
      UPDATE rockdev.drawpile_session_retirements SET state = 'CANCELLED', cancelled_at = clock_timestamp(),
        last_blocker = 'PHOTO_ACTIVE' WHERE id = candidate.id;
    ELSIF status.drawpile_session_ulid IS DISTINCT FROM candidate.drawpile_session_ulid THEN
      UPDATE rockdev.drawpile_session_retirements SET state = 'FAILED', last_error = 'session_identity_changed'
        WHERE id = candidate.id;
    ELSIF status.blocked_reason IS NOT NULL THEN
      IF status.blocked_reason = 'FINAL_REVISION_PENDING' THEN
        PERFORM rockdev.request_drawpile_retirement_capture(candidate.drawing_document_id);
      END IF;
      UPDATE rockdev.drawpile_session_retirements SET deferrals = deferrals + 1,
        last_blocker = status.blocked_reason,
        next_attempt_at = clock_timestamp() + make_interval(secs =>
          least(21600, 60 * power(2, least(candidate.deferrals, 8))))
        WHERE id = candidate.id;
    ELSIF candidate.attempt >= maximum_attempts THEN
      UPDATE rockdev.drawpile_session_retirements SET state = 'FAILED',
        last_error = coalesce(last_error, 'attempts_exhausted') WHERE id = candidate.id;
    ELSE
      token := gen_random_uuid();
      UPDATE rockdev.drawpile_session_retirements claimed SET state = 'CLAIMED', claim_token = token,
        attempt = claimed.attempt + 1, max_attempts = maximum_attempts, claimed_by = worker_instance_id,
        claimed_at = clock_timestamp(), last_blocker = NULL, archive_reason = status.archive_reason
        WHERE claimed.id = candidate.id;
      RETURN QUERY SELECT candidate.id, candidate.drawing_document_id, candidate.drawpile_session_ulid,
        candidate.idempotency_key, candidate.payload, candidate.payload_sha256, candidate.attempt + 1, token;
      RETURN;
    END IF;
  END LOOP;
END $$;
