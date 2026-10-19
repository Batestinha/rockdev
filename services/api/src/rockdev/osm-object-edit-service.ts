import {publishingAccount,canReconcileUpload} from './osm-publishing-account.js';
import {randomUUID,createHash} from 'node:crypto';
import {z} from 'zod';
import type {PoolClient} from 'pg';
import * as C from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import type {OsmLease} from '../platform-osm.js';
import {OsmClient,OsmApiError,diffResult,reconcileOsmXml} from './osm-client.js';
import {OsmContributionService} from './osm-contribution-service.js';
type Db=Pick<PoolClient,'query'>;
const sha=(v:unknown)=>createHash('sha256').update(C.canonicalJson(v)).digest('hex');
const Elements=z.object({elements:z.array(C.OsmElementSchema).max(10000)});
const ACTIVE=['PUBLISHING','UNCERTAIN','PUBLISHED'];
/** Edits of existing OpenStreetMap objects: proposed by curators, reviewed against the live version, then published. */
export class OsmObjectEditService{
 private evidence:OsmContributionService;
 constructor(private pool:DatabasePool,readonly client:OsmClient,readonly publishingEnabled=false){this.evidence=new OsmContributionService(pool,client,publishingEnabled);}
 private async read(path:string){return Elements.parse(JSON.parse(await this.client.request(path))).elements;}
 /** The live object with what an editor needs to show it: a way's node positions and how widely it is used. */
 async inspect(type:'node'|'way',id:number){C.OsmObjectRefSchema.parse({type,id});
  const elements=await this.read(`/api/0.6/${type}/${id}${type==='way'?'/full':''}.json`),element=elements.find(e=>e.type===type&&e.id===id);
  if(!element)throw Error('This OpenStreetMap object was not found.');
  const relations=(await this.read(`/api/0.6/${type}/${id}/relations.json`)).length;
  const ways=type==='node'?(await this.read(`/api/0.6/node/${id}/ways.json`)).length:0;
  const nodes=element.type==='way'?element.nodes.map(ref=>{const n=elements.find(e=>e.type==='node'&&e.id===ref);if(!n||n.type!=='node')throw Error('OSM omitted a node of this way.');
   return {id:n.id,coordinate:[n.lon,n.lat] as [number,number],tagged:!!Object.keys(n.tags??{}).length};}):[];
  return {origin:this.client.origin,element,title:C.osmObjectTitle(element),nodes,relations,ways,
   pending:(await this.pool.query<{id:string}>(`SELECT id FROM rockdev.osm_object_edits WHERE origin=$1 AND element_type=$2 AND element_id=$3 AND payload->>'state'<>'PUBLISHED' ORDER BY updated_at DESC LIMIT 10`,[this.client.origin,type,id])).rows.map(r=>r.id)};
 }
 /** Everything the diff needs: the object, its nodes, ways sharing affected nodes and relations using them. */
 async snapshot(request:C.OsmEditRequest){const {type,id}=request.element,values=new Map<string,C.OsmElement>();let reads=0;
  const add=async(path:string)=>{if(++reads>80)throw Error('This edit affects too many connected objects. Continue in an OSM editor.');
   for(const e of await this.read(path)){const key=e.type+':'+e.id,old=values.get(key);if(old&&old.version!==e.version)throw Error('OSM changed during the download. Retry the review.');values.set(key,e);}};
  await add(`/api/0.6/${type}/${id}${type==='way'?'/full':''}.json`);await add(`/api/0.6/${type}/${id}/relations.json`);
  const target=values.get(type+':'+id);if(!target)throw Error('The OSM object is unavailable. It may have been deleted.');
  if(target.type==='node'){await add(`/api/0.6/node/${id}/ways.json`);}
  else if(target.type==='way'){const kept=new Set((request.geometry?.nodes??[]).flatMap(n=>'ref' in n&&!n.coordinate?[n.ref]:[]));
   const affected=request.kind==='DELETE'?[...new Set(target.nodes)]:request.geometry?.nodes?[...new Set(target.nodes)].filter(ref=>!kept.has(ref)):[];
   if(affected.length>36)throw Error('This edit changes too many existing nodes at once. Make smaller edits.');
   for(const ref of affected){await add(`/api/0.6/node/${ref}/ways.json`);await add(`/api/0.6/node/${ref}/relations.json`);}}
  return [...values.values()].sort((a,b)=>a.type.localeCompare(b.type)||a.id-b.id);
 }
 private async sources(edit:C.OsmObjectEdit){
  return this.evidence.sourceRegistry({schemaVersion:1,segmentId:edit.id,revision:1,classification:'PHYSICAL_PATH',sources:edit.request.sources,
   evidence:{method:'UNKNOWN',notes:'',photoIds:[]},attributes:{},derivedFrom:[]});
 }
 async list(db:Db=this.pool){return (await db.query<{payload:unknown}>('SELECT payload FROM rockdev.osm_object_edits WHERE origin=$1 ORDER BY updated_at DESC LIMIT 100',[this.client.origin])).rows.map(r=>C.OsmObjectEditSchema.parse(r.payload));}
 async owns(id:string){return !!(await this.pool.query('SELECT 1 FROM rockdev.osm_object_edits WHERE id=$1',[C.UuidSchema.parse(id)])).rowCount;}
 async get(id:string,db:Db=this.pool,lock=false){const row=(await db.query<{payload:unknown}>(`SELECT payload FROM rockdev.osm_object_edits WHERE id=$1 AND origin=$2${lock?' FOR UPDATE':''}`,[C.UuidSchema.parse(id),this.client.origin])).rows[0];
  if(!row)throw Error('OSM edit not found');return C.OsmObjectEditSchema.parse(row.payload);}
 private async store(db:Db,actor:string,action:string,value:C.OsmObjectEdit){const v=C.OsmObjectEditSchema.parse(value);
  await db.query(`INSERT INTO rockdev.osm_object_edits(id,origin,revision,element_type,element_id,payload) VALUES($1,$2,$3,$4,$5,$6::jsonb)
   ON CONFLICT(id) DO UPDATE SET revision=$3,payload=$6::jsonb,updated_at=clock_timestamp()`,[v.id,v.origin,v.revision,v.request.element.type,v.request.element.id,C.canonicalJson(v)]);
  await db.query('INSERT INTO rockdev.osm_object_edit_events(edit_id,actor_user_id,action,payload) VALUES($1,$2,$3,$4::jsonb)',[v.id,actor,action,C.canonicalJson(v)]);return v;}
 private async mutate(actor:string,id:string,revision:number,action:string,change:(v:C.OsmObjectEdit,db:PoolClient)=>Promise<C.OsmObjectEdit>|C.OsmObjectEdit){
  const db=await this.pool.connect();try{await db.query('BEGIN');const v=await this.get(id,db,true);if(v.revision!==revision)throw Error('The contribution changed. Refresh it before continuing.');
   const result=await this.store(db,actor,action,{...await change(v,db),revision:v.revision+1});await db.query('COMMIT');return result;
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}}
 async propose(actor:string,raw:unknown){const request=C.OsmEditRequestSchema.parse(raw);
  const live=await this.inspect(request.element.type,request.element.id);
  if(live.element.version!==request.element.baselineVersion)throw Error('This object changed on OpenStreetMap since you opened it. Review the current version and edit again.');
  // Check the change can be expressed before anyone reviews it.
  C.buildOsmEditDiff(request,await this.snapshot(request));
  const db=await this.pool.connect();try{await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['osm-object-edit:'+request.mutationId]);
   const prior=(await db.query<{payload:unknown}>('SELECT payload FROM rockdev.osm_object_edits WHERE id=$1',[request.mutationId])).rows[0];
   if(prior){const v=C.OsmObjectEditSchema.parse(prior.payload);if(v.origin!==this.client.origin||C.canonicalJson(v.request)!==C.canonicalJson(request))throw Error('This contribution identity belongs to a different edit');await db.query('COMMIT');return v;}
   if((await db.query(`SELECT 1 FROM rockdev.osm_object_edits WHERE origin=$1 AND element_type=$2 AND element_id=$3 AND payload->>'state' IN('APPROVED','PUBLISHING','UNCERTAIN') LIMIT 1`,
    [this.client.origin,request.element.type,request.element.id])).rowCount)throw Error('An approved or uncertain edit of this object is in progress. Resolve it first.');
   const v=await this.store(db,actor,'proposed',{id:request.mutationId,origin:this.client.origin,revision:1,request,title:(request.kind==='DELETE'?'Delete ':'Edit ')+live.title,
    state:'READY',issues:[],createdBy:actor});await db.query('COMMIT');return v;
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}}
 async prepare(actor:string,id:string,raw:unknown){const input=C.OsmEditPrepareSchema.parse(raw),v=await this.get(id);
  if(v.revision!==input.expectedRevision||ACTIVE.includes(v.state))throw Error('Refresh or reconcile this contribution before preparing it');
  const baseline=await this.snapshot(v.request),sourceRegistry=await this.sources(v),diffXml=C.buildOsmEditDiff(v.request,baseline);
  const binding={origin:this.client.origin,request:v.request,baseline,sourceRegistry,comment:input.comment,diffXml};
  return this.mutate(actor,id,input.expectedRevision,'prepared',current=>{const {approvedBy:_approved,...rest}=current;
   return {...rest,state:'READY',issues:[],review:{comment:input.comment,baseline,diffXml,sourceRegistry,fetchedAt:new Date().toISOString(),approvalSha256:sha(binding)}};});}
 private async fresh(v:C.OsmObjectEdit){if(!v.review)throw Error('Prepare a review first');
  const baseline=await this.snapshot(v.request),sourceRegistry=await this.sources(v);
  if(sha(baseline)!==sha(v.review.baseline)||sha(sourceRegistry)!==sha(v.review.sourceRegistry))throw Error('The object or source permissions changed on OpenStreetMap. Prepare a new review.');}
 async approve(actor:string,id:string,revision:number,hash:string){return this.mutate(actor,id,revision,'approved',async v=>{
  if(v.state!=='READY'||v.review?.approvalSha256!==hash)throw Error('Approve the current exact review');await this.fresh(v);return {...v,state:'APPROVED',approvedBy:actor};});}
 async requestChanges(actor:string,id:string,revision:number,message:string){return this.mutate(actor,id,revision,'changes-requested',v=>{
  if(ACTIVE.includes(v.state))throw Error('Reconcile the retained upload before changing its review');const {review:_review,approvedBy:_approved,...rest}=v;
  return {...rest,state:'CHANGES_REQUESTED',issues:[z.string().trim().min(1).max(2000).parse(message)]};});}
 private lease(actor:string,hash:string,lease:OsmLease){if(lease.actorUserId!==actor||lease.approvalSha256!==hash||lease.origin!==this.client.origin||Date.parse(lease.expiresAt)<=Date.now())throw Error('OSM publishing authorization expired');}
 private published(v:C.OsmObjectEdit,mapping:ReturnType<typeof diffResult>){const {type,id}=v.request.element,row=mapping.find(m=>m.type===type&&m.oldId===id);
  return {type,id,version:v.request.kind==='DELETE'?null:row?.version??null};}
 async publish(actor:string,id:string,revision:number,hash:string,lease:OsmLease){
  if(!this.publishingEnabled)throw Error('OSM publishing is disabled. Your review is retained.');this.lease(actor,hash,lease);
  let v=await this.mutate(actor,id,revision,'upload-started',async current=>{if(current.state!=='APPROVED'||current.review?.approvalSha256!==hash)throw Error('Approve the exact current review');
   await this.fresh(current);this.lease(actor,hash,lease);return {...current,state:'PUBLISHING',publishedBy:actor,...publishingAccount(lease),attemptId:randomUUID(),attemptAt:new Date().toISOString()};});
  try{const changesetId=await this.client.createChangeset(lease.accessToken,v.review!.comment,v.review!.sourceRegistry.map(s=>s.sourceId).join(';'),v.attemptId!);
   v=await this.mutate(actor,id,v.revision,'changeset-opened',current=>({...current,changesetId}));this.lease(actor,hash,lease);
   const xml=C.buildOsmEditDiff(v.request,v.review!.baseline,changesetId),mapping=diffResult(await this.client.request(`/api/0.6/changeset/${changesetId}/upload`,'POST',xml,lease.accessToken),xml);
   v=await this.mutate(actor,id,v.revision,'published',current=>({...current,state:'PUBLISHED',issues:[],publishedObject:this.published(current,mapping),result:JSON.stringify({mapping})}));
   await this.client.request(`/api/0.6/changeset/${changesetId}/close`,'PUT','',lease.accessToken).catch(()=>undefined);return v;
  }catch(e){if(v.state==='PUBLISHED')return v;const rejected=e instanceof OsmApiError&&[400,401,403,409,410,412].includes(e.status)&&!!v.changesetId;
   return this.mutate(actor,id,v.revision,'upload-outcome',current=>({...current,state:rejected?'CHANGES_REQUESTED':'UNCERTAIN',
    issues:[rejected?'OSM rejected these changes. Refresh the review.':'The upload outcome is uncertain. Reconcile the retained changeset before retrying.']}));}
 }
 async reconcile(actor:string,id:string,revision:number,hash:string,lease:OsmLease){this.lease(actor,hash,lease);let v=await this.get(id);
  if(v.revision!==revision||!['PUBLISHING','UNCERTAIN'].includes(v.state)||v.review?.approvalSha256!==hash||!canReconcileUpload(v,actor,lease))throw Error('An authorized curator using the original publishing account must reconcile this upload');
  if(!v.changesetId){const response=z.object({changesets:z.array(z.object({id:z.number().int().positive(),tags:z.record(z.string()).optional()})).max(100)}).parse(JSON.parse(await this.client.request(`/api/0.6/changesets.json?user=${lease.osmUserId}&time=${encodeURIComponent(v.attemptAt!)}&limit=100`)));
   const matches=response.changesets.filter(c=>c.tags?.['rockdev:upload']===v.attemptId);if(matches.length!==1)throw Error('No unique changeset was found. Keep this upload for manual reconciliation.');
   v=await this.mutate(actor,id,v.revision,'changeset-recovered',current=>({...current,changesetId:String(matches[0]!.id)}));}
  const request=C.buildOsmEditDiff(v.request,v.review!.baseline,v.changesetId),mapping=reconcileOsmXml(request,await this.client.request(`/api/0.6/changeset/${v.changesetId}/download`));
  const result=await this.mutate(actor,id,v.revision,'upload-reconciled',current=>({...current,state:'PUBLISHED',issues:[],publishedObject:this.published(current,mapping),result:JSON.stringify({mapping,reconciled:true})}));
  await this.client.request(`/api/0.6/changeset/${v.changesetId}/close`,'PUT','',lease.accessToken).catch(()=>undefined);return result;
 }
}
