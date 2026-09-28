import {
  RockdevProtectedPhotoMimeTypeSchema,
  type RockdevPhotoUploadIntentRequest,
  type RockdevPhotoUploadIntentResponse,
  type RockdevPhotoUploadCompletionResponse,
  type RockdevOfflineOperationV5,
  type RockdevOfflineOperationV9,
  type RockdevOfflinePlaceReferenceV3,
  type RockdevOfflineObjectManifestV1,
} from "@topomare/rockdev-contracts";
import { completePhotoUpload, createPhotoUpload, photoDeclaration, putPhotoUpload } from "./media-api.js";

export type PhotoUploadState = "SELECTED" | "PREPARING" | "UPLOADING" | "VERIFYING" | "FAILED" | "UPLOADED" | "QUEUED";
export interface SelectedPhoto {
  id: string;
  name: string;
  file?: File | undefined;
  previewUrl?: string | undefined;
  state: PhotoUploadState;
  declaration?: RockdevPhotoUploadIntentRequest;
  intent?: RockdevPhotoUploadIntentResponse;
  bytesUploaded?: boolean;
  result?: RockdevPhotoUploadCompletionResponse;
  error?: string | undefined;
}
export interface PhotoDraft {
  photos: readonly SelectedPhoto[];
  running: boolean;
  completedRevision: number;
  placeId?: string;
  queuedBatchId?: string | undefined;
}
interface UploadTransport {
  declare: typeof photoDeclaration;
  create: typeof createPhotoUpload;
  put: typeof putPhotoUpload;
  complete: typeof completePhotoUpload;
  preview: (file: File) => string;
  revoke: (url: string) => void;
}
const transport: UploadTransport = {
  declare: photoDeclaration, create: createPhotoUpload, put: putPhotoUpload, complete: completePhotoUpload,
  preview: file => URL.createObjectURL(file), revoke: url => URL.revokeObjectURL(url),
};
export const boulderPhotoKey = (id: string) => `boulder:${id}`;
export const candidatePhotoKey = (id: string) => `candidate:${id}`;
export const manualPhotoKey = (id: string) => `manual:${id}`;
export const pendingPhotos = (draft: PhotoDraft) => draft.photos.filter(photo => !["UPLOADED", "QUEUED"].includes(photo.state));

/** Page-owned queue: map refreshes and panel navigation cannot restart an upload. */
export class PhotoUploadQueue {
  private drafts = new Map<string, PhotoDraft>();
  private aliases = new Map<string, string>();
  private listeners = new Set<() => void>();
  private completedRevision = 0;
  completed = () => this.completedRevision;
  constructor(private readonly io: UploadTransport = transport) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private key(key: string) { return this.aliases.get(key) ?? key; }
  get = (key: string): PhotoDraft => {
    key = this.key(key);
    let draft = this.drafts.get(key);
    if (!draft) { draft = { photos: [], running: false, completedRevision: 0 }; this.drafts.set(key, draft); }
    return draft;
  };
  private update(key: string, values: Partial<PhotoDraft>) {
    this.drafts.set(this.key(key), { ...this.get(key), ...values });
    this.listeners.forEach(listener => listener());
  }
  private change(key: string, id: string, values: Partial<SelectedPhoto>) {
    this.update(key, { photos: this.get(key).photos.map(photo => photo.id === id ? { ...photo, ...values } : photo) });
  }
  add(key: string, files: readonly File[]) {
    if (this.get(key).queuedBatchId) throw new Error("These photos are already queued for synchronization.");
    const photos = [...this.get(key).photos];
    for (const file of files) {
      if (photos.some(photo => photo.file?.name === file.name && photo.file.size === file.size && photo.file.lastModified === file.lastModified)) continue;
      const error = !RockdevProtectedPhotoMimeTypeSchema.safeParse(file.type).success ? "Choose a JPEG, PNG, or WebP photo."
        : file.size === 0 ? "This file is empty." : file.size > 67_108_864 ? "Photos must be 64 MiB or smaller." : undefined;
      photos.push({ id: crypto.randomUUID(), name: file.name, file, state: error ? "FAILED" : "SELECTED",
        ...(error ? { error } : { previewUrl: this.io.preview(file) }) });
    }
    this.update(key, { photos });
  }
  remove(key: string, id: string) {
    const draft = this.get(key), photo = draft.photos.find(item => item.id === id);
    if (draft.running || !photo || ["UPLOADED", "QUEUED"].includes(photo.state)) return;
    if (photo.previewUrl) this.io.revoke(photo.previewUrl);
    this.update(key, { photos: draft.photos.filter(item => item.id !== id) });
  }
  discard(key: string) {
    if (this.get(key).placeId || this.get(key).queuedBatchId || this.get(key).running) return;
    for (const photo of this.get(key).photos) if (photo.previewUrl) this.io.revoke(photo.previewUrl);
    this.update(key, { photos: [] });
  }
  bind(key: string, placeId: string) {
    const destination = boulderPhotoKey(placeId), draft = this.get(key);
    if (draft.placeId && draft.placeId !== placeId) throw new Error("These photos belong to another boulder.");
    if (this.key(key) !== destination) {
      const existing = this.get(destination);
      this.drafts.set(destination, { ...existing, photos: [...existing.photos, ...draft.photos], placeId,
        queuedBatchId: undefined });
      this.drafts.delete(this.key(key));
      this.aliases.set(key, destination);
    }
    this.update(destination, { placeId, queuedBatchId: undefined });
  }
  private async prepare(key: string, photo: SelectedPhoto, offline: boolean) {
    if (!photo.file) throw new Error("Select the photo again.");
    if (offline && photo.file.size > 33_554_432) throw new Error("Offline photos must be 32 MiB or smaller.");
    if (photo.file.size === 0 || photo.file.size > 67_108_864) throw new Error("Photos must contain data and be 64 MiB or smaller.");
    const mimeType = RockdevProtectedPhotoMimeTypeSchema.parse(photo.file.type);
    if (photo.declaration) return photo.declaration;
    this.change(key, photo.id, { state: "PREPARING", error: undefined });
    const declaration: RockdevPhotoUploadIntentRequest = { mutationId: photo.id, fileName: photo.name,
      mimeType, byteSize: photo.file.size, capturedAt: new Date(photo.file.lastModified).toISOString(),
      ...await this.io.declare(photo.file) };
    this.change(key, photo.id, { declaration });
    return declaration;
  }
  async upload(key: string) {
    const draft = this.get(key);
    if (draft.running || !draft.placeId || draft.queuedBatchId) return;
    this.update(key, { running: true });
    try {
      for (;;) {
        const photo = this.get(key).photos.find(item => item.state === "SELECTED");
        if (!photo) break;
        try {
          const declaration = await this.prepare(key, photo, false);
          let intent = photo.intent;
          if (!intent) {
            intent = await this.io.create(draft.placeId, declaration);
            this.change(key, photo.id, { intent });
          }
          if (!photo.bytesUploaded) {
            this.change(key, photo.id, { state: "UPLOADING", error: undefined });
            await this.io.put(intent, photo.file!);
            this.change(key, photo.id, { bytesUploaded: true });
          }
          this.change(key, photo.id, { state: "VERIFYING", error: undefined });
          const result = await this.io.complete(intent.uploadId);
          if (result.uploadId !== intent.uploadId || result.blobSha256 !== declaration.sha256) throw new Error("Photo verification returned a different upload.");
          if (photo.previewUrl) this.io.revoke(photo.previewUrl);
          this.change(key, photo.id, { state: "UPLOADED", result, file: undefined, previewUrl: undefined });
          this.completedRevision++;
          this.update(key, { completedRevision: this.get(key).completedRevision + 1 });
        } catch (error) {
          this.change(key, photo.id, { state: "FAILED", error: error instanceof Error ? error.message : "Photo upload failed." });
        }
      }
    } finally { this.update(key, { running: false }); }
  }
  async retry(key: string, id: string) {
    if (this.get(key).running) return;
    this.change(key, id, { state: "SELECTED", error: undefined });
    await this.upload(key);
  }
  async offlinePhotos(key: string, boulder: RockdevOfflinePlaceReferenceV3) {
    const operations: RockdevOfflineOperationV5[] = [];
    const objects: Array<{ manifest: RockdevOfflineObjectManifestV1; bytes: Uint8Array }> = [];
    this.update(key, { running: true });
    try {
      for (const photo of pendingPhotos(this.get(key))) {
        try {
          const declaration = await this.prepare(key, photo, true);
          const extension = declaration.mimeType === "image/png" ? "png" : declaration.mimeType === "image/webp" ? "webp" : "jpg";
          objects.push({ manifest: { objectId: photo.id, kind: "PHOTO", relativePath: `photos/${photo.id}.${extension}`,
            sha256: declaration.sha256, byteSize: declaration.byteSize, mimeType: declaration.mimeType }, bytes: new Uint8Array(await photo.file!.arrayBuffer()) });
          operations.push({ kind: "BOULDER_PHOTO_SUBMISSION", operationId: photo.id, featureId: photo.id,
            boulder, objectId: photo.id, capturedAt: declaration.capturedAt, width: declaration.width, height: declaration.height });
          this.change(key, photo.id, { state: "SELECTED" });
        } catch (error) {
          this.change(key, photo.id, { state: "FAILED", error: error instanceof Error ? error.message : "Photo could not be queued." });
          throw error;
        }
      }
      return { operations, objects };
    } finally { this.update(key, { running: false }); }
  }
  async offlinePhotosV9(key:string,boulder:Extract<RockdevOfflineOperationV9,{kind:"PHOTO_ADD"}>["boulder"],dependsOn?:string[]){
    if(this.get(key).running)throw new Error("Photo preparation is already running");
    const operations:Extract<RockdevOfflineOperationV9,{kind:"PHOTO_ADD"}>[]=[];
    const objects:Array<{manifest:RockdevOfflineObjectManifestV1;bytes:Uint8Array}>=[];
    this.update(key,{running:true});
    try{
      for(const photo of pendingPhotos(this.get(key))){
        try{
          const {mutationId,...declaration}=await this.prepare(key,photo,true);
          const extension=declaration.mimeType==="image/png"?"png":declaration.mimeType==="image/webp"?"webp":"jpg";
          const bytes=new Uint8Array(await photo.file!.arrayBuffer());
          objects.push({manifest:{objectId:photo.id,kind:"PHOTO",relativePath:`photos/${photo.id}.${extension}`,
            sha256:declaration.sha256,byteSize:declaration.byteSize,mimeType:declaration.mimeType},bytes});
          operations.push({kind:"PHOTO_ADD",operationId:mutationId,localPhotoId:photo.id,
            observedAt:new Date().toISOString(),boulder,photo:declaration,...(dependsOn?{dependsOn}:{})});
          this.change(key,photo.id,{state:"SELECTED"});
        }catch(error){
          this.change(key,photo.id,{state:"FAILED",error:error instanceof Error?error.message:"Photo could not be saved"});throw error;
        }
      }
      return {operations,objects};
    }finally{this.update(key,{running:false});}
  }
  queued(key: string, batchId: string) {
    this.update(key, { queuedBatchId: this.get(key).placeId ? undefined : batchId,
      photos: this.get(key).photos.map(photo => photo.state === "UPLOADED" ? photo : ({ ...photo, state: "QUEUED" as const })) });
  }
  acknowledge(key: string, photos: readonly { blobSha256: string }[]) {
    let changed = false;
    const next = this.get(key).photos.map(photo => {
      if (photo.state !== "QUEUED" || !photos.some(saved => saved.blobSha256 === photo.declaration?.sha256)) return photo;
      changed = true;
      if (photo.previewUrl) this.io.revoke(photo.previewUrl);
      return { ...photo, state: "UPLOADED" as const, file: undefined, previewUrl: undefined };
    });
    if (changed) this.update(key, { photos: next });
  }
  hasPending() { return [...this.drafts.values()].some(draft => pendingPhotos(draft).length > 0); }
  dispose() {
    for (const draft of this.drafts.values()) for (const photo of draft.photos) if (photo.previewUrl) this.io.revoke(photo.previewUrl);
    this.listeners.clear();
  }
}
