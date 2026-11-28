import {apiRequest} from '@topomare/rockdev-web-ui';
import {z} from 'zod';

export const importsPath='/rockdev/ingestion/v1';
export class ImportsError extends Error {
  constructor(readonly status:number,readonly code:string) {super(code);}
}
export async function readImports<S extends z.ZodTypeAny>(path:string,schema:S,init:RequestInit={}):Promise<z.output<S>> {
  const result=await apiRequest(importsPath+path,{...init,cache:'no-store'});
  if(!result.ok) {
    const body=await result.json().catch(()=>null);
    throw new ImportsError(result.status, String(body?.error??body?.detail??'request_failed'));
  }
  return schema.parse(await result.json());
}
const id=z.string().uuid(), n=z.number().int().nonnegative();
export const accessSchema=z.object({actorId:id,permissions:z.object({view:z.literal(true),operate:z.boolean(),review:z.boolean(),configure:z.boolean()})});
export type ImportsAccess=z.infer<typeof accessSchema>;
export const mode=z.enum(['automatic','review_all','review_doubts']);
export const category=z.object({id,name:z.string(),description:z.string(),position:n,archived:z.boolean(),revision:n.positive()});
export const categoryList=z.object({items:z.array(category)});
export const assignments=z.object({sourceId:id,categoryIds:z.array(id)});
export const bibliography=z.object({versionId:id,displayName:z.string(),edition:z.string().nullable(),publicationDate:z.string().nullable()});
export type Bibliography=z.infer<typeof bibliography>;
export const section=z.enum(['processing','ready_for_review','reviewed']);
const source=z.object({id,version:id.nullable(),name:z.string(),kind:z.enum(['file','web']),processing:z.boolean(),parentId:id.nullable().optional(),categoryIds:z.array(id).optional(),
  climbs:z.object({listed:n,imported:n.nullable(),awaitingReview:n,failed:n,open:n.optional(),delivering:n.optional()}).nullable()});
export const sources=z.object({items:z.array(source),total:n,offset:n,limit:n.positive(),operationMode:mode,categories:z.array(category).optional(),
  sections:z.object({processing:n,ready_for_review:n,reviewed:n,pending:n}).optional(),paused:z.boolean().optional()});
export const ledger=z.object({versionId:id,sectorId:id.nullable(),offset:n,limit:n.positive(),
  sectors:z.array(z.object({id,name:z.string().nullable(),entries:n})), entries:z.array(z.object({
    id:z.string(),label:z.string().nullable(),name:z.string().nullable(),canonicalId:z.string().nullable(),ownerRevision:n.nullable(),
    applications:z.record(z.object({available:z.boolean(),revision:n.nullable().optional()})),
    receipt:z.object({id:id.nullable().optional(),revision:n}).nullable(),blockers:z.array(z.string()),
    workState:z.string().nullable().optional(),requirements:z.array(z.string()).optional(),recovery:z.object({state:z.string()}).nullable().optional(),
    continuations:z.array(z.object({state:z.string(),action:z.string(),reason:z.string().nullable(),nextAt:z.string().nullable()})).optional(),
    evidence:z.array(z.object({pageNumber:n,pageId:id.nullable(),quote:z.string()})),
  }))});
const climb=z.object({name:z.string().nullish(),grade:z.unknown().optional()});
const proposalRow=z.object({id,state:z.string(),climb,reviewSha256:z.string().regex(/^[a-f0-9]{64}$/).optional()});
const proposedRecord=z.object({id:z.string(),fields:z.record(z.unknown()),referenceRevision:n.positive().optional()}).passthrough();
export type ProposedRecord=z.infer<typeof proposedRecord>;
export const proposals=z.object({items:z.array(proposalRow),total:n,offset:n,runId:id.optional(),mode:z.enum(['source','doubts','unverified']).nullable().optional(),
  sectors:z.array(z.object({id:z.string().nullable(),name:z.string().nullable(),awaiting:n})).optional()});
export const proposalDetail=z.object({proposal:proposalRow.extend({sourceId:id,runId:id,climbId:z.string(),reviewSha256:z.string().regex(/^[a-f0-9]{64}$/),
  sector:z.object({name:z.string().nullable()}),changes:z.array(z.object({recordId:z.string(),field:z.string(),before:z.unknown(),after:z.unknown()})),moreChanges:z.boolean(),
  openFacts:z.array(z.object({factId:id,field:z.string(),value:z.unknown(),verificationNote:z.string().nullable(),doubtful:z.boolean().optional(),uncertain:z.boolean().optional()})),sentBackWith:z.string().nullish(),returnedWith:z.array(z.string()).optional()}),
  records:z.array(proposedRecord).nullable(),
  evidence:z.array(z.object({revisionId:id,pageId:id,pageNumber:n,pageTitle:z.string().nullable().optional(),imageUrl:z.string().nullable().optional(),field:z.string(),value:z.unknown()}))});
export type ProposalRecordBasis=Pick<z.infer<typeof proposalDetail>['proposal'],'id'|'climbId'|'sourceId'|'runId'|'reviewSha256'>;

/** Export the records bound to the digest the reviewer is actually looking at. */
export function proposedRecordsFile({id,climbId,sourceId,runId,reviewSha256}:ProposalRecordBasis,records:readonly ProposedRecord[]) {
  const data={proposal:{id,climbId,sourceId,runId,reviewSha256},records};
  return new File([JSON.stringify(data,null,2)],'import-proposal-'+id+'.records.json',{type:'application/json'});
}
export const history=z.object({total:n,items:z.array(z.object({id:z.string(),stage:z.string(),outcome:z.string(),
  pageNumber:n.nullable(),finishedAt:z.string().nullable(),startedAt:z.string().nullable(),summary:z.string().nullable()}))});
export const jsonBody=(method:string,value:unknown):RequestInit=>({method,headers:{'content-type':'application/json'},body:JSON.stringify(value)});
export function importQuery(params:Record<string,string|number|undefined>) {
  const query=new URLSearchParams();
  for(const [key,value] of Object.entries(params)) if(value!==undefined&&value!=='') query.set(key,String(value));
  return query.size?'?'+query:'';
}

const alternatives=z.object({type:z.literal('source_alternatives'),value:z.unknown(),alternatives:z.array(z.unknown())});
const readingReceipt=z.object({proposalId:z.string().uuid(),state:z.enum(['unchanged','reassembling'])});

export function printedReadings(value:unknown) {
  const parsed=alternatives.safeParse(value);
  if(!parsed.success)return [];
  const values=[parsed.data.value,...parsed.data.alternatives].filter(item=>item!=null);
  return values.filter((item,index)=>values.findIndex(other=>JSON.stringify(other)===JSON.stringify(item))===index);
}

export async function saveImportReading(path:string,proposal:string,requestId:string,reviewSha256:string,edit:{factId:string;value:unknown;note?:string}) {
  const result=await readImports(path,readingReceipt,jsonBody('POST',{requestId,reviewSha256,edits:[edit]}));
  if(result.proposalId!==proposal)throw new Error('Unexpected proposal receipt');
  return result.state;
}
