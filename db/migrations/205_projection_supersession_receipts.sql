-- A v5 work item is closed only after a verified v6 projection covers its
-- current subject, or after the subject has been retired in Rockdev.
CREATE TABLE rockdev.subject_projection_supersession_receipts_v6 (
  intent_id uuid PRIMARY KEY REFERENCES rockdev.subject_projection_intents_v5(id) ON DELETE RESTRICT,
  ledger_mutation_id uuid NOT NULL REFERENCES rockdev.service_projection_ledger_v6(mutation_id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK(reason IN ('CURRENT_STATE_VERIFIED','SUBJECT_RETIRED')),
  receipt jsonb NOT NULL CHECK(jsonb_typeof(receipt)='object'),
  receipt_sha256 text NOT NULL CHECK(receipt_sha256~'^[a-f0-9]{64}$'
    AND receipt_sha256=rockdev.canonical_json_sha256(receipt)),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (reason<>'SUBJECT_RETIRED' OR receipt->>'deleted'='true')
);
CREATE TRIGGER subject_projection_supersession_v6_immutable
  BEFORE UPDATE OR DELETE ON rockdev.subject_projection_supersession_receipts_v6
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER subject_projection_supersession_v6_no_truncate
  BEFORE TRUNCATE ON rockdev.subject_projection_supersession_receipts_v6
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
DO $grants$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT ON rockdev.subject_projection_supersession_receipts_v6 TO rockdev_api;
  END IF;
END $grants$;
