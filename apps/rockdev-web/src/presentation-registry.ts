import { discoveryMarkerImage } from "./discovery-marker.js";
import type {
  RockdevPlaceKind,
  RockdevPlaceLifecycle,
  RockdevTrailAccessClass,
  RockdevTrailClass,
} from "@topomare/rockdev-contracts";

export const lifecyclePresentation: Record<RockdevPlaceLifecycle, {
  label: string; color: string; glyph: string;
}> = {
  POTENTIAL_UNVISITED: { label: "Potential · Human", color: "#1677ff", glyph: "?" },
  BUSTED: { label: "Busted", color: "#737373", glyph: "×" },
  DEVELOPMENT_STARTED: { label: "In development · early", color: "#d46b08", glyph: "◆" },
  DEVELOPMENT_ADVANCED: { label: "In development · advanced", color: "#237804", glyph: "★" },
};

export const placeKindPresentation: Record<RockdevPlaceKind, { label: string; badge: string }> = {
  REGION: { label: "Region", badge: "R" },
  AREA: { label: "Area", badge: "A" },
  SECTOR: { label: "Sector", badge: "S" },
  BOULDER: { label: "Boulder", badge: "B" },
  SEARCH_AREA: { label: "Search area", badge: "⌕" },
};

export const candidatePresentation = {
  CLIMBING_FEATURE: {label:"Climbing feature",observedLabel:"Boulder",color:"#1766b4",group:"DIRECT"},
  SCOUTING_AREA: {label:"Bouldering scouting area",observedLabel:"Search area",color:"#007b82",group:"LOCATION"},
  BOULDER: { label: "Boulder candidate", observedLabel: "Boulder", color: "#1766b4", group: "DIRECT" },
  CLIFF_TO_APRON: { label: "Cliff · possible rockfall area", observedLabel: "Cliff · possible rockfall area", color: "#007b82", group: "LOCATION" },
  LOW_CLIFF: { label: "Short cliff", observedLabel: "Short cliff (2–10 m)", color: "#7046a8", group: "DIRECT" },
} as const;

export const candidateGroupPresentation = {
  DIRECT: {
    label: "Direct boulder detection",
    heightLabel: "2–10 m exposed height",
    description: "Shape or image evidence identifies a possible boulder or short cliff. Check its review status and supporting evidence.",
    kinds: ["BOULDER", "LOW_CLIFF", "CLIMBING_FEATURE"],
  },
  LOCATION: {
    label: "Plausible location to find boulders",
    heightLabel: "Source cliff over 20 m",
    description: "A source cliff over 20 m high indicates a possible rockfall source. Its base and any accumulation area are assessed separately; this does not establish that an individual boulder is present.",
    kinds: ["CLIFF_TO_APRON", "SCOUTING_AREA"],
  },
} as const;

export const candidateStatusPresentation = {
  UNREVIEWED: { label: "Potential · Machine", color: "#faad14", glyph: "?" },
  ...lifecyclePresentation,
} as const;

export const candidateClusterColors = ["#ffc53d", candidateStatusPresentation.UNREVIEWED.color, "#d48806"] as const;
export const candidateClusterColor = (count: number) => candidateClusterColors[count < 25 ? 0 : count < 100 ? 1 : 2];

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

export const mapMarkerKinds = ["REGION", "AREA", "SECTOR", "BOULDER", "LOW_CLIFF", "SEARCH_AREA"] as const;

export function mapMarkerImageId(
  kind: RockdevPlaceKind | "LOW_CLIFF",
  lifecycle: RockdevPlaceLifecycle,
): string {
  return `rockdev-marker-${kind}-${lifecycle}`;
}

export function markerImage(
  kind: RockdevPlaceKind | "LOW_CLIFF",
  lifecycle: RockdevPlaceLifecycle,
): ImageData {
  if(kind==="BOULDER"||kind==="LOW_CLIFF"||kind==="SEARCH_AREA")return discoveryMarkerImage(kind==="SEARCH_AREA"?"CLIFF_TO_APRON":kind,lifecycle);
  const size = 80;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("browser cannot create Rockdev marker images");
  context.scale(2,2);
  const presentation = lifecyclePresentation[lifecycle];
  context.clearRect(0, 0, size, size);
  context.beginPath();
  context.arc(19, 19, 15, 0, Math.PI * 2);
  context.fillStyle = "#315c3a";
  context.fill();
  context.strokeStyle = "#ffffff";
  context.lineWidth = 2;
  context.stroke();
  context.fillStyle = "#ffffff";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.font = "bold 13px sans-serif";
  context.fillText(placeKindPresentation[kind].badge, 19, 19);
  {
    context.beginPath(); context.arc(33, 32, 6, 0, Math.PI * 2);
    context.fillStyle = presentation.color; context.fill();
    context.strokeStyle = "#ffffff"; context.lineWidth = 1; context.stroke();
    context.fillStyle = "#ffffff"; context.font = "bold 9px sans-serif";
    context.fillText(presentation.glyph, 33, 32);
  }
  const image = context.getImageData(0, 0, size, size);
  // Always return a distinct buffer; MapLibre may retain and mutate its view.
  return new ImageData(new Uint8ClampedArray(image.data), size, size);
}

export const mapOverlayPresentation = {
  selectedHalo: { label: "Selected item", color: "#102a43" },
  cluster: { label: "Cluster", color: candidateStatusPresentation.UNREVIEWED.color },
  navigation: { label: "Safe approach route", color: "#1677ff" },
  draft: { label: "Draft marker", color: "#d4380d" },
  profile: { label: "Elevation profile", color: "#d4380d" },
  offlineBounds: { label: "Offline bounds", color: "#389e0d" },
} as const;
