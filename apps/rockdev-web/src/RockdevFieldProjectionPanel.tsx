import { Alert, BodyText, Button, Space, Tag } from "@topomare/ui";
import {useLanguage} from './language.js';

import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { loadFieldProjections, retryFieldProjection } from "./place-api.js";

export function RockdevFieldProjectionPanel({
  placeId,
  online,
  refreshVersion=0,
}: {
  placeId: string;
  online: boolean;
  refreshVersion?:number;
}) {
  const {t,tm}=useLanguage();
  const [result, setResult] = useState<Awaited<ReturnType<typeof loadFieldProjections>>>();
  const [error, setError] = useState<string>();
  const [busyProjectionId, setBusyProjectionId] = useState<string>();
  const retryMutationIds = useRef(new Map<string, string>());

  const reload = useCallback(async (signal?: AbortSignal) => {
    if (!online) return;
    try {
      setResult(await loadFieldProjections(placeId, signal));
      setError(undefined);
    } catch (caught) {
      if (!signal?.aborted) {
        setError(caught instanceof Error ? caught.message : "Could not load field projections");
      }
    }
  }, [online, placeId]);

  useEffect(() => {
    setResult(undefined);
    if (!online) return;
    const controller = new AbortController();
    void reload(controller.signal);
    return () => controller.abort();
  }, [online, placeId, reload,refreshVersion]);

  useEffect(() => {
    if (!online || !result?.projections.some((projection) =>
      ["PENDING", "PUBLISHING", "MERGIN_COMMITTED"].includes(projection.status))) return;
    const timer = window.setTimeout(() => void reload(), 2_000);
    return () => window.clearTimeout(timer);
  }, [online, reload, result]);

  if (!online) {
    return <BodyText type="secondary">{t("Field projection status is available when online.")}</BodyText>;
  }
  if (error) return <Alert tone="warning" withIcon title={t("Field projection unavailable")} detail={tm(error)} />;
  if (!result || result.projections.length === 0) return null;

  return (
    <Space direction="vertical" size="small" className="site-detail-stack">
      <BodyText strong>{t("Field project projection")}</BodyText>
      {result.projections.map((projection) => (
        <Space key={projection.projectionId} direction="vertical" size="small" className="site-detail-stack">
          <Space wrap>
            <Tag color={projection.status === "APPLIED" ? "green" :
              projection.status === "BLOCKED" ? "red" : "blue"}>
              {projection.status.toLowerCase().replaceAll("_", " ")}
            </Tag>
            <BodyText type="secondary">{t("{value1} · revision {value2}", {value1: projection.projectId, value2: projection.placeAggregateRevision})}</BodyText>
          </Space>
          {projection.status === "BLOCKED" && projection.fieldSchemaVersion==='rockdev-field-v4' ? (
            <Alert tone="warning" withIcon title={t("Projection needs attention")} detail={(
                <Space direction="vertical" size="small">
                  <BodyText>{projection.blockedReason}</BodyText>
                  <Button size="small" icon={<RefreshCw size={14} />} busy={busyProjectionId === projection.projectionId} onClick={() => {
                      const mutationId = retryMutationIds.current.get(projection.projectionId) ??
                        crypto.randomUUID();
                      retryMutationIds.current.set(projection.projectionId, mutationId);
                      setBusyProjectionId(projection.projectionId);
                      void retryFieldProjection(placeId, {
                        mutationId,
                        projectionId: projection.projectionId,
                      }).then(() => {
                        retryMutationIds.current.delete(projection.projectionId);
                        return reload();
                      }).catch((caught) => {
                        setError(caught instanceof Error ? caught.message : "Projection retry failed");
                      }).finally(() => setBusyProjectionId(undefined));
                    }}>{t("Retry projection")}</Button>
                </Space>
              )} />
          ) : null}
        </Space>
      ))}
    </Space>
  );
}
