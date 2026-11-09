-- Retire the live Drawpile session of an archived photo drawing.
--
-- Every provisioned drawing keeps one persistent session on the Drawpile server,
-- and the server holds a bounded number of them (2026-11-09: the 1,024 cap was
-- reached and every new photo's provisioning failed). A drawing whose photo or
-- topo is archived no longer needs its live session once every revision of it
-- is delivered. The drawpile.document.retire command closes that session
-- through the server's web-admin API, which also removes the session's files.
--
-- Nothing in the drawing history changes: drawing_documents, topo_lines,
-- contributions, revisions, recordings and receipts stay as they are. This
-- table records which session was retired, when and with which receipt, so a
-- session is retired once and the live-session count stays honest.

CREATE TABLE rockdev.drawpile_session_retirements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drawing_document_id uuid NOT NULL UNIQUE REFERENCES rockdev.drawing_documents(id) ON DELETE RESTRICT,
  drawpile_session_ulid text NOT NULL UNIQUE CHECK (drawpile_session_ulid ~ '^[0-7][0-9a-hjkmnp-tv-z]{25}$'),
  idempotency_key text NOT NULL UNIQUE,
  payload jsonb NOT NULL,
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[a-f0-9]{64}$'),
  archive_reason text NOT NULL CHECK (archive_reason IN
    ('PHOTO_SUBMISSION_ARCHIVED','PHOTO_DELETED','PHOTO_REPLACEMENT_CANCELLED','DRAWING_ARCHIVED')),
  origin text NOT NULL CHECK (origin IN ('ARCHIVAL','BACKLOG_CLEANUP')),
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','CLAIMED','RETIRED','CANCELLED','FAILED')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt BETWEEN 0 AND 20),
  max_attempts integer NOT NULL DEFAULT 8 CHECK (max_attempts BETWEEN 1 AND 20),
  deferrals integer NOT NULL DEFAULT 0 CHECK (deferrals >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  claim_token uuid,
  claimed_by text,
  claimed_at timestamptz,
  last_blocker text,
  last_error text,
  session_present boolean,
  receipt jsonb,
  receipt_sha256 text CHECK (receipt_sha256 IS NULL OR receipt_sha256 ~ '^[a-f0-9]{64}$'),
  retired_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (idempotency_key = 'drawpile-retire:' || drawing_document_id::text),
  CHECK (payload = jsonb_build_object('drawingDocumentId', drawing_document_id,
    'drawpileSessionUlid', drawpile_session_ulid, 'idempotencyKey', idempotency_key)),
  CHECK ((state = 'CLAIMED') = (claim_token IS NOT NULL)),
  CHECK ((state = 'RETIRED') = (retired_at IS NOT NULL AND receipt IS NOT NULL
    AND receipt_sha256 IS NOT NULL AND session_present IS NOT NULL)),
  CHECK ((state = 'CANCELLED') = (cancelled_at IS NOT NULL))
);
CREATE INDEX drawpile_session_retirements_due
  ON rockdev.drawpile_session_retirements(next_attempt_at, created_at) WHERE state = 'PENDING';

-- A retired session is final: the receipt and identity never change and the
-- row is never removed (the history of which session went when).
CREATE FUNCTION rockdev.protect_drawpile_session_retirement() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'Drawpile session retirements cannot be deleted';
  END IF;
  IF OLD.state = 'RETIRED'
     OR NEW.drawing_document_id IS DISTINCT FROM OLD.drawing_document_id
     OR NEW.drawpile_session_ulid IS DISTINCT FROM OLD.drawpile_session_ulid
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW.payload_sha256 IS DISTINCT FROM OLD.payload_sha256 THEN
    RAISE EXCEPTION 'Drawpile session retirement identity and receipts are immutable';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER drawpile_session_retirements_guard
  BEFORE UPDATE OR DELETE ON rockdev.drawpile_session_retirements
  FOR EACH ROW EXECUTE FUNCTION rockdev.protect_drawpile_session_retirement();
CREATE TRIGGER drawpile_session_retirements_no_truncate
  BEFORE TRUNCATE ON rockdev.drawpile_session_retirements
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.protect_drawpile_session_retirement();

-- The single eligibility rule. archive_reason is NULL while the drawing's photo
-- is in use: a photo being redrawn as a replacement (PENDING_REPLACEMENT) is
-- working media, not archived. Moving a photo to another boulder changes none of
-- these columns and never makes a drawing retirable. blocked_reason names
-- anything that must finish first; NULL means the session may be retired now.
CREATE FUNCTION rockdev.drawpile_session_retirement_status(target_document uuid)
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
                     AND pending.aggregate_id = document.id AND pending.delivered_at IS NULL)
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
REVOKE ALL ON FUNCTION rockdev.drawpile_session_retirement_status(uuid) FROM PUBLIC;

-- Record (or re-open a cancelled) retirement for an archived drawing.
CREATE FUNCTION rockdev.enqueue_drawpile_session_retirement(target_document uuid, target_origin text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE status record; key text; body jsonb; changed integer;
BEGIN
  SELECT * INTO status FROM rockdev.drawpile_session_retirement_status(target_document);
  IF status.drawing_document_id IS NULL OR status.archive_reason IS NULL THEN RETURN false; END IF;
  key := 'drawpile-retire:' || target_document::text;
  body := jsonb_build_object('drawingDocumentId', target_document,
    'drawpileSessionUlid', status.drawpile_session_ulid, 'idempotencyKey', key);
  INSERT INTO rockdev.drawpile_session_retirements(drawing_document_id, drawpile_session_ulid,
    idempotency_key, payload, payload_sha256, archive_reason, origin)
  VALUES (target_document, status.drawpile_session_ulid, key, body,
    encode(public.digest(convert_to(body::text, 'UTF8'), 'sha256'), 'hex'),
    status.archive_reason, target_origin)
  ON CONFLICT ON CONSTRAINT drawpile_session_retirements_drawing_document_id_key DO UPDATE
    SET state = 'PENDING', cancelled_at = NULL, archive_reason = EXCLUDED.archive_reason,
        next_attempt_at = clock_timestamp(), last_blocker = NULL
    WHERE rockdev.drawpile_session_retirements.state = 'CANCELLED';
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed > 0 THEN PERFORM pg_catalog.pg_notify('rockdev_drawpile_work', ''); END IF;
  RETURN changed > 0;
END $$;
REVOKE ALL ON FUNCTION rockdev.enqueue_drawpile_session_retirement(uuid, text) FROM PUBLIC;

-- Archival issues the retirement. Only these transitions do: a submission or
-- photo becoming archived/deleted/cancelled, a drawing becoming archived, or an
-- archived drawing gaining its session. Any other update (boulder_id, titles,
-- numbering, ...) is ignored by the WHEN clauses.
CREATE FUNCTION rockdev.issue_drawpile_session_retirement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE target uuid;
BEGIN
  IF TG_TABLE_NAME = 'drawing_documents' THEN
    PERFORM rockdev.enqueue_drawpile_session_retirement(NEW.id, 'ARCHIVAL');
  ELSIF TG_TABLE_NAME = 'protected_photos' THEN
    FOR target IN SELECT document.id FROM rockdev.drawing_documents document
                  WHERE document.photo_id = NEW.id LOOP
      PERFORM rockdev.enqueue_drawpile_session_retirement(target, 'ARCHIVAL');
    END LOOP;
  ELSE
    FOR target IN SELECT document.id FROM rockdev.protected_photos photo
                  JOIN rockdev.drawing_documents document ON document.photo_id = photo.id
                  WHERE photo.submission_id = NEW.id LOOP
      PERFORM rockdev.enqueue_drawpile_session_retirement(target, 'ARCHIVAL');
    END LOOP;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION rockdev.issue_drawpile_session_retirement() FROM PUBLIC;

CREATE TRIGGER drawpile_retire_on_submission_archive
  AFTER UPDATE OF archived_at ON rockdev.photo_submissions
  FOR EACH ROW WHEN (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
  EXECUTE FUNCTION rockdev.issue_drawpile_session_retirement();
CREATE TRIGGER drawpile_retire_on_photo_archive
  AFTER UPDATE OF deleted_at, publication_state ON rockdev.protected_photos
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
    OR (OLD.publication_state IS DISTINCT FROM 'CANCELLED_REPLACEMENT'
        AND NEW.publication_state = 'CANCELLED_REPLACEMENT'))
  EXECUTE FUNCTION rockdev.issue_drawpile_session_retirement();
CREATE TRIGGER drawpile_retire_on_drawing_archive
  AFTER UPDATE OF archived_at, state, drawpile_session_ulid ON rockdev.drawing_documents
  FOR EACH ROW WHEN (NEW.drawpile_session_ulid IS NOT NULL AND (
    (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
    OR (OLD.state IS DISTINCT FROM 'ARCHIVED' AND NEW.state = 'ARCHIVED')
    OR OLD.drawpile_session_ulid IS NULL))
  EXECUTE FUNCTION rockdev.issue_drawpile_session_retirement();

-- Re-opening: a restore before the session goes cancels the pending
-- retirement. Once the session is being retired or is gone, restoring the
-- photo or topo is refused with a clear error; the drawing can no longer be
-- edited live (its revisions and published images remain).
CREATE FUNCTION rockdev.guard_drawpile_retired_restore() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE targets uuid[];
BEGIN
  IF TG_TABLE_NAME = 'drawing_documents' THEN
    targets := ARRAY[NEW.id];
  ELSIF TG_TABLE_NAME = 'protected_photos' THEN
    targets := ARRAY(SELECT document.id FROM rockdev.drawing_documents document WHERE document.photo_id = NEW.id);
  ELSE
    targets := ARRAY(SELECT document.id FROM rockdev.protected_photos photo
      JOIN rockdev.drawing_documents document ON document.photo_id = photo.id
      WHERE photo.submission_id = NEW.id);
  END IF;
  IF cardinality(targets) = 0 THEN RETURN NEW; END IF;
  UPDATE rockdev.drawpile_session_retirements
    SET state = 'CANCELLED', cancelled_at = clock_timestamp(), last_blocker = 'RESTORED'
    WHERE drawing_document_id = ANY(targets) AND state = 'PENDING';
  IF EXISTS (SELECT 1 FROM rockdev.drawpile_session_retirements
             WHERE drawing_document_id = ANY(targets) AND state IN ('CLAIMED','RETIRED')) THEN
    RAISE EXCEPTION 'drawpile_session_retired: this topo''s live Drawpile session was retired after it was archived; it cannot be restored for editing'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.guard_drawpile_retired_restore() FROM PUBLIC;

CREATE TRIGGER drawpile_retired_submission_restore
  BEFORE UPDATE OF archived_at ON rockdev.photo_submissions
  FOR EACH ROW WHEN (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL)
  EXECUTE FUNCTION rockdev.guard_drawpile_retired_restore();
CREATE TRIGGER drawpile_retired_photo_restore
  BEFORE UPDATE OF deleted_at, publication_state ON rockdev.protected_photos
  FOR EACH ROW WHEN ((OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
    OR (OLD.publication_state = 'CANCELLED_REPLACEMENT' AND NEW.publication_state <> 'CANCELLED_REPLACEMENT'))
  EXECUTE FUNCTION rockdev.guard_drawpile_retired_restore();
CREATE TRIGGER drawpile_retired_drawing_restore
  BEFORE UPDATE OF archived_at, state ON rockdev.drawing_documents
  FOR EACH ROW WHEN ((OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL)
    OR (OLD.state = 'ARCHIVED' AND NEW.state <> 'ARCHIVED'))
  EXECUTE FUNCTION rockdev.guard_drawpile_retired_restore();

-- A preview request for a drawing whose session is gone cannot be rendered
-- from it. Record it as settled with the reason instead of retrying forever.
CREATE FUNCTION rockdev.settle_retired_drawing_revision_request() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.delivered_at IS NULL AND EXISTS (SELECT 1 FROM rockdev.drawpile_session_retirements retirement
       WHERE retirement.drawing_document_id = NEW.aggregate_id AND retirement.state = 'RETIRED') THEN
    NEW.delivered_at := clock_timestamp();
    NEW.last_error := 'drawpile_session_retired';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.settle_retired_drawing_revision_request() FROM PUBLIC;
CREATE TRIGGER drawpile_retired_revision_request
  BEFORE INSERT ON rockdev.outbox
  FOR EACH ROW WHEN (NEW.topic = 'drawing.revision.reconcile')
  EXECUTE FUNCTION rockdev.settle_retired_drawing_revision_request();

-- Worker: claim one due retirement at a time, at most one per
-- minimum_interval_seconds (rate limit that survives restarts). Eligibility is
-- re-evaluated under the drawing row lock; a restored photo cancels, a blocked
-- one waits with a growing delay without spending an attempt.
CREATE FUNCTION rockdev.claim_next_drawpile_session_retirement(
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
REVOKE ALL ON FUNCTION rockdev.claim_next_drawpile_session_retirement(text,integer,integer,integer,integer,integer) FROM PUBLIC;

CREATE FUNCTION rockdev.complete_drawpile_session_retirement(
  target_retirement uuid, target_claim uuid, target_attempt integer, agent_receipt jsonb)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE retirement rockdev.drawpile_session_retirements%ROWTYPE;
BEGIN
  SELECT * INTO retirement FROM rockdev.drawpile_session_retirements
    WHERE id = target_retirement FOR UPDATE;
  IF NOT FOUND OR retirement.state <> 'CLAIMED' OR retirement.claim_token IS DISTINCT FROM target_claim
     OR retirement.attempt <> target_attempt THEN
    RETURN false;
  END IF;
  IF jsonb_typeof(agent_receipt) IS DISTINCT FROM 'object'
     OR agent_receipt ->> 'status' IS DISTINCT FROM 'succeeded'
     OR agent_receipt ->> 'commandTopic' IS DISTINCT FROM 'drawpile.document.retire'
     OR agent_receipt ->> 'idempotencyKey' IS DISTINCT FROM retirement.idempotency_key
     OR agent_receipt ->> 'payloadSha256' IS DISTINCT FROM retirement.payload_sha256
     OR agent_receipt ->> 'drawingDocumentId' IS DISTINCT FROM retirement.drawing_document_id::text
     OR agent_receipt ->> 'drawpileSessionUlid' IS DISTINCT FROM retirement.drawpile_session_ulid
     OR jsonb_typeof(agent_receipt -> 'sessionPresent') IS DISTINCT FROM 'boolean'
     OR agent_receipt #>> '{verification,sessionAbsentAfterRetire}' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Drawpile session retirement completion identity mismatch';
  END IF;
  UPDATE rockdev.drawpile_session_retirements SET state = 'RETIRED', claim_token = NULL,
    retired_at = clock_timestamp(), session_present = (agent_receipt ->> 'sessionPresent')::boolean,
    receipt = agent_receipt,
    receipt_sha256 = encode(public.digest(convert_to(agent_receipt::text, 'UTF8'), 'sha256'), 'hex'),
    last_error = NULL, last_blocker = NULL
    WHERE id = retirement.id;
  -- Preview requests queued while the session was being closed can no longer render.
  UPDATE rockdev.outbox pending SET delivered_at = clock_timestamp(), last_error = 'drawpile_session_retired'
    WHERE pending.topic = 'drawing.revision.reconcile' AND pending.aggregate_id = retirement.drawing_document_id
      AND pending.delivered_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM rockdev.drawing_revision_attempts attempt WHERE attempt.outbox_id = pending.id);
  INSERT INTO rockdev.audit_events(actor_service, action, target_type, target_id, detail)
  VALUES ('drawpile-session-retirement', 'rockdev.drawpile.session_retired', 'rockdev.drawing_document',
    retirement.drawing_document_id::text, jsonb_build_object('drawpileSessionUlid', retirement.drawpile_session_ulid,
      'archiveReason', retirement.archive_reason, 'origin', retirement.origin,
      'sessionPresent', (agent_receipt ->> 'sessionPresent')::boolean, 'attempt', retirement.attempt));
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION rockdev.complete_drawpile_session_retirement(uuid,uuid,integer,jsonb) FROM PUBLIC;

-- outcome: DEFERRED (the agent found an editor, an export cut or an unreleased
-- revision; no attempt is spent), RETRYABLE (transport) or TERMINAL.
CREATE FUNCTION rockdev.fail_drawpile_session_retirement(
  target_retirement uuid, target_claim uuid, target_attempt integer, outcome text, failure text,
  retry_base_seconds integer, retry_max_seconds integer)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE retirement rockdev.drawpile_session_retirements%ROWTYPE;
BEGIN
  IF outcome NOT IN ('DEFERRED','RETRYABLE','TERMINAL') OR failure IS NULL
     OR failure !~ '^[a-z][a-z0-9_]{2,63}$' OR retry_base_seconds NOT BETWEEN 1 AND 86400
     OR retry_max_seconds NOT BETWEEN retry_base_seconds AND 604800 THEN
    RAISE EXCEPTION 'invalid Drawpile session retirement failure';
  END IF;
  SELECT * INTO retirement FROM rockdev.drawpile_session_retirements
    WHERE id = target_retirement FOR UPDATE;
  IF NOT FOUND OR retirement.state <> 'CLAIMED' OR retirement.claim_token IS DISTINCT FROM target_claim
     OR retirement.attempt <> target_attempt THEN
    RETURN false;
  END IF;
  IF outcome = 'DEFERRED' THEN
    UPDATE rockdev.drawpile_session_retirements SET state = 'PENDING', claim_token = NULL,
      attempt = attempt - 1, deferrals = deferrals + 1, last_blocker = failure,
      next_attempt_at = clock_timestamp() + make_interval(secs =>
        least(21600, 60 * power(2, least(retirement.deferrals, 8))))
      WHERE id = retirement.id;
  ELSIF outcome = 'RETRYABLE' AND retirement.attempt < retirement.max_attempts THEN
    UPDATE rockdev.drawpile_session_retirements SET state = 'PENDING', claim_token = NULL, last_error = failure,
      next_attempt_at = clock_timestamp() + make_interval(secs =>
        least(retry_max_seconds::double precision,
          retry_base_seconds * power(2, least(retirement.attempt - 1, 16))))
      WHERE id = retirement.id;
  ELSE
    UPDATE rockdev.drawpile_session_retirements SET state = 'FAILED', claim_token = NULL, last_error = failure
      WHERE id = retirement.id;
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION rockdev.fail_drawpile_session_retirement(uuid,uuid,integer,text,text,integer,integer) FROM PUBLIC;

-- Operator: preview (apply => false) or record (apply => true) retirements for
-- drawings archived before this migration. Resumable and idempotent: each call
-- records at most max_rows new rows; already recorded drawings are skipped.
-- The worker then retires them one at a time at its rate limit.
--   SELECT * FROM rockdev.plan_drawpile_session_retirements(false, 0);    -- dry run
--   SELECT * FROM rockdev.plan_drawpile_session_retirements(true, 100);   -- record 100
CREATE FUNCTION rockdev.plan_drawpile_session_retirements(apply boolean, max_rows integer)
RETURNS TABLE(category text, archive_reason text, blocked_reason text, sessions bigint, recorded bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
DECLARE remaining integer := coalesce(max_rows, 0); target record;
BEGIN
  IF apply IS NULL OR remaining NOT BETWEEN 0 AND 5000 THEN
    RAISE EXCEPTION 'plan_drawpile_session_retirements(apply, max_rows 0..5000)';
  END IF;
  IF to_regclass('pg_temp.drawpile_retirement_plan') IS NULL THEN
    CREATE TEMPORARY TABLE drawpile_retirement_plan(
      drawing_document_id uuid, archive_reason text, blocked_reason text, existing_state text, recorded boolean)
      ON COMMIT DROP;
  END IF;
  TRUNCATE pg_temp.drawpile_retirement_plan;
  INSERT INTO pg_temp.drawpile_retirement_plan
  SELECT status.drawing_document_id, status.archive_reason, status.blocked_reason, existing.state, false
  FROM rockdev.drawing_documents document
  CROSS JOIN LATERAL rockdev.drawpile_session_retirement_status(document.id) status
  LEFT JOIN rockdev.drawpile_session_retirements existing ON existing.drawing_document_id = document.id
  WHERE document.drawpile_session_ulid IS NOT NULL;
  IF apply THEN
    FOR target IN SELECT plan.drawing_document_id FROM pg_temp.drawpile_retirement_plan plan
                  WHERE plan.archive_reason IS NOT NULL AND (plan.existing_state IS NULL OR plan.existing_state = 'CANCELLED')
                  ORDER BY plan.drawing_document_id LOOP
      EXIT WHEN remaining <= 0;
      IF rockdev.enqueue_drawpile_session_retirement(target.drawing_document_id, 'BACKLOG_CLEANUP') THEN
        UPDATE pg_temp.drawpile_retirement_plan SET recorded = true WHERE drawing_document_id = target.drawing_document_id;
        remaining := remaining - 1;
      END IF;
    END LOOP;
  END IF;
  RETURN QUERY
    SELECT CASE WHEN plan.archive_reason IS NULL THEN 'KEEP_ACTIVE_PHOTO'
                WHEN plan.existing_state IS NOT NULL AND plan.existing_state <> 'CANCELLED' THEN 'ALREADY_' || plan.existing_state
                WHEN plan.blocked_reason IS NULL THEN 'RETIRE_NOW'
                ELSE 'RETIRE_WHEN_UNBLOCKED' END,
      plan.archive_reason, plan.blocked_reason, count(*), count(*) FILTER (WHERE plan.recorded)
    FROM pg_temp.drawpile_retirement_plan plan
    GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
  RETURN QUERY
    SELECT 'LIVE_SESSIONS_AFTER_RETIREMENT'::text, NULL::text, NULL::text,
      (SELECT count(*) FROM rockdev.drawing_documents WHERE drawpile_session_ulid IS NOT NULL)
        - (SELECT count(*) FROM rockdev.drawpile_session_retirements WHERE state = 'RETIRED'),
      NULL::bigint;
END $$;
REVOKE ALL ON FUNCTION rockdev.plan_drawpile_session_retirements(boolean, integer) FROM PUBLIC;

REVOKE ALL ON rockdev.drawpile_session_retirements FROM PUBLIC;
DO $grants$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rockdev_drawpile_worker') THEN
    GRANT EXECUTE ON FUNCTION rockdev.claim_next_drawpile_session_retirement(text,integer,integer,integer,integer,integer),
      rockdev.complete_drawpile_session_retirement(uuid,uuid,integer,jsonb),
      rockdev.fail_drawpile_session_retirement(uuid,uuid,integer,text,text,integer,integer)
      TO rockdev_drawpile_worker;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rockdev_operator') THEN
    GRANT SELECT ON rockdev.drawpile_session_retirements TO rockdev_operator;
    GRANT EXECUTE ON FUNCTION rockdev.plan_drawpile_session_retirements(boolean, integer),
      rockdev.drawpile_session_retirement_status(uuid) TO rockdev_operator;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT ON rockdev.drawpile_session_retirements TO rockdev_api;
  END IF;
END $grants$;
