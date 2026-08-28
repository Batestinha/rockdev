-- Freeze applied offline Drawpile contributions into every export cut and retain
-- their attribution independently from the mutable lifecycle tables.

CREATE TABLE rockdev.drawing_export_job_contributions (
  export_job_id uuid NOT NULL
    REFERENCES rockdev.drawing_export_jobs(id) ON DELETE RESTRICT,
  contribution_id uuid NOT NULL
    REFERENCES rockdev.topo_line_contributions(id) ON DELETE RESTRICT,
  line_id uuid NOT NULL REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  recording_sha256 text NOT NULL CHECK (recording_sha256 ~ '^[a-f0-9]{64}$'),
  layer_name text NOT NULL CHECK (length(layer_name) BETWEEN 1 AND 160),
  drawpile_layer_id bigint NOT NULL CHECK (drawpile_layer_id BETWEEN 1 AND 8388607),
  replay_policy text NOT NULL
    CHECK (replay_policy = 'ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1'),
  frozen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (export_job_id, contribution_id),
  UNIQUE (export_job_id, drawpile_layer_id)
);

CREATE TRIGGER rockdev_drawing_export_job_contributions_immutable
BEFORE UPDATE OR DELETE ON rockdev.drawing_export_job_contributions
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_drawing_export_job_contributions_reject_truncate
BEFORE TRUNCATE ON rockdev.drawing_export_job_contributions
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE FUNCTION rockdev.snapshot_drawpile_export_contributions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  pending_count integer;
  applied_count integer;
BEGIN
  SELECT count(*)::integer INTO pending_count
  FROM rockdev.topo_line_contributions AS contribution
  JOIN rockdev.topo_lines AS line ON line.id = contribution.line_id
  WHERE line.drawing_document_id = NEW.drawing_document_id
    AND contribution.state IN ('RECEIVED', 'LAYER_PENDING');
  IF pending_count <> 0 THEN
    RAISE EXCEPTION 'pending Drawpile contributions must settle before export'
      USING ERRCODE = '23514';
  END IF;

  SELECT count(*)::integer INTO applied_count
  FROM rockdev.topo_line_contributions AS contribution
  JOIN rockdev.topo_lines AS line ON line.id = contribution.line_id
  WHERE line.drawing_document_id = NEW.drawing_document_id
    AND contribution.state = 'APPLIED';
  IF applied_count > 4096 OR EXISTS (
    SELECT 1
    FROM rockdev.topo_line_contributions AS contribution
    JOIN rockdev.topo_lines AS line ON line.id = contribution.line_id
    WHERE line.drawing_document_id = NEW.drawing_document_id
      AND contribution.state = 'APPLIED'
      AND (line.state <> 'ACTIVE' OR contribution.drawpile_layer_id IS NULL)
  ) THEN
    RAISE EXCEPTION 'applied Drawpile contribution set is not exportable'
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO rockdev.drawing_export_job_contributions (
    export_job_id, contribution_id, line_id, actor_user_id,
    recording_sha256, layer_name, drawpile_layer_id, replay_policy
  )
  SELECT NEW.id, contribution.id, contribution.line_id,
         contribution.actor_user_id, contribution.recording_sha256,
         rockdev.drawpile_contribution_layer_name(
           line.stable_code, contribution.actor_user_id, contribution.id
         ),
         contribution.drawpile_layer_id,
         'ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1'
  FROM rockdev.topo_line_contributions AS contribution
  JOIN rockdev.topo_lines AS line ON line.id = contribution.line_id
  WHERE line.drawing_document_id = NEW.drawing_document_id
    AND contribution.state = 'APPLIED'
  ORDER BY contribution.drawpile_layer_id;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER rockdev_snapshot_drawpile_export_contributions
AFTER INSERT ON rockdev.drawing_export_jobs
FOR EACH ROW EXECUTE FUNCTION rockdev.snapshot_drawpile_export_contributions();

CREATE FUNCTION rockdev.drawpile_export_contribution_snapshot(target_export_job_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
STRICT
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'contributionId', frozen.contribution_id,
        'lineId', frozen.line_id,
        'actorUserId', frozen.actor_user_id,
        'recordingSha256', frozen.recording_sha256,
        'layerName', frozen.layer_name,
        'drawpileLayerId', frozen.drawpile_layer_id,
        'replayPolicy', frozen.replay_policy
      ) ORDER BY frozen.drawpile_layer_id
    ),
    '[]'::jsonb
  )
  FROM rockdev.drawing_export_job_contributions AS frozen
  WHERE frozen.export_job_id = target_export_job_id
    AND EXISTS (
      SELECT 1 FROM rockdev.drawing_export_jobs AS job
      WHERE job.id = target_export_job_id
    )
$function$;

CREATE TABLE rockdev.drawing_export_contribution_mappings (
  bundle_id uuid NOT NULL
    REFERENCES rockdev.drawing_export_bundles(id) ON DELETE RESTRICT,
  contribution_id uuid NOT NULL
    REFERENCES rockdev.topo_line_contributions(id) ON DELETE RESTRICT,
  line_id uuid NOT NULL REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  recording_sha256 text NOT NULL CHECK (recording_sha256 ~ '^[a-f0-9]{64}$'),
  layer_name text NOT NULL CHECK (length(layer_name) BETWEEN 1 AND 160),
  drawpile_layer_id bigint NOT NULL CHECK (drawpile_layer_id BETWEEN 1 AND 8388607),
  replay_policy text NOT NULL
    CHECK (replay_policy = 'ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1'),
  PRIMARY KEY (bundle_id, contribution_id),
  UNIQUE (bundle_id, drawpile_layer_id)
);

CREATE TRIGGER rockdev_drawing_export_contribution_mappings_immutable
BEFORE UPDATE OR DELETE ON rockdev.drawing_export_contribution_mappings
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_drawing_export_contribution_mappings_reject_truncate
BEFORE TRUNCATE ON rockdev.drawing_export_contribution_mappings
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE FUNCTION rockdev.retain_drawpile_export_contribution_mappings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
BEGIN
  INSERT INTO rockdev.drawing_export_contribution_mappings (
    bundle_id, contribution_id, line_id, actor_user_id, recording_sha256,
    layer_name, drawpile_layer_id, replay_policy
  )
  SELECT NEW.id, frozen.contribution_id, frozen.line_id, frozen.actor_user_id,
         frozen.recording_sha256, frozen.layer_name, frozen.drawpile_layer_id,
         frozen.replay_policy
  FROM rockdev.drawing_export_job_contributions AS frozen
  WHERE frozen.export_job_id = NEW.export_job_id
  ORDER BY frozen.drawpile_layer_id;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER rockdev_retain_drawpile_export_contribution_mappings
AFTER INSERT ON rockdev.drawing_export_bundles
FOR EACH ROW EXECUTE FUNCTION rockdev.retain_drawpile_export_contribution_mappings();

REVOKE ALL ON FUNCTION
  rockdev.snapshot_drawpile_export_contributions(),
  rockdev.drawpile_export_contribution_snapshot(uuid),
  rockdev.retain_drawpile_export_contribution_mappings()
FROM PUBLIC;

DO $grant_drawpile_contribution_export$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = 'rockdev_drawpile_export_worker'
  ) THEN
    GRANT EXECUTE ON FUNCTION
      rockdev.drawpile_export_contribution_snapshot(uuid)
    TO rockdev_drawpile_export_worker;
  END IF;
END;
$grant_drawpile_contribution_export$;

COMMENT ON TABLE rockdev.drawing_export_contribution_mappings IS
  'Immutable attributed offline contribution mappings retained with a verified Drawpile export bundle.';
