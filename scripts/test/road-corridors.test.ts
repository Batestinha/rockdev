import {createHash} from "node:crypto";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe,expect,it,vi} from "vitest";
import {prepareRoadCorridor,RoadCorridorManifestSchema} from "../lib/road-corridors.js";
import {importDiscoveryRoadCorridors} from "../import-discovery-road-corridors.js";

const feature=(tags:Record<string,string>={})=>({type:"Feature",id:"w12",geometry:{type:"LineString",coordinates:[[-9.1,38.44],[-9.099,38.441]]},
  properties:{"@id":"12","@type":"way",highway:"residential",...tags}});
describe("inferred road corridor import",()=>{
  it("records a conservative width as review uncertainty, while preserving explicit width provenance",()=>{
    expect(prepareRoadCorridor(feature())).toMatchObject({featureId:"osm:way:12",bufferMetres:1.5,
      properties:{kind:"ROAD_CORRIDOR",widthMetres:3,verifiedFootprint:false,uncertain:true,reviewOnly:true,widthEvidence:"CONSERVATIVE_REVIEW_WIDTH"}});
    expect(prepareRoadCorridor(feature({width:"6 m",surface:"asphalt"}))).toMatchObject({bufferMetres:3,
      properties:{widthMetres:6,verifiedFootprint:false,widthEvidence:"OSM_EXPLICIT_WIDTH"}});
    expect(prepareRoadCorridor(feature({width:"unknown"})).properties.widthEvidence).toBe("CONSERVATIVE_REVIEW_WIDTH");
  });
  it("does not treat trails, pedestrian ways or grade-separated roads as ground vehicle corridors",()=>{
    for(const tags of [{highway:"path"},{highway:"footway"},{highway:"track"},{highway:"pedestrian"},
      {bridge:"yes"},{tunnel:"yes"},{layer:"1"},{layer:"-1"},{layer:"unknown"}])expect(()=>prepareRoadCorridor(feature(tags))).toThrow();
    expect(prepareRoadCorridor(feature({bridge:"no",tunnel:"no",layer:"0"})).featureId).toBe("osm:way:12");
  });
  it("rejects corrupt retained feature bytes before obtaining a database connection",async()=>{
    const directory=await mkdtemp(join(tmpdir(),"road-corridor-test-"));
    try {
      const bytes=JSON.stringify(feature())+"\n",path=join(directory,"features.ndjson");await writeFile(path,bytes);
      const manifest=RoadCorridorManifestSchema.parse({schemaVersion:1,contract:"topomare.rockdev.road-corridors.v1",policy:"osm-vehicle-road-corridor-v1",
        sourceSnapshotId:"fixture",source:{sourceUrl:"https://example.org/source.pbf",sourceSha256:"a".repeat(64),featureSha256:"b".repeat(64),
          featureByteSize:1000,snapshotAt:"2026-09-13T00:00:00Z",license:"ODbL-1.0",attribution:"OSM fixture"},
        coverage:{west:-9.2,south:38.3,east:-9,north:38.5},features:{sha256:createHash("sha256").update("different").digest("hex"),byteSize:Buffer.byteLength(bytes),count:1}});
      const connect=vi.fn();
      await expect(importDiscoveryRoadCorridors({connect} as never,path,manifest)).rejects.toThrow("immutable manifest");
      expect(connect).not.toHaveBeenCalled();
    } finally {await rm(directory,{recursive:true,force:true});}
  });
});
