import {
  RockdevPlaceFieldAssignmentCreateRequestSchema, UuidSchema,
  type RockdevPlaceAssignmentAdminView, type RockdevPlaceAssignmentQuery,
  type RockdevPlaceFieldAssignmentCreateRequest, type RockdevPlaceV2,
} from "@topomare/rockdev-contracts";
import { Alert, Button, Card, Collapse, Descriptions, Input, List, Select, Space, Tag, Typography } from "antd";
import { RefreshCw, UserPlus, UserMinus } from "lucide-react";
import { useEffect, useState } from "react";
import { AssignmentApiError, createPlaceAssignment, listPlaceAssignments, revokePlaceAssignment } from "./assignment-api.js";
import { loadPlaceDetail, loadPlaceTree } from "./place-api.js";

const errorMessage = (error: unknown) => error instanceof Error ? error.message : "Assignments are unavailable";
const date = (value: string) => new Date(value).toLocaleString();

export function AssignmentsPanel() {
  const [rows, setRows] = useState<RockdevPlaceAssignmentAdminView[]>([]);
  const [status, setStatus] = useState<RockdevPlaceAssignmentQuery["status"]>("ACTIVE");
  const [actorFilter, setActorFilter] = useState("");
  const [filter, setFilter] = useState<string>();
  const [cursor, setCursor] = useState<string>();
  const [next, setNext] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [places, setPlaces] = useState<RockdevPlaceV2[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [placeError, setPlaceError] = useState<string>();
  const [placeId, setPlaceId] = useState<string>();
  const [lookup, setLookup] = useState("");
  const [assignee, setAssignee] = useState("");
  const [expires, setExpires] = useState("");
  const [pending, setPending] = useState<RockdevPlaceFieldAssignmentCreateRequest>();
  const [attempted, setAttempted] = useState(false);
  const [revoking, setRevoking] = useState<{ row: RockdevPlaceAssignmentAdminView; reason?: string }>();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();

  const refresh = () => { setCursor(undefined); setRevision(value => value + 1); };
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(undefined); setRows([]); setNext(null);
    void listPlaceAssignments({ status, ...(filter ? { actorUserId: filter } : {}),
      ...(cursor ? { beforeAssignmentId: cursor } : {}) }, controller.signal)
      .then(result => { if (!controller.signal.aborted) { setRows(result.assignments); setNext(result.nextAssignmentId); } })
      .catch(caught => { if (!controller.signal.aborted) setError(errorMessage(caught)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [status, filter, cursor, revision]);

  useEffect(() => {
    const controller = new AbortController();
    void loadPlaceTree({ maximumDepth: 32, limit: 1_000, includeArchived: false }, controller.signal)
      .then(result => { if (!controller.signal.aborted) { setPlaces(result.places); setTruncated(result.truncated); setPlaceError(undefined); } })
      .catch(caught => { if (!controller.signal.aborted) setPlaceError(errorMessage(caught)); });
    return () => controller.abort();
  }, [revision]);

  const findPlace = async () => {
    setActionError(undefined);
    try {
      UuidSchema.parse(lookup.trim());
      const result = await loadPlaceDetail(lookup.trim());
      if (result.place.placeId !== lookup.trim()) throw new Error("Place lookup returned another place");
      setPlaces(values => [...values.filter(value => value.placeId !== result.place.placeId), result.place]);
      setPlaceId(result.place.placeId);
    } catch (caught) { setActionError(errorMessage(caught)); }
  };
  const review = () => {
    try {
      const request = RockdevPlaceFieldAssignmentCreateRequestSchema.parse({ assignmentId: crypto.randomUUID(),
        placeId, actorUserId: assignee.trim(), ...(expires ? { expiresAt: new Date(expires).toISOString() } : {}) });
      if (request.expiresAt && new Date(request.expiresAt).getTime() <= Date.now()) throw new Error("Choose a future expiry time");
      setPending(request); setAttempted(false); setActionError(undefined);
    } catch (caught) { setActionError(errorMessage(caught)); }
  };
  const assign = async () => {
    if (!pending || busy) return;
    setBusy(true); setAttempted(true); setActionError(undefined);
    try {
      const result = await createPlaceAssignment(pending);
      setNotice(result.assignment.revokedAt ? "The retained assignment was already revoked."
        : result.replayed ? "The existing assignment was recovered." : "Assignment created.");
      setPending(undefined); setAssignee(""); setExpires(""); refresh();
    } catch (caught) {
      if (caught instanceof AssignmentApiError && ["account_unavailable", "project_unavailable", "assignment_required", "invalid_assignment_expiry"].includes(caught.code)) {
        setPending(undefined); setAttempted(false); setActionError(errorMessage(caught));
      } else setActionError(`${errorMessage(caught)}. Retry uses the same reviewed assignment.`);
    }
    finally { setBusy(false); }
  };
  const revoke = async () => {
    if (!revoking || busy) return;
    const reviewedReason = revoking.reason ?? reason.trim();
    if (!reviewedReason) { setActionError("A revocation reason is required"); return; }
    setRevoking({ ...revoking, reason: reviewedReason }); setBusy(true); setActionError(undefined);
    try {
      await revokePlaceAssignment(revoking.row.assignmentId, reviewedReason);
      setRevoking(undefined); setReason(""); setNotice("Assignment revoked; its history is retained."); refresh();
    } catch (caught) { setActionError(`${errorMessage(caught)}. Retry retains this reason.`); }
    finally { setBusy(false); }
  };

  return <Card title="Assignments">
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <Typography.Paragraph>Assign field work to a Platform user with an active writer or editor membership. Places become assignable after publication to the current field project.</Typography.Paragraph>
      {notice ? <Alert type="success" message={notice} closable onClose={() => setNotice(undefined)} /> : null}
      {error ? <Alert type="error" message={error} /> : null}
      <Space wrap>
        <Select aria-label="Assignment status" value={status} style={{ width: 140 }}
          options={["ACTIVE", "EXPIRED", "REVOKED", "ALL"].map(value => ({ value, label: value.toLowerCase() }))}
          onChange={value => { setStatus(value); setCursor(undefined); }} />
        <Input.Search aria-label="Filter assignments by Platform user UUID" placeholder="Platform user UUID" value={actorFilter}
          onChange={event => setActorFilter(event.target.value)} allowClear onSearch={() => {
            try { const value = actorFilter.trim(); if (value) UuidSchema.parse(value); setFilter(value || undefined); setCursor(undefined); setError(undefined); }
            catch { setError("Enter a valid Platform user UUID, or clear the filter"); }
          }} />
        <Button icon={<RefreshCw size={16} />} onClick={refresh} disabled={loading}>Refresh</Button>
      </Space>
      <List loading={loading} dataSource={rows} locale={{ emptyText: "No assignments match these filters." }} renderItem={row => <List.Item
        actions={row.status !== "REVOKED" ? [<Button key="revoke" icon={<UserMinus size={16} />} disabled={busy || Boolean(revoking)} onClick={() => {
          setRevoking({ row }); setReason(""); setActionError(undefined);
        }}>Revoke</Button>] : []}>
        <List.Item.Meta title={<Space wrap><span>{row.placeName}</span><Tag>{row.placeKind}</Tag><Tag>{row.status}</Tag></Space>}
          description={<Space direction="vertical" size={0}>
            <span>Assigned to {row.actorUserId}</span><span>{date(row.assignedAt)} · assigned by {row.assignedBy}</span>
            {row.expiresAt ? <span>Expires {date(row.expiresAt)}</span> : null}
            {row.revocation ? <span>Revoked {date(row.revocation.occurredAt)} by {row.revocation.actorUserId}: {row.revocation.reason}</span> : null}
            <Typography.Text type="secondary">{row.projectId} · {row.assignmentId}</Typography.Text>
          </Space>} />
      </List.Item>} />
      <Space><Button disabled={!cursor || loading} onClick={() => setCursor(undefined)}>First page</Button>
        <Button disabled={!next || loading} onClick={() => { if (next) setCursor(next); }}>Next page</Button></Space>
      {revoking ? <Card size="small" title={`Revoke ${revoking.row.placeName} assignment`}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Typography.Text>Assigned to {revoking.row.actorUserId}</Typography.Text>
          <Input.TextArea aria-label="Revocation reason" maxLength={2000} value={reason} disabled={busy || Boolean(revoking.reason)} onChange={event => setReason(event.target.value)} />
          <Button danger loading={busy} onClick={() => void revoke()}>{revoking.reason ? "Retry revocation" : "Revoke assignment"}</Button>
          {!revoking.reason ? <Button disabled={busy} onClick={() => setRevoking(undefined)}>Cancel</Button> : null}
        </Space>
      </Card> : null}
      {actionError ? <Alert type="error" message={actionError} /> : null}
      <Collapse items={[{ key: "new", label: "Create assignment", children: <Space direction="vertical" style={{ width: "100%" }}>
        {placeError ? <Alert type="error" message={placeError} /> : null}
        {truncated ? <Alert type="warning" message="Showing the first 1,000 places. Use an exact place ID below to find another place." /> : null}
        <Select showSearch optionFilterProp="label" aria-label="Place to assign" placeholder="Select a place" value={placeId} disabled={Boolean(pending)}
          style={{ width: "100%" }} onChange={setPlaceId} options={places.map(place => ({ value: place.placeId, label: `${place.name} · ${place.kind}` }))} />
        <Input.Search aria-label="Find assignment place by UUID" placeholder="Or find an exact place UUID" value={lookup} disabled={Boolean(pending)}
          onChange={event => setLookup(event.target.value)} onSearch={() => void findPlace()} enterButton="Find place" />
        <Input aria-label="Assignee Platform user UUID" placeholder="Assignee Platform user UUID" value={assignee} disabled={Boolean(pending)} onChange={event => setAssignee(event.target.value)} />
        <label>Optional expiry (local time)<Input type="datetime-local" aria-label="Assignment expiry" value={expires} disabled={Boolean(pending)} onChange={event => setExpires(event.target.value)} /></label>
        {pending ? <>
          <Descriptions size="small" column={1} items={[
            { key: "place", label: "Place", children: places.find(place => place.placeId === pending.placeId)?.name ?? pending.placeId },
            { key: "actor", label: "Assignee", children: pending.actorUserId },
            { key: "expires", label: "Expiry", children: pending.expiresAt ? date(pending.expiresAt) : "No expiry" },
          ]} />
          <Button type="primary" icon={<UserPlus size={16} />} loading={busy} onClick={() => void assign()}>Submit reviewed assignment</Button>
          {!attempted ? <Button onClick={() => setPending(undefined)}>Edit request</Button> : null}
        </> : <Button icon={<UserPlus size={16} />} disabled={busy} onClick={review}>Review assignment</Button>}
      </Space> }]} />
    </Space>
  </Card>;
}
