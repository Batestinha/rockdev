import type {RockdevPlaceKind} from './current-places.js';

const placeKindNames: Record<RockdevPlaceKind, string> = {
  CLIMBING_FACILITY:'Climbing Gym',CLIFF:'Cliff',REGION: "Region",
  AREA: "Area",
  SECTOR: "Sector",
  BOULDER: "Boulder",
  SEARCH_AREA: "Search area",
  PLACE: "Place",
};

export interface PlaceCreationNameInput {
  kind: RockdevPlaceKind;
  mutationId: string;
  name?: string | undefined;
  longitude?: number | undefined;
  latitude?: number | undefined;
}

export function resolvePlaceCreationName(input: PlaceCreationNameInput): string {
  const suppliedName = input.name?.trim();
  if (suppliedName) return suppliedName;

  const kindName = placeKindNames[input.kind];
  if (typeof input.longitude === "number" && Number.isFinite(input.longitude) &&
      typeof input.latitude === "number" && Number.isFinite(input.latitude)) {
    return `${kindName} ${input.latitude.toFixed(6)}, ${input.longitude.toFixed(6)}`;
  }
  return `${kindName} ${input.mutationId.slice(0, 8)}`;
}
