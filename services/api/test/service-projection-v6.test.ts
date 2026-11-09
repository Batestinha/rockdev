import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {describe,expect,it,vi} from "vitest";
import {canonicalJson} from "@topomare/rockdev-contracts";
import {applyServiceProjectionV6,serviceProjectionMarkerBytes,serviceProjectionMarkerPath}
  from "../src/rockdev/service-projection-v6.js";
import {geoPackagePoint,MerginCeOfflinePublisherTransport} from "../src/rockdev/mergin-offline-publisher.js";
import {MerginReconciliationService} from "../src/rockdev/mergin-reconciliation-service.js";

const boulder="11111111-1111-4111-8111-111111111111";
const problem="22222222-2222-4222-8222-222222222222";
const actor="33333333-3333-4333-8333-333333333333";
const mutation="44444444-4444-4444-8444-444444444444";

describe("service-authored field-v6 projection",()=>{
  it('retains historical humans while projecting an attributed owner service event into an older native package',()=>{
    const database=new DatabaseSync(':memory:'),oldId='99999999-9999-4999-8999-999999999999';
    try{
      database.exec(readFileSync(new URL('../../../ops/mergin-project-v5/rockdev-field-v5.sql',import.meta.url),'utf8'));
      // A previously published stage upgrade leaves SQLite's quoted table
      // name, while its older geometry constraint still needs the owner upgrade.
      database.exec('ALTER TABLE development_places RENAME TO quoted_place_fixture; ALTER TABLE quoted_place_fixture RENAME TO development_places;');
      database.exec(`CREATE TABLE rockdev_service_projection_v6(record_kind TEXT NOT NULL,record_id TEXT NOT NULL,
        mutation_id TEXT NOT NULL UNIQUE,aggregate_revision INTEGER NOT NULL,snapshot_sha256 TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,human_actor_user_id TEXT NOT NULL,PRIMARY KEY(record_kind,record_id))`);
      database.prepare('INSERT INTO rockdev_service_projection_v6 VALUES(?,?,?,?,?,?,?)').run('PLACE',oldId,oldId,1,'retained','{}',actor);
      const snapshot={schemaVersion:6,contract:'topomare.rockdev.service-projection.v6',mutationId:mutation,
        recordKind:'PLACE',recordId:boulder,placeId:boulder,fieldKey:'STRUCTURAL',fieldRevision:1,
        actorUserId:null,ownerChange:{sequence:'42',actor:'service:rockingest',decisionId:'retained-approval',mutationId:mutation,
          occurredAt:'2026-11-06T12:00:00Z'},subjectKind:'CONTAINER_PLACE',characteristics:[],
        record:{id:boulder,kind:'REGION',parent_feature_id:null,name:'Owner region',lifecycle:'DEVELOPMENT_ADVANCED',
          aggregate_revision:2,geometry_revision:2,source_feature_id:boulder,location:null,updated_at:'2026-11-06T12:00:00Z'}};
      applyServiceProjectionV6(database,snapshot);
      expect(database.prepare('SELECT human_actor_user_id FROM rockdev_service_projection_v6 WHERE record_id=?').get(oldId))
        .toMatchObject({human_actor_user_id:actor});
      const row=database.prepare('SELECT human_actor_user_id,snapshot_json FROM rockdev_service_projection_v6 WHERE record_id=?').get(boulder)!;
      expect(row.human_actor_user_id).toBeNull();expect(JSON.parse(String(row.snapshot_json)).ownerChange).toEqual(snapshot.ownerChange);
      expect(()=>applyServiceProjectionV6(database,{...snapshot,ownerChange:undefined})).toThrow(/owner event/);
      expect(database.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    }finally{database.close();}
  });
  it("accepts a growing Mergin finish response and verifies the committed marker",async()=>{
    const directory=mkdtempSync(join(tmpdir(),"rockdev-service-finish-"));
    const path=join(directory,"rockdev.gpkg"),observedAt="2026-09-24T12:00:00.000Z";
    const sha1=(bytes:Uint8Array)=>createHash("sha1").update(bytes).digest("hex");
    try{
      const database=new DatabaseSync(path);
      try{
        database.exec(readFileSync(new URL("../../../ops/mergin-project-v5/rockdev-field-v5.sql",import.meta.url),"utf8"));
        database.prepare(`INSERT INTO development_places(id,kind,parent_id,name,lifecycle,
          aggregate_revision,geometry_revision,observed_at) VALUES(?,'BOULDER',NULL,
          'Before','POTENTIAL_UNVISITED',1,1,?)`).run(boulder,observedAt);
      }finally{database.close();}
      const files=new Map<string,Buffer>([["rockdev.gpkg",readFileSync(path)]]);
      const projectId="55555555-5555-4555-8555-555555555555",transaction="66666666-6666-4666-8666-666666666666";
      const uploads=new Map<string,Buffer>();
      let version=1,changes:{added:Array<{path:string;chunks:string[]}>;
        updated:Array<{path:string;chunks:string[]}>;removed:Array<{path:string;size:number;checksum:string}>}|undefined;
      const meta=(file:string)=>({path:file,size:files.get(file)!.length,checksum:sha1(files.get(file)!)});
      const versionChanges=new Map<number,{added:unknown[];updated:unknown[];removed:unknown[]}>([[1,{added:[meta("rockdev.gpkg")],updated:[],removed:[]}]]);
      let listings=0;
      const response=(value:unknown)=>new Response(JSON.stringify(value),{
        headers:{"content-type":"application/json"}});
      const fetcher:typeof fetch=async(raw,init)=>{
        const url=new URL(String(raw));
        if(url.pathname==="/v1/auth/login")return response({username:"service-writer",session:{token:"session"}});
        if(url.pathname==="/v1/project/versions/paginated/field/rockdev")
          return response({count:version,versions:[{name:`v${version}`,namespace:"field",project_name:"rockdev"}]});
        const detail=url.pathname.match(new RegExp(`^/v1/project/version/${projectId}/v(\\d+)$`));
        if(detail){const changed=versionChanges.get(Number(detail[1]));if(!changed)return new Response(null,{status:404});
          return response({name:`v${detail[1]}`,author:"service-writer",namespace:"field",project_name:"rockdev",
            created:observedAt,changes:changed});}
        if(url.pathname==="/v1/project/field/rockdev")listings++;
        if(url.pathname==="/v1/project/field/rockdev")return response({id:projectId,
          namespace:"field",name:"rockdev",version:`v${version}`,
          files:[...files].map(([file,bytes])=>({path:file,size:bytes.length,checksum:sha1(bytes)}))});
        if(url.pathname==="/v1/project/raw/field/rockdev"){
          const bytes=files.get(url.searchParams.get("file")??"");
          return bytes?new Response(new Uint8Array(bytes),{headers:{"content-type":"application/octet-stream"}}):
            new Response(null,{status:404});
        }
        if(url.pathname==="/v1/project/push/field/rockdev"){
          changes=(JSON.parse(String(init?.body)) as {changes:typeof changes}).changes;
          return response({transaction});
        }
        if(url.pathname.startsWith(`/v1/project/push/chunk/${transaction}/`)){
          uploads.set(url.pathname.split("/").at(-1)!,Buffer.from(init?.body as Uint8Array));
          return response({ok:true});
        }
        if(url.pathname===`/v1/project/push/finish/${transaction}`){
          const removed=changes!.removed.map(file=>{const bytes=files.get(file.path);
            if(!bytes||bytes.length!==file.size||sha1(bytes)!==file.checksum)throw Error("removed file differs");
            return meta(file.path);});
          for(const file of changes!.removed)files.delete(file.path);
          for(const file of [...changes!.added,...changes!.updated])files.set(file.path,uploads.get(file.chunks[0]!)!);
          version++;
          versionChanges.set(version,{added:changes!.added.map(file=>meta(file.path)),updated:changes!.updated.map(file=>meta(file.path)),removed});
          return response({ok:true,project:"x".repeat(19_000)});
        }
        throw Error(`Unexpected Mergin request: ${url.pathname}`);
      };
      const snapshot={schemaVersion:6,contract:"topomare.rockdev.service-projection.v6",
        mutationId:mutation,recordKind:"PLACE",recordId:boulder,placeId:boulder,fieldKey:"NAME",
        fieldRevision:2,actorUserId:actor,subjectKind:"BOULDER",characteristics:[],
        record:{id:boulder,parent_feature_id:null,name:"After",feature_kind:"BOULDER",
          lifecycle:"POTENTIAL_UNVISITED",aggregate_revision:2,geometry_revision:1,
          source_feature_id:boulder,location:null,updated_at:observedAt}};
      const transport=new MerginCeOfflinePublisherTransport("https://mergin.example.test",1000,fetcher);
      await expect(transport.publishServiceProjection({projectPath:"field/rockdev",
        upstreamProjectId:projectId,credential:{login:"service-writer",password:"private",
          expiresAt:new Date(Date.now()+90_000).toISOString()},snapshot}))
        .resolves.toEqual({projectVersion:2,author:"service-writer",pruned:[],absent:[]});
      expect(files.has(serviceProjectionMarkerPath(mutation))).toBe(true);
      expect(listings).toBe(1);
      // A first attempt never reads the whole listing, which grows with every publication.
      const next={...snapshot,mutationId:"77777777-7777-4777-8777-777777777778",fieldRevision:3,
        record:{...snapshot.record,name:"Again",aggregate_revision:3}};
      await expect(transport.publishServiceProjection({projectPath:"field/rockdev",
        upstreamProjectId:projectId,credential:{login:"service-writer",password:"private",
          expiresAt:new Date(Date.now()+90_000).toISOString()},snapshot:next,firstAttempt:true}))
        .resolves.toEqual({projectVersion:3,author:"service-writer",pruned:[],absent:[]});
      expect(listings).toBe(1);
      expect(files.has(serviceProjectionMarkerPath(next.mutationId))).toBe(true);
      // A later publication removes earlier verified markers; one already gone is only reported.
      const prunable=[mutation,next.mutationId].map(id=>({path:serviceProjectionMarkerPath(id),
        size:files.get(serviceProjectionMarkerPath(id))!.length,checksum:sha1(files.get(serviceProjectionMarkerPath(id))!)}));
      const gone={path:serviceProjectionMarkerPath("77777777-7777-4777-8777-777777777779"),size:10,checksum:"a".repeat(40)};
      const third={...snapshot,mutationId:"77777777-7777-4777-8777-77777777777a",fieldRevision:4,
        record:{...snapshot.record,name:"Third",aggregate_revision:4}};
      await expect(transport.publishServiceProjection({projectPath:"field/rockdev",
        upstreamProjectId:projectId,credential:{login:"service-writer",password:"private",
          expiresAt:new Date(Date.now()+90_000).toISOString()},snapshot:third,firstAttempt:true,prune:[...prunable,gone]}))
        .resolves.toEqual({projectVersion:4,author:"service-writer",pruned:prunable.map(item=>item.path),absent:[gone.path]});
      expect(listings).toBe(2);
      expect(prunable.some(item=>files.has(item.path))).toBe(false);
      expect(files.has(serviceProjectionMarkerPath(third.mutationId))).toBe(true);
      expect((versionChanges.get(4)!.removed as Array<{path:string}>).map(file=>file.path).sort()).toEqual(prunable.map(item=>item.path).sort());
      await expect(transport.publishServiceProjection({projectPath:"field/rockdev",upstreamProjectId:projectId,
        credential:{login:"service-writer",password:"private",expiresAt:new Date(Date.now()+90_000).toISOString()},
        snapshot:third,prune:[{path:"rockdev.gpkg",size:1,checksum:"a".repeat(40)}]})).rejects.toThrow(/Only service projection markers/);
    }finally{rmSync(directory,{recursive:true,force:true});}
  });

  it("upgrades a published field-v5 package for Potential containers without losing existing rows",()=>{
    const database=new DatabaseSync(":memory:");
    const region="77777777-7777-4777-8777-777777777777";
    const observedAt="2026-09-24T12:00:00.000Z";
    try{
      database.exec(readFileSync(new URL("../../../ops/mergin-project-v5/rockdev-field-v5.sql",import.meta.url),"utf8"));
      database.prepare(`INSERT INTO development_places
        (fid,id,kind,parent_id,name,lifecycle,aggregate_revision,geometry_revision,observed_at,geom)
        VALUES(42,?,'REGION',NULL,'Region','DEVELOPMENT_STARTED',1,1,?,?)`)
        .run(region,observedAt,geoPackagePoint(-8.5,40));
      database.prepare(`INSERT INTO development_places
        (id,kind,parent_id,name,lifecycle,aggregate_revision,geometry_revision,observed_at)
        VALUES(?,'BOULDER',?,'Boulder','POTENTIAL_UNVISITED',1,1,?)`)
        .run(boulder,region,observedAt);
      const projection=(id:string,revision:number)=>({schemaVersion:6,
        contract:"topomare.rockdev.service-projection.v6",mutationId:id,
        recordKind:"PLACE",recordId:region,placeId:region,fieldKey:"STRUCTURAL",
        fieldRevision:1,actorUserId:actor,subjectKind:"CONTAINER_PLACE",characteristics:[],
        record:{id:region,kind:"REGION",parent_feature_id:null,name:"Region",
          lifecycle:"POTENTIAL_UNVISITED",aggregate_revision:revision,geometry_revision:1,
          source_feature_id:region,location:{type:"Point",coordinates:[-8.5,40]},updated_at:observedAt}});
      applyServiceProjectionV6(database,projection(mutation,2));
      expect(database.prepare("SELECT fid,lifecycle FROM development_places WHERE id=?").get(region))
        .toMatchObject({fid:42,lifecycle:"POTENTIAL_UNVISITED"});
      expect(database.prepare("SELECT parent_id FROM development_places WHERE id=?").get(boulder))
        .toMatchObject({parent_id:region});
      expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      applyServiceProjectionV6(database,projection("55555555-5555-4555-8555-555555555555",3));
      expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    }finally{database.close();}
  });

  it("verifies a native echo without applying a second Rockdev field edit",async()=>{
    const projectId="rockdev-field-v5",author="rockdev-service-writer";
    const snapshot={schemaVersion:6,contract:"topomare.rockdev.service-projection.v6",
      mutationId:mutation,recordKind:"PLACE",recordId:boulder,placeId:boulder,fieldKey:"NAME",
      fieldRevision:2,actorUserId:actor,subjectKind:"BOULDER",characteristics:[],
      record:{id:boulder,parent_feature_id:null,name:"Committed name",feature_kind:"BOULDER",
        lifecycle:"POTENTIAL_UNVISITED",aggregate_revision:2,geometry_revision:1,
        source_feature_id:boulder,location:null,updated_at:"2026-09-24T12:00:00.000Z"}};
    const bytes=serviceProjectionMarkerBytes(snapshot as never);
    const sha256=(value:string|Buffer)=>createHash("sha256").update(value).digest("hex");
    const marker={kind:"SERVICE_PROJECTION_V6",ledgerId:mutation,path:serviceProjectionMarkerPath(mutation),
      size:bytes.length,sha1:createHash("sha1").update(bytes).digest("hex"),sha256:sha256(bytes)};
    const version={projectVersion:7,fieldSchemaVersion:"rockdev-field-v5",merginAuthor:author,
      publicationMarkers:[marker],provenanceKind:"MERGIN_NATIVE_GPKG_V1",
      changes:[{entityKind:"DEVELOPMENT_PLACE",featureId:boulder}],changesetSha256:"a".repeat(64),
      versionManifestSha256:"b".repeat(64),sourceGeoPackagePath:"rockdev.gpkg",
      sourceGeoPackageSize:1024,sourceGeoPackageSha1:"c".repeat(40),
      sourceGeoPackageSha256:"d".repeat(64),sourceChangeKind:"UPDATED",
      nativeChangesetSha256:"e".repeat(64),canonicalPayload:"{}"};
    const ledger={mutation_id:mutation,target_project_id:projectId,actor_user_id:actor,
      record_kind:"PLACE",record_id:boulder,aggregate_revision:"2",snapshot,
      snapshot_sha256:sha256(canonicalJson(snapshot)),marker_sha256:marker.sha256,
      native_service_author:author,native_version:null,state:"PUBLISHING"};
    const statements:string[]=[];
    const client={query:vi.fn(async(sql:string)=>{statements.push(sql);
      return sql.includes("FROM rockdev.service_projection_ledger_v6")?{rows:[ledger],rowCount:1}:
        {rows:[],rowCount:1};})};
    const service=new MerginReconciliationService({} as never,{} as never);
    const verify=(service as unknown as {reconcileServiceProjectionEcho:(
      db:typeof client,project:unknown,version:unknown)=>Promise<unknown>}).reconcileServiceProjectionEcho
      .bind(service);
    await expect(verify(client,{id:projectId},version)).resolves.toMatchObject({status:"APPLIED",
      appliedCount:1});
    expect(statements.filter(sql=>/^\s*(INSERT|UPDATE)/u.test(sql))).toHaveLength(3);
    expect(statements.some(sql=>/UPDATE rockdev\.(boulders|development_place_containers|topo_lines)/u.test(sql)))
      .toBe(false);
    statements.length=0;
    await expect(verify(client,{id:projectId},{...version,merginAuthor:"human-writer"}))
      .rejects.toMatchObject({code:"service_projection_echo_unverified"});
    expect(statements.some(sql=>/^\s*(INSERT|UPDATE)/u.test(sql))).toBe(false);
  });

  it("updates an existing native place's parent and feature kind from Rockdev",()=>{
    const database=new DatabaseSync(":memory:");
    const firstParent="77777777-7777-4777-8777-777777777777";
    const nextParent="88888888-8888-4888-8888-888888888888";
    try{
      database.exec(readFileSync(new URL("../../../ops/mergin-project-v5/rockdev-field-v5.sql",import.meta.url),"utf8"));
      const observedAt="2026-09-24T12:00:00.000Z";
      for(const id of [firstParent,nextParent])database.prepare(`INSERT INTO development_places
        (id,kind,parent_id,name,lifecycle,aggregate_revision,geometry_revision,observed_at,geom)
        VALUES(?,'REGION',NULL,'Region','DEVELOPMENT_STARTED',1,1,?,?)`)
        .run(id,observedAt,geoPackagePoint(-8.5,40));
      database.prepare(`INSERT INTO development_places
        (id,kind,parent_id,feature_kind,name,lifecycle,aggregate_revision,geometry_revision,observed_at)
        VALUES(?,'BOULDER',?,'BOULDER','Before','POTENTIAL_UNVISITED',1,1,?)`).run(boulder,firstParent,observedAt);
      applyServiceProjectionV6(database,{schemaVersion:6,contract:"topomare.rockdev.service-projection.v6",
        mutationId:mutation,recordKind:"PLACE",recordId:boulder,placeId:boulder,fieldKey:"STRUCTURAL",
        fieldRevision:1,actorUserId:actor,subjectKind:"BOULDER",characteristics:[],
        record:{id:boulder,parent_feature_id:nextParent,name:"After",feature_kind:"LOW_CLIFF",
          lifecycle:"BUSTED",aggregate_revision:2,geometry_revision:1,source_feature_id:boulder,
          location:null,updated_at:observedAt}});
      expect(database.prepare("SELECT parent_id,feature_kind,name FROM development_places WHERE id=?").get(boulder))
        .toMatchObject({parent_id:nextParent,feature_kind:"LOW_CLIFF",name:"After"});
    }finally{database.close();}
  });

  it("follows an owner reclassifying a container and still refuses a boulder becoming a container",()=>{
    const database=new DatabaseSync(":memory:");
    const region="77777777-7777-4777-8777-777777777777",area="88888888-8888-4888-8888-888888888888";
    const place="99999999-9999-4999-8999-999999999999";
    try{
      database.exec(readFileSync(new URL("../../../ops/mergin-project-v5/rockdev-field-v5.sql",import.meta.url),"utf8"));
      const observedAt="2026-11-08T12:00:00.000Z",point=geoPackagePoint(-8.5,40);
      database.prepare(`INSERT INTO development_places(id,kind,parent_id,name,lifecycle,aggregate_revision,
        geometry_revision,observed_at,geom) VALUES(?,'REGION',NULL,'Region','DEVELOPMENT_STARTED',1,1,?,?)`).run(region,observedAt,point);
      database.prepare(`INSERT INTO development_places(id,kind,parent_id,name,lifecycle,aggregate_revision,
        geometry_revision,observed_at,geom) VALUES(?,'AREA',?,'Area','DEVELOPMENT_STARTED',1,1,?,?)`).run(area,region,observedAt,point);
      database.prepare(`INSERT INTO development_places(id,kind,parent_id,name,lifecycle,aggregate_revision,
        geometry_revision,observed_at,geom) VALUES(?,'SECTOR',?,'Mito','DEVELOPMENT_ADVANCED',54,54,?,?)`).run(place,area,observedAt,point);
      const container=(kind:string,revision:number,parent:string)=>({schemaVersion:6 as const,
        contract:"topomare.rockdev.service-projection.v6" as const,mutationId:crypto.randomUUID(),recordKind:"PLACE" as const,
        recordId:place,placeId:place,fieldKey:"STRUCTURAL" as const,fieldRevision:1,actorUserId:actor,
        subjectKind:"CONTAINER_PLACE" as const,characteristics:[],record:{id:place,kind,parent_feature_id:parent,name:"Mito",
          lifecycle:"DEVELOPMENT_ADVANCED",aggregate_revision:revision,geometry_revision:revision,source_feature_id:place,
          location:{type:"Point",coordinates:[-8.5,40]},updated_at:observedAt}});
      applyServiceProjectionV6(database,container("AREA",96,region) as never);
      expect(database.prepare("SELECT kind,parent_id,aggregate_revision FROM development_places WHERE id=?").get(place))
        .toMatchObject({kind:"AREA",parent_id:region,aggregate_revision:96});
      expect(()=>applyServiceProjectionV6(database,{...container("AREA",97,region),subjectKind:"BOULDER",
        record:{...container("AREA",97,region).record,feature_kind:"BOULDER",location:null}} as never))
        .toThrow(/kind differs/u);
    }finally{database.close();}
  });

  it("removes and restores an archived problem at the revision already published",()=>{
    const database=new DatabaseSync(":memory:");
    try{
      database.exec(readFileSync(new URL("../../../ops/mergin-project-v5/rockdev-field-v5.sql",import.meta.url),"utf8"));
      database.prepare(`INSERT INTO development_places(id,kind,parent_id,name,lifecycle,aggregate_revision,
        geometry_revision,notes,observed_at,projection_intent_id,geom) VALUES(?,'BOULDER',NULL,'Boulder',
        'POTENTIAL_UNVISITED',1,1,NULL,?,NULL,NULL)`).run(boulder,new Date().toISOString());
      const live={schemaVersion:6,contract:"topomare.rockdev.service-projection.v6",mutationId:mutation,
        recordKind:"PROBLEM",recordId:problem,placeId:boulder,fieldKey:"STRUCTURAL",fieldRevision:1,
        actorUserId:actor,subjectKind:"TOPO_LINE",characteristics:[],
        record:{id:problem,stable_code:"R001",problem_name:"Problem",grade_system:null,grade_value:null,
          description:null,metadata_revision:4,boulder_source_feature_id:boulder,updated_at:"2026-11-09T12:00:00.000Z"}};
      applyServiceProjectionV6(database,live);
      const archived={...live,mutationId:"66666666-6666-4666-8666-666666666666",record:{...live.record,deleted:true}};
      applyServiceProjectionV6(database,archived);
      expect(database.prepare("SELECT id FROM development_problems WHERE id=?").get(problem)).toBeUndefined();
      const restored={...live,mutationId:"77777777-7777-4777-8777-777777777777",record:{...live.record,deleted:false}};
      applyServiceProjectionV6(database,restored);
      expect(database.prepare("SELECT problem_name FROM development_problems WHERE id=?").get(problem))
        .toMatchObject({problem_name:"Problem"});
      // Different content that does not change existence still needs a newer revision.
      const renamed={...restored,mutationId:"88888888-8888-4888-8888-888888888888",
        record:{...restored.record,problem_name:"Renamed"}};
      expect(()=>applyServiceProjectionV6(database,renamed)).toThrow("different content");
    }finally{database.close();}
  });

  it("archives a merged-away place that was projected as its survivor, without touching the survivor",()=>{
    const database=new DatabaseSync(":memory:");
    const region="77777777-7777-4777-8777-777777777777",survivor="8db19804-bd31-5a0c-8f05-6fe2425cfdab";
    const merged="5d03598e-0d53-5b73-814b-e7256c65d0ce";
    try{
      database.exec(readFileSync(new URL("../../../ops/mergin-project-v5/rockdev-field-v5.sql",import.meta.url),"utf8"));
      const observedAt="2026-11-09T12:00:00.000Z";
      database.prepare(`INSERT INTO development_places(id,kind,parent_id,name,lifecycle,aggregate_revision,
        geometry_revision,observed_at,geom) VALUES(?,'REGION',NULL,'Region','DEVELOPMENT_STARTED',1,1,?,?)`)
        .run(region,observedAt,geoPackagePoint(-8.5,40));
      const place=(recordSource:string,kind:string,revision:number,deleted:boolean)=>({schemaVersion:6 as const,
        contract:"topomare.rockdev.service-projection.v6" as const,mutationId:crypto.randomUUID(),recordKind:"PLACE" as const,
        recordId:merged,placeId:merged,fieldKey:"STRUCTURAL" as const,fieldRevision:1,actorUserId:actor,
        subjectKind:"CONTAINER_PLACE" as const,characteristics:[],record:{id:merged,kind,parent_feature_id:region,
          name:"Monte Rodel",lifecycle:"DEVELOPMENT_ADVANCED",aggregate_revision:revision,geometry_revision:revision,
          source_feature_id:recordSource,location:{type:"Point",coordinates:[-8.5,40]},updated_at:observedAt,deleted}});
      // First resolved through the owner alias to its survivor, at the survivor's revision.
      applyServiceProjectionV6(database,place(survivor,"AREA",175,false) as never);
      // Then the archived record itself, at its own lower revision.
      applyServiceProjectionV6(database,place(merged,"SECTOR",138,true) as never);
      expect(database.prepare("SELECT kind,aggregate_revision FROM development_places WHERE id=?").get(survivor))
        .toMatchObject({kind:"AREA",aggregate_revision:175});
      expect(database.prepare(`SELECT aggregate_revision FROM rockdev_service_projection_v6
        WHERE record_kind='PLACE' AND record_id=?`).get(merged)).toMatchObject({aggregate_revision:138});
      // Within one identity an older snapshot still never replaces a newer one.
      expect(()=>applyServiceProjectionV6(database,place(merged,"SECTOR",137,true) as never)).toThrow("newer revision");
    }finally{database.close();}
  });

  it("stores full problem details and prevents an older snapshot from replacing a newer one",()=>{
    const database=new DatabaseSync(":memory:");
    try{
      database.exec(readFileSync(new URL("../../../ops/mergin-project-v5/rockdev-field-v5.sql",import.meta.url),"utf8"));
      database.prepare(`INSERT INTO development_places(id,kind,parent_id,name,lifecycle,aggregate_revision,
        geometry_revision,notes,observed_at,projection_intent_id,geom) VALUES(?,'BOULDER',NULL,'Boulder',
        'POTENTIAL_UNVISITED',1,1,NULL,?,NULL,NULL)`).run(boulder,new Date().toISOString());
      const first={schemaVersion:6,contract:"topomare.rockdev.service-projection.v6",mutationId:mutation,
        recordKind:"PROBLEM",recordId:problem,placeId:boulder,fieldKey:"DESCRIPTION",fieldRevision:2,
        actorUserId:actor,subjectKind:"TOPO_LINE",characteristics:[],
        record:{id:problem,stable_code:"R001",problem_name:"Problem",grade_system:"Font",grade_value:"6A",
          description:"Careful landing",metadata_revision:2,boulder_source_feature_id:boulder,
          updated_at:"2026-09-24T12:00:00.000Z"}};
      applyServiceProjectionV6(database,first);
      const row=database.prepare(`SELECT snapshot_json,aggregate_revision FROM rockdev_service_projection_v6
        WHERE record_kind='PROBLEM' AND record_id=?`).get(problem) as
        {snapshot_json:string;aggregate_revision:number};
      expect(row.aggregate_revision).toBe(2);
      expect(JSON.parse(row.snapshot_json)).toMatchObject({record:{grade_value:"6A",description:"Careful landing"}});
      expect(database.prepare("SELECT problem_name FROM development_problems WHERE id=?").get(problem))
        .toMatchObject({problem_name:"Problem"});
      expect(serviceProjectionMarkerBytes({...first,record:{...first.record,updated_at:new Date(first.record.updated_at)}} as never)
        .toString()).toContain(mutation);
      const older={...first,mutationId:"55555555-5555-4555-8555-555555555555",record:{...first.record,
        description:"Old",metadata_revision:1}};
      expect(()=>applyServiceProjectionV6(database,older)).toThrow("newer revision");
      const removed={...first,mutationId:"66666666-6666-4666-8666-666666666666",
        fieldKey:"STRUCTURAL",record:{...first.record,metadata_revision:3,deleted:true}};
      applyServiceProjectionV6(database,removed);
      expect(database.prepare("SELECT id FROM development_problems WHERE id=?").get(problem)).toBeUndefined();
      expect(JSON.parse((database.prepare(`SELECT snapshot_json FROM rockdev_service_projection_v6
        WHERE record_kind='PROBLEM' AND record_id=?`).get(problem) as {snapshot_json:string}).snapshot_json))
        .toMatchObject({record:{deleted:true,metadata_revision:3}});
    }finally{database.close();}
  });
});
