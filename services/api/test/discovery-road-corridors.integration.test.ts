import {randomUUID,createHash} from "node:crypto";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {describe,expect,it} from "vitest";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {importDiscoveryRoadCorridors} from "../../../scripts/import-discovery-road-corridors.js";
import {discoveryArtificialExclusions} from "../src/rockdev/discovery-geology-service.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)("source-bound road corridor review (isolated PostGIS)",()=>{
  it("adds replayable review context without changing mapped data, and retires it with a replacement packet",async()=>{
    const directory=await mkdtemp(join(tmpdir(),"road-corridor-integration-"));
    try {await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const snapshot=randomUUID(),sourceSha="a".repeat(64),featureSha="b".repeat(64),sourceUrl="https://example.org/retained-road-source.pbf";
      const coverage={receipt:{featureSha256:featureSha,featureByteSize:1000},territories:["MAINLAND"]};
      await c.query("UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active");
      await c.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,$2,$3,clock_timestamp(),'ODbL-1.0','Fixture',$4,0,true)`,[snapshot,sourceUrl,sourceSha,JSON.stringify(coverage)]);
      const road={type:"Feature",id:"w12",geometry:{type:"LineString",coordinates:[[-9.1,38.44],[-9.1,38.441]]},
        properties:{"@id":"12","@type":"way",highway:"residential"}};
      const body=JSON.stringify(road)+"\n",path=join(directory,"roads.ndjson");await writeFile(path,body);
      const manifest={schemaVersion:1,contract:"topomare.rockdev.road-corridors.v1",policy:"osm-vehicle-road-corridor-v1",sourceSnapshotId:snapshot,
        source:{sourceUrl,sourceSha256:sourceSha,featureSha256:featureSha,featureByteSize:1000,snapshotAt:"2026-09-13T00:00:00Z",license:"ODbL-1.0",attribution:"OSM fixture"},
        coverage:{west:-9.101,south:38.439,east:-9.099,north:38.442},features:{sha256:createHash("sha256").update(body).digest("hex"),byteSize:Buffer.byteLength(body),count:1}};
      await c.query("SET LOCAL ROLE rockdev_api");
      const imported=await importDiscoveryRoadCorridors(pool as never,path,manifest);
      expect(imported).toMatchObject({featureCount:1,replayed:false});
      expect(await importDiscoveryRoadCorridors(pool as never,path,manifest)).toMatchObject({...imported,replayed:true});
      const point={type:"Point",coordinates:[-9.1,38.4405]},footprint={type:"Polygon",coordinates:[[[-9.10005,38.44045],[-9.09995,38.44045],[-9.09995,38.44055],[-9.10005,38.44055],[-9.10005,38.44045]]]};
      expect(await discoveryArtificialExclusions(c,footprint,"BOULDER",null,null,point))
        .toEqual([`ROAD_CORRIDOR_ANCHOR_REVIEW:${imported.packetSha256}:osm:way:12`]);
      expect(await discoveryArtificialExclusions(c,footprint,"BOULDER",null,null,point,{allowInferred:false})).toEqual([]);
      expect(await discoveryArtificialExclusions(c,footprint,"BOULDER",null,null,{type:"Point",coordinates:[-9.0999,38.4405]})).toEqual([]);
      expect((await c.query("SELECT coverage FROM rockdev.geographic_search_snapshots WHERE snapshot_id=$1",[snapshot])).rows[0].coverage).toEqual(coverage);
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_exclusion_features WHERE snapshot_id=$1",[snapshot])).rows[0].n).toBe(0);
      await expect(importDiscoveryRoadCorridors(pool as never,path,{...manifest,source:{...manifest.source,sourceSha256:"c".repeat(64)}}))
        .rejects.toThrow("current geographic extraction");
      const duplicatePath=join(directory,"duplicate.ndjson");await writeFile(duplicatePath,body+body);
      await expect(importDiscoveryRoadCorridors(pool as never,duplicatePath,{...manifest,features:{
        sha256:createHash("sha256").update(body+body).digest("hex"),byteSize:Buffer.byteLength(body+body),count:2}})).rejects.toThrow("duplicate key");
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_road_corridor_packets WHERE geographic_snapshot_id=$1",[snapshot])).rows[0].n).toBe(1);
      expect(await discoveryArtificialExclusions(c,footprint,"BOULDER",null,null,point))
        .toEqual([`ROAD_CORRIDOR_ANCHOR_REVIEW:${imported.packetSha256}:osm:way:12`]);
      const emptyPath=join(directory,"empty.ndjson");await writeFile(emptyPath,"");
      await importDiscoveryRoadCorridors(pool as never,emptyPath,{...manifest,features:{sha256:createHash("sha256").update("").digest("hex"),byteSize:0,count:0}});
      expect(await discoveryArtificialExclusions(c,footprint,"BOULDER",null,null,point)).toEqual([]);
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_road_corridors WHERE packet_sha256=$1",[imported.packetSha256])).rows[0].n).toBe(1);
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_observations")).rows[0].n).toBe(0);
    });} finally {await rm(directory,{recursive:true,force:true});}
  },30_000);
});
