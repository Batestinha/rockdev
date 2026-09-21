import { z } from "zod";
import { Sha256Schema,assessGeologicalMapUnit,
  ROCKDEV_LITHOLOGY_REFERENCE,ROCKDEV_DEPOSIT_CONTEXT_REFERENCE } from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";
import { discoveryDigest,discoveryFail,discoveryTransaction } from "./discovery-support.js";

// Geological source units can contain longer rings than interactive map edits.
// Keep their original boundaries, with the same total-vertex limit as bounded
// acquisition, rather than introducing artificial seams through subdivision.
const Position=z.tuple([z.number().min(-180).max(180),z.number().min(-90).max(90)]);
const Ring=z.array(Position).min(4).max(250_000).refine(ring=>ring.length>=4&&ring[0]![0]===ring.at(-1)![0]&&ring[0]![1]===ring.at(-1)![1],"geological ring must be closed");
const Coordinates=z.array(Ring).min(1).max(1000);
export const DiscoveryGeologicalUnitGeometrySchema=z.discriminatedUnion("type",[
  z.object({type:z.literal("Polygon"),coordinates:Coordinates}).strict(),
  z.object({type:z.literal("MultiPolygon"),coordinates:z.array(Coordinates).min(1).max(1000)}).strict(),
]).superRefine((geometry,context)=>{
  const polygons=geometry.type==="Polygon"?[geometry.coordinates]:geometry.coordinates;
  let count=0;for(const polygon of polygons)for(const ring of polygon)count+=ring.length;
  if(count>250_000)context.addIssue({code:"custom",message:"geological unit exceeds250000 total vertices"});
});

export const DiscoveryGeologyPacketSchema=z.object({snapshotId:z.string().min(1).max(200),sourceId:z.string().min(1).max(160),
  sourceVersion:z.string().min(1).max(200),sourceSha256:Sha256Schema,
  metadata:z.object({sourceUrl:z.string().url(),metadataUrl:z.string().url(),scaleDenominator:z.number().int().positive(),
    license:z.string().min(1).max(1000),attribution:z.string().min(1).max(4000),acquiredAt:z.string().datetime(),
    bounds:z.tuple([z.number().min(-180).max(180),z.number().min(-90).max(90),z.number().min(-180).max(180),z.number().min(-90).max(90)])
      .refine(([w,s,e,n])=>e>w&&n>s,"geological bounds must have positive extent"),
    pageReceipts:z.array(z.object({url:z.string().url(),sha256:Sha256Schema,byteSize:z.number().int().positive()}).passthrough()).min(1).max(1000),
  }).passthrough(),units:z.array(z.object({unitId:z.string().min(1).max(200),geometry:DiscoveryGeologicalUnitGeometrySchema,
    properties:z.object({original:z.record(z.unknown()),normalized:z.object({unitName:z.string().max(20000),representativeLithology:z.string().max(4000)}).passthrough(),assessment:z.unknown().optional()}).strict(),
  }).strict()).max(10_000),
}).strict();

export function discoveryGeologyReference() {
  return {lithologies:ROCKDEV_LITHOLOGY_REFERENCE,contexts:ROCKDEV_DEPOSIT_CONTEXT_REFERENCE,policy:"UNSUITABLE_ONLY_VETO"};
}

/** Shared by the authenticated admin route and the container operator importer.
 * A supplied normalized assessment is never authoritative material evidence. */
export async function importDiscoveryGeologySnapshot(pool:DatabasePool,raw:unknown,actor:string|null=null,client?:PoolClient,activate=true) {
  const packet=DiscoveryGeologyPacketSchema.parse(raw),packetSha=discoveryDigest(packet);
  if(Buffer.byteLength(JSON.stringify(packet))>32*1024**2)discoveryFail("geology_packet_size","choose a smaller geological source extent");
  if(new Set(packet.units.map(unit=>unit.unitId)).size!==packet.units.length)discoveryFail("geology_unit_duplicate","source packet repeats a geological unit ID");
  return discoveryTransaction(pool,async c=>{
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`discovery-geology:${packet.sourceId}`]);
    const exists=(await c.query<{source_sha256:string;metadata:{packetSha256?:string};active:boolean}>(
      "SELECT source_sha256,metadata,active FROM rockdev.geology_snapshots WHERE snapshot_id=$1",[packet.snapshotId])).rows[0];
    if(exists) {
      if(exists.source_sha256!==packet.sourceSha256||exists.metadata.packetSha256!==packetSha)
        discoveryFail("geology_snapshot_conflict","snapshot ID already binds different immutable source content");
      return {snapshotId:packet.snapshotId,units:packet.units.length,active:exists.active,replayed:true,
        contextEpoch:(await c.query<{epoch:string}>("SELECT epoch FROM rockdev.discovery_context_epochs ORDER BY epoch DESC LIMIT 1")).rows[0]!.epoch};
    }
    const version=await c.query("SELECT 1 FROM rockdev.geology_snapshots WHERE source_id=$1 AND source_version=$2",[packet.sourceId,packet.sourceVersion]);
    if(version.rowCount)discoveryFail("geology_source_version_conflict","this source version already has an immutable geological snapshot");
    await c.query(`INSERT INTO rockdev.geology_snapshots(snapshot_id,source_id,source_version,source_sha256,metadata)
      VALUES($1,$2,$3,$4,$5)`,[packet.snapshotId,packet.sourceId,packet.sourceVersion,packet.sourceSha256,
        JSON.stringify({...packet.metadata,packetSha256:packetSha,importedBy:actor})]);
    for(const unit of packet.units) {
      const assessment=assessGeologicalMapUnit({unitId:unit.unitId,sourceId:packet.sourceId,sourceSha256:packet.sourceSha256,
        description:unit.properties.normalized.unitName,representativeLithology:unit.properties.normalized.representativeLithology,scaleDenominator:packet.metadata.scaleDenominator});
      const valid=(await c.query<{valid:boolean}>("SELECT ST_IsValid(g) AND NOT ST_IsEmpty(g) valid FROM (SELECT ST_GeomFromGeoJSON($1) g) q",[JSON.stringify(unit.geometry)])).rows[0];
      if(!valid?.valid)discoveryFail("geology_unit_geometry","geological unit must have a valid nonempty polygon");
      await c.query(`INSERT INTO rockdev.geology_units(snapshot_id,unit_id,geometry,properties)
        VALUES($1,$2,ST_Multi(ST_GeomFromGeoJSON($3)),$4)`,[packet.snapshotId,unit.unitId,JSON.stringify(unit.geometry),JSON.stringify({...unit.properties,assessment})]);
    }
    if(activate){
      await c.query("UPDATE rockdev.geology_snapshots SET active=false WHERE source_id=$1 AND active",[packet.sourceId]);
      await c.query("UPDATE rockdev.geology_snapshots SET active=true WHERE snapshot_id=$1",[packet.snapshotId]);
    }
    return {snapshotId:packet.snapshotId,units:packet.units.length,active:activate,replayed:false,
      contextEpoch:(await c.query<{epoch:string}>("SELECT epoch FROM rockdev.discovery_context_epochs ORDER BY epoch DESC LIMIT 1")).rows[0]!.epoch};
  },client);
}
