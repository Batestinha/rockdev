import {createHash,randomUUID} from "node:crypto";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {DatabaseSync} from "node:sqlite";
import {describe,it,expect} from "vitest";
import {applyFieldProjection,FieldProjectionSnapshotSchema} from "../src/rockdev/mergin-offline-publisher.js";
import {createRockdevFieldGeoPackageExtractor} from "../src/rockdev/mergin-rockdev-field-extractor.js";

describe("national field-v3",()=>{
  it("projects and extracts standalone places with lifecycle and rejects the wrong marker",async()=>{
    const directory=await mkdtemp(join(tmpdir(),"national-field-")),path=join(directory,"rockdev.gpkg");
    const database=new DatabaseSync(path);const ids:string[]=[];
    try {
      database.exec(await readFile(new URL("../../../ops/mergin-project-v3/rockdev-field-v3.sql",import.meta.url),"utf8"));
      for(const kind of ["AREA","SECTOR","BOULDER"] as const) {
        const sourceFeatureId=randomUUID();ids.push(sourceFeatureId);
        const projection=FieldProjectionSnapshotSchema.parse({schemaVersion:3,fieldSchemaVersion:"rockdev-field-v3",
          projectionIntentId:randomUUID(),sourceFeatureId,kind,parentFeatureId:null,name:`Standalone ${kind}`,
          lifecycle:"DEVELOPMENT_STARTED",aggregateRevision:2,geometryRevision:1,notes:null,
          location:{type:"Point",coordinates:[-25.5,37.8]},observedAt:"2026-09-14T00:00:00.000Z"});
        applyFieldProjection(database,projection);
        expect(()=>applyFieldProjection(database,{...projection,schemaVersion:2,fieldSchemaVersion:"rockdev-field-v2"} as never)).toThrow();
      }
      database.close();
      const bytes=await readFile(path),hash=(algorithm:string)=>createHash(algorithm).update(bytes).digest("hex");
      const input={providerNamespace:"test",upstreamProjectId:randomUUID(),projectPath:"topomare/rockdev-field-v3",projectVersion:1,
        expectedFieldSchemaVersion:"rockdev-field-v3",merginAuthor:"fixture",sourceGeoPackage:{path:"rockdev.gpkg",bytes,size:bytes.length,
          sha1:hash("sha1"),sha256:hash("sha256"),changeKind:"ADDED" as const},nativeChangeset:null,nativeChangesetSha256:null};
      const extract=createRockdevFieldGeoPackageExtractor(),result=await extract(input);
      expect(result.fieldSchemaVersion).toBe("rockdev-field-v3");
      expect(result.changes.map(c=>c.featureId).sort()).toEqual(ids.sort());
      for(const change of result.changes)expect(change).toMatchObject({payload:{parentFeatureId:null,lifecycle:"DEVELOPMENT_STARTED"}});
      await expect(extract({...input,expectedFieldSchemaVersion:"rockdev-field-v2"})).rejects.toMatchObject({code:"unsupported_field_schema"});
    } finally {try{database.close();}catch{}await rm(directory,{recursive:true,force:true});}
  });
});
