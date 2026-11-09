import { describe, expect, it } from "vitest";
import { keepPublishedParentForDeletion, type LedgerReader } from "../src/rockdev/field-deletion-parent.js";

// A ledger of latest VERIFIED records per (kind, id) in the field project.
function ledger(verified: Record<string, Record<string, unknown>>): LedgerReader {
  return { async query<Row>(_sql: string, values: unknown[]) {
    const [first, second] = values as string[];
    const key = first === "PLACE" || first === "PROBLEM" ? `${first}:${second}` : `PLACE:${first}`;
    const record = verified[key];
    if (_sql.includes("->>'deleted'")) return { rows: (record ? [{ deleted: record.deleted === true ? "true" : null }] : []) as Row[] };
    return { rows: (record ? [{ record }] : []) as Row[] };
  } };
}
const deletion = (record: Record<string, unknown>) => ({ recordKind: "PLACE", record: { id: "p", deleted: true, ...record } });

describe("field deletions keep a parent the package holds", () => {
  const held = { "PLACE:sector": { id: "sector" }, "PLACE:p": { id: "p", parent_id: null, parent_feature_id: null } };

  it("keeps the last published parent when the record moved under one the package never held", async () => {
    const out = await keepPublishedParentForDeletion(ledger(held), "PLACE", "p", "proj",
      deletion({ parent_id: "wrapper", parent_feature_id: "wrapper" }));
    expect(out.record).toMatchObject({ deleted: true, parent_id: null, parent_feature_id: null });
  });

  it("restores a published parent id as well", async () => {
    const out = await keepPublishedParentForDeletion(ledger({ ...held,
      "PLACE:p": { id: "p", parent_id: "sector", parent_feature_id: "sector" } }), "PLACE", "p", "proj",
    deletion({ parent_id: "wrapper", parent_feature_id: "wrapper" }));
    expect(out.record).toMatchObject({ parent_id: "sector", parent_feature_id: "sector" });
  });

  it("leaves a deletion under a parent the package holds, and every non-deletion, as is", async () => {
    const under = deletion({ parent_id: "sector", parent_feature_id: "sector" });
    expect(await keepPublishedParentForDeletion(ledger(held), "PLACE", "p", "proj", under)).toBe(under);
    const live = { recordKind: "PLACE", record: { id: "p", parent_id: "wrapper" } };
    expect(await keepPublishedParentForDeletion(ledger(held), "PLACE", "p", "proj", live)).toBe(live);
  });

  it("does not invent a parent when the old one is gone too or the record was never published", async () => {
    const gone = { "PLACE:p": { id: "p", parent_id: "old", parent_feature_id: "old" }, "PLACE:old": { id: "old", deleted: true } };
    const value = deletion({ parent_id: "wrapper", parent_feature_id: "wrapper" });
    expect(await keepPublishedParentForDeletion(ledger(gone), "PLACE", "p", "proj", value)).toBe(value);
    expect(await keepPublishedParentForDeletion(ledger({}), "PLACE", "p", "proj", value)).toBe(value);
  });

  it("applies the same rule to a problem's boulder", async () => {
    const out = await keepPublishedParentForDeletion(ledger({ "PLACE:boulder": { id: "boulder" },
      "PROBLEM:q": { id: "q", boulder_id: "boulder", boulder_source_feature_id: "boulder" } }), "PROBLEM", "q", "proj",
    { recordKind: "PROBLEM", record: { id: "q", deleted: true, boulder_id: "twin", boulder_source_feature_id: "twin" } });
    expect(out.record).toMatchObject({ boulder_id: "boulder", boulder_source_feature_id: "boulder" });
  });
});
