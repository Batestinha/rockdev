/**
 * A field deletion only has to remove the row the field package already holds. When the record
 * was moved under a parent the package does not hold (deleted E2E places re-parented under their
 * never-published wrapper sector, 2026-11-09), the GeoPackage foreign key refuses the deletion on
 * every attempt and the published row stays on field devices forever. Such a deletion keeps the
 * parent it was last published under, as long as that parent is still in the package.
 */
export interface LedgerReader {
  query<Row>(sql: string, values: unknown[]): Promise<{ rows: Row[] }>;
}

const PARENT_KEYS = {
  PLACE: ["parent_id", "parent_feature_id"],
  PROBLEM: ["boulder_id", "boulder_source_feature_id"],
} as const;

async function placeHeld(client: LedgerReader, placeId: string, projectId: string): Promise<boolean> {
  const latest = (await client.query<{ deleted: string | null }>(`SELECT snapshot->'record'->>'deleted' AS deleted
    FROM rockdev.service_projection_ledger_v6 WHERE record_kind='PLACE' AND record_id=$1 AND target_project_id=$2
      AND state='VERIFIED' ORDER BY enqueue_order DESC LIMIT 1`, [placeId, projectId])).rows[0];
  return latest !== undefined && latest.deleted !== "true";
}

export async function keepPublishedParentForDeletion<Snapshot extends { record?: unknown }>(client: LedgerReader,
  recordKind: "PLACE" | "PROBLEM", recordId: string, projectId: string, snapshot: Snapshot): Promise<Snapshot> {
  const record = snapshot.record as Record<string, unknown> | undefined;
  if (!record || record.deleted !== true) return snapshot;
  const keys = PARENT_KEYS[recordKind];
  const parent = keys.map((key) => record[key]).find((value): value is string => typeof value === "string" && value !== "");
  if (parent === undefined || await placeHeld(client, parent, projectId)) return snapshot;
  const published = (await client.query<{ record: Record<string, unknown> | null }>(`SELECT snapshot->'record' AS record
    FROM rockdev.service_projection_ledger_v6 WHERE record_kind=$1 AND record_id=$2 AND target_project_id=$3
      AND state='VERIFIED' ORDER BY enqueue_order DESC LIMIT 1`, [recordKind, recordId, projectId])).rows[0]?.record;
  if (!published) return snapshot;
  const previous = keys.map((key) => published[key]).find((value): value is string => typeof value === "string" && value !== "");
  if (previous !== undefined && !await placeHeld(client, previous, projectId)) return snapshot;
  const kept: Record<string, unknown> = { ...record };
  for (const key of keys) {
    if (Object.hasOwn(published, key)) kept[key] = published[key];
    else delete kept[key];
  }
  return { ...snapshot, record: kept };
}
