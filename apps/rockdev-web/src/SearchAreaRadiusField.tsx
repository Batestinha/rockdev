import { Button, InputNumber, Space, Typography } from "antd";
import { useEffect, useState } from "react";
import {SEARCH_AREA_RADIUS_MAX_METRES,SEARCH_AREA_RADIUS_MIN_METRES,SearchAreaRadiusMetresSchema} from '@topomare/rockdev-contracts';
import {type RockdevPlaceV5} from './current-places.js';
import { useLanguage } from "./language.js";
import { updateSearchAreaRadius } from "./place-api.js";
import { searchAreaCircleRadiusMetres } from "./search-area-radius.js";

/** The circle fields this editor reads. Search areas share the container place type, so kind is not its own union member. */
export type SearchAreaRadiusPlace = {
  placeId: string;
  aggregateRevision: number;
  geometryRevision: number;
  labelPoint: { coordinates: [number, number] } | null;
  footprint: { coordinates: readonly (readonly [number, number][])[] } | null;
};

/** Radius of a circular search area. Mapped outlines stay as they were drawn. */
export function SearchAreaRadiusField({ place, online, canEdit, onSaved, onPreview }: {
  place: SearchAreaRadiusPlace;
  online: boolean;
  canEdit: boolean;
  onSaved: (place: RockdevPlaceV5) => void;
  onPreview?: (radiusMetres: number | undefined) => void;
}) {
  const { t, tm } = useLanguage();
  const measured = place.labelPoint && place.footprint
    ? searchAreaCircleRadiusMetres(place.labelPoint.coordinates, place.footprint) : undefined;
  const [radius, setRadius] = useState<number | null>(measured ?? null);
  const [saving, setSaving] = useState(false);
  const [radiusError, setRadiusError] = useState<string>();
  useEffect(() => {
    setRadius(measured ?? null);
    setRadiusError(undefined);
    onPreview?.(undefined);
  }, [place.placeId, place.geometryRevision]);
  useEffect(() => () => onPreview?.(undefined), [onPreview]);
  if (!place.labelPoint || !place.footprint) return <Typography.Text type="secondary">{t('Not positioned')}</Typography.Text>;
  if (measured === undefined) {
    return <Typography.Text type="secondary">{t("This search area keeps its mapped outline.")}</Typography.Text>;
  }
  if (!online || !canEdit) return <Typography.Text>{t("Radius (m)")}: {measured}</Typography.Text>;
  const parsed = SearchAreaRadiusMetresSchema.safeParse(radius);
  const changed = parsed.success && parsed.data !== measured;
  const change = (value: number | null) => {
    setRadius(value);
    const next = SearchAreaRadiusMetresSchema.safeParse(value);
    onPreview?.(next.success && next.data !== measured ? next.data : undefined);
  };
  const save = async () => {
    const radiusMetres = SearchAreaRadiusMetresSchema.parse(radius);
    setSaving(true);
    setRadiusError(undefined);
    try {
      const result = await updateSearchAreaRadius(place.placeId, {
        mutationId: crypto.randomUUID(),
        expectedAggregateRevision: place.aggregateRevision,
        expectedGeometryRevision: place.geometryRevision,
        radiusMetres,
      });
      onPreview?.(undefined);
      onSaved(result.place);
    } catch (caught) {
      setRadiusError(caught instanceof Error ? caught.message : "Could not update the search area radius.");
    } finally {
      setSaving(false);
    }
  };
  return <Space direction="vertical" size="small">
    <Typography.Text>{t("Radius (m)")}</Typography.Text>
    <Space wrap>
      <InputNumber
        aria-label={t("Radius (m)")}
        min={SEARCH_AREA_RADIUS_MIN_METRES}
        max={SEARCH_AREA_RADIUS_MAX_METRES}
        step={1}
        precision={0}
        value={radius ?? null}
        onChange={value => change(typeof value === "number" && Number.isFinite(value) ? value : null)}
      />
      <Button size="small" type="primary" disabled={!changed} loading={saving} onClick={() => void save()}>{t("Save radius")}</Button>
    </Space>
    <Typography.Text type="secondary">{t("Circle around the marked point. From 5 to 500 m.")}</Typography.Text>
    {radiusError ? <Typography.Text type="danger">{tm(radiusError)}</Typography.Text> : null}
  </Space>;
}
