import { describe, expect, it, vi } from "vitest";
import { RockdevOfflineSyncBatchV5Schema,RockdevOfflineSyncBatchV9Schema } from "@topomare/rockdev-contracts";
import { PhotoUploadQueue, boulderPhotoKey, pendingPhotos } from "../src/photo-upload-queue.js";

const placeId = "10000000-0000-4000-8000-000000000001";
const time = "2026-09-18T12:00:00.000Z";
const file = (name = "rock.jpg") => new File(["fixture"], name, { type: "image/jpeg", lastModified: Date.parse(time) });
function fixture() {
  const io = {
    declare: vi.fn(async () => ({ sha256: "a".repeat(64), width: 32, height: 32 })),
    create: vi.fn(async (_place: string, declaration: { mutationId: string }) => ({ uploadId: declaration.mutationId,
      stagedObjectKey: "fixture", uploadUrl: "https://fixture.invalid/upload", uploadMethod: "PUT" as const, requiredHeaders: {}, expiresAt: time })),
    put: vi.fn(async () => {}),
    complete: vi.fn(async (uploadId: string) => ({ uploadId, photoId: crypto.randomUUID(), blobSha256: "a".repeat(64), completedAt: time })),
    preview: vi.fn((photo: File) => `blob:${photo.name}`), revoke: vi.fn(),
  };
  return { io, queue: new PhotoUploadQueue(io) };
}

describe("place-owned photo uploads", () => {
  it("saves a photo-free place and attaches later selections to that place", async () => {
    const { io, queue } = fixture();
    queue.bind("manual", placeId); await queue.upload("manual"); expect(io.create).not.toHaveBeenCalled();
    queue.add(boulderPhotoKey(placeId), [file()]); await queue.upload("manual");
    expect(io.create).toHaveBeenCalledWith(placeId, expect.any(Object));
    expect(queue.get("manual")).toBe(queue.get(boulderPhotoKey(placeId)));
    expect(pendingPhotos(queue.get("manual"))).toHaveLength(0);
    expect(queue.get("manual").photos[0]?.file).toBeUndefined(); expect(io.revoke).toHaveBeenCalledOnce();
  });

  it("keeps successes and retries only the failed file with its original intent", async () => {
    const { io, queue } = fixture(); io.put.mockRejectedValueOnce(new Error("Connection lost"));
    queue.add("candidate", [file("first.jpg"), file("second.jpg")]); queue.bind("candidate", placeId);
    await queue.upload("candidate");
    expect(queue.get("candidate").photos.map(photo => photo.state)).toEqual(["FAILED", "UPLOADED"]);
    const failed = queue.get("candidate").photos[0]!;
    await queue.retry(boulderPhotoKey(placeId), failed.id);
    expect(io.create).toHaveBeenCalledTimes(2); expect(io.put).toHaveBeenCalledTimes(3);
    expect(io.put.mock.calls[0]).toEqual(io.put.mock.calls[2]); expect(queue.hasPending()).toBe(false);
  });

  it("replays completion after a lost response without uploading bytes or creating another photo", async () => {
    const { io, queue } = fixture(); io.complete.mockRejectedValueOnce(new Error("Response lost"));
    queue.add("manual", [file()]); queue.bind("manual", placeId); await queue.upload("manual");
    await queue.retry("manual", queue.get("manual").photos[0]!.id);
    expect(io.create).toHaveBeenCalledOnce(); expect(io.put).toHaveBeenCalledOnce();
    expect(io.complete.mock.calls[0]).toEqual(io.complete.mock.calls[1]); expect(queue.completed()).toBe(1);
  });

  it("retries a lost intent response with the same declaration and prevents concurrent submissions", async () => {
    const { io, queue } = fixture(); io.create.mockRejectedValueOnce(new Error("Response lost"));
    queue.add("manual", [file()]); queue.bind("manual", placeId);
    await Promise.all([queue.upload("manual"), queue.upload(boulderPhotoKey(placeId))]);
    await queue.retry("manual", queue.get("manual").photos[0]!.id);
    expect(io.create.mock.calls[0]).toEqual(io.create.mock.calls[1]); expect(io.declare).toHaveBeenCalledOnce();
    expect(io.put).toHaveBeenCalledOnce();
  });

  it("does not report a mismatched verification receipt as uploaded", async () => {
    const { io, queue } = fixture(); io.complete.mockResolvedValueOnce({ uploadId: placeId, photoId: placeId, blobSha256: "b".repeat(64), completedAt: time });
    queue.add("manual", [file()]); queue.bind("manual", placeId); await queue.upload("manual");
    expect(queue.get("manual").photos[0]?.state).toBe("FAILED"); expect(queue.completed()).toBe(0);
    expect(io.revoke).not.toHaveBeenCalled();
  });

  it("keeps invalid files removable and frees discarded previews", () => {
    const { io, queue } = fixture(); queue.add("manual", [file(), new File(["x"], "bad.svg", { type: "image/svg+xml" })]);
    expect(queue.get("manual").photos[1]?.state).toBe("FAILED");
    queue.discard("manual"); expect(io.revoke).toHaveBeenCalledOnce(); expect(queue.hasPending()).toBe(false);
  });

  it("prepares a valid offline create plus photos batch without online writes and acknowledges reconciled photos", async () => {
    const { io, queue } = fixture(); queue.add("manual", [file(), file("second.jpg")]);
    const selected = await queue.offlinePhotos("manual", { referenceKind: "EARLIER_IN_BATCH", creationOperationId: placeId });
    const batch = RockdevOfflineSyncBatchV5Schema.parse({ schemaVersion: 5, contract: "topomare.rockdev.offline-sync.v5",
      fieldSchemaVersion: "rockdev-field-v4", batchId: crypto.randomUUID(), deviceId: crypto.randomUUID(), sequence: 1,
      projectId: "fixture", baseProjectVersion: 1, createdAt: time, submissionState: "NEVER_ATTEMPTED",
      operations: [{ kind: "PLACE_CREATE", operationId: placeId, featureId: placeId, placeKind: "BOULDER", parent: null,
        name: "Standalone", lifecycle: "DEVELOPMENT_STARTED", featureKind: "BOULDER", location: { type: "Point", coordinates: [-9, 38] }, observedAt: time }, ...selected.operations],
      objects: selected.objects.map(object => object.manifest) });
    expect(batch.operations).toHaveLength(3); expect(new TextDecoder().decode(selected.objects[0]!.bytes)).toBe("fixture");
    queue.queued("manual", batch.batchId); expect(queue.hasPending()).toBe(false);
    await queue.upload("manual"); expect(io.create).not.toHaveBeenCalled();
    queue.bind("manual", placeId); queue.acknowledge(boulderPhotoKey(placeId), [{ blobSha256: "a".repeat(64) }]);
    expect(queue.get("manual").photos.every(photo => photo.state === "UPLOADED" && !photo.file)).toBe(true);
    expect(io.revoke).toHaveBeenCalledTimes(2);
  });

  it("prepares the current journal with original photo identities and a local Boulder dependency",async()=>{
    const {io,queue}=fixture();queue.add("manual",[file()]);
    const creation={kind:"BOULDER_CREATE",operationId:placeId,localPlaceId:crypto.randomUUID(),observedAt:time,
      name:"Outside saved areas",featureKind:"BOULDER",location:{type:"Point",coordinates:[-9,38]},positionSource:"GPS"};
    const selected=await queue.offlinePhotosV9("manual",{referenceKind:"LOCAL_PLACE",localPlaceId:creation.localPlaceId},[placeId]);
    const batch=RockdevOfflineSyncBatchV9Schema.parse({schemaVersion:9,contract:"topomare.rockdev.offline-sync.v9",
      batchId:crypto.randomUUID(),deviceId:placeId,createdAt:time,operations:[creation,...selected.operations]});
    expect(selected.operations[0]?.operationId).toBe(queue.get("manual").photos[0]?.id);
    expect(selected.operations[0]?.localPhotoId).toBe(selected.objects[0]?.manifest.objectId);
    expect(selected.operations[0]?.photo).not.toHaveProperty("mutationId");
    expect(new TextDecoder().decode(selected.objects[0]!.bytes)).toBe("fixture");
    expect(batch.operations).toHaveLength(2);expect(io.create).not.toHaveBeenCalled();
    queue.queued("manual",batch.batchId);expect(queue.hasPending()).toBe(false);
  });

  it("refuses an offline batch containing a file that could not be prepared", async () => {
    const { io, queue } = fixture(); io.declare.mockRejectedValueOnce(new Error("Cannot decode photo"));
    queue.add("manual", [file()]);
    await expect(queue.offlinePhotos("manual", { referenceKind: "EARLIER_IN_BATCH", creationOperationId: placeId })).rejects.toThrow("Cannot decode");
    expect(queue.get("manual").running).toBe(false); expect(queue.hasPending()).toBe(true); expect(io.create).not.toHaveBeenCalled();
  });
});
