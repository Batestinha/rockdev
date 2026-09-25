import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";

const actorId = "00000000-0000-4000-8000-000000000001";
const otherActorId = "00000000-0000-4000-8000-000000000002";
const target = { actorId, recordKind: "PLACE" as const,
  recordId: "00000000-0000-4000-8000-000000000003", fieldKey: "NAME" };

describe("connected field draft journal", () => {
  it("commits encrypted drafts, restores after a module restart, isolates accounts and keeps newer edits", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.resetModules();
    const first = await import("../src/connected-draft-store.js");
    await first.saveConnectedDraft(target, { value: "Hidden operator draft", baseRevision: 7, mutationId: "first" });
    expect(await first.readConnectedDraft(target)).toEqual({ value: "Hidden operator draft", baseRevision: 7, mutationId: "first" });
    expect(await first.readConnectedDraft({ ...target, actorId: otherActorId })).toBeUndefined();

    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const opening = indexedDB.open("topomare-rockdev-connected-drafts-v1");
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error);
    });
    const encrypted = await new Promise<unknown>((resolve, reject) => {
      const reading = db.transaction("drafts").objectStore("drafts").get(`${actorId}:PLACE:${target.recordId}:NAME`);
      reading.onsuccess = () => resolve(reading.result);
      reading.onerror = () => reject(reading.error);
    });
    expect(JSON.stringify(encrypted)).not.toContain("Hidden operator draft");
    const key = await new Promise<CryptoKey>((resolve, reject) => {
      const reading = db.transaction("keys").objectStore("keys").get("device");
      reading.onsuccess = () => resolve(reading.result as CryptoKey);
      reading.onerror = () => reject(reading.error);
    });
    expect(key.extractable).toBe(false);
    db.close();

    vi.resetModules();
    const restarted = await import("../src/connected-draft-store.js");
    expect(await restarted.readConnectedDraft(target)).toEqual({ value: "Hidden operator draft", baseRevision: 7, mutationId: "first" });
    await restarted.saveConnectedDraft(target, { value: "Newer", baseRevision: 7, mutationId: "second" });
    expect(await restarted.clearConnectedDraft(target, "first")).toBe(false);
    expect((await restarted.readConnectedDraft(target))?.value).toBe("Newer");
    expect(await restarted.clearConnectedDraft(target, "second")).toBe(true);
    expect(await restarted.readConnectedDraft(target)).toBeUndefined();
    vi.unstubAllGlobals();
  });
});
