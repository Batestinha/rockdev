import { createContext, useContext, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Alert, Button, Image, Space, Tag, Typography } from "antd";
import { Camera, ImagePlus, Trash2 } from "lucide-react";
import { PhotoUploadQueue, pendingPhotos } from "./photo-upload-queue.js";
import {useLanguage} from './language.js';

const PhotoUploadsContext = createContext<PhotoUploadQueue | undefined>(undefined);

export function PhotoUploadsProvider({ children }: { children: ReactNode }) {
  const [queue] = useState(() => new PhotoUploadQueue());
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (queue.hasPending()) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => { window.removeEventListener("beforeunload", beforeUnload); queue.dispose(); };
  }, [queue]);
  return <PhotoUploadsContext.Provider value={queue}>{children}</PhotoUploadsContext.Provider>;
}

export function usePhotoUploads(key: string) {
  const queue = useContext(PhotoUploadsContext);
  if (!queue) throw new Error("Photo uploads require a workspace provider.");
  const draft = useSyncExternalStore(queue.subscribe, () => queue.get(key), () => queue.get(key));
  return { queue, draft };
}

export function useUploadedPhotoRevision() {
  const queue = useContext(PhotoUploadsContext);
  if (!queue) throw new Error("Photo uploads require a workspace provider.");
  return useSyncExternalStore(queue.subscribe, queue.completed, queue.completed);
}

const stateLabels = {
  SELECTED: "Ready to save", PREPARING: "Checking photo…", UPLOADING: "Uploading…", VERIFYING: "Verifying…",
  FAILED: "Upload needs attention", UPLOADED: "Uploaded", QUEUED: "Queued for sync",
};

export function PhotoPicker({ draftKey, disabled = false, selectDisabled = false, canAdd = true, online = true, uploadOnSelect = false, showIntroduction = true }: {
  draftKey: string; disabled?: boolean; selectDisabled?: boolean; canAdd?: boolean; online?: boolean; uploadOnSelect?: boolean; showIntroduction?: boolean;
}) {
  const {t,tm}=useLanguage();
  const { queue, draft } = usePhotoUploads(draftKey);
  const input = useRef<HTMLInputElement>(null), camera = useRef<HTMLInputElement>(null);
  const id = useId();
  const [error, setError] = useState<string>();
  const add = (files: FileList | null) => {
    if (!files) return;
    try {
      queue.add(draftKey, Array.from(files)); setError(undefined);
      if (uploadOnSelect && online) void queue.upload(draftKey);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not select photos."); }
  };
  const blocked = disabled || selectDisabled || !canAdd || Boolean(draft.queuedBatchId);
  return <section className="photo-picker" aria-label={t("Photos and topos")}>
    {showIntroduction ? <>
      <Typography.Title level={5}>{t('Photos & Topos')}</Typography.Title>
      <Typography.Paragraph type="secondary">{t("Add photos now or later. Use a saved photo to draw climbing routes.")}</Typography.Paragraph>
    </> : null}
    {canAdd ? <Space wrap>
      <Button icon={<ImagePlus size={16} />} disabled={blocked} onClick={() => input.current?.click()}>{t("Add photos")}</Button>
      <Button icon={<Camera size={16} />} disabled={blocked} onClick={() => camera.current?.click()}>{t("Take photo")}</Button>
      <input ref={input} id={`${id}-files`} className="photo-file-input" type="file" multiple
        accept="image/jpeg,image/png,image/webp" aria-label={t("Choose boulder photos")} disabled={blocked}
        onChange={event => { add(event.target.files); event.target.value = ""; }} />
      <input ref={camera} id={`${id}-camera`} className="photo-file-input" type="file" capture="environment"
        accept="image/jpeg,image/png,image/webp" aria-label={t("Take boulder photo")} disabled={blocked}
        onChange={event => { add(event.target.files); event.target.value = ""; }} />
    </Space> : <Typography.Text type="secondary">{t("Photo upload permission is required to add photos. You can still save the place.")}</Typography.Text>}
    {error ? <Alert type="error" message={tm(error)} /> : null}
    <div className="photo-upload-list" aria-live="polite">
      {draft.photos.filter(photo => photo.state !== "UPLOADED").map(photo => <div key={photo.id} className="photo-upload-item">
        {photo.previewUrl ? <Image src={photo.previewUrl} width={72} height={72} style={{ objectFit: "cover" }} alt={photo.name} /> : null}
        <div className="photo-upload-detail"><Typography.Text>{photo.name}</Typography.Text><br />
          <Tag color={photo.state === "FAILED" ? "red" : photo.state === "QUEUED" ? "green" : "blue"}>{t(stateLabels[photo.state])}</Tag>
          {photo.error ? <Typography.Paragraph type="danger">{photo.error}</Typography.Paragraph> : null}
          {photo.state === "FAILED" && draft.placeId && online ? <Button size="small" disabled={disabled || !canAdd || draft.running}
            onClick={() => void queue.retry(draftKey, photo.id)}>{t("Retry")}</Button> : null}
        </div>
        {photo.state !== "QUEUED" ? <Button size="small" icon={<Trash2 size={14} />} aria-label={t("Remove {value1}", {value1: photo.name})}
          disabled={disabled || draft.running} onClick={() => queue.remove(draftKey, photo.id)}>{t("Remove")}</Button> : null}
      </div>)}
    </div>
    {pendingPhotos(draft).some(photo => photo.state === "FAILED") && draft.placeId ?
      <Typography.Paragraph type="secondary">{t("The boulder and any uploaded photos are saved. Retry the remaining photos or add them later.")}</Typography.Paragraph> : null}
  </section>;
}
