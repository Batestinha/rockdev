import { describe, expect, it } from "vitest";
import { discoveryFieldTimeViolation } from "../src/rockdev/discovery-evidence-service.js";

describe("current discovery field evidence time bounds", () => {
  const now = new Date("2026-09-01T12:00:00.000Z");
  it("accepts exact ten-minute GPS and thirty-minute photo boundaries", () => {
    expect(discoveryFieldTimeViolation(now,new Date("2026-09-01T11:20:00.000Z"),new Date("2026-09-01T11:50:00.000Z"))).toBeUndefined();
  });
  it("rejects future, stale and mismatched observations one millisecond past each bound", () => {
    expect(discoveryFieldTimeViolation(now,now,new Date("2026-09-01T12:00:00.001Z"))).toBe("gps_observation_future");
    expect(discoveryFieldTimeViolation(now,now,new Date("2026-09-01T11:49:59.999Z"))).toBe("gps_observation_stale");
    expect(discoveryFieldTimeViolation(now,new Date("2026-09-01T11:19:59.999Z"),new Date("2026-09-01T11:50:00.000Z"))).toBe("photo_time_mismatch");
  });
});
