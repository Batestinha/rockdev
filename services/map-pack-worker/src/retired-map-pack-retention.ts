import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import type { PoolClient } from "pg";
import { canonicalJson } from "@topomare/rockdev-contracts";
import { z } from "zod";
import { digestNationalPackFile } from "./portable-v5.js";
interface RetentionRow { id:string;file_name:string;sha256:string;byte_size:string;latest_state:"READY"|"EXPIRED" }
const MAXIMUM_MAP_PACK_BYTES=8*1024**3;
async function stagingExists(path:string):Promise<boolean> {
  try {const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink())throw new Error("Retained map artifact is not a regular file");return true;}
  catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return false;throw error;}
}
async function digestFile(path:string,allowEmpty=false):Promise<{sha256:string;byteSize:number}> {
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {const metadata=await handle.stat();if(!metadata.isFile()||(!allowEmpty&&metadata.size<1)||metadata.size>MAXIMUM_MAP_PACK_BYTES)throw new Error("Retained map file exceeds its bound");
    const hash=createHash("sha256");for await(const bytes of handle.createReadStream({autoClose:false}))hash.update(bytes);
    return{sha256:hash.digest("hex"),byteSize:metadata.size};
  }finally{await handle.close();}
}
/** Retention-only reader for immutable historical artifacts. It cannot build or publish an old pack. */
export class RetiredMapPackRetention {
  constructor(private readonly config:{dataRoot:string}) {}
  async runOnce(client:PoolClient):Promise<boolean> {
    return await this.purgeExpired(client)||await this.purgeExpiredV2(client)||await this.purgeRetiredStaging(client)||await this.purgeRetiredNationalStaging(client);
  }
  private async purgeRetiredStaging(client:PoolClient):Promise<boolean> {
    const first=(await client.query<{id:string}>(`SELECT r.id FROM rockdev.map_pack_requests r
      JOIN LATERAL(SELECT state FROM rockdev.map_pack_status_events WHERE pack_id=r.id ORDER BY id DESC LIMIT 1) latest ON true
      WHERE latest.state='FAILED' AND NOT EXISTS(SELECT 1 FROM rockdev.map_pack_retention_evidence e WHERE e.pack_id=r.id AND object_kind='STAGING' AND phase IN ('COMPLETED','FAILED')) ORDER BY r.id LIMIT 1`)).rows[0];
    if(first) {
      const name=`staging-${first.id}.part`,path=join(this.config.dataRoot,name);
      if(await stagingExists(path))await this.removeWithEvidence(client,first.id,"STAGING",name,path);
      else {
        const prior=(await client.query<{sha256:string;byte_size:string}>("SELECT sha256,byte_size FROM rockdev.map_pack_retention_evidence WHERE pack_id=$1 AND object_kind='STAGING' AND phase='SCHEDULED'",[first.id])).rows[0];
        const hash=prior?.sha256??createHash("sha256").digest("hex"),size=Number(prior?.byte_size??0);
        if(!prior)await client.query("INSERT INTO rockdev.map_pack_retention_evidence(pack_id,object_kind,phase,file_name,sha256,byte_size,detail) VALUES($1,'STAGING','SCHEDULED',$2,$3,0,'{\"verifiedAbsent\":true}')",[first.id,name,hash]);
        await client.query("INSERT INTO rockdev.map_pack_retention_evidence(pack_id,object_kind,phase,file_name,sha256,byte_size,detail) VALUES($1,'STAGING','COMPLETED',$2,$3,$4,'{\"retirement\":true}')",[first.id,name,hash,size]);
      }
      return true;
    }
    const second=(await client.query<{id:string}>(`SELECT r.id FROM rockdev.map_pack_requests_v2 r
      JOIN LATERAL(SELECT state FROM rockdev.map_pack_status_events_v2 WHERE pack_id=r.id ORDER BY id DESC LIMIT 1) latest ON true
      WHERE latest.state='FAILED' AND NOT EXISTS(SELECT 1 FROM rockdev.map_pack_retention_evidence_v2 e WHERE e.pack_id=r.id AND object_kind='STAGING' AND phase='ACKNOWLEDGED') ORDER BY r.id LIMIT 1`)).rows[0];
    if(!second)return false;
    await this.removeV2FilesWithEvidence(client,second.id,this.v2StagingNames(second.id).map(name=>join(this.config.dataRoot,name)),"STAGING");
    return true;
  }
  private async purgeRetiredNationalStaging(client:PoolClient):Promise<boolean> {
    const row=(await client.query<{id:string;version:string}>(`SELECT r.id,r.plan->>'schemaVersion' version FROM rockdev.national_map_pack_requests r
      JOIN rockdev.national_map_pack_work w ON w.pack_id=r.id WHERE r.plan->>'schemaVersion' NOT IN ('5','6','7','8','9','10','11','12','13') AND w.state IN ('FAILED','EXPIRED')
      AND NOT EXISTS(SELECT 1 FROM rockdev.national_map_pack_events e WHERE e.pack_id=r.id AND e.detail->>'retirementStageComplete'='true')
      ORDER BY r.id LIMIT 1`)).rows[0];
    if(!row)return false;
    const allNames=await readdir(this.config.dataRoot);
    if(allNames.length>100_000)throw new Error("Historical map store exceeds its entry bound");
    if(!["3","4"].includes(row.version))throw Error("Unknown retired staging version");
    const names=allNames.filter(name=>name.startsWith(`v${row.version}-${row.id}-`));
    for(const name of names) {
      if(!/^v[34]-[a-f0-9-]{36}-(?:\d{1,2}|plan|tiles|bundle)\.part(?:-journal)?$/u.test(name))throw new Error("Historical map staging has an unexpected name");
      const path=join(this.config.dataRoot,name),metadata=await lstat(path);
      if(!metadata.isFile()||metadata.isSymbolicLink())throw new Error("Historical map staging must be a regular file");
      const actual=metadata.size===0?{sha256:createHash("sha256").digest("hex"),byteSize:0}:await digestNationalPackFile(path,17*1024**3);
      const detail=JSON.stringify({fileName:name,...actual,retirement:true});
      await client.query("INSERT INTO rockdev.national_map_pack_events(pack_id,event,detail) VALUES($1,'FILE_REMOVAL_AUTHORIZED',$2::jsonb)",[row.id,detail]);
      await unlink(path);
      await client.query("INSERT INTO rockdev.national_map_pack_events(pack_id,event,detail) VALUES($1,'FILE_REMOVED',$2::jsonb)",[row.id,detail]);
    }
    const pending=await client.query<{detail:Record<string,unknown>}>(`SELECT e.detail FROM rockdev.national_map_pack_events e WHERE e.pack_id=$1 AND e.event='FILE_REMOVAL_AUTHORIZED'
      AND e.detail->>'fileName' LIKE $2
      AND NOT EXISTS(SELECT 1 FROM rockdev.national_map_pack_events done WHERE done.pack_id=e.pack_id AND done.event='FILE_REMOVED' AND done.detail->>'fileName'=e.detail->>'fileName')`,[row.id,`v${row.version}-${row.id}-%`]);
    for(const item of pending.rows) {
      const name=String(item.detail.fileName);
      if(basename(name)!==name||await stagingExists(join(this.config.dataRoot,name)))throw new Error("Historical staging is present after scheduled deletion");
      await client.query("INSERT INTO rockdev.national_map_pack_events(pack_id,event,detail) VALUES($1,'FILE_REMOVED',$2::jsonb)",[row.id,JSON.stringify({...item.detail,recoveredMissing:true})]);
    }
    await client.query("INSERT INTO rockdev.national_map_pack_events(pack_id,event,detail) VALUES($1,'FILE_REMOVED','{\"retirementStageComplete\":true}')",[row.id]);
    return true;
  }
  private async purgeExpiredV2(client: PoolClient): Promise<boolean> {
    const selected = await client.query<{
      id: string; file_name: string; outer_sha256: string; outer_byte_size: string; state: string;
    }>(`
      SELECT request.id, ready.file_name, ready.outer_sha256, ready.outer_byte_size,
             latest.state
      FROM rockdev.map_pack_requests_v2 AS request
      JOIN rockdev.map_pack_status_events_v2 AS ready
        ON ready.pack_id = request.id AND ready.state = 'READY'
      JOIN LATERAL (
        SELECT state FROM rockdev.map_pack_status_events_v2
        WHERE pack_id = request.id ORDER BY id DESC LIMIT 1
      ) AS latest ON true
      WHERE latest.state IN ('READY','EXPIRED') AND ready.expires_at <= clock_timestamp()
      ORDER BY ready.expires_at, request.id LIMIT 1
    `);
    const pack = selected.rows[0];
    if (!pack) return false;
    if (pack.state === "READY") {
      await client.query(
        "INSERT INTO rockdev.map_pack_status_events_v2 (pack_id, state) VALUES ($1, 'EXPIRED')",
        [pack.id],
      );
    }
    const references = await client.query<{ count: string }>(`
      SELECT count(*)::text AS count
      FROM rockdev.map_pack_status_events_v2 AS ready
      JOIN LATERAL (
        SELECT state FROM rockdev.map_pack_status_events_v2
        WHERE pack_id = ready.pack_id ORDER BY id DESC LIMIT 1
      ) AS latest ON true
      WHERE ready.state = 'READY' AND ready.file_name = $1 AND ready.pack_id <> $2
        AND latest.state = 'READY' AND ready.expires_at > clock_timestamp()
    `, [pack.file_name, pack.id]);
    if (Number(references.rows[0]?.count ?? 0) === 0) {
      const path = join(this.config.dataRoot, pack.file_name);
      const removed = await this.removeV2FilesWithEvidence(
        client, pack.id, [path], "PORTABLE_V2",
        { sha256: pack.outer_sha256, byteSize: Number(pack.outer_byte_size) },
      );
      if (!removed) {
        await this.failV2(client, pack.id, "retention_missing_before_schedule");
        return true;
      }
    }
    await client.query(
      "INSERT INTO rockdev.map_pack_status_events_v2 (pack_id, state) VALUES ($1, 'PURGED')",
      [pack.id],
    );
    return true;
  }

  private async failV2(
    client: PoolClient,
    packId: string,
    failureCode: string,
    error?: unknown,
  ): Promise<void> {
    await client.query(`
      INSERT INTO rockdev.map_pack_status_events_v2 (pack_id, state, failure_code, detail)
      VALUES ($1,'FAILED',$2,$3::jsonb)
    `, [packId, failureCode, JSON.stringify(error instanceof Error
      ? { message: error.message.slice(0, 1_000) } : {})]);
  }

  private v2StagingNames(packId: string): [string, string, string] {
    return [
      `v2-imagery-${packId}.part`,
      `v2-geology-${packId}.part`,
      `v2-bundle-${packId}.part`,
    ];
  }

  private async removeV2FilesWithEvidence(
    client: PoolClient,
    packId: string,
    paths: string[],
    objectKind: "STAGING" | "PORTABLE_V2",
    expectedArtifact?: { sha256: string; byteSize: number },
  ): Promise<boolean> {
    const expectedNames = objectKind === "STAGING" ? this.v2StagingNames(packId)
      : expectedArtifact ? [`rockdev-arrabida-${expectedArtifact.sha256}.rockdev-map-pack`] : [];
    if (paths.length < 1 || paths.length > 3 || new Set(paths).size !== paths.length ||
        paths.some((path) => !expectedNames.includes(basename(path)) ||
          path !== join(this.config.dataRoot, basename(path)))) {
      throw new Error("portable v2 retention target is outside the bound pack");
    }
    const previous = await client.query<{
      object_name_sha256: string; outer_sha256: string | null; byte_size: string;
      detail: { names?: unknown }; acknowledged: boolean; acknowledgement_matches: boolean;
    }>(`
      SELECT scheduled.object_name_sha256, scheduled.outer_sha256, scheduled.byte_size,
             scheduled.detail, acknowledgement.id IS NOT NULL AS acknowledged,
             acknowledgement.object_name_sha256 = scheduled.object_name_sha256
               AND acknowledgement.outer_sha256 IS NOT DISTINCT FROM scheduled.outer_sha256
               AND acknowledgement.byte_size = scheduled.byte_size AS acknowledgement_matches
      FROM rockdev.map_pack_retention_evidence_v2 AS scheduled
      LEFT JOIN rockdev.map_pack_retention_evidence_v2 AS acknowledgement
        ON acknowledgement.pack_id = scheduled.pack_id
          AND acknowledgement.object_kind = scheduled.object_kind
          AND acknowledgement.phase = 'ACKNOWLEDGED'
      WHERE scheduled.pack_id = $1 AND scheduled.object_kind = $2 AND scheduled.phase = 'SCHEDULED'
    `, [packId, objectKind]);
    const scheduled = previous.rows[0];
    const present: { path: string; name: string; size: number }[] = [];
    for (const path of paths) {
      try {
        const metadata = await lstat(path);
        if (!metadata.isFile() || metadata.isSymbolicLink() || !Number.isSafeInteger(metadata.size) ||
            metadata.size > 17_179_869_184) {
          throw new Error("portable v2 retention target is not a regular bounded file");
        }
        present.push({ path, name: basename(path), size: metadata.size });
        if(expectedArtifact) {
          const actual=await digestNationalPackFile(path,17_179_869_184);
          if(actual.sha256!==expectedArtifact.sha256||actual.byteSize!==expectedArtifact.byteSize)
            throw new Error("Retained map artifact differs from its deletion schedule");
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    const names = scheduled
      ? z.array(z.string().min(1).max(128)).min(1).max(3).parse(scheduled.detail.names)
      : present.length > 0 ? present.map((entry) => entry.name).sort() : paths.map((path) => basename(path)).sort();
    const nameDigest = createHash("sha256").update(canonicalJson(names)).digest("hex");
    const presentBytes = present.reduce((total, entry) => total + entry.size, 0);
    const byteSize = scheduled ? Number(scheduled.byte_size) : expectedArtifact?.byteSize ?? presentBytes;
    const outerSha256 = expectedArtifact?.sha256 ?? null;
    if (!Number.isSafeInteger(byteSize) || byteSize < 0 || byteSize > 34_359_738_368 ||
        new Set(names).size !== names.length || names.some((name) =>
          !expectedNames.includes(name) || !paths.includes(join(this.config.dataRoot, name))) ||
        present.some((entry) => !names.includes(entry.name)) || presentBytes > byteSize ||
        (expectedArtifact && (byteSize !== expectedArtifact.byteSize ||
          (present.length > 0 && presentBytes !== expectedArtifact.byteSize))) ||
        (scheduled && (scheduled.object_name_sha256 !== nameDigest || scheduled.outer_sha256 !== outerSha256))) {
      throw new Error("portable v2 retention evidence does not match the scheduled objects");
    }
    if (scheduled?.acknowledged) {
      if (!scheduled.acknowledgement_matches) throw new Error("portable v2 acknowledgement differs from its schedule");
      if (present.length > 0) throw new Error("acknowledged portable v2 retention objects reappeared");
      return true;
    }
    const detail = scheduled?.detail ?? { names, acknowledgedBy: "map-pack-worker" };
    const binding = [packId, objectKind, nameDigest, outerSha256, byteSize, JSON.stringify(detail)];
    if (!scheduled && present.length === 0) {
      if (objectKind !== "STAGING") {
      await client.query(`
        INSERT INTO rockdev.map_pack_retention_evidence_v2 (
          pack_id, object_kind, phase, object_name_sha256, outer_sha256, byte_size, detail
        ) VALUES ($1,$2,'FAILED',$3,$4,$5,$6::jsonb)
        ON CONFLICT (pack_id, object_kind, phase) DO NOTHING
      `, [packId, objectKind, nameDigest, outerSha256, byteSize,
        JSON.stringify({ ...detail, failureCode: "missing_before_schedule" })]);
        return false;
      }
    }
    if (!scheduled) {
      const created = await client.query(`
      INSERT INTO rockdev.map_pack_retention_evidence_v2 (
        pack_id, object_kind, phase, object_name_sha256, outer_sha256, byte_size, detail
      ) VALUES ($1,$2,'SCHEDULED',$3,$4,$5,$6::jsonb)
      ON CONFLICT (pack_id, object_kind, phase) DO NOTHING
      `, binding);
      if (created.rowCount !== 1) throw new Error("portable v2 retention schedule changed before deletion");
    }
    // A retry acknowledges the entire original group even if an earlier attempt removed part of it.
    try {
      for (const entry of present) await unlink(entry.path);
    } catch (error) {
      await client.query(`
        INSERT INTO rockdev.map_pack_retention_evidence_v2 (
          pack_id, object_kind, phase, object_name_sha256, outer_sha256, byte_size, detail
        ) VALUES ($1,$2,'FAILED',$3,$4,$5,$6::jsonb)
        ON CONFLICT (pack_id, object_kind, phase) DO NOTHING
      `, [packId, objectKind, nameDigest, outerSha256, byteSize,
        JSON.stringify({ ...detail, failureCode: "delete_failed" })]).catch(() => undefined);
      throw error;
    }
    const acknowledged = await client.query(`
      INSERT INTO rockdev.map_pack_retention_evidence_v2 (
        pack_id, object_kind, phase, object_name_sha256, outer_sha256, byte_size, detail
      ) VALUES ($1,$2,'ACKNOWLEDGED',$3,$4,$5,$6::jsonb)
      ON CONFLICT (pack_id, object_kind, phase) DO NOTHING
    `, binding);
    if (acknowledged.rowCount !== 1) throw new Error("portable v2 retention acknowledgement changed during deletion");
    return true;
  }

  private async purgeExpired(client: PoolClient): Promise<boolean> {
    const selected = await client.query<RetentionRow>(`
      SELECT request.id, ready.file_name, ready.sha256, ready.byte_size,
             latest.state AS latest_state
      FROM rockdev.map_pack_requests AS request
      JOIN rockdev.map_pack_status_events AS ready
        ON ready.pack_id = request.id AND ready.state = 'READY'
      JOIN LATERAL (
        SELECT state FROM rockdev.map_pack_status_events
        WHERE pack_id = request.id ORDER BY id DESC LIMIT 1
      ) AS latest ON true
      WHERE latest.state IN ('READY', 'EXPIRED') AND ready.expires_at <= clock_timestamp()
      ORDER BY ready.expires_at, request.id
      LIMIT 1
    `);
    const pack = selected.rows[0];
    if (!pack) return false;
    if (pack.latest_state === "READY") {
      await client.query(
        "INSERT INTO rockdev.map_pack_status_events (pack_id, state) VALUES ($1, 'EXPIRED')",
        [pack.id],
      );
    }
    const references = await client.query<{ count: string }>(`
      SELECT count(*)::text AS count
      FROM rockdev.map_pack_status_events AS ready
      JOIN LATERAL (
        SELECT state FROM rockdev.map_pack_status_events
        WHERE pack_id = ready.pack_id ORDER BY id DESC LIMIT 1
      ) AS latest ON true
      WHERE ready.state = 'READY' AND ready.file_name = $1
        AND ready.pack_id <> $2 AND latest.state = 'READY'
        AND ready.expires_at > clock_timestamp()
    `, [pack.file_name, pack.id]);
    const portablePath = join(this.config.dataRoot, pack.file_name);
    if (Number(references.rows[0]?.count ?? 0) === 0) {
      const known = { sha256: pack.sha256, byteSize: Number(pack.byte_size) };
      if (await stagingExists(portablePath)) {
        await this.removeWithEvidence(
          client, pack.id, "PORTABLE", pack.file_name, portablePath, known,
        );
      } else {
        await this.reconcileAbsentRetention(client, pack.id, pack.file_name, known);
      }
    }
    await client.query(
      "INSERT INTO rockdev.map_pack_status_events (pack_id, state) VALUES ($1, 'PURGED')",
      [pack.id],
    );
    return true;
  }

  private async reconcileAbsentRetention(
    client: PoolClient,
    packId: string,
    fileName: string,
    artifact: { sha256: string; byteSize: number },
  ): Promise<void> {
    const prior = await client.query<{ scheduled: boolean }>(`
      SELECT EXISTS (
        SELECT 1 FROM rockdev.map_pack_retention_evidence
        WHERE pack_id = $1 AND object_kind = 'PORTABLE' AND phase = 'SCHEDULED'
      ) AS scheduled
    `, [packId]);
    await client.query(
      `INSERT INTO rockdev.map_pack_retention_evidence
       (pack_id, object_kind, phase, file_name, sha256, byte_size, detail)
       VALUES ($1, 'PORTABLE', 'SCHEDULED', $2, $3, $4, $5::jsonb)
       ON CONFLICT (pack_id, object_kind, phase) DO NOTHING`,
      [packId, fileName, artifact.sha256, artifact.byteSize,
        JSON.stringify({ reconciled: prior.rows[0]?.scheduled === true })],
    );
    const phase = prior.rows[0]?.scheduled === true ? "COMPLETED" : "FAILED";
    await client.query(
      `INSERT INTO rockdev.map_pack_retention_evidence
       (pack_id, object_kind, phase, file_name, sha256, byte_size, detail)
       VALUES ($1, 'PORTABLE', $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (pack_id, object_kind, phase) DO NOTHING`,
      [packId, phase, fileName, artifact.sha256, artifact.byteSize,
        JSON.stringify(prior.rows[0]?.scheduled === true
          ? { reconciledAfterScheduledDeletion: true }
          : { missingBeforeRetentionSchedule: true })],
    );
  }

  private async removeWithEvidence(
    client: PoolClient,
    packId: string,
    objectKind: "STAGING" | "PORTABLE",
    fileName: string,
    path: string,
    known?: { sha256: string; byteSize: number },
  ): Promise<void> {
    const expectedName=objectKind==="STAGING"?`staging-${packId}.part`:`rockdev-ortofotos2025-${known?.sha256}.pmtiles`;
    if(fileName!==expectedName||path!==join(this.config.dataRoot,expectedName))throw new Error("Historical retention path is outside its bound pack");
    const artifact = known ?? await digestFile(path, objectKind === "STAGING");
    const prior=(await client.query<{file_name:string;sha256:string;byte_size:string}>(
      "SELECT file_name,sha256,byte_size FROM rockdev.map_pack_retention_evidence WHERE pack_id=$1 AND object_kind=$2 AND phase='SCHEDULED'",[packId,objectKind])).rows[0];
    if(prior&&(prior.file_name!==fileName||prior.sha256!==artifact.sha256||Number(prior.byte_size)!==artifact.byteSize))throw new Error("Historical retention artifact differs from the original schedule");
    if(known) {
      const actual=await digestFile(path);
      if(actual.sha256!==known.sha256||actual.byteSize!==known.byteSize)throw new Error("Retained map artifact differs from its deletion schedule");
    }
    await client.query(
      `INSERT INTO rockdev.map_pack_retention_evidence
       (pack_id, object_kind, phase, file_name, sha256, byte_size)
       VALUES ($1, $2, 'SCHEDULED', $3, $4, $5)
       ON CONFLICT (pack_id, object_kind, phase) DO NOTHING`,
      [packId, objectKind, fileName, artifact.sha256, artifact.byteSize],
    );
    try {
      await unlink(path);
      await client.query(
        `INSERT INTO rockdev.map_pack_retention_evidence
         (pack_id, object_kind, phase, file_name, sha256, byte_size)
         VALUES ($1, $2, 'COMPLETED', $3, $4, $5)
         ON CONFLICT (pack_id, object_kind, phase) DO NOTHING`,
        [packId, objectKind, fileName, artifact.sha256, artifact.byteSize],
      );
    } catch (error) {
      await client.query(
        `INSERT INTO rockdev.map_pack_retention_evidence
         (pack_id, object_kind, phase, file_name, sha256, byte_size, detail)
         VALUES ($1, $2, 'FAILED', $3, $4, $5, $6::jsonb)
         ON CONFLICT (pack_id, object_kind, phase) DO NOTHING`,
        [packId, objectKind, fileName, artifact.sha256, artifact.byteSize,
          JSON.stringify({ message: error instanceof Error ? error.message.slice(0, 1_000) : "unknown" })],
      );
      throw error;
    }
  }
}
