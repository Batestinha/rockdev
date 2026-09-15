import {z} from "zod";

export const roadCorridorPolicy="osm-vehicle-road-corridor-v1";
const sha=z.string().regex(/^[a-f0-9]{64}$/u);
export const RoadCorridorManifestSchema=z.object({
  schemaVersion:z.literal(1),contract:z.literal("topomare.rockdev.road-corridors.v1"),policy:z.literal(roadCorridorPolicy),
  sourceSnapshotId:z.string().min(1).max(240),
  source:z.object({sourceUrl:z.string().url(),sourceSha256:sha,featureSha256:sha,featureByteSize:z.number().int().positive().max(12*1024**3),
    snapshotAt:z.string().datetime(),license:z.literal("ODbL-1.0"),attribution:z.string().min(1).max(500)}).strict(),
  coverage:z.object({west:z.number().min(-32.5).max(-5.2),south:z.number().min(28.5).max(43),
    east:z.number().min(-32.5).max(-5.2),north:z.number().min(28.5).max(43)}).strict().refine(b=>b.west<b.east&&b.south<b.north),
  features:z.object({sha256:sha,byteSize:z.number().int().nonnegative().max(256*1024**2),count:z.number().int().nonnegative().max(500_000)}).strict(),
}).strict();
export type RoadCorridorManifest=z.infer<typeof RoadCorridorManifestSchema>;
const roads=new Set(["motorway","trunk","primary","secondary","tertiary","residential","living_street","service","unclassified",
  "motorway_link","trunk_link","primary_link","secondary_link","tertiary_link"]);
const coordinate=z.tuple([z.number().finite().min(-32.5).max(-5.2),z.number().finite().min(28.5).max(43)]);
const Feature=z.object({type:z.literal("Feature"),id:z.string().max(255),
  geometry:z.object({type:z.literal("LineString"),coordinates:z.array(coordinate).min(2).max(100_000)}).strict(),
  properties:z.record(z.string().max(20_000)).refine(p=>Object.keys(p).length<=4096)}).strict();

/** A mapped vehicle road is a review cue. Its inferred width is never recorded
 * as a surveyed footprint, paved material, or human-negative observation. */
export function prepareRoadCorridor(raw:unknown) {
  const feature=Feature.parse(raw),tags=feature.properties;
  if(!roads.has(tags.highway??""))throw new Error("Corridor feature is not a supported vehicle road");
  if((tags.bridge&&tags.bridge!=="no")||(tags.tunnel&&tags.tunnel!=="no")||Number(tags.layer??0)!==0)
    throw new Error("Grade-separated roads cannot be ground corridors");
  if(tags["@type"]!=="way"||!/^\d+$/u.test(tags["@id"]??""))throw new Error("Road corridor lacks its original OSM way identity");
  const widthText=tags.width?.trim(),width=widthText&&/^\d+(?:\.\d+)?(?:\s*m)?$/u.test(widthText)?Number.parseFloat(widthText):undefined;
  const explicit=width!==undefined&&width>=1&&width<=60;
  const widthMetres=explicit?width:3;
  return {featureId:`osm:way:${tags["@id"]}`,geometry:feature.geometry,bufferMetres:widthMetres/2,
    properties:{osmType:"way",osmId:tags["@id"],tags,kind:"ROAD_CORRIDOR",policy:roadCorridorPolicy,
      verifiedFootprint:false,uncertain:true,reviewOnly:true,gradeSeparated:false,widthMetres,
      widthEvidence:explicit?"OSM_EXPLICIT_WIDTH":"CONSERVATIVE_REVIEW_WIDTH",sourceEvidence:"OSM_ROAD_CENTERLINE"}};
}
