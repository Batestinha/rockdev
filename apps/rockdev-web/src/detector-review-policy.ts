import {
  RockdevDetectorCandidateReviewV3RequestSchema,
  type RockdevDetectorCandidateMapItem,
  type RockdevDetectorCandidateReviewV3Request,
  type RockdevDetectorStatusV3Response,
} from "@topomare/rockdev-contracts";

export const DETECTOR_STATE_PRESENTATION: Record<
  RockdevDetectorStatusV3Response["state"],
  { color: string; label: string; detail: string }
> = {
  UNSEEDED: {
    color: "default",
    label: "No processed LiDAR coverage",
    detail: "Check national coverage for source availability and processing progress. Places are optional.",
  },
  AWAITING_SOURCE_APPROVAL: {
    color: "gold",
    label: "Awaiting source approval",
    detail: "An administrator must approve the exact registered source digest.",
  },
  READY_FOR_SCAN: {color:"default",label:"Ready to scan",detail:"Approved terrain coverage is ready for a detector run."},
  SCANNING: {
    color: "processing",
    label: "Scanning",
    detail: "The bounded LiDAR heuristic scan is running.",
  },
  FIELD_REVIEW: {
    color: "blue",
    label: "Field review",
    detail: "Cliff-toe candidates are ready for protected photo and live-GPS review.",
  },
  TRAINING_READY: {
    color: "cyan",
    label: "Training ready",
    detail: "A deterministic training snapshot is ready for the protected development workflow.",
  },
  MODEL_VALIDATING: {
    color: "purple",
    label: "Model validating",
    detail: "A compact CNN is published or running in shadow mode.",
  },
  ACTIVE: {
    color: "green",
    label: "Active",
    detail: "An eligible compact CNN can score candidates for human review.",
  },
  FAILED: {
    color: "red",
    label: "Failed",
    detail: "The latest detector job failed and requires operator review.",
  },
};

export interface DetectorGpsFix {
  location: { type: "Point"; coordinates: [number, number] };
  accuracyMetres: number;
  observedAt: string;
}

export interface DetectorBrowserPosition {
  coords: { longitude: number; latitude: number; accuracy: number };
  timestamp: number;
}

export function detectorGpsFix(position: DetectorBrowserPosition):
  { fix: DetectorGpsFix; error?: never } | { fix?: never; error: string } {
  const { longitude, latitude, accuracy } = position.coords;
  if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > 30) {
    const rounded = Number.isFinite(accuracy) ? Math.round(accuracy) : "unknown";
    return {
      error: `GPS accuracy is ${rounded} m; a decisive review requires 30 m or better.`,
    };
  }
  if (
    !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
    !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
    !Number.isFinite(position.timestamp)
  ) {
    return { error: "The browser returned an invalid live GPS observation." };
  }
  return {
    fix: {
      location: { type: "Point", coordinates: [longitude, latitude] },
      accuracyMetres: accuracy,
      observedAt: new Date(position.timestamp).toISOString(),
    },
  };
}

export function detectorGpsFailureMessage(message: string): string {
  const detail = message.trim().slice(0, 500);
  return `Live GPS unavailable${detail ? `: ${detail}` : "."}`;
}

interface DetectorPhotoMetadata {
  size: number;
  type: string;
  lastModified: number;
}

export function decisiveReviewInputError(input: {
  photo?: DetectorPhotoMetadata;
  gps?: DetectorGpsFix;
  label: "POSITIVE" | "NEGATIVE";
  note: string;
  nowMs?: number;
}): string | undefined {
  if (!input.photo || !input.gps) {
    return "Take or choose a current field photo and acquire an accurate live GPS fix first.";
  }
  if (input.label === "NEGATIVE" && input.note.trim() === "") {
    return "A negative field decision requires an explanatory note.";
  }
  if (
    input.photo.size < 1 || input.photo.size > 33_554_432 ||
    !["image/jpeg", "image/png", "image/webp"].includes(input.photo.type)
  ) {
    return "Evidence must be one JPEG, PNG, or WebP image no larger than 32 MiB.";
  }
  const observedAt = Date.parse(input.gps.observedAt);
  const now = input.nowMs ?? Date.now();
  if (!Number.isFinite(observedAt) || observedAt > now || now - observedAt > 10 * 60 * 1_000) {
    return "Acquire a new live GPS fix; the observation must be no older than ten minutes.";
  }
  if (
    !Number.isFinite(input.photo.lastModified) || input.photo.lastModified > now ||
    Math.abs(observedAt - input.photo.lastModified) > 30 * 60 * 1_000
  ) {
    return "The selected photo timestamp is more than 30 minutes from the live observation.";
  }
  return undefined;
}

export function detectorCandidateIsReviewable(
  candidate: Pick<RockdevDetectorCandidateMapItem, "candidateKind" | "status">,
): boolean {
  return candidate.candidateKind === "CLIFF_TOE" &&
    (candidate.status === "UNREVIEWED" || candidate.status === "MODEL_PREDICTED");
}

export function decisiveReviewRequest(input: {
  candidateId: string;
  label: "POSITIVE" | "NEGATIVE";
  evidenceId: string;
  gps: DetectorGpsFix;
  note: string;
  visibleExperimentId?: string;
}): RockdevDetectorCandidateReviewV3Request {
  return RockdevDetectorCandidateReviewV3RequestSchema.parse(input.label === "POSITIVE" ? {
    schemaVersion: 3,
    candidateId: input.candidateId,
    label: input.label,
    evidenceId: input.evidenceId,
    observation: input.gps,
    ...(input.visibleExperimentId ? { visibleExperimentId: input.visibleExperimentId } : {}),
    ...(input.note.trim() ? { note: input.note.trim() } : {}),
  } : {
    schemaVersion: 3,
    candidateId: input.candidateId,
    label: input.label,
    evidenceId: input.evidenceId,
    observation: input.gps,
    ...(input.visibleExperimentId ? { visibleExperimentId: input.visibleExperimentId } : {}),
    note: input.note.trim(),
  });
}
