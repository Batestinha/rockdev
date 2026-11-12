import {SpatialFactFeedV1Schema,SourceSpatialObservationV1Schema,SourceSubjectRelationV1Schema,
  CatalogScoutingContextQueryV1Schema,CatalogScoutingContextV1Schema,RockdbApiBaseUrlSchema,
  type ReviewedFactRevisionV1,type CatalogScoutingEvidenceV1} from '@topomare/rockdev-contracts';
import {boundedFactJson} from './reviewed-fact-boundary.js';
import type {RockdbRequestCredential} from './catalog-proposal-boundary.js';
export type ContextFact={sourceSystem:'ROCKDEV'|'CLIMBING_INGEST';sourceId:string;fact:ReviewedFactRevisionV1};
const subjectKey=(r:ContextFact)=>`${r.sourceSystem}/${r.sourceId}/${r.fact.sourceSubjectId}`;
export function scoutingContext(facts:ContextFact[]):CatalogScoutingEvidenceV1[]{
  const subjects=new Map<string,ContextFact[]>();
  for(const row of facts){if(row.fact.operation==='retract')continue;const key=subjectKey(row);subjects.set(key,[...(subjects.get(key)??[]),row]);}
  // Unlocated boulders count for their bouldering parent, and unlocated routes
  // for their cliff, sector or area, as the source files them.
  const children=new Map<string,Set<string>>(),routeChildren=new Map<string,Set<string>>();
  for(const [key,rows] of subjects){
    const kind=rows.some(r=>r.fact.subjectKind==='boulder')?'boulder':rows.some(r=>r.fact.subjectKind==='route')?'route':undefined;
    if(!kind||rows.some(r=>r.fact.field==='spatial_observation'&&(()=>{const p=SourceSpatialObservationV1Schema.safeParse(r.fact.value).data;return p?.role==='subject_position'&&Boolean(p.normalized);})()))continue;
    const target=kind==='boulder'?children:routeChildren;
    for(const row of rows.filter(r=>r.fact.field==='subject_relation')){
      const relation=SourceSubjectRelationV1Schema.safeParse(row.fact.value);
      if(relation.success&&relation.data.relation==='parent'){
        const parent=`${row.sourceSystem}/${row.sourceId}/${relation.data.targetSourceSubjectId}`;
        target.set(parent,new Set([...(target.get(parent)??[]),key]));
      }
    }
  }
  const disciplines=(rows:ContextFact[])=>rows.flatMap(r=>r.fact.field==='climbing_discipline'&&Array.isArray((r.fact.value as {disciplines?:unknown})?.disciplines)?
    (r.fact.value as {disciplines:string[]}).disciplines:[]);
  const result:CatalogScoutingEvidenceV1[]=[];
  for(const [key,rows] of subjects){
    const stated=disciplines(rows),bouldering=stated.includes('bouldering'),roped=stated.some(d=>['sport','trad','multipitch'].includes(d));
    const count=children.get(key)?.size??0,routes=routeChildren.get(key)?.size??0,name=rows.find(r=>r.fact.field==='name')?.fact.value;
    for(const row of rows.filter(r=>r.fact.field==='spatial_observation')){
      const parsed=SourceSpatialObservationV1Schema.safeParse(row.fact.value);if(!parsed.success||!parsed.data.normalized)continue;
      const location=parsed.data,role=location.role;
      const access=['parking','entrance','trailhead','approach'].includes(role);
      const feature=row.fact.subjectKind==='boulder'&&role==='subject_position';
      // A cliff's own position is to cliffs what a boulder's is to boulders.
      const cliff=row.fact.subjectKind==='cliff'&&role==='subject_position';
      const areaReference=['area_reference','boundary'].includes(role)||(role==='subject_position'&&['place','region','area','sector'].includes(row.fact.subjectKind));
      // Bouldering evidence keeps its meaning; roped evidence never becomes it.
      const kind=access?'ACCESS_CONTEXT':feature?'FEATURE_POSITION':cliff?'CLIFF_POSITION':areaReference&&(bouldering||count)?'BOULDER_AREA':
        areaReference&&(roped||routes)?'ROPED_AREA':'CLIMBING_CONTEXT';
      result.push({reference:{sourceSystem:row.sourceSystem,sourceId:row.sourceId,observationId:row.fact.observationId,revisionId:row.fact.revisionId},
        name:typeof name==='string'?name:null,kind,
        location,unlocatedBoulderCount:count,...(routes&&(kind==='CLIFF_POSITION'||kind==='ROPED_AREA')?{unlocatedRouteCount:routes}:{}),
        independentOfScanner:rows.every(r=>!r.fact.derivation.scannerDerived&&r.fact.derivation.origin!=='CATALOG'),
        // Reviewed source presence is useful prospecting evidence. It is not an
        // exhaustively surveyed object footprint or a negative sample.
        qualificationLabel:false});
    }
  }
  return result;
}
export class CatalogScoutingContextService {
  private readonly origin:string;
  constructor(origin:string,private readonly timeoutMs=15000){this.origin=RockdbApiBaseUrlSchema.parse(origin);}
  async read(raw:unknown,credential?:RockdbRequestCredential){
    const q=CatalogScoutingContextQueryV1Schema.parse(raw),headers:Record<string,string>={accept:'application/json','cache-control':'no-store'};
    if(credential?.authorization)headers.authorization=credential.authorization;
    else if(credential?.cookie&&credential.host){headers.cookie=credential.cookie;headers.host=credential.host;if(credential.origin)headers.origin=credential.origin;}
    const signal=AbortSignal.timeout(this.timeoutMs),heads=new Map<string,ContextFact>();let after=0,through:number|undefined,complete=false;
    for(let page=0;page<20;page++){
      const params=new URLSearchParams({bbox:q.bbox,after:String(after),limit:'250',...(through===undefined?{}:{through:String(through)})});
      const response=await fetch(`${this.origin}/v1/catalog/spatial-facts?${params}`,{redirect:'error',headers,signal});
      const feed=SpatialFactFeedV1Schema.parse(await boundedFactJson(response,8*1024**2));
      if(through!==undefined&&feed.through!==through||feed.nextAfter<after||feed.hasMore&&feed.nextAfter===after)throw new Error('catalog_context_cursor_invalid');
      through=feed.through;
      for(const item of feed.items){const key=`${item.sourceSystem}/${item.sourceId}/${item.observationId}`;
        if(item.unavailable||item.fact?.operation==='retract')heads.delete(key);
        else if(item.fact)heads.set(key,{sourceSystem:item.sourceSystem,sourceId:item.sourceId,fact:item.fact});}
      after=feed.nextAfter;if(!feed.hasMore){complete=true;break;}
    }
    const bounds=q.bbox.split(',').map(Number);
    const inViewport=(item:CatalogScoutingEvidenceV1)=>{
      const geometry=item.location.extent??item.location.normalized!.geometry;
      const coordinates=geometry.type==='Point'?[geometry.coordinates]:geometry.type==='LineString'?geometry.coordinates:geometry.coordinates.flat();
      const west=Math.min(...coordinates.map(p=>p[0])),east=Math.max(...coordinates.map(p=>p[0]));
      const south=Math.min(...coordinates.map(p=>p[1])),north=Math.max(...coordinates.map(p=>p[1]));
      return west<=bounds[2]!&&east>=bounds[0]!&&south<=bounds[3]!&&north>=bounds[1]!;
    };
    return CatalogScoutingContextV1Schema.parse({schemaVersion:1,contract:'rockdev.catalog-scouting-context.v1',through:through??0,
      complete,readAt:new Date().toISOString(),items:complete?scoutingContext([...heads.values()]).filter(inViewport):[]});
  }
}
