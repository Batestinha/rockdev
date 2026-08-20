-- Make Rockdev's local canonical JSON digest part of the durable evidence
-- contract. These constraints prevent a caller from pairing immutable JSON
-- with a digest calculated over different bytes.

ALTER TABLE rockdev.accepted_events
  ADD CONSTRAINT rockdev_accepted_event_payload_digest_check
  CHECK (payload_sha256 = rockdev.canonical_json_sha256(payload));

ALTER TABLE rockdev.promotion_snapshots
  ADD CONSTRAINT rockdev_promotion_snapshot_payload_digest_check
  CHECK (payload_sha256 = rockdev.canonical_json_sha256(canonical_payload));

COMMENT ON COLUMN rockdev.accepted_events.payload_sha256 IS
  'SHA-256 of rockdev.canonical_json(payload), sealed with the accepted event.';

COMMENT ON COLUMN rockdev.promotion_snapshots.payload_sha256 IS
  'SHA-256 of rockdev.canonical_json(canonical_payload), sealed with the promotion snapshot.';

COMMENT ON COLUMN rockdev.mergin_project_memberships.user_id IS
  'Opaque Platform user UUID retained locally without a cross-database identity foreign key.';

COMMENT ON COLUMN rockdev.mergin_project_memberships.role IS
  'Local Rockdev project role: reader, writer, or editor.';
