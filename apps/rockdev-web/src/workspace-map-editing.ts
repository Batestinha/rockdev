import type {BoundaryCoordinate,PlaceGeometryDraft} from './place-geometry-map.js';
import type {WorkspaceApproachDraft} from './workspace-approach-map.js';
/** Preview of a sketch cluster being corrected: transformed boulders plus one draggable centroid handle. */
export interface SketchClusterDraft{data:GeoJSON.FeatureCollection;handle:[number,number];label:string;onDrag:(coordinate:[number,number])=>void}
export interface WorkspaceMapEditing {
  coordinatePicking:boolean;
  onCoordinatePick:(longitude:number,latitude:number)=>void;
  geometryDraft?:PlaceGeometryDraft;
  geometryFrame?:{key:number;coordinates:BoundaryCoordinate[]};
  marker?:[number,number];
  trailDraft?:import('./map-line-draft.js').MapLineDraft;
  approachDraft?:WorkspaceApproachDraft;
  sketchDraft?:SketchClusterDraft;
}
