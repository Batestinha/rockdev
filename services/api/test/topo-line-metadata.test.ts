import { describe, expect, it } from "vitest";
import { RockdevPhotoService } from "../src/rockdev/photo-service.js";
const actor = "10000000-0000-4000-8000-000000000001";
const lineId = "10000000-0000-4000-8000-000000000002";
const drawingId = "10000000-0000-4000-8000-000000000003";
const mutationId = "10000000-0000-4000-8000-000000000004";
const request = { mutationId, expectedRevision: 1, problemName: "New name", gradeValue: "6A",
  description: "Sit start; top out above the arete." };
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
    if (/^\s*(UPDATE|INSERT|DELETE)/u.test(sql) || sql.includes("enqueue_subject_projection_v5")) writes.push({sql,params});
    return { rows: [] };
  };
  const service = new RockdevPhotoService({ connect: async () => ({query,release(){}}) } as never,
    { check: async () => ({ allowed: true }) } as never);
  return {service,writes};
}
describe("editable problem metadata", () => {
  it("persists current constraints while retaining the stable-code layer title", async () => {
    const {service,writes} = fixture();
    expect(await service.updateLine(actor,lineId,request)).toMatchObject({lineId,metadataRevision:2,renamePending:false,replayed:false});
    const update = writes.find(write => write.sql.includes("UPDATE rockdev.topo_lines"))!;
    expect(update.params).toEqual(expect.arrayContaining([lineId,"New name","6A",request.description]));
    expect(update.sql).not.toMatch(/\blabel\s*=/u);
    const reconcile = writes.find(write => write.sql.includes("INSERT INTO rockdev.outbox"))!;
    expect(reconcile.sql).toContain("drawing.revision.reconcile");
    expect(reconcile.params).toEqual([drawingId,actor,2,lineId]);
    expect(reconcile.sql).toContain("':metadata:'||$4::text||':'||$3::text");
    expect(writes.some(write => write.sql.includes("INSERT INTO rockdev.topo_line_metadata_mutations"))).toBe(true);
  });
  it("replaces edited problem characteristics in the metadata transaction", async () => {
    const {service,writes} = fixture();
    const characteristics = [
      {key:"LANDING" as const,valueSchemaVersion:1 as const,value:{stars:3 as const}},
      {key:"HIGHBALL" as const,valueSchemaVersion:1 as const,value:{heightMetres:5}},
    ];
    await service.updateLine(actor,lineId,{...request,characteristics});
    const deletion = writes.find(write => write.sql.includes("DELETE FROM rockdev.subject_characteristics"))!;
    expect(deletion.params).toEqual([lineId]);
    const insertions = writes.filter(write => write.sql.includes("INSERT INTO rockdev.subject_characteristics"));
    expect(insertions.map(write => write.params)).toEqual([
      [lineId,"LANDING",1,JSON.stringify({stars:3}),actor],
      [lineId,"HIGHBALL",1,JSON.stringify({heightMetres:5}),actor],
    ]);
    expect(writes.find(write => write.sql.includes("enqueue_subject_projection_v5"))?.params).toEqual([lineId,actor]);
  });
  it("allows metadata changes despite historical freeze evidence", async () => {
    const {service,writes} = fixture(true);
    expect(await service.updateLine(actor,lineId,{...request,gradeValue:null})).toMatchObject({metadataRevision:2,renamePending:false});
    expect(writes.some(write => write.sql.includes("INSERT INTO rockdev.topo_line_rename_jobs"))).toBe(false);
    expect(writes.some(write => write.sql.includes("drawpile.route_layer.rename"))).toBe(false);
    expect(writes.some(write => write.sql.includes("drawing.revision.reconcile"))).toBe(true);
    const update = writes.find(write => write.sql.includes("UPDATE rockdev.topo_lines"))!;
    expect(update.sql).not.toMatch(/\blabel\s*=/u);
    expect(update.params).toEqual(expect.arrayContaining([null,request.description]));
  });
  it("rejects stale edits without writing metadata", async () => {
    const {service,writes} = fixture(false,{metadata_revision:"2"});
    await expect(service.updateLine(actor,lineId,request)).rejects.toMatchObject({code:"metadata_revision_conflict"});
    expect(writes).toHaveLength(0);
  });
  it("treats pending rename rows as historical evidence only", async () => {
    const {service,writes} = fixture(false,{pending_rename_id:mutationId});
    await expect(service.updateLine(actor,lineId,request)).resolves.toMatchObject({metadataRevision:2,renamePending:false});
    expect(writes.some(write => write.sql.includes("drawpile.route_layer.rename"))).toBe(false);
  });
});
