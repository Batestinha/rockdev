import type { RockdevDetectorReviewQueueResponse } from "@topomare/rockdev-contracts";
import { Alert, Button, Card, Empty, Space, Tag, Typography } from "antd";
import { LocateFixed } from "lucide-react";
import { useEffect, useState } from "react";
import { loadDetectorReviewQueue, submitDetectorReview } from "./detector-review-api.js";

export function DetectorReviewPanel({
  online,
  onInspect,
}: {
  online: boolean;
  onInspect: (coordinate: [number, number]) => void;
}) {
  const [queue, setQueue] = useState<RockdevDetectorReviewQueueResponse>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const load = () => {
    if (!online) return;
    const controller = new AbortController();
    void loadDetectorReviewQueue(controller.signal).then(setQueue).catch((caught) => {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Review queue failed");
    });
    return () => controller.abort();
  };
  useEffect(load, [online]);
  const candidate = queue?.candidates[0];
  const review = async (label: "POSITIVE" | "NEGATIVE" | "UNSURE") => {
    if (!candidate) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await submitDetectorReview({ candidateId: candidate.candidateId, label });
      setQueue((current) => current ? {
        candidates: current.candidates.filter((item) => item.candidateId !== candidate.candidateId),
      } : current);
      if (result.needsAdjudication) {
        setError("The independent labels disagree; this candidate now requires curator adjudication.");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Review submission failed");
    } finally { setBusy(false); }
  };
  if (!online) return null;
  return (
    <Card size="small" title="Terrain candidate review">
      {!queue ? <Typography.Text type="secondary">Loading review queue…</Typography.Text>
        : !candidate ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No candidate needs your independent label." />
          : (
            <Space direction="vertical" className="site-detail-stack">
              <Space wrap>
                <Tag>{candidate.candidateKind.toLocaleLowerCase().replaceAll("_", " ")}</Tag>
                <Tag color="blue">{(candidate.ensembleScore * 100).toFixed(1)}%</Tag>
                <Tag>{candidate.independentReviewCount}/2 labels</Tag>
              </Space>
              <Typography.Text type="secondary">{candidate.reasonCodes.join(" · ")}</Typography.Text>
              <Space wrap>
                <Button icon={<LocateFixed size={14} />} onClick={() => onInspect(candidate.location.coordinates)}>
                  Inspect on map
                </Button>
                <Button loading={busy} type="primary" onClick={() => void review("POSITIVE")}>Boulder terrain</Button>
                <Button loading={busy} danger onClick={() => void review("NEGATIVE")}>Not a candidate</Button>
                <Button loading={busy} onClick={() => void review("UNSURE")}>Unsure</Button>
              </Space>
            </Space>
          )}
      {error ? <Alert className="rockdev-alert" type="warning" showIcon message={error} /> : null}
    </Card>
  );
}
