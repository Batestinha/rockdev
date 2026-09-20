import { describe, expect, it } from "vitest";
import { RockdevPhotoService } from "../src/rockdev/photo-service.js";
const actor = "10000000-0000-4000-8000-000000000001";
const lineId = "10000000-0000-4000-8000-000000000002";
const drawingId = "10000000-0000-4000-8000-000000000003";
const mutationId = "10000000-0000-4000-8000-000000000004";
const request = { mutationId, expectedRevision: 1, problemName: "New name", gradeValue: "6A",
  description: "Sit start; top out above the arete.", safety: { fallZone: 2 as const, crashpadCount: 3, sitpadCount: 1 } };
function fixture(frozen = false, overrides: Record<string, unknown> = {}) {
  const writes: Array<{sql:string;params:unknown[]}> = [];
  const query = async (sql: string, params: unknown[] = []) => {
    if (sql.includes("FROM rockdev.topo_line_metadata_mutations")) return { rows: [] };
    if (sql.includes("FROM rockdev.drawing_documents AS document")) return { rows: [{ id: drawingId,
      state: "ACTIVE", export_freeze_state: frozen ? "FROZEN" : "EDITABLE", photo_deleted_at: null,
      submission_archived_at: null, blob_purged_at: null, boulder_archived_at: null,
      boulder_tombstoned_at: null, place_epoch: 2, v2_ancestor_blocked: false }] };
    if (sql.includes("FROM rockdev.topo_lines") && sql.includes("FOR UPDATE")) return { rows: [{
      id: lineId, drawing_document_id: drawingId, stable_code: "R000001", label: "Old name",
      problem_name: "Old name", semantic_layer_id: lineId, metadata_revision: "1", state: "ACTIVE",
      pending_rename_id: null, ...overrides }] };
    if (/^\s*(UPDATE|INSERT)/u.test(sql)) writes.push({sql,params});
    return { rows: [] };
  };
  const service = new RockdevPhotoService({ connect: async () => ({query,release(){}}) } as never,
    { check: async () => ({ allowed: true }) } as never);
  return {service,writes};
}
describe("editable problem metadata", () => {
  it("persists current constraints and safety and queues a native rename before export", async () => {
    const {service,writes} = fixture();
    expect(await service.updateLine(actor,lineId,request)).toMatchObject({lineId,metadataRevision:2,renamePending:true,replayed:false});
    const update = writes.find(write => write.sql.includes("UPDATE rockdev.topo_lines"))!;
    expect(update.params).toEqual(expect.arrayContaining([lineId,"New name","6A",request.description,2,3,1]));
    expect(writes.find(write => write.sql.includes("INSERT INTO rockdev.outbox"))?.params).toEqual(
      expect.arrayContaining(["drawpile.route_layer.rename",drawingId]));
    expect(writes.some(write => write.sql.includes("INSERT INTO rockdev.topo_line_metadata_mutations"))).toBe(true);
  });
  it("allows metadata changes after export without changing the frozen native label", async () => {
    const {service,writes} = fixture(true);
    expect(await service.updateLine(actor,lineId,{...request,gradeValue:null,
      safety:{fallZone:3,crashpadCount:null,sitpadCount:null}})).toMatchObject({metadataRevision:2,renamePending:false});
    expect(writes.some(write => write.sql.includes("INSERT INTO rockdev.topo_line_rename_jobs"))).toBe(false);
    expect(writes.some(write => write.sql.includes("INSERT INTO rockdev.outbox"))).toBe(false);
    const update = writes.find(write => write.sql.includes("UPDATE rockdev.topo_lines"))!;
    expect(update.sql).not.toMatch(/\blabel\s*=/u);
    expect(update.params).toEqual(expect.arrayContaining([3,null]));
  });
  it("rejects stale edits without writing metadata", async () => {
    const {service,writes} = fixture(false,{metadata_revision:"2"});
    await expect(service.updateLine(actor,lineId,request)).rejects.toMatchObject({code:"metadata_revision_conflict"});
    expect(writes).toHaveLength(0);
  });
  it("rejects overlapping name changes while a rename is pending", async () => {
    const {service,writes} = fixture(false,{pending_rename_id:mutationId});
    await expect(service.updateLine(actor,lineId,request)).rejects.toMatchObject({code:"layer_rename_pending"});
    expect(writes).toHaveLength(0);
  });
});
