import type {
  RockdevPlaceMediaResponse,
  RockdevPhotoRecord,
  RockdevSiteMediaResponse,
} from "@topomare/rockdev-contracts";
import {
  RockdevPlaceMediaResponseSchema,
  RockdevProtectedPhotoMimeTypeSchema,
  RockdevSiteMediaResponseSchema,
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
  ImagePlus,
  Layers3,
  Mountain,
  PenLine,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { drawpileSessionUrl } from "./config.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";
import {
  authorizePhotoRead,
  createBoulder,
  createTopoLine,
  deletePhoto,
  loadPlaceMedia,
  loadSiteMedia,
  photoDeclaration,
  requestDrawingExport,
  startTopo,
  uploadPhoto,
} from "./media-api.js";

interface BoulderFields {
  name: string;
  notes?: string;
}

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

type MediaResponse = RockdevSiteMediaResponse | RockdevPlaceMediaResponse;
type MediaBoulder = MediaResponse["boulders"][number];

export function RockdevMediaPanel({
  siteId,
  placeId,
  drawpileClientOrigin,
  drawpileConfigurationError,
}: {
  siteId?: string;
  placeId?: string;
  drawpileClientOrigin?: string;
  drawpileConfigurationError?: string;
}) {
  if ((siteId === undefined) === (placeId === undefined)) {
    throw new Error("Rockdev media requires exactly one site or place scope");
  }
  const scopeId = placeId ?? siteId!;
  const [media, setMedia] = useState<MediaResponse>();
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [mediaQuery, setMediaQuery] = useState("");
  const [reloadVersion, setReloadVersion] = useState(0);
  const [boulderOpen, setBoulderOpen] = useState(false);
  const [uploadTarget, setUploadTarget] = useState<MediaBoulder>();
  const [uploadFile, setUploadFile] = useState<File>();
  const [deleteTarget, setDeleteTarget] = useState<RockdevPhotoRecord>();
  const [lineDocumentId, setLineDocumentId] = useState<string>();
  const [embeddedDrawpileUrl, setEmbeddedDrawpileUrl] = useState<string>();
  const [boulderForm] = Form.useForm<BoulderFields>();
  const [lineForm] = Form.useForm<LineFields>();
  const [deleteForm] = Form.useForm<DeleteFields>();
  const offline = useRockdevOffline();
  const legacySiteOfflineReadOnly = !offline.online && siteId !== undefined &&
    offline.snapshot?.workspace.schemaVersion === 5;

  const reload = useCallback(() => setReloadVersion((value) => value + 1), []);

  useEffect(() => setMediaQuery(""), [scopeId]);

  const cacheSelectedMedia = useCallback(async (next: MediaResponse) => {
    if (placeId !== undefined) {
      await offline.cachePlaceMedia(placeId, RockdevPlaceMediaResponseSchema.parse(next));
    } else {
      await offline.cacheMedia(siteId!, RockdevSiteMediaResponseSchema.parse(next));
    }
  }, [offline, placeId, siteId]);

  useEffect(() => {
    if (!offline.online) {
      const cached = placeId === undefined
        ? offline.snapshot?.mediaBySite[siteId!]
        : offline.snapshot?.mediaByPlace[placeId];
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
    setLoading(true);
    setError(undefined);
    setPhotoUrls({});
    const load = placeId === undefined
      ? loadSiteMedia(siteId!, controller.signal)
      : loadPlaceMedia(placeId, controller.signal);
    void load
      .then(async (result) => {
        if (controller.signal.aborted) return;
        setMedia(result);
        void cacheSelectedMedia(result).catch(() => undefined);
        const photos = result.boulders.flatMap((boulder) => boulder.photos);
        const authorizations = await Promise.allSettled(
          photos.map(async (photo) => [photo.id, (await authorizePhotoRead(photo.id)).url] as const),
        );
        if (controller.signal.aborted) return;
        setPhotoUrls(
          Object.fromEntries(
            authorizations.flatMap((entry) => entry.status === "fulfilled" ? [entry.value] : []),
          ),
        );
        if (offline.unlocked) {
          void Promise.all(authorizations.flatMap((entry) => entry.status === "fulfilled" ? [entry.value] : [])
            .map(async ([photoId, url]) => {
              const response = await fetch(url, { redirect: "error" });
              const declared = Number(response.headers.get("content-length") ?? "0");
              if (!response.ok || (declared > 0 && declared > 134_217_728)) return;
              const bytes = new Uint8Array(await response.arrayBuffer());
              if (bytes.byteLength <= 134_217_728) await offline.cacheProtectedObject(photoId, bytes);
            }));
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
    return () => controller.abort();
  }, [offline.online, placeId, reloadVersion, scopeId, siteId]);

  useEffect(() => () => {
    for (const url of Object.values(photoUrls)) {
      if (url.startsWith("blob:")) URL.revokeObjectURL(url);
    }
  }, [photoUrls]);

  useEffect(() => {
    const hasPendingExport = media?.boulders.some((boulder) =>
      boulder.photos.some((photo) => {
        const latest = photo.drawing?.latestExport;
        return latest !== undefined && (
          ["QUEUED", "RUNNING", "VERIFYING"].includes(latest.state) ||
          (latest.state === "SUCCEEDED" && latest.publicationState !== "RECEIPTED")
        );
      }),
    );
    if (!hasPendingExport) return;
    const timer = window.setTimeout(reload, 2_000);
    return () => window.clearTimeout(timer);
  }, [media, reload]);

  const submitBoulder = async () => {
    if (siteId === undefined) {
      setError("Use the selected Sector's point action to add a located Boulder.");
      return;
    }
    if (legacySiteOfflineReadOnly) {
      setError("Legacy site media is read-only in a field-v2 offline workspace.");
      return;
    }
    const values = await boulderForm.validateFields();
    setBusy(true);
    setError(undefined);
    try {
      const mutationId = crypto.randomUUID();
      const request = {
        mutationId,
        name: values.name,
        ...(values.notes ? { notes: values.notes } : {}),
      };
      if (offline.online) {
        await createBoulder(siteId, request);
      } else {
        const assignment = offline.snapshot?.workspace.assignments.find(
          (candidate) => candidate.siteId === siteId,
        );
        if (!assignment) throw new Error("This location is not assigned for offline field work");
        await offline.queueOperations([{
          kind: "BOULDER_CREATE",
          operationId: mutationId,
          featureId: mutationId,
          siteId,
          siteFeatureId: assignment.siteFeatureId,
          name: values.name,
          ...(values.notes ? { notes: values.notes } : {}),
          observedAt: new Date().toISOString(),
        }]);
        const next: RockdevSiteMediaResponse | undefined = media && "siteId" in media ? {
          ...media,
          boulders: [...media.boulders, {
            id: mutationId,
            siteId,
            name: values.name,
            ...(values.notes ? { notes: values.notes } : {}),
            source: "MERGIN" as const,
            createdAt: new Date().toISOString(),
            photos: [],
          }],
        } : undefined;
        if (next) {
          setMedia(next);
          await cacheSelectedMedia(next);
        }
      }
      setBoulderOpen(false);
      boulderForm.resetFields();
      if (offline.online) reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not add boulder");
    } finally {
      setBusy(false);
    }
  };

  const submitUpload = async () => {
    if (!uploadTarget || !uploadFile) return;
    if (legacySiteOfflineReadOnly) {
      setError("Legacy site media is read-only in a field-v2 offline workspace.");
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      if (!offline.online && uploadFile.size > 33_554_432) {
        throw new Error("Offline photo uploads are limited to 32 MiB per file");
      }
      const declared = await photoDeclaration(uploadFile);
      const mutationId = crypto.randomUUID();
      if (offline.online) await uploadPhoto(uploadTarget.id, uploadFile, {
        mutationId,
        fileName: uploadFile.name,
        byteSize: uploadFile.size,
        mimeType: RockdevProtectedPhotoMimeTypeSchema.parse(uploadFile.type),
        sha256: declared.sha256,
        width: declared.width,
        height: declared.height,
        capturedAt: new Date(uploadFile.lastModified).toISOString(),
      });
      else {
        const extension = uploadFile.type === "image/png" ? "png"
          : uploadFile.type === "image/webp" ? "webp" : "jpg";
        const object = {
          manifest: {
            objectId: mutationId,
            kind: "PHOTO",
            relativePath: `photos/${mutationId}.${extension}`,
            sha256: declared.sha256,
            byteSize: uploadFile.size,
            mimeType: RockdevProtectedPhotoMimeTypeSchema.parse(uploadFile.type),
          },
          bytes: new Uint8Array(await uploadFile.arrayBuffer()),
        } as const;
        const workspace = offline.snapshot?.workspace;
        if (placeId !== undefined && workspace?.schemaVersion === 5) {
          const boulderPlace = workspace.placeHierarchy.places.find(
            (candidate) => candidate.placeId === uploadTarget.id && candidate.kind === "BOULDER",
          );
          const assignment = workspace.placeAssignments.find(
            (candidate) => candidate.placeId === uploadTarget.id,
          );
          if (!boulderPlace || boulderPlace.kind !== "BOULDER" || !assignment) {
            throw new Error("This Boulder is not assigned in the current field-v2 project");
          }
          await offline.queueOperations([{
            kind: "BOULDER_PHOTO_SUBMISSION",
            operationId: mutationId,
            featureId: mutationId,
            boulder: {
              referenceKind: "ASSIGNED_PLACE",
              placeId: boulderPlace.placeId,
              sourceFeatureId: assignment.sourceFeatureId,
              expectedAggregateRevision: boulderPlace.aggregateRevision,
              expectedGeometryRevision: boulderPlace.geometryRevision,
            },
            objectId: mutationId,
            capturedAt: new Date(uploadFile.lastModified).toISOString(),
            width: declared.width,
            height: declared.height,
          }], [object]);
        } else if (siteId !== undefined) {
          const assignment = workspace?.assignments.find(
            (candidate) => candidate.siteId === siteId,
          );
          const boulder = assignment?.boulders.find(
            (candidate) => candidate.boulderId === uploadTarget.id,
          );
          if (!boulder) {
            throw new Error("This boulder is not projected into the assigned Mergin field project");
          }
          await offline.queueOperations([{
            kind: "PHOTO_SUBMISSION",
            operationId: mutationId,
            featureId: mutationId,
            siteId,
            boulderFeatureId: boulder.boulderFeatureId,
            objectId: mutationId,
            capturedAt: new Date(uploadFile.lastModified).toISOString(),
            width: declared.width,
            height: declared.height,
          }], [object]);
        } else {
          throw new Error("Offline Boulder photos require a field-v2 workspace assignment");
        }
        const photo = {
          id: mutationId,
          source: "MERGIN" as const,
          blobSha256: declared.sha256,
          canonicalPixelSha256: declared.sha256,
          mimeType: RockdevProtectedPhotoMimeTypeSchema.parse(uploadFile.type),
          width: declared.width,
          height: declared.height,
          capturedAt: new Date(uploadFile.lastModified).toISOString(),
          frozen: false,
          uploadedByCurrentUser: true,
          canDelete: false,
          canStartTopo: false,
        };
        const next: MediaResponse | undefined = media && "siteId" in media ? {
          ...media,
          boulders: media.boulders.map((candidate) => candidate.id === uploadTarget.id
            ? { ...candidate, photos: [...candidate.photos, photo] }
            : candidate),
        } : media ? {
          ...media,
          boulders: media.boulders.map((candidate) => candidate.id === uploadTarget.id
            ? { ...candidate, photos: [...candidate.photos, photo] }
            : candidate),
        } : undefined;
        if (next) {
          setMedia(next);
          await cacheSelectedMedia(next);
          setPhotoUrls((current) => ({
            ...current,
            [mutationId]: URL.createObjectURL(uploadFile),
          }));
        }
      }
      setUploadTarget(undefined);
      setUploadFile(undefined);
      if (offline.online) reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not add protected photo");
    } finally {
      setBusy(false);
    }
  };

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

  const submitLine = async () => {
    if (!lineDocumentId) return;
    const values = await lineForm.validateFields();
    setBusy(true);
    setError(undefined);
    try {
      await createTopoLine(lineDocumentId, {
        mutationId: crypto.randomUUID(),
        label: values.label,
        problemName: values.problemName,
        ...(values.gradeSystem ? { gradeSystem: values.gradeSystem } : {}),
        ...(values.gradeValue ? { gradeValue: values.gradeValue } : {}),
        ...(values.description ? { description: values.description } : {}),
      });
      setLineDocumentId(undefined);
      lineForm.resetFields();
      reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create topo line layer");
    } finally {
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
      {error ? <Alert type="error" showIcon message="Boulder media request failed" description={error} /> : null}
      {media && !media.acceptsNewBoulderMedia ? (
        <Alert type="warning" showIcon message="This busted location cannot accept new boulders, photos, or topo work." />
      ) : null}
      {legacySiteOfflineReadOnly ? (
        <Alert type="info" showIcon
          message="Legacy media is read-only while offline"
          description="Reconnect to edit this site, or use its retained field-v1 offline project." />
      ) : null}
      <Space wrap>
        <Typography.Title level={4} className="media-panel-title">Boulders and topo drafts</Typography.Title>
        {siteId !== undefined && media?.capabilities.canAddBoulder && !legacySiteOfflineReadOnly ? (
          <Button icon={<Plus size={16} />} onClick={() => setBoulderOpen(true)}>
            Add boulder
          </Button>
        ) : null}
        {media && "scopeKind" in media && media.scopeKind === "BOULDER" &&
            media.capabilities.canAddPhoto && media.boulders[0] && !legacySiteOfflineReadOnly ? (
          <Button type="primary" icon={<ImagePlus size={16} />}
            onClick={() => setUploadTarget(media.boulders[0])}>
            Add photo
          </Button>
        ) : null}
      </Space>
      {media && media.boulders.length > 0 ? (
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
                {media.capabilities.canAddPhoto && !legacySiteOfflineReadOnly &&
                    !("scopeKind" in media && media.scopeKind === "BOULDER") ? (
                  <Button icon={<ImagePlus size={16} />} onClick={() => setUploadTarget(boulder)}>
                    Add boulder photo
                  </Button>
                ) : null}
                {boulder.photos.length === 0 ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No protected photos." />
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
                            <Alert type="warning" message="Preview authorization unavailable" />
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
                                {offline.online && media.capabilities.canDrawTopo && ["PENDING_PROVISION", "ACTIVE"].includes(photo.drawing.state) ? (
                                  <Button icon={<PenLine size={16} />} onClick={() => setLineDocumentId(photo.drawing!.id)}>
                                    Add line layer
                                  </Button>
                                ) : null}
                                {offline.online && photo.drawing.drawpileSessionUlid && drawpileClientOrigin ? (
                                  <Button
                                    type="primary"
                                    icon={<PenLine size={16} />}
                                    onClick={() => setEmbeddedDrawpileUrl(
                                      drawpileSessionUrl(drawpileClientOrigin, photo.drawing!.drawpileSessionUlid!),
                                    )}
                                  >
                                    Edit topo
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
                              {photo.drawing.drawpileSessionUlid === undefined ? (
                                <Typography.Text type="secondary">
                                  Drawpile provisioning is {photo.drawing.state.toLowerCase().replace("_", " ")}.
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
        title="Add boulder"
        open={boulderOpen}
        okText="Add boulder"
        confirmLoading={busy}
        onOk={() => void submitBoulder()}
        onCancel={() => {
          setBoulderOpen(false);
          boulderForm.resetFields();
        }}
        destroyOnHidden
      >
        <Form<BoulderFields> form={boulderForm} layout="vertical">
          <Form.Item name="name" label="Boulder name" rules={[{ required: true, max: 240, whitespace: true }]}>
            <Input autoFocus />
          </Form.Item>
          <Form.Item name="notes" label="Working notes" rules={[{ max: 10000 }]}>
            <Input.TextArea rows={4} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={uploadTarget ? `Add photo · ${uploadTarget.name}` : "Add boulder photo"}
        open={uploadTarget !== undefined}
        okText="Verify and upload"
        okButtonProps={{ disabled: uploadFile === undefined }}
        confirmLoading={busy}
        onOk={() => void submitUpload()}
        onCancel={() => {
          setUploadTarget(undefined);
          setUploadFile(undefined);
        }}
        destroyOnHidden
      >
        <Space direction="vertical" className="site-detail-stack">
          <Alert
            type="info"
            showIcon
            message="Protected original"
            description="Topomare declares the file digest and dimensions before upload, then independently verifies the stored bytes and decoded pixels."
          />
          <label htmlFor="rockdev-photo-file">Boulder photo</label>
          <input
            id="rockdev-photo-file"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            aria-label="Choose boulder photo"
            onChange={(event) => setUploadFile(event.target.files?.[0])}
          />
        </Space>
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
