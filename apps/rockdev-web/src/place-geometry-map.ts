import { RockdevRegionCreateV2RequestSchema } from "@topomare/rockdev-contracts";

export type BoundaryCoordinate = [number,number];
export type PlaceGeometryDraft = {
  vertices: BoundaryCoordinate[];
  footprint?:GeoJSON.Polygon|GeoJSON.MultiPolygon;
  labelPoint?: BoundaryCoordinate;
  selectedVertex?: number;
  seeds?: { placeId:string; name:string; location:BoundaryCoordinate }[];
};

export function boundaryFootprint(vertices:BoundaryCoordinate[]) {
  const ring=vertices.map(point=>[...point] as BoundaryCoordinate);
  if(ring.length>1&&ring[0]![0]===ring.at(-1)![0]&&ring[0]![1]===ring.at(-1)![1])ring.pop();
  if(ring.length<3)throw new Error("Add at least three boundary vertices");
  return RockdevRegionCreateV2RequestSchema.shape.footprint.parse({type:"Polygon",coordinates:[[...ring,[...ring[0]!]]]});
}

export function geometryDraftGeoJson(draft?:PlaceGeometryDraft):GeoJSON.FeatureCollection {
  if(!draft)return {type:"FeatureCollection",features:[]};
  const features:GeoJSON.Feature[]=[];
  if(draft.vertices.length>=2)features.push({type:"Feature",properties:{kind:"boundary"},geometry:{type:"LineString",
    coordinates:draft.vertices.length>=3?[...draft.vertices,draft.vertices[0]!]:draft.vertices}});
  if(draft.footprint)features.push({type:'Feature',properties:{kind:'area'},geometry:draft.footprint});
  else if(draft.vertices.length>=3)features.push({type:"Feature",properties:{kind:"area"},geometry:{type:"Polygon",coordinates:[[...draft.vertices,draft.vertices[0]!]]}});
  draft.vertices.forEach((coordinate,index)=>features.push({type:"Feature",properties:{kind:"vertex",index,selected:index===draft.selectedVertex},geometry:{type:"Point",coordinates:coordinate}}));
  if(draft.labelPoint)features.push({type:"Feature",properties:{kind:"label"},geometry:{type:"Point",coordinates:draft.labelPoint}});
  for(const seed of draft.seeds??[])features.push({type:"Feature",properties:{kind:"seed",placeId:seed.placeId,name:seed.name},geometry:{type:"Point",coordinates:seed.location}});
  return {type:"FeatureCollection",features};
}
