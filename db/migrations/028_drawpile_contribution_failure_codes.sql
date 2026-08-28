-- Replay-specific outcomes are append-only members of the durable Drawpile
-- command ledger. PostgreSQL requires new enum values to commit before later
-- migrations can use them in constraints and reconciliation functions.
ALTER TYPE rockdev.drawpile_command_failure_code ADD VALUE IF NOT EXISTS
  'agent_rejected_session_reset_conflict';
ALTER TYPE rockdev.drawpile_command_failure_code ADD VALUE IF NOT EXISTS
  'agent_rejected_recording_digest_mismatch';
ALTER TYPE rockdev.drawpile_command_failure_code ADD VALUE IF NOT EXISTS
  'agent_rejected_recording_contract_mismatch';
ALTER TYPE rockdev.drawpile_command_failure_code ADD VALUE IF NOT EXISTS
  'agent_rejected_contribution_identity_conflict';
ALTER TYPE rockdev.drawpile_command_failure_code ADD VALUE IF NOT EXISTS
  'agent_rejected_durable_sync_unavailable';
ALTER TYPE rockdev.drawpile_command_failure_code ADD VALUE IF NOT EXISTS
  'recording_provider_unavailable';
