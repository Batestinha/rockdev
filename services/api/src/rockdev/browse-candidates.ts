import type {PoolClient} from 'pg';
import type {RockdevBrowseQueryV2} from '@topomare/rockdev-contracts';

export type CandidateRow={object_id:string;id:string;kind:string;name:string;created_at:Date;edited:string};
type Seed={object_id:string;name:string;edited:string};
const names=`CASE WHEN rockdev.current_physical_kind(coalesce(observation.observation->>'kind',raw.kind)) IN ('SCOUTING_AREA','CLIFF_TO_APRON')
 THEN rockdev.discovery_candidate_display_name(rockdev.current_physical_kind(coalesce(observation.observation->>'kind',raw.kind)),
  jsonb_strip_nulls(jsonb_build_object('areaType',rockdev.discovery_area_type(raw.kind,raw.payload),
    'detectionEvidence',raw.payload->'detectionEvidence')))
 ELSE rockdev.discovery_candidate_display_name(rockdev.current_physical_kind(coalesce(observation.observation->>'kind',raw.kind)),'{}'::jsonb) END`;

const unreviewed=`NOT EXISTS(SELECT 1 FROM rockdev.opportunity_outcomes consumed WHERE consumed.object_id=raw.object_id AND consumed.outcome IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_reviewed_objects review WHERE review.object_id=raw.object_id)
 AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_boulder_links link WHERE link.object_id=raw.object_id)
 AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_objects object WHERE object.id=raw.object_id AND object.boulder_id IS NOT NULL)`;
const effective=`SELECT DISTINCT ON(effective.object_id) effective.object_id,effective.id,effective.kind,effective.created_at,
 (extract(epoch FROM effective.created_at)*1000000)::bigint::text edited,
 rockdev.discovery_candidate_display_name(effective.kind,effective.payload) name
 FROM rockdev.discovery_effective_candidate_read($1::uuid[]) effective WHERE NOT effective.excluded
 ORDER BY effective.object_id,effective.created_at DESC,effective.id DESC`;
const compare=(a:Seed,b:Seed,latest:boolean)=>{
 const primary=latest?(BigInt(a.edited)>BigInt(b.edited)?-1:BigInt(a.edited)<BigInt(b.edited)?1:0)
  :(a.name<b.name?-1:a.name>b.name?1:0);
 return primary||(a.object_id<b.object_id?-1:a.object_id>b.object_id?1:0);
};

/** Sort lightweight identities first, then apply the authoritative fusion and
 * exclusion rules to bounded batches. Min/max raw keys bound every possible
 * selected row, so mixed sources cannot skip or reorder an effective candidate. */
export async function browseCandidates(client:Pick<PoolClient,'query'>,query:RockdevBrowseQueryV2,
 position:{offset:number;after:string|null}):Promise<CandidateRow[]>{
 if(query.archive==='ARCHIVED'||(query.stage&&query.stage!=='UNREVIEWED')||query.characteristicFilters.length||
  (query.kind&&!['CANDIDATE','BOULDER','CLIFF_TO_APRON'].includes(query.kind))||
  (query.parentNodeId&&query.parentNodeId!=='branch:candidates'))return [];
 const latest=query.sort==='LAST_EDIT_DESC';let anchor:CandidateRow|undefined;
 if(position.after){if(!position.after.startsWith('candidate:'))return [];
  anchor=(await client.query<CandidateRow>(effective,[[position.after.slice(10)]])).rows[0];if(!anchor)return [];
 }
 // One server cursor sorts the small identity projection once per page. No
 // national geometry, feedback, point ranking or payload is sent to the API.
 await client.query(`DECLARE candidate_seeds NO SCROLL CURSOR FOR
  WITH identities AS MATERIALIZED (
   SELECT raw.object_id,${names} name,raw.created_at FROM rockdev.discovery_candidates raw
   LEFT JOIN rockdev.discovery_effective_observations observation ON observation.object_id=raw.object_id
   WHERE ${unreviewed} AND ($1::text IS NULL OR $1='CANDIDATE' OR rockdev.current_physical_kind(coalesce(observation.observation->>'kind',raw.kind))=$1)
  ), seeds AS (
   SELECT object_id,min(name COLLATE "C") name,max(name COLLATE "C") last_name,
    (extract(epoch FROM max(created_at))*1000000)::bigint edited,
    (extract(epoch FROM min(created_at))*1000000)::bigint last_edited
   FROM identities WHERE $2::text='' OR strpos(rockdev.normalize_search_text(name),rockdev.normalize_search_text($2))>0
   GROUP BY object_id
  ) SELECT object_id,name,edited::text FROM seeds
   WHERE ($4::text IS NULL OR $5::bigint IS NOT NULL) AND ($3::uuid IS NULL OR ${latest?`(last_edited<$5::bigint OR (last_edited=$5::bigint AND object_id>$3))`:`(last_name,object_id)>($4::text COLLATE "C",$3::uuid)`})
   ORDER BY ${latest?'seeds.edited DESC':'name COLLATE "C"'},object_id`,
 [query.kind??null,query.q,anchor?.object_id??null,anchor?.name??null,anchor?.edited??null]);
 const needed=position.offset+query.limit+1;let found:CandidateRow[]=[];
 try{for(;;){
  const seeds=(await client.query<Seed>('FETCH FORWARD 500 FROM candidate_seeds')).rows;if(!seeds.length)break;
  const rows=(await client.query<CandidateRow>(`SELECT * FROM (${effective}) chosen
   WHERE ($2::text IS NULL OR $2='CANDIDATE' OR kind=$2)
    AND ($3::text='' OR strpos(rockdev.normalize_search_text(name),rockdev.normalize_search_text($3))>0)`,
   [seeds.map(seed=>seed.object_id),query.kind??null,query.q])).rows;
  found.push(...rows.filter(row=>!anchor||compare(row,anchor,latest)>0));
  found.sort((a,b)=>compare(a,b,latest));found=found.slice(0,needed);
  // All unread identities have a lower bound at least this large. Stop only
  // when none can displace the last result (including the next-page sentinel).
  if(found.length===needed&&compare(seeds.at(-1)!,found.at(-1)!,latest)>=0)break;
 }}finally{await client.query('CLOSE candidate_seeds');}
 return found.slice(position.offset);
}
