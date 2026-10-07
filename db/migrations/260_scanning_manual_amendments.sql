-- Editing replaces a frozen request, rather than rewriting its input evidence.
-- Removing only withdraws manual priority; existing scan/output receipts survive.
CREATE TABLE rockdev.scanning_manual_amendments (
  request_id uuid PRIMARY KEY REFERENCES rockdev.scanning_manual_batches(id),
  command_id uuid NOT NULL UNIQUE REFERENCES rockdev.scanning_commands(id),
  replacement_request_id uuid UNIQUE REFERENCES rockdev.scanning_manual_batches(id),
  withdrawn_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(replacement_request_id IS DISTINCT FROM request_id)
);
CREATE TRIGGER scanning_manual_amendments_immutable BEFORE UPDATE OR DELETE ON rockdev.scanning_manual_amendments
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER scanning_manual_amendments_no_truncate BEFORE TRUNCATE ON rockdev.scanning_manual_amendments
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
REVOKE ALL ON rockdev.scanning_manual_amendments FROM PUBLIC;
GRANT SELECT,INSERT ON rockdev.scanning_manual_amendments TO rockdev_api;

-- Existing scanning_publication_allowed retains the admitted job decision,
-- including after withdrawal, without authorizing another scan of that cell.
