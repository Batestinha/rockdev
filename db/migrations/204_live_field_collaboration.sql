-- Field-level authority is local to Rockdev. The sequence row serializes events
-- for a place, including events emitted by different API processes.
CREATE TABLE rockdev.collaboration_place_sequences (
  place_id uuid PRIMARY KEY,
  last_sequence bigint NOT NULL DEFAULT 0 CHECK (last_sequence >= 0)
);

CREATE TABLE rockdev.collaboration_field_revisions (
  record_kind text NOT NULL CHECK (record_kind IN ('PLACE','PROBLEM')),
  record_id uuid NOT NULL,
  field_key text NOT NULL CHECK (field_key ~ '^[A-Z][A-Z0-9_]{0,79}$'),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  PRIMARY KEY (record_kind,record_id,field_key)
);

CREATE TABLE rockdev.collaboration_field_leases (
  record_kind text NOT NULL CHECK (record_kind IN ('PLACE','PROBLEM')),
  record_id uuid NOT NULL,
  field_key text NOT NULL CHECK (field_key ~ '^[A-Z][A-Z0-9_]{0,79}$'),
  place_id uuid NOT NULL,
  lease_id uuid NOT NULL UNIQUE,
  actor_user_id uuid NOT NULL,
  acquired_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (record_kind,record_id,field_key),
  CHECK (expires_at > acquired_at)
);
CREATE INDEX collaboration_field_leases_place_idx
  ON rockdev.collaboration_field_leases(place_id,expires_at);

CREATE TABLE rockdev.collaboration_events (
  place_id uuid NOT NULL,
  sequence bigint NOT NULL CHECK (sequence > 0),
  event_kind text NOT NULL CHECK (event_kind IN ('FOCUS','BLUR','COMMIT','TOPO_STATUS')),
  record_kind text NOT NULL CHECK (record_kind IN ('PLACE','PROBLEM')),
  record_id uuid NOT NULL,
  field_key text,
  actor_user_id uuid,
  revision bigint,
  mutation_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (place_id,sequence)
);
CREATE INDEX collaboration_events_retention_idx ON rockdev.collaboration_events(occurred_at);

CREATE TABLE rockdev.collaboration_mutations (
  actor_user_id uuid NOT NULL,
  mutation_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  response_snapshot jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (actor_user_id,mutation_id)
);

-- Publication receipts preserve the human actor separately from the native
-- service identity and allow the publisher to prove a single projection.
CREATE TABLE rockdev.service_projection_ledger_v6 (
  mutation_id uuid PRIMARY KEY,
  enqueue_order bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  record_kind text NOT NULL CHECK(record_kind IN ('PLACE','PROBLEM')),
  record_id uuid NOT NULL,
  place_id uuid NOT NULL,
  target_project_id text REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  aggregate_revision bigint NOT NULL CHECK(aggregate_revision>0),
  actor_user_id uuid NOT NULL,
  origin text NOT NULL DEFAULT 'FIELD_MUTATION' CHECK(origin IN ('FIELD_MUTATION','BASELINE')),
  native_service_author text,
  snapshot jsonb NOT NULL,
  snapshot_sha256 text NOT NULL CHECK (snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  marker text NOT NULL UNIQUE,
  marker_sha256 text NOT NULL CHECK(marker_sha256~'^[a-f0-9]{64}$'),
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','PUBLISHING','VERIFIED','FAILED')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK(attempt_count BETWEEN 0 AND 1000),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_owner text,
  lease_expires_at timestamptz,
  failure_code text,
  native_version bigint,
  native_receipt jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  verified_at timestamptz,
  CHECK ((state='VERIFIED')=(verified_at IS NOT NULL)),
  CHECK (state<>'VERIFIED' OR (native_service_author IS NOT NULL AND native_receipt IS NOT NULL)),
  CHECK ((state='PUBLISHING')=(lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL))
);
CREATE INDEX service_projection_v6_pending_idx ON rockdev.service_projection_ledger_v6
  (enqueue_order) WHERE state IN ('PENDING','PUBLISHING');

-- Intake accepts a service-authored version only when the immutable native
-- marker binds the exact retained Rockdev mutation and its human actor.
CREATE OR REPLACE FUNCTION rockdev.advance_mergin_project_cursor()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE registered_project rockdev.mergin_projects%ROWTYPE;
  marker jsonb; projection rockdev.service_projection_ledger_v6%ROWTYPE;
  service_echo boolean := false;
BEGIN
  SELECT * INTO registered_project FROM rockdev.mergin_projects WHERE id=NEW.project_id FOR UPDATE;
  IF NOT FOUND OR NOT registered_project.enabled THEN RAISE EXCEPTION 'Mergin project is unavailable'; END IF;
  IF NEW.field_schema_version<>registered_project.field_schema_version THEN
    RAISE EXCEPTION 'field schema version does not match registered project'; END IF;
  IF NEW.project_version<>registered_project.last_reconciled_version+1 THEN
    RAISE EXCEPTION 'Mergin project version gap'; END IF;
  IF jsonb_typeof(NEW.payload->'publicationMarkers')='array' THEN
    IF jsonb_array_length(NEW.payload->'publicationMarkers')=1 THEN
      marker:=NEW.payload->'publicationMarkers'->0;
    END IF;
    IF marker->>'kind'='SERVICE_PROJECTION_V6' THEN
      SELECT * INTO projection FROM rockdev.service_projection_ledger_v6
      WHERE mutation_id=(marker->>'ledgerId')::uuid FOR UPDATE;
      service_echo:=FOUND AND projection.target_project_id=NEW.project_id
        AND projection.actor_user_id=NEW.actor_user_id
        AND projection.native_service_author=NEW.mergin_author
        AND projection.state IN ('PUBLISHING','VERIFIED')
        AND (projection.native_version IS NULL OR projection.native_version=NEW.project_version)
        AND marker->>'path'='service-projections-v6/'||projection.mutation_id::text||'.json'
        AND marker->>'sha256'=projection.marker_sha256;
      IF NOT service_echo THEN RAISE EXCEPTION 'unverified service projection echo'; END IF;
    END IF;
  END IF;
  IF NOT service_echo AND NOT EXISTS (
    SELECT 1 FROM rockdev.mergin_project_memberships membership
    JOIN rockdev.mergin_account_projections account ON account.mergin_username=membership.mergin_username
      AND account.user_id=membership.user_id
    WHERE membership.project_id=NEW.project_id AND membership.mergin_username=NEW.mergin_author
      AND membership.user_id=NEW.actor_user_id AND membership.active AND account.active
  ) THEN RAISE EXCEPTION 'Mergin author has no active project account projection'; END IF;
  UPDATE rockdev.mergin_projects SET last_reconciled_version=NEW.project_version,
    last_changeset_sha256=NEW.changeset_sha256,last_reconciled_at=NEW.reconciled_at,
    last_reconciled_batch_id=NEW.id WHERE id=NEW.project_id;
  RETURN NEW;
END $$;

CREATE FUNCTION rockdev.collaboration_topo_status_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE place_id uuid; next_sequence bigint;
BEGIN
  IF TG_OP='UPDATE' AND OLD.released_at IS NOT DISTINCT FROM NEW.released_at
    AND OLD.websocket_connection_id IS NOT DISTINCT FROM NEW.websocket_connection_id THEN
    RETURN NEW;
  END IF;
  SELECT submission.boulder_id INTO place_id
  FROM rockdev.topo_lines line
  JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
  JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
  JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
  WHERE line.id=NEW.topo_line_id;
  IF place_id IS NULL THEN RETURN NEW; END IF;
  INSERT INTO rockdev.collaboration_place_sequences(place_id,last_sequence) VALUES(place_id,1)
  ON CONFLICT(place_id) DO UPDATE SET last_sequence=rockdev.collaboration_place_sequences.last_sequence+1
  RETURNING last_sequence INTO next_sequence;
  INSERT INTO rockdev.collaboration_events(place_id,sequence,event_kind,record_kind,record_id,actor_user_id)
  VALUES(place_id,next_sequence,'TOPO_STATUS','PROBLEM',NEW.topo_line_id,NEW.actor_user_id);
  PERFORM pg_catalog.pg_notify('rockdev_collaboration',place_id::text);
  RETURN NEW;
END $$;
CREATE TRIGGER collaboration_topo_status_changed
AFTER INSERT OR UPDATE OF released_at,websocket_connection_id ON rockdev.topo_editor_leases
FOR EACH ROW EXECUTE FUNCTION rockdev.collaboration_topo_status_event();
REVOKE ALL ON FUNCTION rockdev.collaboration_topo_status_event() FROM PUBLIC;

DO $grants$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT,UPDATE ON rockdev.collaboration_place_sequences,
      rockdev.collaboration_field_revisions,rockdev.collaboration_field_leases TO rockdev_api;
    GRANT DELETE ON rockdev.collaboration_field_leases TO rockdev_api;
    GRANT SELECT,INSERT ON rockdev.collaboration_events,
      rockdev.collaboration_mutations,rockdev.service_projection_ledger_v6 TO rockdev_api;
    GRANT SELECT,UPDATE ON rockdev.service_projection_ledger_v6 TO rockdev_mergin_worker;
    GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA rockdev TO rockdev_api;
  END IF;
END $grants$;
