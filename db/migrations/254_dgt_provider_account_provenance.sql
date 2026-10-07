-- Historical v2 receipts and evidence stay immutable. New evidence explicitly
-- binds a Platform account UUID and version without storing a provider secret.
ALTER TABLE rockdev.dgt_credential_validation_requests
  ADD COLUMN account_id uuid,
  ADD COLUMN credential_version bigint CHECK (credential_version>0),
  ADD CONSTRAINT dgt_validation_account_pair CHECK ((account_id IS NULL)=(credential_version IS NULL));
ALTER TABLE rockdev.dgt_credential_validation_evidence ADD COLUMN account_id uuid;
ALTER TABLE rockdev.dgt_credential_validation_evidence DROP CONSTRAINT dgt_credential_validation_evidence_result_check;
ALTER TABLE rockdev.dgt_credential_validation_evidence ADD CONSTRAINT dgt_credential_validation_evidence_result_check
  CHECK(result IN ('VALID','INVALID','MFA_REQUIRED','CAPTCHA_REQUIRED','CONSENT_REQUIRED','PROVIDER_DRIFT','NETWORK_ERROR','UNKNOWN_ERROR'));

CREATE TABLE rockdev.dgt_acquisition_account_bindings (
  id uuid PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_jobs(id),
  claim_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_claims(id),
  account_id uuid NOT NULL,
  credential_version bigint NOT NULL CHECK (credential_version>0),
  bound_at timestamptz NOT NULL,
  binding_sha256 text NOT NULL UNIQUE CHECK (binding_sha256 ~ '^[a-f0-9]{64}$'),
  UNIQUE(job_id,account_id,credential_version)
);
CREATE TRIGGER dgt_account_binding_immutable BEFORE UPDATE OR DELETE ON rockdev.dgt_acquisition_account_bindings
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER dgt_account_binding_no_truncate BEFORE TRUNCATE ON rockdev.dgt_acquisition_account_bindings
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
ALTER TABLE rockdev.dgt_acquisition_item_validation_evidence
  ADD COLUMN account_id uuid,
  ADD COLUMN credential_version bigint CHECK (credential_version>0),
  ADD CONSTRAINT dgt_item_account_pair CHECK ((account_id IS NULL)=(credential_version IS NULL)),
  ADD CONSTRAINT dgt_item_account_binding FOREIGN KEY(job_id,account_id,credential_version)
    REFERENCES rockdev.dgt_acquisition_account_bindings(job_id,account_id,credential_version);

ALTER TABLE rockdev.dgt_acquisition_receipts DROP CONSTRAINT dgt_acquisition_receipts_schema_version_check;
ALTER TABLE rockdev.dgt_acquisition_receipts DROP CONSTRAINT dgt_acquisition_receipts_contract_check;
ALTER TABLE rockdev.dgt_acquisition_receipts ADD CONSTRAINT dgt_receipt_version_contract
  CHECK ((schema_version=2 AND contract='topomare.rockdev.dgt-cdd-acquisition.v2') OR
    (schema_version=3 AND contract='topomare.rockdev.dgt-cdd-acquisition.v3'));
REVOKE ALL ON rockdev.dgt_acquisition_account_bindings FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.dgt_acquisition_account_bindings TO rockdev_api;
  END IF;
END $$;
