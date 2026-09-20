import type {
  RockdevPlaceMediaResponse,
  RockdevPhotoRecord,
} from "@topomare/rockdev-contracts";
import {
  RockdevPlaceMediaResponseSchema,
} from "@topomare/rockdev-contracts";
import {
  Alert,
  Button,
  Card,
  Collapse,
  Empty,
  Form,
  Image,
  Input,
  Modal,
  Skeleton,
  Space,
  Tag,
  Typography,
} from "antd";
import {
  ExternalLink,
  FileCheck2,
  Layers3,
  Mountain,
  PenLine,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { drawpileSessionUrl } from "./config.js";
import { BoulderPhotoUploads } from "./BoulderPhotoUploads.js";
import { useUploadedPhotoRevision } from "./PhotoUploads.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";
import {
  authorizePhotoRead,
  createTopoLine,
  deletePhoto,
  loadPlaceMedia,
  requestDrawingExport,
  startTopo,
} from "./media-api.js";

interface LineFields {
  label: string;
  problemName: string;
  gradeSystem?: string;
  gradeValue?: string;
  description?: string;
}

interface DeleteFields {
  reason: string;
}

type MediaResponse = RockdevPlaceMediaResponse;
type PhotoAuthorization = Awaited<ReturnType<typeof authorizePhotoRead>>;

export function RockdevMediaPanel({
  placeId,
  refreshVersion=0,
  drawpileClientOrigin,
  drawpileConfigurationError,
  compact = false,
}: {
  placeId: string;
  compact?: boolean;
  refreshVersion?:number;
  drawpileClientOrigin?: string;
  drawpileConfigurationError?: string;
}) {
  const scopeId = placeId;
  const [media, setMedia] = useState<MediaResponse>();
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [mediaQuery, setMediaQuery] = useState("");
  const [reloadVersion, setReloadVersion] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<RockdevPhotoRecord>();
  const [lineDocumentId, setLineDocumentId] = useState<string>();
  const [embeddedDrawpileUrl, setEmbeddedDrawpileUrl] = useState<string>();
  const photoAuthorizations = useRef<Record<string, PhotoAuthorization>>({});
  const [lineForm] = Form.useForm<LineFields>();
  const [deleteForm] = Form.useForm<DeleteFields>();
  const offline = useRockdevOffline();
  const uploadedRevision = useUploadedPhotoRevision();
  const reload = useCallback(() => setReloadVersion((value) => value + 1), []);

  useEffect(() => { setMediaQuery(""); }, [scopeId]);
  useEffect(() => {
    photoAuthorizations.current = {};
    setPhotoUrls({});
  }, [placeId]);

  const cacheSelectedMedia = useCallback(async (next: MediaResponse) => {
    await offline.cachePlaceMedia(placeId, RockdevPlaceMediaResponseSchema.parse(next));
  }, [offline, placeId]);

  useEffect(() => {
    if (!offline.online) {
      const cached = offline.snapshot?.mediaByPlace[placeId];
      setMedia(cached);
      setLoading(false);
      setError(cached ? undefined : "This assigned place's media was not saved before going offline.");
      if (cached) {
        void Promise.all(cached.boulders.flatMap((boulder) => boulder.photos).map(async (photo) => {
          const bytes = await offline.protectedObject(photo.id);
          return bytes ? [
            photo.id,
            URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: photo.mimeType })),
          ] as const
            : undefined;
        })).then((items) => setPhotoUrls(Object.fromEntries(items.filter(
          (item): item is readonly [string, string] => item !== undefined,
        ))));
      }
      return;
    }
    const controller = new AbortController();
    let authorizationRefreshTimer: number | undefined;
    setLoading(true);
    setError(undefined);
    const load = loadPlaceMedia(placeId, controller.signal);
    void load
      .then(async (result) => {
        if (controller.signal.aborted) return;
        setMedia(result);
        void cacheSelectedMedia(result).catch(() => undefined);
        const photos = result.boulders.flatMap((boulder) => boulder.photos);
        const photoIds = new Set(photos.map((photo) => photo.id));
        for (const id of Object.keys(photoAuthorizations.current)) {
          if (!photoIds.has(id)) delete photoAuthorizations.current[id];
        }
        const authorizedUrls: Array<readonly [string, string]> = [];
        for (const photo of photos) {
          if (controller.signal.aborted) return;
          let authorization = photoAuthorizations.current[photo.id];
          if (!authorization || Date.parse(authorization.expiresAt) <= Date.now() + 30_000) {
            try {
              authorization = await authorizePhotoRead(photo.id);
              photoAuthorizations.current[photo.id] = authorization;
            } catch {
              if (!authorization || Date.parse(authorization.expiresAt) <= Date.now()) continue;
            }
          }
          if (controller.signal.aborted) return;
          authorizedUrls.push([photo.id, authorization.url]);
          setPhotoUrls((current) => ({ ...current, [photo.id]: authorization.url }));
        }
        if (controller.signal.aborted) return;
        setPhotoUrls(Object.fromEntries(authorizedUrls));
        const nextExpiry = Math.min(...Object.values(photoAuthorizations.current)
          .map((authorization) => Date.parse(authorization.expiresAt)));
        if (Number.isFinite(nextExpiry)) {
          authorizationRefreshTimer = window.setTimeout(reload, Math.max(1_000, nextExpiry - Date.now() - 30_000));
        }
        if (offline.unlocked) {
          void (async () => {
            for (const [photoId, url] of authorizedUrls) {
              if (controller.signal.aborted) return;
              try {
                if (await offline.protectedObject(photoId)) continue;
                const response = await fetch(url, { redirect: "error", signal: controller.signal });
                const declared = Number(response.headers.get("content-length") ?? "0");
                if (!response.ok || (declared > 0 && declared > 134_217_728)) continue;
                const bytes = new Uint8Array(await response.arrayBuffer());
                if (bytes.byteLength <= 134_217_728) await offline.cacheProtectedObject(photoId, bytes);
              } catch { /* The protected preview can be retried on the next visit. */ }
            }
          })();
        }
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setError(caught instanceof Error ? caught.message : "Could not load boulders and photos");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
      if (authorizationRefreshTimer !== undefined) window.clearTimeout(authorizationRefreshTimer);
    };
  }, [offline.online, placeId, reloadVersion, scopeId,refreshVersion,uploadedRevision]);

  useEffect(() => () => {
    for (const url of Object.values(photoUrls)) {
      if (url.startsWith("blob:")) URL.revokeObjectURL(url);
    }
  }, [photoUrls]);

  useEffect(() => {
    if (!offline.online || error) return;
    const hasPendingExport = media?.boulders.some((boulder) =>
      boulder.photos.some((photo) => {
        const latest = photo.drawing?.latestExport;
        if (photo.drawing?.state === "PENDING_PROVISION" ||
            (photo.drawing?.state === "ACTIVE" && !latest && photo.drawing.lines.some(line => line.state === "ACTIVE" && !line.drawpileLayerId))) return true;
        return latest !== undefined && (
          ["QUEUED", "RUNNING", "VERIFYING"].includes(latest.state) ||
          (latest.state === "SUCCEEDED" && latest.publicationState !== "RECEIPTED")
        );
      }),
    );
    if (!hasPendingExport) return;
    const timer = window.setTimeout(reload, 2_000);
    return () => window.clearTimeout(timer);
  }, [media, reload, offline.online, error]);

  const submitDelete = async () => {
    if (!deleteTarget) return;
    const values = await deleteForm.validateFields();
    setBusy(true);
    setError(undefined);
    try {
      await deletePhoto(deleteTarget.id, values.reason);
      setDeleteTarget(undefined);
      deleteForm.resetFields();
      reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete photo");
    } finally {
      setBusy(false);
    }
  };

  const beginTopo = async (photo: RockdevPhotoRecord) => {
    setBusy(true);
    setError(undefined);
    try {
      await startTopo(photo.id, {
        expectedBackgroundPixelSha256: photo.canonicalPixelSha256,
      });
      reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not start topo document");
    } finally {
      setBusy(false);
    }
  };

  const lineRetry = useRef<{ signature: string; mutationId: string } | undefined>(undefined);
  const lineSaving = useRef(false);
  const submitLine = async () => {
    if (!lineDocumentId || lineSaving.current) return;
    lineSaving.current = true;
    let values: LineFields;
    try { values = await lineForm.validateFields(); } catch { lineSaving.current = false; return; }
    const signature = JSON.stringify([lineDocumentId, values]);
    if (lineRetry.current?.signature !== signature) lineRetry.current = { signature, mutationId: crypto.randomUUID() };
    setBusy(true);
    setError(undefined);
    try {
      await createTopoLine(lineDocumentId, {
        mutationId: lineRetry.current.mutationId,
        label: values.label,
        problemName: values.problemName,
        ...(values.gradeSystem ? { gradeSystem: values.gradeSystem } : {}),
        ...(values.gradeValue ? { gradeValue: values.gradeValue } : {}),
        ...(values.description ? { description: values.description } : {}),
      });
      setLineDocumentId(undefined);
      lineRetry.current = undefined;
      lineForm.resetFields();
      reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create topo line layer");
    } finally {
      lineSaving.current = false;
      setBusy(false);
    }
  };

  const requestExport = async (drawingDocumentId: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await requestDrawingExport(drawingDocumentId);
      reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not request verified export");
    } finally {
      setBusy(false);
    }
  };

  const visibleBoulders = useMemo(() => {
    if (!media) return [];
    const query = mediaQuery.trim().toLocaleLowerCase();
    if (query === "") return media.boulders;
    return media.boulders.filter((boulder) =>
      [
        boulder.name,
        boulder.notes ?? "",
        boulder.source,
        ...boulder.photos.flatMap((photo) => [
          photo.source,
          photo.blobSha256,
          ...photo.drawing?.lines.flatMap((line) => [
            line.stableCode,
            line.problemName,
            line.label,
            line.gradeSystem ?? "",
            line.gradeValue ?? "",
          ]) ?? [],
        ]),
      ].some((value) => value.toLocaleLowerCase().includes(query)),
    );
  }, [media, mediaQuery]);

  if (loading && !media) return <Skeleton active />;

  return (
    <Space direction="vertical" size="middle" className="site-detail-stack">
      <Typography.Paragraph>1. Add a field photo. 2. Start a topo and name its climbing lines. 3. Draw each line in Drawpile. 4. Verify the export. The Catalog tab shows when the photo and topo are ready for review.</Typography.Paragraph>
      {error ? <Alert type="error" showIcon message="Boulder media request failed" description={error} /> : null}
      {media && !media.acceptsNewBoulderMedia ? (
        <Alert type="warning" showIcon message="This busted location cannot accept new boulders, photos, or topo work." />
      ) : null}
      {!compact ? <Typography.Title level={4} className="media-panel-title">Boulders and topo drafts</Typography.Title> : null}
      {!compact && media && media.boulders.length > 1 ? (
        <Input
          allowClear
          prefix={<Search size={16} />}
          aria-label="Search boulders, photos, and topo lines"
          placeholder="Search boulders, digests, routes, or grades"
          value={mediaQuery}
          onChange={(event) => setMediaQuery(event.target.value)}
        />
      ) : null}
      {!media || media.boulders.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No boulders have been accepted for this location." />
      ) : visibleBoulders.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No boulders match this search." />
      ) : (
        <Collapse
          {...(compact || media.scopeKind === "BOULDER" ? { activeKey: visibleBoulders.map(boulder => boulder.id) } : {})}
          items={visibleBoulders.map((boulder) => ({
            key: boulder.id,
            label: (
              <Space wrap>
                <Mountain size={17} />
                <span>{boulder.name}</span>
                <Tag>{boulder.source === "DIRECT" ? "Web" : "Mergin"}</Tag>
                <Tag>{boulder.photos.length} photos</Tag>
              </Space>
            ),
            children: (
              <Space direction="vertical" size="middle" className="site-detail-stack">
                {boulder.notes ? <Typography.Paragraph>{boulder.notes}</Typography.Paragraph> : null}
                <BoulderPhotoUploads boulderId={boulder.id} canAdd={media.capabilities.canAddPhoto}
                  available={media.acceptsNewBoulderMedia} photos={boulder.photos} />
                {boulder.photos.length === 0 ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No photos yet. Add them now or return later." />
                ) : (
                  boulder.photos.map((photo) => (
                    <Card key={photo.id} size="small" className="photo-card">
                      <div className="photo-card-grid">
                        <div>
                          {photoUrls[photo.id] ? (
                            <Image
                              src={photoUrls[photo.id]!}
                              alt={`Protected boulder photo for ${boulder.name}`}
                              className="boulder-photo"
                              referrerPolicy="no-referrer"
                            />
                          ) : (
                            <Alert type="warning" message="Preview authorization unavailable"
                              action={<Button size="small" onClick={reload}>Retry</Button>} />
                          )}
                        </div>
                        <Space direction="vertical" className="site-detail-stack">
                          <Space wrap>
                            <Tag>{photo.source === "DIRECT" ? "Web upload" : "Mergin intake"}</Tag>
                            <Tag color={photo.frozen ? "purple" : "green"}>
                              {photo.frozen ? "Background frozen" : "Uploader deletion available"}
                            </Tag>
                          </Space>
                          <Typography.Text type="secondary">
                            {photo.width} × {photo.height} · {photo.mimeType}
                          </Typography.Text>
                          <Typography.Text code copyable={{ text: photo.blobSha256 }}>
                            Bytes {photo.blobSha256.slice(0, 12)}…
                          </Typography.Text>
                          {photo.drawing ? (
                            <>
                              <Alert
                                type="info"
                                showIcon
                                message="Immutable background"
                                description="The photo is the locked bottom layer. Every draft line is provisioned as its own Drawpile layer."
                              />
                              <Space wrap>
                                {offline.online && media.capabilities.canDrawTopo && !photo.drawing.latestExport && ["PENDING_PROVISION", "ACTIVE"].includes(photo.drawing.state) ? (
                                  <Button icon={<PenLine size={16} />} onClick={() => setLineDocumentId(photo.drawing!.id)}>
                                    Add line layer
                                  </Button>
                                ) : null}
                                {offline.online && media.capabilities.canDrawTopo && photo.drawing.state === "ACTIVE" && !photo.drawing.latestExport && photo.drawing.drawpileSessionUlid && drawpileClientOrigin ? (
                                  <Button
                                    type="primary"
                                    icon={<PenLine size={16} />}
                                    onClick={() => setEmbeddedDrawpileUrl(
                                      drawpileSessionUrl(drawpileClientOrigin, photo.drawing!.drawpileSessionUlid!),
                                    )}
                                  >
                                    Open topo editor
                                  </Button>
                                ) : null}
                                {offline.online && photo.drawing.canRequestExport ? (
                                  <Button
                                    icon={<FileCheck2 size={16} />}
                                    loading={busy}
                                    onClick={() => void requestExport(photo.drawing!.id)}
                                  >
                                    Verify export
                                  </Button>
                                ) : null}
                              </Space>
                              {photo.drawing.latestExport ? (
                                <Alert
                                  type={photo.drawing.latestExport.state === "FAILED" ? "error" :
                                    photo.drawing.latestExport.publicationState === "RECEIPTED" ? "success" : "info"}
                                  showIcon
                                  message={`Export ${photo.drawing.latestExport.state.toLowerCase()}`}
                                  description={photo.drawing.latestExport.failureCode
                                    ? `Verification stopped: ${photo.drawing.latestExport.failureCode}`
                                    : `Source publication: ${photo.drawing.latestExport.publicationState.toLowerCase().replace("_", " ")}`}
                                />
                              ) : null}
                              {photo.drawing.state === "FAILED" ? <Alert type="error" message="Topo setup failed" description="The photo is saved. Contact an administrator to recover this drawing." /> : null}
                              {photo.drawing.state === "PENDING_PROVISION" ? (
                                <Typography.Text type="secondary">
                                  Preparing the Drawpile session. Add route layers now; the editor opens in a large window when ready.
                                </Typography.Text>
                              ) : null}
                              {photo.drawing.lines.length === 0 ? (
                                <Typography.Text type="secondary">No route layers yet.</Typography.Text>
                              ) : (
                                <Space direction="vertical" className="site-detail-stack">
                                  {photo.drawing.lines.map((line) => (
                                    <Space key={line.id} wrap>
                                      <Layers3 size={15} />
                                      <Typography.Text strong>{line.stableCode} · {line.problemName}</Typography.Text>
                                      <Tag>{line.label}</Tag>
                                      {line.gradeValue ? <Tag color="blue">{line.gradeSystem} {line.gradeValue}</Tag> : null}
                                      <Tag>{line.drawpileLayerId ? `Layer ${line.drawpileLayerId}` : "Layer provisioning"}</Tag>
                                    </Space>
                                  ))}
                                </Space>
                              )}
                            </>
                          ) : offline.online && photo.canStartTopo ? (
                            <Button
                              type="primary"
                              ghost
                              icon={<Layers3 size={16} />}
                              loading={busy}
                              onClick={() => void beginTopo(photo)}
                            >
                              Start topo
                            </Button>
                          ) : null}
                          {offline.online && photo.canDelete ? (
                            <Button danger icon={<Trash2 size={16} />} onClick={() => setDeleteTarget(photo)}>
                              Delete photo
                            </Button>
                          ) : null}
                          {photo.frozen && !media.capabilities.isAdmin ? (
                            <Typography.Text type="secondary">
                              Once topo work begins, only a Rockdev administrator can delete this photo.
                            </Typography.Text>
                          ) : null}
                        </Space>
                      </div>
                    </Card>
                  ))
                )}
              </Space>
            ),
          }))}
        />
      )}
      {drawpileConfigurationError ? (
        <Alert type="warning" showIcon message="Drawpile client unavailable" description={drawpileConfigurationError} />
      ) : null}

      <Modal
        title="RockDev collaborative topo editor"
        open={embeddedDrawpileUrl !== undefined}
        footer={embeddedDrawpileUrl ? [
          <Button key="window" icon={<ExternalLink size={16} />} href={embeddedDrawpileUrl}
            target="_blank" rel="noopener noreferrer">Open full screen</Button>,
          <Button key="close" type="primary" onClick={() => setEmbeddedDrawpileUrl(undefined)}>Done</Button>,
        ] : null}
        onCancel={() => setEmbeddedDrawpileUrl(undefined)}
        width="min(96vw, 1440px)"
        destroyOnHidden
      >
        {embeddedDrawpileUrl ? (
          <iframe
            className="drawpile-embed"
            title="Drawpile collaborative topo editor"
            src={embeddedDrawpileUrl}
            sandbox="allow-forms allow-modals allow-popups allow-same-origin allow-scripts allow-downloads"
            allow="clipboard-read; clipboard-write"
          />
        ) : null}
      </Modal>

      <Modal
        title="Delete protected photo"
        open={deleteTarget !== undefined}
        okText="Delete photo"
        okButtonProps={{ danger: true }}
        confirmLoading={busy}
        onOk={() => void submitDelete()}
        onCancel={() => {
          setDeleteTarget(undefined);
          deleteForm.resetFields();
        }}
        destroyOnHidden
      >
        <Form<DeleteFields> form={deleteForm} layout="vertical">
          <Form.Item name="reason" label="Deletion reason" rules={[{ required: true, max: 2000, whitespace: true }]}>
            <Input.TextArea autoFocus rows={4} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="Add separate topo line layer"
        open={lineDocumentId !== undefined}
        okText="Create line layer"
        confirmLoading={busy}
        onOk={() => void submitLine()}
        onCancel={() => {
          setLineDocumentId(undefined);
          lineForm.resetFields();
        }}
        destroyOnHidden
      >
        <Alert
          type="info"
          showIcon
          message="One route, one layer"
          description="This creates a stable semantic line and queues exactly one dedicated Drawpile route layer."
        />
        <Form<LineFields> form={lineForm} layout="vertical" className="line-form">
          <Form.Item name="problemName" label="Problem name" rules={[{ required: true, max: 240, whitespace: true }]}>
            <Input autoFocus />
          </Form.Item>
          <Form.Item name="label" label="Layer label" rules={[{ required: true, max: 120, whitespace: true }]}>
            <Input placeholder="Short label visible in Drawpile" />
          </Form.Item>
          <Space align="start" wrap>
            <Form.Item name="gradeSystem" label="Grade system" rules={[{ max: 50 }]}>
              <Input placeholder="Font" />
            </Form.Item>
            <Form.Item name="gradeValue" label="Draft grade" rules={[{ max: 50 }]}>
              <Input placeholder="6B" />
            </Form.Item>
          </Space>
          <Form.Item name="description" label="Draft notes" rules={[{ max: 10000 }]}>
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
