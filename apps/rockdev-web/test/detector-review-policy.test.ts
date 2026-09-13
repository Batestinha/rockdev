import { describe, expect, it } from "vitest";
import {
  DETECTOR_STATE_PRESENTATION,
  decisiveReviewInputError,
  decisiveReviewRequest,
  detectorCandidateIsReviewable,
  detectorGpsFailureMessage,
  detectorGpsFix,
  type DetectorGpsFix,
} from "../src/detector-review-policy.js";

const candidateId = "260bfa35-2695-4ed8-a6a1-2761f4045ea0";
const evidenceId = "53e3f9e6-afcc-41b6-876e-f7719d7d4b22";
const now = Date.parse("2030-01-01T12:00:00.000Z");
const gps: DetectorGpsFix = {
  location: { type: "Point", coordinates: [-8.98, 38.5] },
  accuracyMetres: 30,
  observedAt: "2030-01-01T11:59:00.000Z",
};
const photo = {
  size: 4_096,
  type: "image/jpeg",
  lastModified: Date.parse("2030-01-01T11:55:00.000Z"),
};

describe("detector mobile field-review browser policy", () => {
  it("presents every operational state explicitly", () => {
    expect(Object.keys(DETECTOR_STATE_PRESENTATION)).toEqual([
      "UNSEEDED",
      "AWAITING_SOURCE_APPROVAL",
      "READY_FOR_SCAN",
      "SCANNING",
      "FIELD_REVIEW",
      "TRAINING_READY",
      "MODEL_VALIDATING",
      "ACTIVE",
      "FAILED",
    ]);
    expect(Object.values(DETECTOR_STATE_PRESENTATION).every((state) =>
      state.label.length > 0 && state.detail.length > 0)).toBe(true);
  });

  it("accepts an exact 30 m live fix and rejects inaccurate, invalid, and denied fixes", () => {
    expect(detectorGpsFix({
      coords: { longitude: -8.98, latitude: 38.5, accuracy: 30 },
      timestamp: now,
    })).toEqual({
      fix: {
        location: { type: "Point", coordinates: [-8.98, 38.5] },
        accuracyMetres: 30,
        observedAt: "2030-01-01T12:00:00.000Z",
      },
    });
    expect(detectorGpsFix({
      coords: { longitude: -8.98, latitude: 38.5, accuracy: 30.01 },
      timestamp: now,
    })).toMatchObject({ error: expect.stringContaining("30 m or better") });
    expect(detectorGpsFix({
      coords: { longitude: 181, latitude: 38.5, accuracy: 5 },
      timestamp: now,
    })).toEqual({ error: "The browser returned an invalid live GPS observation." });
    expect(detectorGpsFailureMessage("Permission denied")).toBe(
      "Live GPS unavailable: Permission denied",
    );
  });

  it("validates current protected photo/GPS inputs for positive and negative forms", () => {
    expect(decisiveReviewInputError({ photo, gps, label: "POSITIVE", note: "", nowMs: now }))
      .toBeUndefined();
    expect(decisiveReviewInputError({ photo, gps, label: "NEGATIVE", note: "", nowMs: now }))
      .toContain("requires an explanatory note");
    expect(decisiveReviewInputError({
      photo: { ...photo, type: "application/pdf" }, gps,
      label: "POSITIVE", note: "", nowMs: now,
    })).toContain("JPEG, PNG, or WebP");
    expect(decisiveReviewInputError({
      photo,
      gps: { ...gps, observedAt: "2030-01-01T11:49:59.999Z" },
      label: "POSITIVE",
      note: "",
      nowMs: now,
    })).toContain("no older than ten minutes");
    expect(decisiveReviewInputError({
      photo: { ...photo, lastModified: Date.parse("2030-01-01T11:20:00.000Z") },
      gps,
      label: "POSITIVE",
      note: "",
      nowMs: now,
    })).toContain("more than 30 minutes");
  });

  it("builds strict positive/negative requests and keeps context records non-reviewable", () => {
    const visibleExperimentId = "10000000-0000-4000-8000-000000000099";
    expect(decisiveReviewRequest({
      candidateId,
      evidenceId,
      gps,
      label: "POSITIVE",
      note: "  confirmed cluster  ",
      visibleExperimentId,
    })).toEqual({
      schemaVersion: 3, candidateId, evidenceId, label: "POSITIVE",
      note: "confirmed cluster",
      observation: gps,
      visibleExperimentId,
    });
    expect(decisiveReviewRequest({
      candidateId,
      evidenceId,
      gps,
      label: "NEGATIVE",
      note: "  exposed bedrock only  ",
    })).toEqual({
      schemaVersion: 3,
      candidateId,
      evidenceId,
      label: "NEGATIVE",
      note: "exposed bedrock only",
      observation: gps,
    });
    expect(detectorCandidateIsReviewable({
      candidateKind: "CLIFF_TOE",
      status: "MODEL_PREDICTED",
    })).toBe(true);
    expect(detectorCandidateIsReviewable({
      candidateKind: "BOULDER_CLUSTER",
      status: "MODEL_PREDICTED",
    })).toBe(false);
    expect(detectorCandidateIsReviewable({
      candidateKind: "CLIFF_OUTCROP",
      status: "CLIFF_CONTEXT",
    })).toBe(false);
    expect(detectorCandidateIsReviewable({
      candidateKind: "CLIFF_TOE",
      status: "CONFIRMED",
    })).toBe(false);
  });
});
