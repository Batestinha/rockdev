import { DiscoveryStoredObservationSchema, GeologicalAssessmentSchema, type GeologicalAssessment } from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { refreshDiscoveryContexts } from "./discovery-context-service.js";
import { discoveryGeology } from "./discovery-geology-service.js";
import { verifiedObservationGeology } from "./discovery-observation-geology.js";

/** Freeze reporting context from the same source epoch as the human examples.
 * Source descriptions remain context; this never creates presence labels. */
export async function freezeDiscoveryObjectContexts(client:PoolClient,ids:readonly string[]) {
  const objectIds=[...new Set(ids)];
  const result:Record<string,GeologicalAssessment["contexts"][number]["kind"][]>={};
  for(let offset=0;offset<objectIds.length;offset+=200) {
    const batch=objectIds.slice(offset,offset+200);
    // The transaction-scoped shared source lock spans every batch and the final
    // snapshot insert. An activated map cannot change halfway through freezing.
    await refreshDiscoveryContexts(client,{objectIds:batch,limit:200});
    const rows=await client.query<{object_id:string;geology:unknown;observation:unknown;actor_user_id:string|null;footprint:unknown}>(`
      SELECT p.id object_id,c.geology,o.observation,o.actor_user_id,
        ST_AsGeoJSON(CASE WHEN o.id IS NULL OR ST_Covers(p.footprint,ST_GeomFromGeoJSON(o.observation->'location'))
          THEN p.footprint ELSE ST_Buffer(ST_GeomFromGeoJSON(o.observation->'location')::geography,2)::geometry END)::jsonb footprint
      FROM rockdev.discovery_objects p
      LEFT JOIN rockdev.discovery_candidate_base_read($1::uuid[]) c ON c.object_id=p.id
      LEFT JOIN rockdev.discovery_effective_observations o ON o.object_id=p.id
      WHERE p.id=ANY($1::uuid[])`,[batch]);
    for(const row of rows.rows) {
      let assessment=row.geology?GeologicalAssessmentSchema.parse(row.geology):undefined;
      if(!assessment&&row.observation&&row.actor_user_id) {
        // A human can mark a missed object before either detector finds it.
        // Its earlier merged assessment may predate the current geological map.
        const observed=DiscoveryStoredObservationSchema.parse(row.observation);
        assessment=(await discoveryGeology(client,observed.footprint??row.footprint,observed.kind,
          (observed.method==="PLACE_STAGE"||observed.method==="CATALOG_SOURCE")?undefined:await verifiedObservationGeology(client,row.actor_user_id,observed))).assessment;
      }
      result[row.object_id]=[...new Set(assessment?.contexts.map(context=>context.kind)??[])];
    }
  }
  return result;
}
