import {CandidateOriginSchema,CandidatePipelineSchema,DiscoveryAreaTypeSchema,type DiscoveryAreaType,type DiscoveryKind} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import {discoveryArtificialExclusions,discoveryGeology} from './discovery-geology-service.js';

/** One current record per pipeline. A later import must not erase an earlier cave record. */
export function candidateImportSources(rows:readonly {id:string;origin:unknown}[]) {
  const seen=new Set<string>();
  return rows.flatMap(row=>{
    const origin=CandidateOriginSchema.safeParse(row.origin);
    if(!origin.success||seen.has(origin.data.pipeline))return [];
    seen.add(origin.data.pipeline);
    return [{candidateId:row.id,origin:origin.data}];
  });
}

/** Pipeline, search-area type and imported-record origin projected by the candidate readers. */
export function candidateProvenance(payload:Record<string,unknown>) {
  const pipeline=CandidatePipelineSchema.safeParse(payload.pipeline),areaType=DiscoveryAreaTypeSchema.safeParse(payload.areaType);
  const origin=CandidateOriginSchema.safeParse(payload.origin);
  return {...(pipeline.success?{pipeline:pipeline.data}:{}),...(areaType.success?{areaType:areaType.data}:{}),
    ...(origin.success&&pipeline.success&&pipeline.data!=='LIDAR_SCANNER'?{origin:origin.data}:{})};
}

/** Area kinds are identified by kind and area type, so overlapping areas from
 * different detectors or pipelines never merge into one object. */
export function isAreaKind(kind:DiscoveryKind) { return kind==='SCOUTING_AREA'||kind==='CLIFF_TO_APRON'; }

const DETECTOR_AREA_TYPES:Record<string,DiscoveryAreaType>={COMPLEX_CLUSTERS:'COMPLEX_CLUSTER',ROCKFALL_RECEIVING:'ROCKFALL_RECEIVING'};
/** Mirrors rockdev.discovery_area_type for a scanner proposal before it is stored. */
export function scannerAreaType(candidate:{kind:DiscoveryKind;detectionEvidence?:{detectors:readonly string[]}|undefined}):DiscoveryAreaType|null {
  if(candidate.kind==='CLIFF_TO_APRON')return 'ROCKFALL_RECEIVING';
  if(candidate.kind!=='SCOUTING_AREA')return null;
  return DETECTOR_AREA_TYPES[candidate.detectionEvidence?.detectors[0]??'']??null;
}

/**
 * Physical identity by intersection and shape agreement, as scan publication
 * has always matched. Point-derived footprints also match within
 * `pointMatchMetres`, because two buffered points rarely reach the IoU bound.
 */
export async function matchDiscoveryObject(c:PoolClient,input:{kind:DiscoveryKind;areaType:string|null;footprint:string;location:string;pointMatchMetres?:number}) {
  const matches=(await c.query<{id:string;physical_place_id:string|null}>(`WITH probe AS (SELECT ST_GeomFromGeoJSON($1) g,ST_GeomFromGeoJSON($4) p),
    -- Every object the predicate below can accept, each reached through an index or a small set (11-13: the whole
    -- table was scanned for every record, ~1.8 s per area; OSM import 093bda00 took 1h40 to prepare). The shape is an
    -- observation's footprint, a linked boulder, or the object's own footprint; a point match is near its location.
    near AS (SELECT o.id FROM rockdev.discovery_objects o,probe q WHERE o.footprint&&q.g
      UNION SELECT object_id FROM rockdev.discovery_effective_observations
      UNION SELECT id FROM rockdev.discovery_objects WHERE boulder_id IS NOT NULL
      UNION SELECT object_id FROM rockdev.discovery_boulder_links
      UNION SELECT object_id FROM rockdev.discovery_reviewed_objects WHERE place_kind='BOULDER'
      -- An object whose kind differs from its initial kind has an observation, so it is already above.
      UNION SELECT o.id FROM rockdev.discovery_objects o,probe q WHERE $5::double precision IS NOT NULL AND rockdev.current_physical_kind(o.initial_kind)=$2
        AND ST_DWithin(o.location::geography,q.p::geography,$5))
    SELECT o.id,b.id physical_place_id FROM near JOIN rockdev.discovery_objects o ON o.id=near.id
    LEFT JOIN rockdev.discovery_effective_observations h ON h.object_id=o.id
    LEFT JOIN rockdev.discovery_boulder_links link ON link.object_id=o.id
    LEFT JOIN rockdev.discovery_reviewed_objects review ON review.object_id=o.id AND review.place_kind='BOULDER'
    LEFT JOIN rockdev.boulders b ON b.id=coalesce(o.boulder_id,link.boulder_id,review.place_id) AND b.tombstoned_at IS NULL
    CROSS JOIN (SELECT ST_GeomFromGeoJSON($1) g,ST_GeomFromGeoJSON($4) p) q
    CROSS JOIN LATERAL(SELECT coalesce(ST_GeomFromGeoJSON(h.observation->'footprint'),ST_Buffer(b.location::geography,2)::geometry,o.footprint) g) shape
    WHERE rockdev.current_physical_kind(coalesce(h.observation->>'kind',o.initial_kind))=$2
      AND ($3::text IS NULL OR EXISTS(SELECT 1 FROM rockdev.discovery_candidates area WHERE area.object_id=o.id
        AND rockdev.discovery_area_type(area.kind,area.payload)=$3))
      AND (ST_Intersects(shape.g,q.g) AND (ST_Area(ST_Intersection(shape.g,q.g)::geography)/greatest(ST_Area(ST_Union(shape.g,q.g)::geography),.01)>=.35
          OR (b.id IS NOT NULL AND ST_Covers(q.g,coalesce(ST_GeomFromGeoJSON(h.observation->'location'),b.location))))
        OR ($5::double precision IS NOT NULL AND ST_DWithin(o.location::geography,q.p::geography,$5)))
    ORDER BY ST_Area(ST_Intersection(shape.g,q.g)::geography) DESC,ST_Distance(o.location::geography,q.p::geography),o.id LIMIT 65`,
    [input.footprint,input.kind,input.areaType,input.location,input.pointMatchMetres??null])).rows;
  return matches.length<65&&new Set(matches.map(m=>m.physical_place_id??m.id)).size===1?matches[0]:undefined;
}

/** Geology and mapped artificial-structure assessment shared by every pipeline. */
export async function assessDiscoveryCandidate(c:PoolClient,input:{kind:DiscoveryKind;footprint:unknown;sourceFace?:unknown;base?:unknown;location:unknown}) {
  const geology=await discoveryGeology(c,input.sourceFace??input.footprint,input.kind);
  const exclusions=await discoveryArtificialExclusions(c,input.footprint,input.kind,input.sourceFace??null,input.base??null,input.location);
  return {geology,exclusions};
}
