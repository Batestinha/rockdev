-- Publication state advances, but the Rockdev commitment it publishes cannot
-- be rewritten by a worker holding UPDATE on the ledger.
CREATE FUNCTION rockdev.protect_service_projection_commitment_v6()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'service projection commitments cannot be removed';
  END IF;
  IF NEW.mutation_id IS DISTINCT FROM OLD.mutation_id
    OR NEW.enqueue_order IS DISTINCT FROM OLD.enqueue_order
    OR NEW.record_kind IS DISTINCT FROM OLD.record_kind
    OR NEW.record_id IS DISTINCT FROM OLD.record_id
    OR NEW.place_id IS DISTINCT FROM OLD.place_id
    OR NEW.aggregate_revision IS DISTINCT FROM OLD.aggregate_revision
    OR NEW.actor_user_id IS DISTINCT FROM OLD.actor_user_id
    OR NEW.origin IS DISTINCT FROM OLD.origin
    OR NEW.snapshot IS DISTINCT FROM OLD.snapshot
    OR NEW.snapshot_sha256 IS DISTINCT FROM OLD.snapshot_sha256
    OR NEW.marker IS DISTINCT FROM OLD.marker
    OR NEW.marker_sha256 IS DISTINCT FROM OLD.marker_sha256
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR (OLD.target_project_id IS NOT NULL AND NEW.target_project_id IS DISTINCT FROM OLD.target_project_id)
    OR (OLD.native_service_author IS NOT NULL AND NEW.native_service_author IS DISTINCT FROM OLD.native_service_author)
    OR (OLD.native_version IS NOT NULL AND NEW.native_version IS DISTINCT FROM OLD.native_version)
    OR (OLD.native_receipt IS NOT NULL AND NEW.native_receipt IS DISTINCT FROM OLD.native_receipt)
    OR (OLD.verified_at IS NOT NULL AND NEW.verified_at IS DISTINCT FROM OLD.verified_at)
    OR (OLD.state='VERIFIED' AND NEW.state IS DISTINCT FROM OLD.state)
  THEN
    RAISE EXCEPTION 'service projection commitment is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER service_projection_commitment_v6_immutable
BEFORE UPDATE OR DELETE ON rockdev.service_projection_ledger_v6
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_service_projection_commitment_v6();
CREATE TRIGGER service_projection_commitment_v6_no_truncate
BEFORE TRUNCATE ON rockdev.service_projection_ledger_v6
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.protect_service_projection_commitment_v6();
REVOKE ALL ON FUNCTION rockdev.protect_service_projection_commitment_v6() FROM PUBLIC;
