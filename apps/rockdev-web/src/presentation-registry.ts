import type {
  RockdevPlaceKind,
  RockdevPlaceLifecycle,
  RockdevTrailAccessClass,
  RockdevTrailClass,
} from "@topomare/rockdev-contracts";

export const lifecyclePresentation: Record<RockdevPlaceLifecycle, {
  label: string; color: string; glyph: string;
}> = {
  POTENTIAL_UNVISITED: { label: "Potential · unvisited", color: "#1677ff", glyph: "?" },
  SCOUTED: { label: "Scouted potential", color: "#722ed1", glyph: "◉" },
  BUSTED: { label: "Busted", color: "#737373", glyph: "×" },
  DEVELOPMENT_STARTED: { label: "Development begun", color: "#d46b08", glyph: "◆" },
  DEVELOPMENT_ADVANCED: { label: "Development advanced", color: "#237804", glyph: "★" },
  ARCHIVED: { label: "Archived", color: "#595959", glyph: "–" },
};

export const placeKindPresentation: Record<RockdevPlaceKind, { label: string; badge: string }> = {
  REGION: { label: "Region", badge: "R" },
  AREA: { label: "Area", badge: "A" },
  SECTOR: { label: "Sector", badge: "S" },
  BOULDER: { label: "Boulder", badge: "B" },
};

export const candidatePresentation = {
  BOULDER_CLUSTER: { label: "Boulder cluster", color: "#1677ff", glyph: "●" },
  CLIFF_OUTCROP: { label: "Cliff context (historical)", color: "#cf1322", glyph: "▲" },
  TALUS: { label: "Talus context (historical)", color: "#d46b08", glyph: "◒" },
  CLIFF_TOE: { label: "Cliff-to-apron candidate", color: "#13a8a8", glyph: "▼" },
} as const;

export const candidateStatusPresentation = {
  UNREVIEWED: { label: "Unreviewed", color: "#faad14" },
  CONFIRMED: { label: "Confirmed", color: "#389e0d" },
  NEGATIVE: { label: "Negative", color: "#737373" },
  MODEL_PREDICTED: { label: "Model-predicted", color: "#1677ff" },
  CLIFF_CONTEXT: { label: "Cliff context", color: "#cf1322" },
  TALUS_CONTEXT: { label: "Talus context", color: "#d46b08" },
} as const;

export const trailPresentation: Record<RockdevTrailClass, {
  label: string; color: string; dash: readonly number[];
}> = {
  PATH: { label: "Path", color: "#f4cf3a", dash: [1, 0] },
  FOOTWAY: { label: "Footway", color: "#f2b632", dash: [1, 1] },
  TRACK: { label: "Track", color: "#ef8b18", dash: [3, 2] },
  BRIDLEWAY: { label: "Bridleway", color: "#d8a83c", dash: [4, 1] },
  STEPS: { label: "Steps", color: "#ffffff", dash: [1, 1] },
  UNPAVED_ROAD: { label: "Unpaved road", color: "#9c6838", dash: [6, 2] },
};

export const restrictedAccess = new Set<RockdevTrailAccessClass>(["PRIVATE", "PROHIBITED"]);
export const RESTRICTED_TRAIL_CASING = "#9d1c1c";

export const mapMarkerKinds = ["REGION", "AREA", "SECTOR", "BOULDER"] as const satisfies
  readonly RockdevPlaceKind[];

export function mapMarkerImageId(
  kind: RockdevPlaceKind,
  lifecycle: RockdevPlaceLifecycle,
): string {
  return `rockdev-marker-${kind}-${lifecycle}`;
}

export function markerImage(
  kind: RockdevPlaceKind,
  lifecycle: RockdevPlaceLifecycle,
): ImageData {
  const size = 32;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("browser cannot create Rockdev marker images");
  const presentation = lifecyclePresentation[lifecycle];
  context.clearRect(0, 0, size, size);
  context.beginPath();
  if (kind === "BOULDER") {
    context.moveTo(7, 22); context.lineTo(9, 10); context.lineTo(16, 5);
    context.lineTo(24, 9); context.lineTo(27, 21); context.lineTo(22, 27);
    context.lineTo(11, 27); context.closePath();
  } else {
    context.arc(16, 16, 12, 0, Math.PI * 2);
  }
  context.fillStyle = presentation.color;
  context.fill();
  context.strokeStyle = "#ffffff";
  context.lineWidth = 2;
  context.stroke();
  context.fillStyle = "#ffffff";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.font = "bold 13px sans-serif";
  context.fillText(presentation.glyph, 16, 16);
  if (kind !== "BOULDER") {
    context.beginPath(); context.arc(25, 24, 6, 0, Math.PI * 2);
    context.fillStyle = "#102a43"; context.fill();
    context.strokeStyle = "#ffffff"; context.lineWidth = 1; context.stroke();
    context.fillStyle = "#ffffff"; context.font = "bold 8px sans-serif";
    context.fillText(placeKindPresentation[kind].badge, 25, 24);
  }
  const image = context.getImageData(0, 0, size, size);
  // Always return a distinct buffer; MapLibre may retain and mutate its view.
  return new ImageData(new Uint8ClampedArray(image.data), size, size);
}

export const mapOverlayPresentation = {
  selectedHalo: { label: "Selected item", color: "#102a43" },
  cluster: { label: "Cluster", color: "#315c3a" },
  navigation: { label: "Safe approach route", color: "#1677ff" },
  draft: { label: "Draft marker", color: "#d4380d" },
  profile: { label: "Elevation profile", color: "#d4380d" },
  offlineBounds: { label: "Offline bounds", color: "#389e0d" },
} as const;
