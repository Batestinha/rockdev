import { describe, expect, it } from "vitest";
import { checkpointFailureLine } from "../src/checkpoint-diagnostic.js";

describe("checkpoint failure diagnostic", () => {
  it("emits only fixed stage and reason scalars", () => {
    expect(checkpointFailureLine("native_checkpoint", "process_exit")).toBe(
      '{"event":"drawpile_revision_checkpoint_failure","stage":"native_checkpoint","reason":"process_exit"}\n',
    );
    expect(checkpointFailureLine("persist_checkpoint", "unexpected")).toBe(
      '{"event":"drawpile_revision_checkpoint_failure","stage":"persist_checkpoint","reason":"unexpected"}\n',
    );
  });
});
