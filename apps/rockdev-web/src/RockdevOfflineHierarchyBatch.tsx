import {
  RockdevProtectedPhotoMimeTypeSchema,
  type RockdevOfflineObjectManifestV1,
  type RockdevOfflineOperationV3,
  type RockdevPlaceV2,
} from "@topomare/rockdev-contracts";
import { Alert, Button, Form, Input, InputNumber, Modal, Space, Typography } from "antd";
import { Camera, ListTree } from "lucide-react";
import { useState } from "react";
import { photoDeclaration } from "./media-api.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";

interface HierarchyBatchFields {
  areaName: string;
  areaLongitude: number;
  areaLatitude: number;
  sectorName: string;
  sectorLongitude: number;
  sectorLatitude: number;
  boulderName: string;
  boulderNotes?: string;
  boulderLongitude: number;
  boulderLatitude: number;
}

const MAXIMUM_OFFLINE_PHOTO_BYTES = 33_554_432;

function point(longitude: number, latitude: number) {
  return {
    type: "Point" as const,
    coordinates: [longitude, latitude] as [number, number],
  };
}

export function RockdevOfflineHierarchyBatch({
  region,
  onQueued,
}: {
  region: RockdevPlaceV2;
  onQueued?: () => void;
}) {
  const offline = useRockdevOffline();
  const [form] = Form.useForm<HierarchyBatchFields>();
  const [open, setOpen] = useState(false);
  const [photo, setPhoto] = useState<File>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [fileInputKey, setFileInputKey] = useState(0);
  const workspace = offline.snapshot?.workspace;
  const assignment = workspace?.schemaVersion === 6
    ? workspace.placeAssignments.find((candidate) =>
      candidate.placeId === region.placeId && candidate.placeKind === "REGION")
    : undefined;

  if (region.kind !== "REGION" || offline.online || workspace?.schemaVersion !== 6) return null;

  const close = () => {
    setOpen(false);
    setPhoto(undefined);
    setError(undefined);
    setFileInputKey((current) => current + 1);
    form.resetFields();
  };

  const show = () => {
    const [longitude, latitude] = region.labelPoint.coordinates;
    form.setFieldsValue({
      areaLongitude: Number(longitude.toFixed(6)),
      areaLatitude: Number(latitude.toFixed(6)),
      sectorLongitude: Number(longitude.toFixed(6)),
      sectorLatitude: Number(latitude.toFixed(6)),
      boulderLongitude: Number(longitude.toFixed(6)),
      boulderLatitude: Number(latitude.toFixed(6)),
    });
    setError(undefined);
    setOpen(true);
  };

  const submit = async () => {
    if (!assignment || !photo) {
      setError(!assignment
        ? "This Region is not assigned in the current field-v2 project."
        : "Choose one protected Boulder photo for the ordered batch.");
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const values = await form.validateFields();
      if (photo.size < 1 || photo.size > MAXIMUM_OFFLINE_PHOTO_BYTES) {
        throw new Error("Offline photos must be non-empty and no larger than 32 MiB");
      }
      const mimeType = RockdevProtectedPhotoMimeTypeSchema.parse(photo.type);
      const declared = await photoDeclaration(photo);
      const observedAt = new Date().toISOString();
      const areaOperationId = crypto.randomUUID();
      const sectorOperationId = crypto.randomUUID();
      const boulderOperationId = crypto.randomUUID();
      const photoOperationId = crypto.randomUUID();
      const photoObjectId = crypto.randomUUID();
      const operations: RockdevOfflineOperationV3[] = [{
        kind: "PLACE_CREATE",
        operationId: areaOperationId,
        featureId: crypto.randomUUID(),
        placeKind: "AREA",
        parent: {
          referenceKind: "ASSIGNED_PLACE",
          placeId: region.placeId,
          sourceFeatureId: assignment.sourceFeatureId,
          expectedAggregateRevision: region.aggregateRevision,
          expectedGeometryRevision: region.geometryRevision,
        },
        name: values.areaName,
        lifecycle: "POTENTIAL_UNVISITED",
        location: point(values.areaLongitude, values.areaLatitude),
        observedAt,
      }, {
        kind: "PLACE_CREATE",
        operationId: sectorOperationId,
        featureId: crypto.randomUUID(),
        placeKind: "SECTOR",
        parent: { referenceKind: "EARLIER_IN_BATCH", creationOperationId: areaOperationId },
        name: values.sectorName,
        lifecycle: "POTENTIAL_UNVISITED",
        location: point(values.sectorLongitude, values.sectorLatitude),
        observedAt,
      }, {
        kind: "PLACE_CREATE",
        operationId: boulderOperationId,
        featureId: crypto.randomUUID(),
        placeKind: "BOULDER",
        parent: { referenceKind: "EARLIER_IN_BATCH", creationOperationId: sectorOperationId },
        name: values.boulderName,
        lifecycle: "POTENTIAL_UNVISITED",
        ...(values.boulderNotes?.trim() ? { notes: values.boulderNotes.trim() } : {}),
        location: point(values.boulderLongitude, values.boulderLatitude),
        observedAt,
      }, {
        kind: "BOULDER_PHOTO_SUBMISSION",
        operationId: photoOperationId,
        featureId: crypto.randomUUID(),
        boulder: {
          referenceKind: "EARLIER_IN_BATCH",
          creationOperationId: boulderOperationId,
        },
        objectId: photoObjectId,
        capturedAt: new Date(photo.lastModified).toISOString(),
        width: declared.width,
        height: declared.height,
      }];
      const extension = mimeType === "image/png" ? "png"
        : mimeType === "image/webp" ? "webp" : "jpg";
      const manifest: RockdevOfflineObjectManifestV1 = {
        objectId: photoObjectId,
        kind: "PHOTO",
        relativePath: `photos/${photoObjectId}.${extension}`,
        sha256: declared.sha256,
        byteSize: photo.size,
        mimeType,
      };
      await offline.queueOperations(operations, [{
        manifest,
        bytes: new Uint8Array(await photo.arrayBuffer()),
      }]);
      close();
      onQueued?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not queue the field sequence");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button icon={<ListTree size={15} />} disabled={!offline.unlocked || !assignment}
        onClick={show}>
        Add Area → Sector → Boulder → photo
      </Button>
      <Modal
        title="Queue one offline field sequence"
        open={open}
        onCancel={() => { if (!busy) close(); }}
        footer={null}
        destroyOnHidden
      >
        <Typography.Paragraph type="secondary">
          These four changes are retained as one encrypted, immutable ordered batch. Each child
          references the place created immediately before it.
        </Typography.Paragraph>
        <Form<HierarchyBatchFields> form={form} layout="vertical" onFinish={() => void submit()}>
          <Typography.Text strong>Area</Typography.Text>
          <Form.Item name="areaName" label="Area name"
            rules={[{ required: true, whitespace: true, max: 240 }]}>
            <Input autoFocus />
          </Form.Item>
          <Space wrap>
            <Form.Item name="areaLongitude" label="Longitude"
              rules={[{ required: true, type: "number", min: -180, max: 180 }]}>
              <InputNumber precision={6} />
            </Form.Item>
            <Form.Item name="areaLatitude" label="Latitude"
              rules={[{ required: true, type: "number", min: -90, max: 90 }]}>
              <InputNumber precision={6} />
            </Form.Item>
          </Space>
          <Typography.Text strong>Sector</Typography.Text>
          <Form.Item name="sectorName" label="Sector name"
            rules={[{ required: true, whitespace: true, max: 240 }]}>
            <Input />
          </Form.Item>
          <Space wrap>
            <Form.Item name="sectorLongitude" label="Longitude"
              rules={[{ required: true, type: "number", min: -180, max: 180 }]}>
              <InputNumber precision={6} />
            </Form.Item>
            <Form.Item name="sectorLatitude" label="Latitude"
              rules={[{ required: true, type: "number", min: -90, max: 90 }]}>
              <InputNumber precision={6} />
            </Form.Item>
          </Space>
          <Typography.Text strong>Boulder and protected photo</Typography.Text>
          <Form.Item name="boulderName" label="Boulder name"
            rules={[{ required: true, whitespace: true, max: 240 }]}>
            <Input />
          </Form.Item>
          <Form.Item name="boulderNotes" label="Working notes" rules={[{ max: 10_000 }]}>
            <Input.TextArea rows={2} />
          </Form.Item>
          <Space wrap>
            <Form.Item name="boulderLongitude" label="Longitude"
              rules={[{ required: true, type: "number", min: -180, max: 180 }]}>
              <InputNumber precision={6} />
            </Form.Item>
            <Form.Item name="boulderLatitude" label="Latitude"
              rules={[{ required: true, type: "number", min: -90, max: 90 }]}>
              <InputNumber precision={6} />
            </Form.Item>
          </Space>
          <label>
            <Typography.Text>Protected photo</Typography.Text>
            <input
              key={fileInputKey}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              aria-label="Protected Boulder photo"
              onChange={(event) => setPhoto(event.target.files?.[0])}
            />
          </label>
          {photo ? (
            <Typography.Paragraph type="secondary">
              <Camera size={14} /> {photo.name} · {photo.size.toLocaleString()} bytes
            </Typography.Paragraph>
          ) : null}
          {error ? <Alert type="error" showIcon message={error} /> : null}
          <Space wrap>
            <Button type="primary" htmlType="submit" loading={busy}>Queue ordered batch</Button>
            <Button onClick={close} disabled={busy}>Cancel</Button>
          </Space>
        </Form>
      </Modal>
    </>
  );
}
