import { describe,expect,it,vi } from "vitest";
import { MerginOfflinePublisherService } from "../src/rockdev/mergin-offline-publisher.js";
import { MerginFieldProjectionPublisherService } from "../src/rockdev/mergin-field-projection-publisher.js";
import { MerginPublicationCycle } from "../src/rockdev/mergin-publication-cycle.js";

describe("outbound writers and unresolved place commands",()=>{
  it("rotates all publication queues after retries and exceptions",async()=>{
    const projection=vi.fn().mockResolvedValue({status:"RETRY"}),offline=vi.fn().mockRejectedValueOnce(new Error("temporary failure")).mockResolvedValue({status:"PUBLISHED"}),
      command=vi.fn().mockResolvedValue({status:"PUBLISHED"});
    const cycle=new MerginPublicationCycle([{source:"FIELD_PROJECTION",runOnce:projection},{source:"OFFLINE_BATCH",runOnce:offline},{source:"PLACE_COMMAND",runOnce:command}]);
    expect((await cycle.runOnce())?.source).toBe("FIELD_PROJECTION");
    await expect(cycle.runOnce()).rejects.toThrow("temporary failure");
    expect((await cycle.runOnce())?.source).toBe("PLACE_COMMAND");
    expect((await cycle.runOnce())?.source).toBe("FIELD_PROJECTION");
    expect((await cycle.runOnce())?.source).toBe("OFFLINE_BATCH");
  });
  it("continues past idle queues and finishes a fully idle cycle",async()=>{
    const projection=vi.fn().mockResolvedValue({status:"IDLE"}),offline=vi.fn().mockResolvedValueOnce({status:"PUBLISHED"}).mockResolvedValue({status:"IDLE"});
    const cycle=new MerginPublicationCycle([{source:"FIELD_PROJECTION",runOnce:projection},{source:"OFFLINE_BATCH",runOnce:offline}]);
    expect((await cycle.runOnce())?.source).toBe("OFFLINE_BATCH");expect(await cycle.runOnce()).toBeNull();
    expect(projection).toHaveBeenCalledTimes(2);expect(offline).toHaveBeenCalledTimes(2);
  });
  it.each(["offline","projection"] as const)("rechecks %s work under the project lock before creating an attempt",async(kind)=>{
    const statements:string[]=[],projectId="rockdev-field-v2",id="00000000-0000-4000-8000-000000000001";
    const client={release:vi.fn(),query:vi.fn(async(sqlInput:string)=>{
      const sql=sqlInput.replaceAll(/\s+/gu," ").trim();statements.push(sql);
      if(sql.includes("AS current_offline_sync")||sql.includes("AS field_projection_v1")) {
        return {rows:[{current_offline_sync:true,field_projection_v1:true,place_commands:true}],rowCount:1};
      }
      if(sql.includes("AS place_commands"))return {rows:[{place_commands:true}],rowCount:1};
      if(sql.includes("AS unresolved"))return {rows:[{unresolved:true}],rowCount:1};
      if(sql.includes("pg_try_advisory_lock"))return {rows:[{locked:true}],rowCount:1};
      if(sql.includes("FROM rockdev.offline_sync_batches AS batch")||sql.includes("FOR UPDATE OF work SKIP LOCKED")) {
        // A command may become unresolved between the initial selection and
        // lock acquisition. No publication attempt may be recorded afterwards.
        expect(sql).toContain("state.status IN ('publishing','committed')");
        return {rows:[{id,project_id:projectId,intent_id:id,target_project_id:projectId}],rowCount:1};
      }
      return {rows:[],rowCount:0};
    })};
    const leases={lease:vi.fn()},transport={publish:vi.fn(),publishProjection:vi.fn()},pool={connect:vi.fn(async()=>client)};
    const publisher=kind==="offline"?new MerginOfflinePublisherService(pool as never,leases as never,transport as never):
      new MerginFieldProjectionPublisherService(pool as never,leases as never,transport as never,{workerInstanceId:"fixture-publisher"});
    await expect(publisher.runOnce()).resolves.toEqual({status:"IDLE"});
    expect(leases.lease).not.toHaveBeenCalled();expect(transport.publish).not.toHaveBeenCalled();expect(transport.publishProjection).not.toHaveBeenCalled();
    expect(statements.findIndex(sql=>sql.includes("pg_try_advisory_lock"))).toBeLessThan(statements.findIndex(sql=>sql.includes("AS unresolved")));
    expect(statements.some(sql=>sql.includes("SET stage = 'PUBLISHING'")||sql.includes("SET status = 'PUBLISHING'")||sql.startsWith("INSERT"))).toBe(false);
    expect(statements).toContain("ROLLBACK");expect(statements.some(sql=>sql.includes("pg_advisory_unlock"))).toBe(true);expect(client.release).toHaveBeenCalledOnce();
  });
});
