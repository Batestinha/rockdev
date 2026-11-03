import {SourceSpatialObservationV1Schema,SourceSubjectRelationV1Schema,type ReviewedFactRevisionV1} from '@topomare/rockdev-contracts';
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
  // A parking/area reference is never the position of the subject itself.
  const position=spatial.find(row=>(row.spatial.role==='subject_position'||['REGION','AREA','SECTOR'].includes(kind??'')&&row.spatial.role==='area_reference')&&row.spatial.normalized?.geometry.type==='Point');
  const area=spatial.find(row=>['boundary','subject_position'].includes(row.spatial.role)&&row.spatial.normalized?.geometry.type==='Polygon');
  const relation=claims('subject_relation').flatMap(row=>{const parsed=SourceSubjectRelationV1Schema.safeParse(row.fact.value);return parsed.success&&parsed.data.relation==='parent'?[parsed.data.targetSourceSubjectId]:[];})[0]??spatial.find(row=>row.spatial.subject.parentSourceSubjectId)?.spatial.subject.parentSourceSubjectId??null;
  const location=position?.spatial.normalized?.geometry;
  const scannerDerived=active.some(row=>row.fact.derivation.scannerDerived||row.fact.derivation.origin==='SCANNER');
  const evidence=kind==='BOULDER'&&position&&position.spatial.role==='subject_position'&&!position.fact.uncertain&&!scannerDerived&&
    (position.spatial.positionalUncertainty===null||position.spatial.positionalUncertainty.horizontalMetres<=10)&&
    ['SOURCE','FIELD'].includes(position.fact.derivation.origin)&&position.fact.derivation.inputs.length===0?position:null;
  return {id:catalogRecordId(sourceId,subjectId),kind,withdrawn:active.length===0,sourceParentId:relation,scannerDerived,
    visibility:active.some(row=>row.fact.visibility==='MEMBERS')?'MEMBERS' as const:'PUBLIC' as const,
    values:{name:text('name',240)||(text('source_label',200)?`${(subjectKind??'place').replace(/^./u,letter=>letter.toUpperCase())} ${text('source_label',200)}`:`Unnamed ${subjectKind??'place'}`),description:text('description',10000)??text('notes',10000)??'',
      location:location?.type==='Point'?location:null,footprint:area?.spatial.normalized?.geometry??position?.spatial.extent??null,
      grade:text('grade',50)} satisfies CatalogValues,
    evidence:evidence?{revisionId:evidence.fact.revisionId,observationId:evidence.fact.observationId,
      approval:evidence.fact.approval,citation:evidence.fact.citation,location:location!,sequence:evidence.sequence}:null,
    // Distinct contradictory source claims remain inspectable alongside the selected latest claim.
    // A boulder has many map marks and relations; only single-valued fields can disagree.
    conflictingClaims:[...new Set(active.map(row=>row.fact.field))].filter(field=>['name','description','notes','grade'].includes(field)&&new Set(claims(field).map(row=>discoveryDigest(row.fact.value))).size>1),
  };
}
