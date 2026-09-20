-- Continue pending selections when the first revision replaces legacy ordering.
-- The immutable source command explains exactly which remaining cells moved.
ALTER TABLE rockdev.scanning_manual_batches ADD COLUMN legacy_request_id uuid UNIQUE
 REFERENCES rockdev.discovery_manual_scan_commands(id);
CREATE TRIGGER scanning_legacy_manual_guard BEFORE INSERT OR UPDATE ON rockdev.discovery_manual_scan_cells
 FOR EACH ROW EXECUTE FUNCTION rockdev.scanning_legacy_write_guard();
