/** A fixed scalar failure receipt. Callers must never pass request or exception text. */
export type CheckpointStage = "session_fence" | "record_request" | "layer_names" |
  "stored_presentation" | "provision_evidence" | "native_checkpoint" |
  "persist_checkpoint" | "new_presentation";

export type CheckpointReason = "unclassified" | "process_exit" | "process_signal" |
  "empty_output" | "invalid_utf8" | "invalid_json" | "invalid_output" |
  "timeout" | "process_io" | "binding_mismatch" | "invalid_schema" | "unexpected";

export function checkpointFailureLine(stage: CheckpointStage, reason: CheckpointReason): string {
  return JSON.stringify({ event: "drawpile_revision_checkpoint_failure", stage, reason }) + "\n";
}
