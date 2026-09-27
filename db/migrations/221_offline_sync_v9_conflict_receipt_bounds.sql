-- A conflict can retain both 10,000-character descriptions, including UTF-8.
-- Keep the original immutable receipt tables and widen only their size bounds.
ALTER TABLE rockdev.offline_sync_operation_receipts_v9
  DROP CONSTRAINT offline_sync_operation_receipts_v9_receipt_check;
ALTER TABLE rockdev.offline_sync_operation_receipts_v9
  ADD CONSTRAINT offline_sync_operation_receipts_v9_receipt_check
  CHECK (jsonb_typeof(receipt)='object' AND octet_length(receipt::text)<=131072);
ALTER TABLE rockdev.offline_sync_commits_v9
  DROP CONSTRAINT offline_sync_commits_v9_receipt_check;
ALTER TABLE rockdev.offline_sync_commits_v9
  ADD CONSTRAINT offline_sync_commits_v9_receipt_check
  CHECK (jsonb_typeof(receipt)='object' AND octet_length(receipt::text)<=8388608);
