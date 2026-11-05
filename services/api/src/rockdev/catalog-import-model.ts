import {SourceSpatialObservationV1Schema,type ReviewedFactRevisionV1} from '@topomare/rockdev-contracts';
import {sourceSubjectPlace} from '@topomare/rockexplorer/source-subject';
import {sourceLearningEligibility,sourceLearningSupport} from '@topomare/rockexplorer/climbing/source-learning';
import {discoveryDigest,discoveryUuid} from './discovery-support.js';
export type CatalogRecordKind='REGION'|'AREA'|'SECTOR'|'BOULDER'|'PROBLEM';
export type CatalogValues={name:string;description:string;location:{type:'Point';coordinates:[number,number]}|null;footprint:unknown|null;grade:string|null};
export type SourceFact={sequence:number;fact:ReviewedFactRevisionV1};
const same=(a:unknown,b:unknown)=>discoveryDigest(a??null)===discoveryDigest(b??null);
/** Three-way merge. The next baseline is the source value even when a local edit wins. */
export function mergeCatalogFields(baseline:Partial<CatalogValues>,local:CatalogValues,incoming:CatalogValues){
  const merged={...local},conflicts:Array<{field:keyof CatalogValues;baseline:unknown;local:unknown;incoming:unknown}>=[];
  for(const field of Object.keys(incoming) as Array<keyof CatalogValues>){
    if(same(local[field],baseline[field])||same(local[field],incoming[field]))Object.assign(merged,{[field]:incoming[field]});
    else if(!same(baseline[field],incoming[field]))conflicts.push({field,baseline:baseline[field]??null,local:local[field],incoming:incoming[field]});
  }
  return {values:merged,baseline:{...incoming},conflicts};
}
export function catalogRecordId(sourceId:string,subjectId:string){return discoveryUuid(`catalog-source:CLIMBING_INGEST:${sourceId}:${subjectId}`);}
/** Claim conflicts are retained. No name/coordinate heuristic establishes identity. */
export function catalogSubject(sourceId:string,subjectId:string,rows:SourceFact[]){
  const active=rows.filter(row=>row.fact.operation==='upsert').sort((a,b)=>b.sequence-a.sequence);
  const subjectKind=active[0]?.fact.subjectKind.toLowerCase();
  const kind:CatalogRecordKind|undefined=subjectKind==='boulder'?'BOULDER':
    ['problem','route','pitch'].includes(subjectKind??'')?'PROBLEM':subjectKind==='region'?'REGION':
      ['sector','wall','crag'].includes(subjectKind??'')?'SECTOR':subjectKind==='area'?'AREA':undefined;
  const claims=(field:string)=>active.filter(row=>row.fact.field===field);
  const text=(field:string,max:number)=>{const value=claims(field)[0]?.fact.value;return typeof value==='string'?value.trim().slice(0,max):null;};
  const spatial=claims('spatial_observation').flatMap(row=>{const parsed=SourceSpatialObservationV1Schema.safeParse(row.fact.value);return parsed.success?[{...row,spatial:parsed.data}]:[];});
  // Name, place and parent come from the rule RockDB also follows. An unreadable observation is not a position.
  const place=sourceSubjectPlace(active.filter(row=>row.fact.field!=='spatial_observation'||spatial.some(item=>item.sequence===row.sequence))
    .map(row=>({sequence:row.sequence,subjectKind:row.fact.subjectKind,field:row.fact.field,value:row.fact.value,operation:row.fact.operation})));
  const position=spatial.find(row=>row.sequence===place.positionSequence);
  const relation=place.parentId;
  const location=place.position;
  const scannerDerived=active.some(row=>row.fact.derivation.scannerDerived||row.fact.derivation.origin==='SCANNER');
  const evidence=kind&&position&&sourceLearningEligibility(kind,position.fact,position.spatial,position.sequence).eligible?position:null;
  const areaEvidence=!evidence&&kind?spatial.map(row=>sourceLearningSupport(kind,row.fact,row.spatial,row.sequence).area)
    .find(support=>support.eligible):undefined;
  return {id:catalogRecordId(sourceId,subjectId),kind,landmark:subjectKind==='place',withdrawn:active.length===0,sourceParentId:relation,scannerDerived,
    visibility:active.some(row=>row.fact.visibility==='MEMBERS')?'MEMBERS' as const:'PUBLIC' as const,
    values:{name:place.name.slice(0,240),description:text('description',10000)??text('notes',10000)??'',
      location,footprint:place.footprint,
      grade:text('grade',50)} satisfies CatalogValues,
    areaEvidence:areaEvidence??{eligible:false as const,reason:'NO_CURRENT_INDEPENDENT_PRESENCE' as const},
    evidence:evidence?{revisionId:evidence.fact.revisionId,observationId:evidence.fact.observationId,
      approval:evidence.fact.approval,citation:evidence.fact.citation,location:location!,sequence:evidence.sequence}:null,
    // Distinct contradictory source claims remain inspectable alongside the selected latest claim.
    // A boulder has many map marks and relations; only single-valued fields can disagree.
    conflictingClaims:[...new Set(active.map(row=>row.fact.field))].filter(field=>['name','description','notes','grade'].includes(field)&&new Set(claims(field).map(row=>discoveryDigest(row.fact.value))).size>1),
  };
}
