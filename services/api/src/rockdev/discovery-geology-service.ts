import {
  GeologicalAssessmentSchema, GeologicalEvidenceSchema, assessGeologicalMapUnit,
  resolveGeologicalGate, geologicalRankingAdjustment,
  type DiscoveryKind, type GeologicalAssessment,
} from "@topomare/rockdev-contracts";
import type { DiscoveryDatabase } from "./discovery-support.js";

export const unknownGeology = ():GeologicalAssessment => ({lithologies:[],contexts:[],behavior:[],
  composition:"UNSPECIFIED",coverage:"MISSING",conflictingObjectEvidence:false});

/** Unit maps supply context. Only traceable object/exposure evidence can establish an unsuitable-only veto. */
export async function discoveryGeology(db:DiscoveryDatabase,geometry:unknown,kind:DiscoveryKind,
  observation?:GeologicalAssessment) {
  const rows=await db.query<{unit_id:string;properties:Record<string,unknown>;source_id:string;
    source_sha256:string;metadata:Record<string,unknown>;boundary:boolean}>(`SELECT u.unit_id,u.properties,
    s.source_id,s.source_sha256,s.metadata,NOT ST_Covers(u.geometry,ST_GeomFromGeoJSON($1)) boundary
    FROM rockdev.geology_units u JOIN rockdev.geology_snapshots s USING(snapshot_id)
    WHERE s.active AND ST_Intersects(u.geometry,ST_GeomFromGeoJSON($1))
    ORDER BY coalesce((s.metadata->>'scaleDenominator')::int,1000000),s.source_id,u.unit_id LIMIT 65`,[JSON.stringify(geometry)]);
  let assessment=unknownGeology();
  if(rows.rows.length && rows.rows.length<=64) {
    assessment={...assessment,coverage:rows.rows.some(r=>r.boundary)?"BOUNDARY_UNCERTAIN":"COVERED"};
    for(const r of rows.rows) {
      const parsed=GeologicalAssessmentSchema.safeParse(r.properties.assessment);
      if(parsed.success) {
        // The containing source is a map unit even if an imported property
        // claims to be strong field evidence. Material authority is never
        // inherited from a caller-controlled normalization object.
        const asMap=(description:string)=>GeologicalEvidenceSchema.parse({evidenceId:`${r.source_id}:${r.unit_id}`.slice(0,160),
          sourceId:r.source_id.slice(0,160),sourceSha256:r.source_sha256,method:"MAP_DESCRIPTION",scope:"UNIT",strength:"LIMITED",
          description,observedAt:null,scaleDenominator:Number(r.metadata.scaleDenominator)||null,
          uncertainty:`Mapped unit ${r.unit_id}; individual blocks and present material behaviour are not measured.`.slice(0,1000)});
        assessment.lithologies.push(...parsed.data.lithologies.map(item=>({...item,evidence:asMap(item.evidence.description)})));
        assessment.contexts.push(...parsed.data.contexts.map(item=>({...item,suitability:item.suitability==="UNSUITABLE"?"UNKNOWN" as const:item.suitability,
          completeMaterialCharacterization:false,evidence:item.evidence.map(e=>asMap(e.description))})));
        assessment.behavior.push(...parsed.data.behavior.map(item=>({...item,evidence:asMap(item.evidence.description)})));
        continue;
      }
      const description=String(r.properties.description??r.properties.DESCRICAO??r.properties.DESCR??r.properties.name??"Unspecified geological unit").slice(0,4000);
      const mapped=assessGeologicalMapUnit({unitId:r.unit_id,sourceId:r.source_id.slice(0,160),sourceSha256:r.source_sha256,
        description,representativeLithology:"",scaleDenominator:Number(r.metadata.scaleDenominator)||1_000_000});
      if(!Number(r.metadata.scaleDenominator))for(const evidence of [...mapped.lithologies.map(item=>item.evidence),
        ...mapped.contexts.flatMap(item=>item.evidence),...mapped.behavior.map(item=>item.evidence)]) {
        evidence.scaleDenominator=null;evidence.uncertainty="Mapped unit with unspecified scale; individual material properties are not measured.";
      }
      assessment.lithologies.push(...mapped.lithologies);assessment.contexts.push(...mapped.contexts);assessment.behavior.push(...mapped.behavior);
    }
    const lithologyCount=new Set(assessment.lithologies.map(item=>item.id)).size;
    assessment.composition=lithologyCount>1?"MIXED":lithologyCount===1?"SINGLE":"UNSPECIFIED";
    assessment.lithologies=assessment.lithologies.slice(0,64);assessment.contexts=assessment.contexts.slice(0,64);assessment.behavior=assessment.behavior.slice(0,128);
  }
  if(observation) {
    // Keep unit context available for discovery ranking and reporting, including
    // when the observer recorded only rock behaviour. Field evidence remains
    // first so the bounded merge cannot discard it behind map descriptions.
    assessment=GeologicalAssessmentSchema.parse({...observation,
      lithologies:[...observation.lithologies,...assessment.lithologies].slice(0,64),
      contexts:[...observation.contexts,...assessment.contexts].slice(0,64),
      behavior:[...observation.behavior,...assessment.behavior].slice(0,128)});
  }
  const target=kind==="BOULDER"?"OBJECT":"SOURCE_FACE";
  // Unit descriptions cannot erase a verified observation of the actual
  // footprint. Mixed/unknown contexts within that observation still prevent
  // its veto, while mapped context remains visible in the merged assessment.
  const gate=resolveGeologicalGate(observation??assessment,target);
  return {assessment,gate,rankingAdjustment:geologicalRankingAdjustment(assessment)};
}

export async function discoveryArtificialExclusions(db:DiscoveryDatabase,footprint:unknown,kind:DiscoveryKind,sourceFace:unknown,base:unknown=null,location:unknown=null) {
  // Veto actual overlap with recorded structures, not a proximity radius around a town or road.
  // Cliff-to-apron requires the source face to be artificial OR the landing to be predominantly paved.
  const geometry=kind==="CLIFF_TO_APRON"&&sourceFace?sourceFace:footprint;
  const rows=await db.query<{kind:string;feature_id:string;snapshot_id:string;overlap:number}>(`SELECT f.kind,f.feature_id,f.snapshot_id,
    ST_Area(ST_Intersection(f.geometry,q.g)::geography)/greatest(ST_Area(q.g::geography),0.01) overlap
    FROM rockdev.discovery_exclusion_features f JOIN rockdev.geographic_search_snapshots s USING(snapshot_id)
    CROSS JOIN (SELECT ST_GeomFromGeoJSON($1) g) q WHERE s.active AND ST_Intersects(f.geometry,q.g)
    AND coalesce(f.properties->>'uncertain','false')<>'true' LIMIT 128`,[JSON.stringify(geometry)]);
  const reasons=rows.rows.filter(r=>r.overlap >= (r.kind==="BUILDING"?.5:.8)).map(r=>`ARTIFICIAL_${r.kind}:${r.snapshot_id}:${r.feature_id}`);
  if(kind==="CLIFF_TO_APRON"&&location) {
    const landings=await db.query<{kind:string;feature_id:string;snapshot_id:string}>(`SELECT f.kind,f.feature_id,f.snapshot_id
      FROM rockdev.discovery_exclusion_features f JOIN rockdev.geographic_search_snapshots s USING(snapshot_id)
      WHERE s.active AND f.kind IN ('BUILDING','ROAD_SURFACE','PAVED_AREA','ARTIFICIAL_STRUCTURE')
      AND coalesce(f.properties->>'uncertain','false')<>'true' AND ST_Covers(f.geometry,ST_GeomFromGeoJSON($1)) LIMIT 32`,[JSON.stringify(location)]);
    reasons.push(...landings.rows.map(r=>`ARTIFICIAL_LANDING_${r.kind}:${r.snapshot_id}:${r.feature_id}`));
  }
  if(kind==="LOW_CLIFF"&&base) {
    const obstacles=await db.query<{kind:string;feature_id:string;snapshot_id:string}>(`SELECT f.kind,f.feature_id,f.snapshot_id
      FROM rockdev.discovery_exclusion_features f JOIN rockdev.geographic_search_snapshots s USING(snapshot_id)
      CROSS JOIN (SELECT ST_GeomFromGeoJSON($1) g) q WHERE s.active
      AND coalesce(f.properties->>'uncertain','false')<>'true' AND ST_Intersects(f.geometry,q.g)
      AND ST_Area(ST_Intersection(f.geometry,q.g)::geography)>0.5 LIMIT 32`,[JSON.stringify(base)]);
    reasons.push(...obstacles.rows.map(r=>`ARTIFICIAL_BASE_${r.kind}:${r.snapshot_id}:${r.feature_id}`));
  }
  const areas=await db.query<{id:string}>(`SELECT e.id FROM rockdev.discovery_area_exclusions e
    WHERE e.active AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_area_exclusions n WHERE n.supersedes_id=e.id)
    AND ST_Covers(e.geography,ST_GeomFromGeoJSON($1)) LIMIT 16`,[JSON.stringify(footprint)]);
  reasons.push(...areas.rows.map(r=>`EXPLICIT_AREA_EXCLUSION:${r.id}`));
  return reasons.slice(0,64);
}
