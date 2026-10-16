import type {BoundaryCoordinate,PlaceGeometryDraft} from './place-geometry-map.js';
import type {WorkspaceApproachDraft} from './workspace-approach-map.js';
export interface WorkspaceMapEditing {
  coordinatePicking:boolean;
  onCoordinatePick:(longitude:number,latitude:number)=>void;
  geometryDraft?:PlaceGeometryDraft;
  geometryFrame?:{key:number;coordinates:BoundaryCoordinate[]};
  marker?:[number,number];
  trailDraft?:import('./map-line-draft.js').MapLineDraft;
  approachDraft?:WorkspaceApproachDraft;
}
