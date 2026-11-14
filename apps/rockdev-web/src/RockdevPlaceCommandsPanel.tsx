import {developmentStageLabel} from './presentation-registry.js';
import {useLanguage} from './language.js';
import type { RockdevPlaceMerginCommand } from "@topomare/rockdev-contracts";
import { Alert, Button, List, Space, Tag, Typography } from "antd";
import { RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { loadPlaceCommands } from "./place-api.js";

const terminal = new Set<RockdevPlaceMerginCommand["status"]>(["applied", "failed", "quarantined"]);
const operationLabels = {
  RENAME: "Rename", LIFECYCLE: "Change state", BOULDER_POSITION: "Position Boulder", CONTAINER_GEOMETRY: "Edit boundary",
};

export function RockdevPlaceCommandsPanel({ placeId, online, refreshVersion, onSettled }: {
  placeId: string; online: boolean; refreshVersion: number; onSettled: () => void;
}) {
  const {t,dateLocale,tm}=useLanguage();
  const [page, setPage] = useState<Awaited<ReturnType<typeof loadPlaceCommands>>>();
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const observed = useRef(new Map<string, RockdevPlaceMerginCommand["status"]>());
  const cursor = cursors.at(-1);

  useEffect(() => {
    setCursors([undefined]);
    observed.current.clear();
  }, [placeId]);

  useEffect(() => {
    setPage(undefined);
    setError(undefined);
    setLoading(online);
    if (!online) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reload = async () => {
      try {
        const result = await loadPlaceCommands(placeId, { limit: 25, ...(cursor ? { cursor } : {}) }, controller.signal);
        if (controller.signal.aborted) return;
        const settled = result.commands.some(command => {
          const previous = observed.current.get(command.commandId);
          return previous !== undefined && !terminal.has(previous) && terminal.has(command.status);
        });
        observed.current = new Map(result.commands.map(command => [command.commandId, command.status]));
        setPage(result);
        setError(undefined);
        setLoading(false);
        if (result.commands.some(command => !terminal.has(command.status))) timer = setTimeout(() => void reload(), 5_000);
        if (settled) onSettled();
      } catch (caught) {
        if (controller.signal.aborted) return;
        setError(caught instanceof Error ? caught.message : "Could not load Mergin commands");
        setLoading(false);
        if ([401, 403, 404].includes((caught as { status?: number }).status ?? 0)) setPage(undefined);
      }
    };
    void reload();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [placeId, online, cursor, revision, refreshVersion, onSettled]);

  if (!online) return <Typography.Text type="secondary">{t("Mergin command status is available when online.")}</Typography.Text>;
  return <section aria-label={t("Mergin commands")}>
    <Space wrap>
      <Typography.Text strong>{t("Mergin changes")}</Typography.Text>
      <Button size="small" icon={<RefreshCw size={14} />} loading={loading}
        onClick={() => { setCursors([undefined]); setRevision(value => value + 1); }}>{t("Refresh changes")}</Button>
    </Space>
    <Typography.Paragraph type="secondary">{t("Changes appear in the place after Mergin confirms and reconciles them. Pending changes update automatically.")}</Typography.Paragraph>
    {error ? <Alert type="warning" message={t("Could not refresh Mergin changes")} description={tm(error)} /> : null}
    <List loading={loading} dataSource={page?.commands ?? []} locale={{ emptyText: t(error ? "Command history is unavailable." : "No Mergin changes recorded.") }}
      renderItem={command => <List.Item key={command.commandId}>
        <Space direction="vertical" size={4}>
          <Space wrap><Typography.Text strong>{t(operationLabels[command.request.operation])}</Typography.Text>
            <Tag color={command.status === "applied" ? "green" : terminal.has(command.status) ? "red" : "blue"}>{t(command.status)}</Tag></Space>
          {command.request.operation === "RENAME" ? <Typography.Text>{command.request.name}</Typography.Text> : null}
          {command.request.operation === "LIFECYCLE" ? <Typography.Text>{t(developmentStageLabel(command.request.lifecycle))}</Typography.Text> : null}
          <Typography.Text>{command.request.reason}</Typography.Text>
          <Typography.Text type="secondary">{t("Requested {value1} · updated {value2}", {value1: new Date(command.createdAt).toLocaleString(dateLocale), value2: new Date(command.statusAt).toLocaleString(dateLocale)})}</Typography.Text>
          <Typography.Text type="secondary">{command.source.projectId}{command.sourceProjectVersion !== undefined ? t(" · version {value1}", {value1: command.sourceProjectVersion}) : ""}</Typography.Text>
          {command.failureCode ? <Alert type="warning" message={t("This change needs attention")} description={command.failureCode} /> : null}
          <Typography.Text type="secondary" copyable={{ text: command.commandId }}>{t("Command {value1}", {value1: command.commandId})}</Typography.Text>
          <Typography.Text type="secondary">{t("Requested by {value1}", {value1: command.actor.subject})}</Typography.Text>
        </Space>
      </List.Item>} />
    <Space>
      <Button size="small" disabled={loading || cursors.length === 1} onClick={() => setCursors(values => values.slice(0, -1))}>{t("Newer changes")}</Button>
      <Button size="small" disabled={loading || !page?.nextCursor}
        onClick={() => { if (page?.nextCursor) setCursors(values => [...values, page.nextCursor!]); }}>{t("Older changes")}</Button>
    </Space>
  </section>;
}
