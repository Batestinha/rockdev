import { describe, expect, it, vi } from "vitest";
import { MerginReconciliationService } from "../src/rockdev/mergin-reconciliation-service.js";
import { MERGIN_NATIVE_GPKG_V1_PROVENANCE } from "../src/rockdev/mergin-ce-2025-7-3-adapter.js";

describe("place command reconciliation admission",()=>{
  it("rejects retired project schemas before native reads and rechecks the locked registration",async()=>{
    for(const initialSchema of ["rockdev-field-v1","rockdev-field-v3"]) {
      const project={id:"field",enabled:true,field_schema_version:initialSchema,last_reconciled_version:"3"};
      const queries:string[]=[];
      const client={release:vi.fn(),query:vi.fn(async(sql:string)=>{
        queries.push(sql);
        return {rows:sql.includes("FROM rockdev.mergin_projects")
          ?[{...project,field_schema_version:"rockdev-field-v1"}]:[]};
      })};
      const pool={query:vi.fn(async()=>({rows:[project]})),connect:vi.fn(async()=>client)};
      const adapter={readFinalVersion:vi.fn(async()=>({publicationMarkers:[]}))};
      const service=new MerginReconciliationService(pool as never,adapter as never);
      await expect(service.reconcileNext(project.id)).rejects.toMatchObject({code:"unsupported_field_schema"});
      expect(adapter.readFinalVersion).toHaveBeenCalledTimes(initialSchema==="rockdev-field-v1"?0:1);
      expect(pool.connect).toHaveBeenCalledTimes(initialSchema==="rockdev-field-v1"?0:1);
      expect(queries.some(sql=>/^\s*(INSERT|UPDATE|DELETE)/u.test(sql))).toBe(false);
      if(initialSchema==="rockdev-field-v3") {
        expect(queries.at(-1)).toBe("ROLLBACK");
        expect(client.release).toHaveBeenCalledOnce();
      }
    }
  });

  it("rolls back an unhandled command version without consuming its cursor or applying ordinary field edits",async()=>{
    const project={id:"field-v2",provider_namespace:"fixture-mergin",upstream_project_id:"00000000-0000-4000-8000-000000000001",
      registrar_user_id:"00000000-0000-4000-8000-000000000002",project_path:"fixture/field",field_schema_version:"rockdev-field-v3",
      enabled:true,last_reconciled_version:"3"};
    const commandId="00000000-0000-4000-8000-000000000003",queries:string[]=[];
    const client={release:vi.fn(),query:vi.fn(async(sqlInput:string)=>{
      const sql=sqlInput.replaceAll(/\s+/gu," ").trim();queries.push(sql);
      if(sql.includes("FROM rockdev.mergin_projects")&&sql.endsWith("FOR UPDATE"))return {rows:[project]};
      if(sql.includes("to_regclass('rockdev.place_field_assignments_v2')"))return {rows:[{retired:true}]};
      if(["BEGIN","ROLLBACK"].includes(sql)||sql.startsWith("SELECT pg_advisory_xact_lock")||sql.startsWith("SET LOCAL"))return {rows:[]};
      throw new Error(`Unhandled command reached a mutation or actor lookup: ${sql}`);
    })};
    const pool={query:vi.fn(async()=>({rows:[project]})),connect:vi.fn(async()=>client)};
    const adapter={readFinalVersion:vi.fn(async()=>({schemaVersion:1,provenanceKind:MERGIN_NATIVE_GPKG_V1_PROVENANCE,
      providerNamespace:project.provider_namespace,upstreamProjectId:project.upstream_project_id,projectPath:project.project_path,
      projectVersion:4,fieldSchemaVersion:project.field_schema_version,merginAuthor:"fixture-author",
      publicationMarkers:[{kind:"PLACE_COMMAND",ledgerId:commandId,path:`place-commands/${commandId}.json`,size:700,
        sha1:"a".repeat(40),sha256:"b".repeat(64)}],
      changes:[{operation:"UPSERT",entityKind:"DEVELOPMENT_PLACE",featureId:"00000000-0000-4000-8000-000000000004",payload:{name:"Command name"}}]}))};
    const service=new MerginReconciliationService(pool as never,adapter as never);
    await expect(service.reconcileNext(project.id)).rejects.toMatchObject({code:"legacy_field_author_retired"});
    expect(adapter.readFinalVersion).toHaveBeenCalledWith(expect.objectContaining({nextVersion:4}));
    expect(queries.at(-1)).toBe("ROLLBACK");expect(queries).not.toContain("COMMIT");
    expect(queries.some(sql=>/^(INSERT|UPDATE|DELETE)/u.test(sql))).toBe(false);
    expect(client.release).toHaveBeenCalledOnce();expect(project.last_reconciled_version).toBe("3");
  });
});
