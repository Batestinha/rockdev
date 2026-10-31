import { describe, expect, it } from "vitest";
import { RockdevTopoWorkflowService } from "../src/rockdev/topo-workflow-service.js";

const actor = "10000000-0000-4000-8000-000000000001";
const launchId = "10000000-0000-4000-8000-000000000002";
const target = "10000000-0000-4000-8000-000000000003";
const other = "10000000-0000-4000-8000-000000000004";

function service(rows: unknown[]) {
  const queries: Array<{ sql: string; values: unknown[] }> = [];
  const pool = { query: async (sql: string, values: unknown[]) => {
    queries.push({ sql, values });
    return { rows:sql.includes("working_photo_numbering")?[]:rows };
  } };
  return { workflow: new RockdevTopoWorkflowService(pool as never, {} as never), queries };
}

describe("launch-bound editor presentation", () => {
  it("returns current problem names while keeping stable Drawpile codes", async () => {
    const { workflow, queries } = service([
      { target_problem_id: target, problem_id: target, drawpile_layer_id: "257", stable_code: "R001", problem_name: "" },
      { target_problem_id: target, problem_id: other, drawpile_layer_id: "258", stable_code: "R002", problem_name: "North arete" },
    ]);
    await expect(workflow.editorPresentation(actor, launchId)).resolves.toMatchObject({
      launchId, targetProblemId: target,
      layers: [{ problemId: target, layerId: 257, stableCode: "R001", presentationName: "Problem 1" },
        { problemId: other, layerId: 258, stableCode: "R002", presentationName: "North arete" }],
    });
    expect(queries[0]?.values).toEqual([launchId, actor]);
    expect(queries[0]?.sql).toContain("launch.actor_user_id=$2");
    expect(queries[0]?.sql).toContain("launch.expires_at>clock_timestamp()");
    expect(queries[0]?.sql).toContain("line.archived_at IS NULL");
  });

  it("rejects a launch without its target problem", async () => {
    const { workflow } = service([{ target_problem_id: target, problem_id: other,
      drawpile_layer_id: "258", stable_code: "R002", problem_name: "North arete" }]);
    await expect(workflow.editorPresentation(actor, launchId)).rejects.toMatchObject({ code: "editor_launch_expired" });
  });
});
