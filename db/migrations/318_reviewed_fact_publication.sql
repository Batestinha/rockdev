CREATE TABLE rockdev.fact_producer_identity (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  source_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid()
);
INSERT INTO rockdev.fact_producer_identity(singleton) VALUES(true);
CREATE TABLE rockdev.reviewed_fact_drafts (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL UNIQUE,
  request_sha256 text NOT NULL,
  place_id uuid NOT NULL,
  place_revision bigint NOT NULL,
  snapshot_sha256 text NOT NULL,
  source_snapshot jsonb NOT NULL,
  payload_sha256 text NOT NULL UNIQUE,
  payload jsonb NOT NULL,
  prepared_by uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX reviewed_fact_drafts_place ON rockdev.reviewed_fact_drafts(place_id,prepared_at DESC);
CREATE TABLE rockdev.reviewed_fact_approvals (
  snapshot_id uuid PRIMARY KEY REFERENCES rockdev.reviewed_fact_drafts(id),
  authorization_id uuid NOT NULL UNIQUE,
  approving_user_id uuid NOT NULL,
  authorization_evidence jsonb NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.reviewed_fact_heads (
  observation_id text PRIMARY KEY,
  place_id uuid NOT NULL,
  snapshot_id uuid NOT NULL REFERENCES rockdev.reviewed_fact_approvals(snapshot_id),
  fact jsonb NOT NULL
);
CREATE INDEX reviewed_fact_heads_place ON rockdev.reviewed_fact_heads(place_id);
CREATE TABLE rockdev.reviewed_place_shares (
  place_id uuid PRIMARY KEY,
  last_snapshot_id uuid NOT NULL REFERENCES rockdev.reviewed_fact_approvals(snapshot_id),
  shared_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.reviewed_fact_outbox (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  snapshot_id uuid NOT NULL UNIQUE REFERENCES rockdev.reviewed_fact_approvals(snapshot_id),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_error text,
  delivered_at timestamptz,
  receipt jsonb
);
CREATE FUNCTION rockdev.protect_reviewed_fact_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Reviewed fact evidence is immutable'; END $$;
CREATE TRIGGER reviewed_fact_drafts_immutable BEFORE UPDATE OR DELETE ON rockdev.reviewed_fact_drafts
  FOR EACH ROW EXECUTE FUNCTION rockdev.protect_reviewed_fact_evidence();
CREATE TRIGGER reviewed_fact_approvals_immutable BEFORE UPDATE OR DELETE ON rockdev.reviewed_fact_approvals
  FOR EACH ROW EXECUTE FUNCTION rockdev.protect_reviewed_fact_evidence();
CREATE TRIGGER reviewed_fact_identity_immutable BEFORE UPDATE OR DELETE ON rockdev.fact_producer_identity
  FOR EACH ROW EXECUTE FUNCTION rockdev.protect_reviewed_fact_evidence();
CREATE TRIGGER reviewed_fact_drafts_no_truncate BEFORE TRUNCATE ON rockdev.reviewed_fact_drafts
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.protect_reviewed_fact_evidence();
CREATE TRIGGER reviewed_fact_approvals_no_truncate BEFORE TRUNCATE ON rockdev.reviewed_fact_approvals
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.protect_reviewed_fact_evidence();

DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT ON rockdev.fact_producer_identity TO rockdev_api;
    GRANT SELECT,INSERT ON rockdev.reviewed_fact_drafts,rockdev.reviewed_fact_approvals TO rockdev_api;
    GRANT SELECT,INSERT,UPDATE ON rockdev.reviewed_fact_heads,rockdev.reviewed_place_shares,rockdev.reviewed_fact_outbox TO rockdev_api;
    GRANT USAGE,SELECT ON SEQUENCE rockdev.reviewed_fact_outbox_sequence_seq TO rockdev_api;
  END IF;
END $$;
