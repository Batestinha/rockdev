-- A refreshed or overlapping preview can legitimately select the same assets.
-- The inventory hash identifies bytes, not the preview request or its lifetime.
-- Request IDs and actor/mutation IDs still enforce idempotency; inventories,
-- policies, confirmations and receipts retain their original immutable bindings.
SET LOCAL lock_timeout = '5s';
ALTER TABLE rockdev.dgt_acquisition_previews
  DROP CONSTRAINT dgt_acquisition_previews_inventory_sha256_key;
CREATE INDEX rockdev_dgt_previews_inventory_sha256_idx
  ON rockdev.dgt_acquisition_previews (inventory_sha256);
