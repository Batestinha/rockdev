import { describe, expect, it } from "vitest";
import {
  detectorFieldTimeViolation,
  detectorSpatialPartition,
} from "../src/rockdev/operational-detector-service.js";

describe("operational detector spatial split", () => {
  it("assigns an entire 2 km block to one deterministic partition", () => {
    expect(detectorSpatialPartition("0:0")).toBe("TRAIN");
    expect(detectorSpatialPartition("-1:2")).toBe("HOLDOUT");
    expect(detectorSpatialPartition("20:30")).toBe("HOLDOUT");
    expect(detectorSpatialPartition("-1:2")).toBe(detectorSpatialPartition("-1:2"));
  });
});

describe("decisive field evidence time bounds", () => {
  const now = new Date("2026-09-01T12:00:00.000Z");

  it("accepts the exact ten-minute GPS and thirty-minute photo boundaries", () => {
    expect(detectorFieldTimeViolation(
      now,
      new Date("2026-09-01T11:20:00.000Z"),
      new Date("2026-09-01T11:50:00.000Z"),
    )).toBeUndefined();
  });

  it("rejects future, stale, and out-of-window observations one millisecond past each bound", () => {
    expect(detectorFieldTimeViolation(
      now, now, new Date("2026-09-01T12:00:00.001Z"),
    )).toBe("gps_observation_future");
    expect(detectorFieldTimeViolation(
      now, now, new Date("2026-09-01T11:49:59.999Z"),
    )).toBe("gps_observation_stale");
    expect(detectorFieldTimeViolation(
      now,
      new Date("2026-09-01T11:19:59.999Z"),
      new Date("2026-09-01T11:50:00.000Z"),
    )).toBe("photo_time_mismatch");
  });
});
