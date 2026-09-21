import {createHash,randomUUID} from "node:crypto";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {canonicalJson,type RockdevOfflineOperationV6} from "@topomare/rockdev-contracts";
import {describe,expect,it} from "vitest";
import {
  applyFieldProjection,
  applyOfflineOperations,
  FieldSubjectProjectionSnapshotV5Schema,
} from "../src/rockdev/mergin-offline-publisher.js";
import {
  createRockdevFieldGeoPackageExtractor,
  ROCKDEV_FIELD_SCHEMA_V5,
} from "../src/rockdev/mergin-rockdev-field-extractor.js";

describe("national field-v5",()=>{
  it("projects and extracts canonical place/problem characteristics and applies only characteristic patches",async()=>{
    const directory=await mkdtemp(join(tmpdir(),"national-field-v5-"));
    const path=join(directory,"rockdev.gpkg");
    const database=new DatabaseSync(path);
    const observedAt="2026-09-21T10:00:00.000Z";
    const regionId=randomUUID(),areaId=randomUUID(),sectorId=randomUUID(),boulderId=randomUUID(),problemId=randomUUID();
    try {
      database.exec(await readFile(new URL("../../../ops/mergin-project-v5/rockdev-field-v5.sql",import.meta.url),"utf8"));
      const places=[
        {id:regionId,kind:"REGION" as const,parent:null,name:"Field region",location:{type:"Point" as const,coordinates:[-8.5,40]}},
        {id:areaId,kind:"AREA" as const,parent:regionId,name:"Field area",location:{type:"Point" as const,coordinates:[-8.501,40]}},
        {id:sectorId,kind:"SECTOR" as const,parent:areaId,name:"Field sector",location:{type:"Point" as const,coordinates:[-8.502,40]}},
        {id:boulderId,kind:"BOULDER" as const,parent:sectorId,name:"Field boulder",location:{type:"Point" as const,coordinates:[-8.503,40]}},
      ];
      for(const place of places)applyFieldProjection(database,FieldSubjectProjectionSnapshotV5Schema.parse({
        schemaVersion:5,fieldSchemaVersion:"rockdev-field-v5",subjectKind:"PLACE",projectionIntentId:randomUUID(),
        sourceFeatureId:place.id,kind:place.kind,parentFeatureId:place.parent,name:place.name,
        lifecycle:"DEVELOPMENT_ADVANCED",aggregateRevision:1,geometryRevision:1,notes:null,
        ...(place.kind==="BOULDER"?{featureKind:"BOULDER" as const}:{}),
        characteristics:place.kind==="BOULDER"?[{key:"TIDE_DEPENDENT",valueSchemaVersion:1,value:{}}]:[],
        location:place.location,observedAt,
      }));
      applyFieldProjection(database,FieldSubjectProjectionSnapshotV5Schema.parse({
        schemaVersion:5,fieldSchemaVersion:"rockdev-field-v5",subjectKind:"PROBLEM",projectionIntentId:randomUUID(),
        sourceFeatureId:problemId,boulderFeatureId:boulderId,problemName:"Field problem",stableCode:"R001",
        metadataRevision:1,characteristics:[{key:"LANDING",valueSchemaVersion:1,value:{stars:2}}],observedAt,
      }));

      const operations:RockdevOfflineOperationV6[]=[{
        kind:"PLACE_CHARACTERISTICS_PATCH",operationId:randomUUID(),
        target:{referenceKind:"ASSIGNED_PLACE",placeId:boulderId,sourceFeatureId:boulderId,
          expectedAggregateRevision:1,expectedGeometryRevision:1},expectedRevision:1,observedAt,
        upsert:[{key:"TIDE_DEPENDENT",valueSchemaVersion:1,value:{maximumUsableHeightMetres:1.2,
          referenceStation:"Cascais",datum:"CHART_DATUM"}}],remove:[],
      },{
        kind:"PROBLEM_CHARACTERISTICS_PATCH",operationId:randomUUID(),problemId,expectedRevision:1,observedAt,
        upsert:[{key:"HIGHBALL",valueSchemaVersion:1,value:{heightMetres:6}}],remove:[],
      }];
      applyOfflineOperations(database,operations);
      expect(database.prepare("SELECT aggregate_revision,characteristics_json FROM development_places WHERE id=?")
        .get(boulderId)).toEqual({aggregate_revision:2,characteristics_json:canonicalJson(operations[0].upsert)});
      const projectedProblem=database.prepare(`SELECT boulder_id,problem_name,stable_code,metadata_revision,characteristics_json
        FROM development_problems WHERE id=?`).get(problemId);
      expect(projectedProblem).toMatchObject({boulder_id:boulderId,problem_name:"Field problem",stable_code:"R001",metadata_revision:2});
      expect(JSON.parse(String((projectedProblem as {characteristics_json:string}).characteristics_json))).toEqual([
        operations[1].upsert[0],{key:"LANDING",valueSchemaVersion:1,value:{stars:2}},
      ]);
      database.close();

      const bytes=await readFile(path),hash=(algorithm:string)=>createHash(algorithm).update(bytes).digest("hex");
      const result=await createRockdevFieldGeoPackageExtractor()({providerNamespace:"test",upstreamProjectId:randomUUID(),
        projectPath:"topomare/rockdev-field-v5",projectVersion:2,expectedFieldSchemaVersion:ROCKDEV_FIELD_SCHEMA_V5,
        merginAuthor:"fixture",sourceGeoPackage:{path:"rockdev.gpkg",bytes,size:bytes.length,sha1:hash("sha1"),
          sha256:hash("sha256"),changeKind:"ADDED"},nativeChangeset:null,nativeChangesetSha256:null});
      expect(result.fieldSchemaVersion).toBe("rockdev-field-v5");
      expect(result.changes).toHaveLength(5);
      expect(result.changes).toContainEqual(expect.objectContaining({entityKind:"DEVELOPMENT_PLACE",featureId:boulderId,
        payload:expect.objectContaining({aggregateRevision:2,characteristics:operations[0].upsert})}));
      expect(result.changes).toContainEqual(expect.objectContaining({entityKind:"DEVELOPMENT_PROBLEM",featureId:problemId,
        payload:expect.objectContaining({boulderFeatureId:boulderId,metadataRevision:2})}));
    } finally {
      try{database.close();}catch{}
      await rm(directory,{recursive:true,force:true});
    }
  });
});
