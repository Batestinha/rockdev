import { describe, expect, it, vi } from "vitest";
import { RockdevTopoWorkflowService } from "../src/rockdev/topo-workflow-service.js";

const actor = "10000000-0000-4000-8000-000000000001";
const boulder = "10000000-0000-4000-8000-000000000002";
const photo = "10000000-0000-4000-8000-000000000003";
const drawing = "10000000-0000-4000-8000-000000000004";
const problem = "10000000-0000-4000-8000-000000000005";
const time = "2026-09-24T12:00:00.000Z";

function fixture(archived: boolean, hasDrawing = true) {
  const legacy = {
    placeId: boulder, scopeKind: "BOULDER", acceptsNewBoulderMedia: true,
    capabilities: { canAddBoulder: false, canAddPhoto: true, canDrawTopo: true, isAdmin: false },
    boulders: [{ id: boulder, parentPlaceId: null, name: "Synthetic Boulder",
      source: "DIRECT", createdAt: time, characteristics: [], photos: [{ id: photo,
        source: "DIRECT", capturedAt: time, uploadedByCurrentUser: true, canDelete: !hasDrawing,
        canStartTopo: !hasDrawing,
        ...(hasDrawing ? { drawing: { id: drawing, state: "ACTIVE", lines: [{ id: problem,
          state: "ACTIVE", stableCode: "R001", problemName: null, description: "Sit start",
          characteristics: [], metadataRevision: 1, drawpileLayerId: 257 }] } } : {}) }] }],
  };
  const pool = { query: async (sql: string) => {
    if (sql.includes("FROM rockdev.drawing_documents document") && sql.includes("managed_catalog_links")) {
      return { rows: [{ drawing_document_id: drawing, archived_at: null, archive_reason: null,
        revision_pending: false, catalog_state: null }] };
    }
    if (sql.includes("FROM rockdev.topo_lines line")) return { rows: [{ topo_line_id: problem,
      archived_at: archived ? new Date(time) : null, archive_reason: archived ? "History" : null,
      active_lease_name: null, launch_pending: false, catalog_problem_entity_id: null }] };
    if (sql.includes("current_problem_numbers")) return {rows:[{problem_id:problem,number:1}]};
    if (sql.includes("source_topo_imports")) return {rows:[]};
    if (sql.includes("current_problem_labels")) return {rows:[]};
    if (sql.includes("JOIN rockdev.drawing_revisions revision")) return { rows: [] };
    throw new Error(`unexpected query: ${sql}`);
  } };
  return new RockdevTopoWorkflowService(pool as never,
    { listPlaceMedia: async () => legacy } as never);
}

describe("active topo presence", () => {
  it("requires an active problem and keeps an archived problem in history", async () => {
    const service = fixture(true);
    const active = await service.listPlaceMedia(actor, boulder, {
      boulderCharacteristicFilters: [], problemCharacteristicFilters: [], includeArchived: false,
    });
    expect(active.boulders[0]?.photos[0]).toMatchObject({ hasTopo: false,
      drawing: { problems: [], archivedProblemCount: 1,
        capabilities: { canOpenEditor: false } } });
    expect(active.boulders[0]?.archivedTopoCount).toBe(1);
    const history = await service.listPlaceMedia(actor, boulder, {
      boulderCharacteristicFilters: [], problemCharacteristicFilters: [], includeArchived: true,
    });
    expect(history.boulders[0]?.photos[0]?.drawing?.problems[0]).toMatchObject({
      stableCode: "R001", presentationName: "Problem R001", archiveState: "ARCHIVED",
    });
  });

  it("restores active topo status when the problem is active", async () => {
    const result = await fixture(false).listPlaceMedia(actor, boulder, {
      boulderCharacteristicFilters: [], problemCharacteristicFilters: [], includeArchived: false,
    });
    expect(result.boulders[0]?.photos[0]).toMatchObject({ hasTopo: true,
      drawing: { capabilities: { canOpenEditor: true } } });
  });

  it("offers Add problem before any drawing exists", async () => {
    const result = await fixture(false, false).listPlaceMedia(actor, boulder, {
      boulderCharacteristicFilters: [], problemCharacteristicFilters: [], includeArchived: false,
    });
    expect(result.boulders[0]?.photos[0]).toMatchObject({ hasTopo: false, canAddProblem: true });
    expect(result.boulders[0]?.photos[0]?.drawing).toBeUndefined();
  });

  it("forwards the history flag to the photo scope", async () => {
    const listPlaceMedia = vi.fn(async () => ({ placeId: boulder, scopeKind: "BOULDER",
      acceptsNewBoulderMedia: false, capabilities: { canAddBoulder: false, canAddPhoto: false,
        canDrawTopo: false, isAdmin: false }, boulders: [] }));
    const service = new RockdevTopoWorkflowService({ query: vi.fn() } as never,
      { listPlaceMedia } as never);
    await service.listPlaceMedia(actor, boulder, {
      boulderCharacteristicFilters: [], problemCharacteristicFilters: [], includeArchived: true,
    });
    expect(listPlaceMedia).toHaveBeenCalledWith(actor, boulder,
      { boulderCharacteristicFilters: [], problemCharacteristicFilters: [] }, { includeArchived: true });
  });

  it("denies a composite preview when its protected photo is unreadable", async () => {
    const query = vi.fn();
    const service = new RockdevTopoWorkflowService({ query } as never,
      { authorizePhotoRead: async () => { throw new Error("photo_not_found"); } } as never);
    await expect(service.authorizePreview(actor, photo)).rejects.toThrow("photo_not_found");
    expect(query).not.toHaveBeenCalled();
  });
});
