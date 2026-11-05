import {createHash} from 'node:crypto';
import {geographyProfile,workingAreaContains} from './geography-profile.js';
import {ScopedFactFeedSchema} from '@topomare/rockdev-contracts';
import {randomUUID} from 'node:crypto';
import {SpatialFactFeedV1Schema,RockdbApiBaseUrlSchema,type ReviewedFactRevisionV1} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../database.js';
import {boundedFactJson} from './reviewed-fact-boundary.js';
import {discoveryDigest,discoveryTransaction,discoveryUuid} from './discovery-support.js';
import {catalogSubject,mergeCatalogFields,type CatalogValues,type CatalogRecordKind} from './catalog-import-model.js';
import {associatePhysicalPlace} from './discovery-place-matching.js';
import {DiscoveryLearningService} from './discovery-learning-service.js';
import {refreshDiscoveryContexts} from './discovery-context-service.js';
import {importedPlacesOffCentre,nameImportedGroups,reconcilePlaceGroups,sourceParentsOutOfStep} from './place-grouping.js';

type Binding={source_id:string;source_subject_id:string;record_id:string;record_kind:CatalogRecordKind;baseline:CatalogValues;sequence:string};
type Native={values:CatalogValues;human:boolean;archived:boolean;tombstoned:boolean};
export class CatalogImportConflictError extends Error {}
const SAME_AREA_METRES=5000,SAME_REGION_METRES=100000,PARENTS_RETRY_MS=600000;
export class CatalogSourceImporter {
  readonly origin:string;
  private parentsRetryAt=0;
  constructor(private readonly pool:DatabasePool,origin:string,private readonly token:string){this.origin=RockdbApiBaseUrlSchema.parse(origin).replace(/\/$/u,'');}
  /** Commit the cursor with its receipts. Resume the same watermark after interruption. */
  async receivePage(){
    const profile=geographyProfile(),scopeRevision=profile?createHash('sha256').update(JSON.stringify(profile.workingArea)).digest('hex'):undefined;
    if(scopeRevision)await this.pool.query('UPDATE rockdev.catalog_import_state SET after_sequence=0,through_sequence=NULL,geography_revision=$1 WHERE singleton AND geography_revision IS DISTINCT FROM $1',[scopeRevision]);
    const state=(await this.pool.query<{after_sequence:string;through_sequence:string|null}>('SELECT * FROM rockdev.catalog_import_state WHERE singleton')).rows[0]!;
    const after=Number(state.after_sequence),through=state.through_sequence===null?undefined:Number(state.through_sequence);
    const query=new URLSearchParams({after:String(after),limit:'25',...(through!==undefined?{through:String(through)}:{})});
    const response=await fetch(`${this.origin}/${profile?'v2':'v1'}/rockdev-projections/source-facts${profile?'':'?'+query}`,{
      ...(profile?{method:'POST',body:JSON.stringify({after,...(through===undefined?{}:{through}),limit:25,scope:profile.workingArea,scopeRevision})}:{}),
      headers:{authorization:`Bearer ${this.token}`,...(profile?{'content-type':'application/json'}:{})},redirect:'error',signal:AbortSignal.timeout(30000)});
    const raw=await boundedFactJson(response,64*1024*1024);
    const scoped=profile?ScopedFactFeedSchema.parse(raw):undefined;
    if(scoped&&scoped.scopeRevision!==scopeRevision)throw Error('catalog_import_scope_mismatch');
    const feed=scoped??SpatialFactFeedV1Schema.parse(raw);
    const hydration=scoped?.hydration??[];
    if(hydration.some(item=>item.sequence>feed.through||item.sourceSystem!=='CLIMBING_INGEST'||item.fact&&(item.fact.visibility==='PRIVATE'||item.fact.revisionId!==item.revisionId||item.fact.observationId!==item.observationId)))throw Error('catalog_import_invalid_hydration');
    if(through!==undefined&&feed.through!==through||feed.nextAfter<after||feed.nextAfter>feed.through||
      feed.hasMore&&(feed.nextAfter<=after||feed.nextAfter>=feed.through)||!feed.hasMore&&feed.nextAfter!==feed.through||
      feed.items.some((item,index)=>item.fact&&(item.fact.visibility==='PRIVATE'||item.fact.revisionId!==item.revisionId||item.fact.observationId!==item.observationId)||item.sourceSystem!=='CLIMBING_INGEST'||item.sequence<=after||item.sequence>feed.nextAfter||index>0&&item.sequence<=feed.items[index-1]!.sequence))throw Error('catalog_import_invalid_cursor');
    return discoveryTransaction(this.pool,async c=>{
      const current=(await c.query('SELECT * FROM rockdev.catalog_import_state WHERE singleton FOR UPDATE')).rows[0];
      if(Number(current.after_sequence)!==after||current.through_sequence!==state.through_sequence)return true;
      const received=[...new Map([...hydration,...feed.items].map(item=>[item.sequence,item])).values()].sort((a,b)=>a.sequence-b.sequence);
      for(const item of received){
        const digest=discoveryDigest(item),old=(await c.query<{source_subject_id:string|null}>('SELECT source_subject_id FROM rockdev.catalog_import_heads WHERE source_id=$1 AND observation_id=$2',[item.sourceId,item.observationId])).rows[0];
        const inserted=await c.query(`INSERT INTO rockdev.catalog_import_receipts(sequence,source_id,observation_id,revision_id,payload,sha256)
          VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(sequence) DO NOTHING`,[item.sequence,item.sourceId,item.observationId,item.revisionId,JSON.stringify(item),digest]);
        if(!inserted.rowCount){const receipt=(await c.query('SELECT sha256,payload FROM rockdev.catalog_import_receipts WHERE sequence=$1',[item.sequence])).rows[0];
          // Visibility is an authorization overlay; it may redact a previously delivered immutable revision.
          if(receipt?.sha256!==digest){const prior=receipt?.payload;
            if(!prior||prior.sourceId!==item.sourceId||prior.observationId!==item.observationId||prior.revisionId!==item.revisionId||prior.receivedAt!==item.receivedAt||prior.fact&&item.fact&&discoveryDigest(prior.fact)!==discoveryDigest(item.fact))throw Error('catalog_import_receipt_mismatch');
          }
        }
        const subject=item.fact?.sourceSubjectId??old?.source_subject_id??null;
        await c.query(`INSERT INTO rockdev.catalog_import_heads(source_id,observation_id,source_subject_id,revision_id,sequence,fact,active)
          VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(source_id,observation_id) DO UPDATE SET source_subject_id=excluded.source_subject_id,
          revision_id=excluded.revision_id,sequence=excluded.sequence,fact=excluded.fact,active=excluded.active WHERE catalog_import_heads.sequence<=excluded.sequence`,
          [item.sourceId,item.observationId,subject,item.revisionId,item.sequence,item.fact?JSON.stringify(item.fact):null,Boolean(item.fact?.operation==='upsert')]);
        for(const id of new Set([subject,old?.source_subject_id].filter((id):id is string=>Boolean(id))))await c.query(`INSERT INTO rockdev.catalog_import_queue(source_id,source_subject_id,sequence)
          VALUES($1,$2,$3) ON CONFLICT(source_id,source_subject_id) DO UPDATE SET sequence=greatest(catalog_import_queue.sequence,excluded.sequence)`,[item.sourceId,id,item.sequence]);
      }
      await c.query(`UPDATE rockdev.catalog_import_state SET after_sequence=$1,through_sequence=$2,last_error=NULL,last_success_at=clock_timestamp() WHERE singleton`,[feed.nextAfter,feed.hasMore?feed.through:null]);
      return feed.hasMore;
    });
  }
  async materialize(limit=32){return discoveryTransaction(this.pool,async c=>{
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:catalog-source-import',0))");
    await c.query("SELECT set_config('rockdev.actor_service','rockdev.catalog-import',true)");
    if((await c.query('SELECT through_sequence FROM rockdev.catalog_import_state WHERE singleton FOR UPDATE')).rows[0]?.through_sequence!==null)return 0;
    const pending=(await c.query<{source_id:string;source_subject_id:string;sequence:string}>(`SELECT * FROM rockdev.catalog_import_queue ORDER BY sequence,source_id,source_subject_id LIMIT $1 FOR UPDATE SKIP LOCKED`,[limit])).rows;
    let regroup=false;
    for(const entry of pending){
      // One subject that cannot be written must not hold back every other subject behind it.
      await c.query('SAVEPOINT import_entry');
      try{
      const rows=(await c.query<{sequence:string;fact:ReviewedFactRevisionV1}>(`SELECT sequence,fact FROM rockdev.catalog_import_heads WHERE source_id=$1 AND source_subject_id=$2 AND active ORDER BY sequence`,[entry.source_id,entry.source_subject_id])).rows;
      const subject=catalogSubject(entry.source_id,entry.source_subject_id,rows.map(row=>({...row,sequence:Number(row.sequence)})));
      let created=false;
      let binding=(await c.query<Binding>('SELECT * FROM rockdev.catalog_source_bindings WHERE source_id=$1 AND source_subject_id=$2 FOR UPDATE',[entry.source_id,entry.source_subject_id])).rows[0];
      const profile=geographyProfile();
      if(profile&&!subject.withdrawn){
        let point=subject.values.location?.coordinates;
        if(!point&&subject.sourceParentId){
          const visited=new Set([entry.source_subject_id]);let parentId:string|null=subject.sourceParentId;
          while(parentId&&!visited.has(parentId)&&visited.size<32){visited.add(parentId);
            const parents=(await c.query<{sequence:string;fact:ReviewedFactRevisionV1}>(`SELECT sequence,fact FROM rockdev.catalog_import_heads WHERE source_id=$1 AND source_subject_id=$2 AND active ORDER BY sequence`,[entry.source_id,parentId])).rows;
            const parent=catalogSubject(entry.source_id,parentId,parents.map(row=>({...row,sequence:Number(row.sequence)})));
            point=parent.values.location?.coordinates;if(point)break;parentId=parent.sourceParentId;
          }
        }
        if(!point&&['REGION','AREA','SECTOR'].includes(subject.kind??'')){
          // Keep coordinate-less parent context only when a located descendant belongs to this workspace.
          const inside=(await c.query(`WITH RECURSIVE descendants(subject) AS (SELECT $2::text UNION
            SELECT h.source_subject_id FROM rockdev.catalog_import_heads h JOIN descendants d ON
              coalesce(h.fact#>>'{value,targetSourceSubjectId}',h.fact#>>'{value,subject,parentSourceSubjectId}')=d.subject
            WHERE h.source_id=$1 AND h.active), shapes AS (
              SELECT ST_SetSRID(ST_GeomFromGeoJSON(h.fact#>'{value,normalized,geometry}'),4326) shape
              FROM rockdev.catalog_import_heads h JOIN descendants d ON h.source_subject_id=d.subject
              WHERE h.source_id=$1 AND h.active AND h.fact->>'field'='spatial_observation'
                AND h.fact#>>'{value,role}' IN ('subject_position','area_reference')
                AND h.fact#>'{value,normalized,geometry}'<>'null'::jsonb)
            SELECT ST_X(ST_PointOnSurface(shape)) x,ST_Y(ST_PointOnSurface(shape)) y FROM shapes
            WHERE rockdev.configured_working_area() IS NULL OR ST_Covers(rockdev.configured_working_area(),shape) LIMIT 1`,[entry.source_id,entry.source_subject_id])).rows[0];
          if(inside)point=[Number(inside.x),Number(inside.y)];
        }
        const status=point?(workingAreaContains(point)?'INSIDE':'OUTSIDE'):'UNLOCATED';
        await c.query(`INSERT INTO rockdev.catalog_import_scope_status(source_id,source_subject_id,profile_revision,status,sequence) VALUES($1,$2,$3,$4,$5)
          ON CONFLICT(source_id,source_subject_id) DO UPDATE SET profile_revision=excluded.profile_revision,status=excluded.status,sequence=excluded.sequence,updated_at=clock_timestamp()`,[entry.source_id,entry.source_subject_id,profile.revision,status,entry.sequence]);
        if(status!=='INSIDE'){
          await c.query('DELETE FROM rockdev.catalog_import_queue WHERE source_id=$1 AND source_subject_id=$2 AND sequence<=$3',[entry.source_id,entry.source_subject_id,entry.sequence]);
          continue;
        }
      }
      if(subject.landmark||subject.withdrawn){
        const done=await this.landmark(c,entry.source_id,entry.source_subject_id,subject);
        if(done){
          await c.query('DELETE FROM rockdev.catalog_import_queue WHERE source_id=$1 AND source_subject_id=$2 AND sequence<=$3',[entry.source_id,entry.source_subject_id,entry.sequence]);
          continue;
        }
      }
      if(!binding&&!subject.withdrawn&&(subject.kind==='AREA'||subject.kind==='REGION')&&await this.joinExisting(c,subject.kind,entry.source_id,entry.source_subject_id,subject.values))created=true;
      else if(!binding&&!subject.withdrawn&&subject.kind){
        await this.create(c,subject.id,subject.kind,subject.values);created=true;
        await c.query(`INSERT INTO rockdev.catalog_source_bindings(source_id,source_subject_id,record_id,record_kind,baseline,scanner_derived,visibility,sequence,source_parent_subject_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[entry.source_id,entry.source_subject_id,subject.id,subject.kind,JSON.stringify(subject.values),subject.scannerDerived,subject.visibility,entry.sequence,subject.sourceParentId]);
        binding={...entry,record_id:subject.id,record_kind:subject.kind,baseline:subject.values};
        await c.query(`INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail) VALUES('rockdev.catalog-import','rockdev.catalog.source.created','rockdev.place',$1,$2)`,[subject.id,JSON.stringify({sourceId:entry.source_id,sourceSubjectId:entry.source_subject_id,sequence:entry.sequence,recordKind:subject.kind})]);
        regroup ||= subject.kind==='BOULDER'&&subject.values.location!==null;
      }
      if(!binding&&!subject.withdrawn&&!subject.kind)await c.query(`INSERT INTO rockdev.catalog_import_conflicts
        (id,source_id,source_subject_id,field,sequence,incoming_value) VALUES($1,$2,$3,'unsupportedSubject',$4,$5) ON CONFLICT DO NOTHING`,
        [randomUUID(),entry.source_id,entry.source_subject_id,entry.sequence,JSON.stringify(rows.map(r=>r.fact.subjectKind))]);
      if(created)await c.query(`INSERT INTO rockdev.catalog_import_queue(source_id,source_subject_id,sequence)
        SELECT source_id,source_subject_id,max(greatest(sequence,$3)) FROM rockdev.catalog_import_heads
        WHERE source_id=$1 AND active AND (fact#>>'{value,targetSourceSubjectId}'=$2 OR fact#>>'{value,subject,parentSourceSubjectId}'=$2)
        GROUP BY source_id,source_subject_id
        ON CONFLICT(source_id,source_subject_id) DO UPDATE SET sequence=greatest(catalog_import_queue.sequence,excluded.sequence)`,[entry.source_id,entry.source_subject_id,entry.sequence]);
      if(binding){
        const current=await this.current(c,binding);
        if(!current.tombstoned){
          if(subject.withdrawn){
            // Local edits, media and child records survive source withdrawal.
            if(!current.human){await this.archive(c,binding);regroup ||= binding.record_kind==='BOULDER';}
            // A withdrawn sector retires at the next grouping, once its boulders have moved.
            regroup ||= binding.record_kind==='SECTOR';
            await c.query('UPDATE rockdev.catalog_source_bindings SET withdrawn_at=coalesce(withdrawn_at,clock_timestamp()),sequence=$3,updated_at=clock_timestamp() WHERE source_id=$1 AND source_subject_id=$2',[entry.source_id,entry.source_subject_id,entry.sequence]);
          }else{
            const merged=mergeCatalogFields(binding.baseline,current.values,subject.values);
            // Automatic grouping reshapes containers. Only a person's edit can disagree with a source.
            const edited=binding.record_kind==='SECTOR'||binding.record_kind==='AREA'||binding.record_kind==='REGION'?
              Boolean((await c.query('SELECT last_human_editor_id FROM rockdev.development_place_containers WHERE id=$1',[binding.record_id])).rows[0]?.last_human_editor_id):true;
            for(const conflict of merged.conflicts.filter(item=>edited||(item.field!=='location'&&item.field!=='footprint')))await c.query(`INSERT INTO rockdev.catalog_import_conflicts(id,source_id,source_subject_id,field,sequence,baseline,local_value,incoming_value)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(source_id,source_subject_id,field,sequence) DO NOTHING`,
              [randomUUID(),entry.source_id,entry.source_subject_id,conflict.field,entry.sequence,JSON.stringify(conflict.baseline),JSON.stringify(conflict.local),JSON.stringify(conflict.incoming)]);
            if(subject.kind!==binding.record_kind||subject.conflictingClaims.length)await c.query(`INSERT INTO rockdev.catalog_import_conflicts(id,source_id,source_subject_id,field,sequence,local_value,incoming_value)
              VALUES($1,$2,$3,'sourceClaims',$4,$5,$6) ON CONFLICT DO NOTHING`,[randomUUID(),entry.source_id,entry.source_subject_id,entry.sequence,JSON.stringify({kind:binding.record_kind}),JSON.stringify({kind:subject.kind,fields:subject.conflictingClaims})]);
            if(discoveryDigest(current.values)!==discoveryDigest(merged.values)||current.archived){await this.write(c,binding,merged.values);regroup ||= binding.record_kind==='BOULDER';}
            await c.query(`UPDATE rockdev.catalog_source_bindings SET baseline=$3,scanner_derived=catalog_source_bindings.scanner_derived OR $4,visibility=$5,sequence=$6,source_parent_subject_id=$7,withdrawn_at=NULL,updated_at=clock_timestamp()
              WHERE source_id=$1 AND source_subject_id=$2`,[entry.source_id,entry.source_subject_id,JSON.stringify(merged.baseline),subject.scannerDerived,subject.visibility,entry.sequence,subject.sourceParentId]);
            // A place with only a point still needs a shape to reach the map and be grouped.
            if(binding.record_kind==='SECTOR'||binding.record_kind==='AREA'||binding.record_kind==='REGION'){
              const shaped=await c.query(`UPDATE rockdev.development_place_containers SET footprint=ST_Buffer(label_point::geography,25)::geometry,
                footprint_mode='PROVISIONAL',geometry_revision=geometry_revision+1,aggregate_revision=aggregate_revision+1
                WHERE id=$1 AND footprint IS NULL AND label_point IS NOT NULL`,[binding.record_id]);
              regroup ||= Boolean(shaped.rowCount);
            }
            // A source parent is where automatic grouping starts: it keeps the source's
            // name on the group while distance decides what belongs together afterwards.
            // A region arriving after its areas still gathers them.
            if(binding.record_kind==='REGION'){
              const adopted=await c.query(`UPDATE rockdev.development_place_containers child SET parent_id=$3,depth=1,aggregate_revision=child.aggregate_revision+1,geometry_revision=child.geometry_revision+1
                FROM rockdev.catalog_source_bindings area WHERE area.source_id=$1 AND area.source_parent_subject_id=$2 AND area.record_kind='AREA' AND child.id=area.record_id
                  AND child.parent_id IS DISTINCT FROM $3::uuid AND (child.parent_id IS NULL OR EXISTS(SELECT 1 FROM rockdev.development_place_containers current
                    WHERE current.id=child.parent_id AND current.source_kind<>'CATALOG' AND current.grouping_mode='AUTOMATIC'))`,[entry.source_id,entry.source_subject_id,binding.record_id]);
              regroup ||= Boolean(adopted.rowCount);
            }
            if((binding.record_kind==='BOULDER'||binding.record_kind==='SECTOR'||binding.record_kind==='AREA')&&subject.sourceParentId){
              const parent=await this.sourceParent(c,entry.source_id,subject.sourceParentId);
              // The source parent can arrive after grouping chose an automatic one. It
              // replaces that, never a person's edit or another imported parent.
              const replaceable=(column:string)=>`(${column} IS NULL OR EXISTS(SELECT 1 FROM rockdev.development_place_containers current
                WHERE current.id=${column} AND current.source_kind<>'CATALOG' AND current.grouping_mode='AUTOMATIC'))`;
              if(binding.record_kind==='BOULDER'&&parent?.record_kind==='SECTOR'){
                // Imported sectors never merge, so a boulder in another one is there because
                // an earlier source statement said so, and this later one replaces it.
                const moved=await c.query(`UPDATE rockdev.boulders boulder SET parent_place_id=$2,aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1
                  WHERE boulder.id=$1 AND boulder.parent_place_id IS DISTINCT FROM $2::uuid AND boulder.last_human_editor_id IS NULL
                    AND (${replaceable('boulder.parent_place_id')} OR EXISTS(SELECT 1 FROM rockdev.development_place_containers current
                      WHERE current.id=boulder.parent_place_id AND current.source_kind='CATALOG'))`,[binding.record_id,parent.record_id]);
                regroup ||= Boolean(moved.rowCount);
              }
              if(binding.record_kind==='SECTOR'&&parent?.record_kind==='AREA'||binding.record_kind==='AREA'&&parent?.record_kind==='REGION'){
                const moved=await c.query(`UPDATE rockdev.development_place_containers child SET parent_id=$2,
                  depth=(SELECT depth+1 FROM rockdev.development_place_containers WHERE id=$2),aggregate_revision=child.aggregate_revision+1,geometry_revision=child.geometry_revision+1
                  WHERE child.id=$1 AND child.parent_id IS DISTINCT FROM $2::uuid AND ${replaceable('child.parent_id')}`,[binding.record_id,parent.record_id]);
                regroup ||= Boolean(moved.rowCount);
              }
            }
            if(binding.record_kind==='PROBLEM'&&subject.sourceParentId){
              const parent=await this.sourceParent(c,entry.source_id,subject.sourceParentId);
              // Editing metadata does not override its source parent. Attaching
              // to a real drawing does: that ordinary photo owns the parent now.
              if(parent&&parent.record_kind!=='PROBLEM')await c.query(`UPDATE rockdev.undrawn_problems
                SET boulder_id=$2,container_place_id=$3,revision=revision+1,updated_at=clock_timestamp()
                WHERE id=$1 AND drawing_document_id IS NULL
                  AND (boulder_id IS DISTINCT FROM $2::uuid OR container_place_id IS DISTINCT FROM $3::uuid)`,
                [binding.record_id,parent.record_kind==='BOULDER'?parent.record_id:null,parent.record_kind==='BOULDER'?null:parent.record_id]);
            }
          }
          if(binding.record_kind==='BOULDER')await this.evidence(c,binding,subject,Number(entry.sequence));
        }
      }
      await c.query('DELETE FROM rockdev.catalog_import_queue WHERE source_id=$1 AND source_subject_id=$2 AND sequence<=$3',[entry.source_id,entry.source_subject_id,entry.sequence]);
      await c.query('RELEASE SAVEPOINT import_entry');
      }catch(error){
        await c.query('ROLLBACK TO SAVEPOINT import_entry');
        await c.query(`INSERT INTO rockdev.catalog_import_conflicts(id,source_id,source_subject_id,field,sequence,incoming_value)
          VALUES($1,$2,$3,'importFailure',$4,$5) ON CONFLICT DO NOTHING`,[randomUUID(),entry.source_id,entry.source_subject_id,entry.sequence,JSON.stringify({message:error instanceof Error?error.message:'import_failed'})]);
        await c.query('DELETE FROM rockdev.catalog_import_queue WHERE source_id=$1 AND source_subject_id=$2 AND sequence<=$3',[entry.source_id,entry.source_subject_id,entry.sequence]);
      }
    }
    // A source can state a new parent without moving any boulder. If grouping can't carry
    // that out, try again later rather than regrouping on every pass.
    const stepping=!regroup&&Date.now()>=this.parentsRetryAt&&(await sourceParentsOutOfStep(c)||await importedPlacesOffCentre(c));
    if(regroup||stepping)await reconcilePlaceGroups(c,null,randomUUID());
    if(stepping&&(await sourceParentsOutOfStep(c)||await importedPlacesOffCentre(c)))this.parentsRetryAt=Date.now()+PARENTS_RETRY_MS;
    await nameImportedGroups(c);
    return pending.length;
  });}
  /** A landmark is listed under the place it belongs to, and never becomes a climbing place. */
  private async landmark(c:PoolClient,sourceId:string,subjectId:string,subject:ReturnType<typeof catalogSubject>){
    if(subject.withdrawn)return Boolean((await c.query(`UPDATE rockdev.catalog_source_landmarks SET withdrawn_at=coalesce(withdrawn_at,clock_timestamp()),updated_at=clock_timestamp()
      WHERE source_id=$1 AND source_subject_id=$2 RETURNING id`,[sourceId,subjectId])).rowCount);
    const parent=subject.sourceParentId?await this.sourceParent(c,sourceId,subject.sourceParentId):undefined;
    await c.query(`INSERT INTO rockdev.catalog_source_landmarks(id,source_id,source_subject_id,name,description,location,parent_record_id,sequence)
      VALUES($1,$2,$3,$4,$5,CASE WHEN $6::text IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON($6::text),4326) END,$7,(SELECT coalesce(max(sequence),0) FROM rockdev.catalog_import_heads WHERE source_id=$2 AND source_subject_id=$3))
      ON CONFLICT(source_id,source_subject_id) DO UPDATE SET name=excluded.name,description=excluded.description,location=excluded.location,
        parent_record_id=excluded.parent_record_id,sequence=excluded.sequence,withdrawn_at=NULL,updated_at=clock_timestamp()`,
      [subject.id,sourceId,subjectId,subject.values.name,subject.values.description,subject.values.location?JSON.stringify(subject.values.location):null,parent&&parent.record_kind!=='PROBLEM'?parent.record_id:null]);
    return true;
  }
  /** Another source already stated this area or region: share its place. */
  private async joinExisting(c:PoolClient,kind:'AREA'|'REGION',sourceId:string,subjectId:string,v:CatalogValues){
    const existing=(await c.query<{record_id:string}>(`SELECT binding.record_id FROM rockdev.catalog_source_bindings binding
      JOIN rockdev.development_place_containers place ON place.id=binding.record_id
      WHERE binding.record_kind=$5 AND binding.source_id<>$1 AND binding.withdrawn_at IS NULL AND place.tombstoned_at IS NULL AND lower(place.name)=lower($2)
        AND ($3::jsonb IS NULL OR place.label_point IS NULL OR ST_DWithin(place.label_point::geography,ST_SetSRID(ST_GeomFromGeoJSON($3),4326)::geography,$4))
      ORDER BY binding.updated_at,binding.record_id LIMIT 1`,[sourceId,v.name,v.location?JSON.stringify(v.location):null,kind==='AREA'?SAME_AREA_METRES:SAME_REGION_METRES,kind])).rows[0];
    if(!existing)return false;
    await c.query(`INSERT INTO rockdev.catalog_area_aliases(source_id,source_subject_id,record_id) VALUES($1,$2,$3)
      ON CONFLICT(source_id,source_subject_id) DO UPDATE SET record_id=excluded.record_id`,[sourceId,subjectId,existing.record_id]);
    return true;
  }
  private async sourceParent(c:PoolClient,sourceId:string,subjectId:string):Promise<Binding|undefined>{
    // A shared place comes first: an area that joined another keeps its old, withdrawn binding.
    const alias=(await c.query<{record_id:string;kind:'AREA'|'REGION'}>(`SELECT alias.record_id,place.kind FROM rockdev.catalog_area_aliases alias
      JOIN rockdev.development_place_containers place ON place.id=alias.record_id WHERE alias.source_id=$1 AND alias.source_subject_id=$2`,[sourceId,subjectId])).rows[0];
    if(alias)return {source_id:sourceId,source_subject_id:subjectId,record_id:alias.record_id,record_kind:alias.kind,baseline:{} as CatalogValues,sequence:'0'};
    return (await c.query<Binding>('SELECT * FROM rockdev.catalog_source_bindings WHERE source_id=$1 AND source_subject_id=$2',[sourceId,subjectId])).rows[0];
  }
  private async create(c:PoolClient,id:string,kind:CatalogRecordKind,v:CatalogValues){
    if(kind==='BOULDER')await c.query(`INSERT INTO rockdev.boulders(id,site_id,name,notes,created_by,source_kind,place_epoch,location,position_source,
      aggregate_revision,geometry_revision,creation_origin,standalone_lifecycle,feature_kind,membership_mode)
      VALUES($1,NULL,$2,$3,NULL,'DIRECT',2,CASE WHEN $4::jsonb IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON($4),4326) END,
       CASE WHEN $4::jsonb IS NULL THEN NULL ELSE 'CATALOG' END,1,1,'CATALOG','DEVELOPMENT_ADVANCED','BOULDER','AUTOMATIC')`,[id,v.name,v.description,v.location?JSON.stringify(v.location):null]);
    else if(kind==='PROBLEM')await c.query('INSERT INTO rockdev.undrawn_problems(id,name,description,grade) VALUES($1,$2,$3,$4)',[id,v.name,v.description,v.grade]);
    else await c.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,notes,lifecycle,label_point,footprint,footprint_mode,source_kind,created_by,grouping_mode)
      VALUES($1,$2,NULL,0,$3,$4,'DEVELOPMENT_ADVANCED',ST_SetSRID(ST_GeomFromGeoJSON($5),4326),
       ST_SetSRID(ST_GeomFromGeoJSON($6),4326),'AUTOMATIC','CATALOG',NULL,'AUTOMATIC')`,[id,kind,v.name,v.description,v.location?JSON.stringify(v.location):null,v.footprint?JSON.stringify(v.footprint):null]);
  }
  private async current(c:PoolClient,b:Binding):Promise<Native>{
    if(b.record_kind==='PROBLEM'){
      const r=(await c.query('SELECT * FROM rockdev.undrawn_problems WHERE id=$1 FOR UPDATE',[b.record_id])).rows[0]!;
      if(r.drawing_document_id){const line=(await c.query('SELECT * FROM rockdev.topo_lines WHERE id=$1 FOR UPDATE',[b.record_id])).rows[0];
        return {values:{...b.baseline,name:line.problem_name??r.name,description:line.description??'',grade:line.grade_value},human:true,archived:Boolean(line.archived_at),tombstoned:false};}
      return {values:{...b.baseline,name:r.name,description:r.description,grade:r.grade},human:Boolean(r.local_edit_at),archived:Boolean(r.archived_at),tombstoned:false};
    }
    const boulder=b.record_kind==='BOULDER';
    const point=boulder?'location':'label_point';
    const r=(await c.query(`SELECT *,CASE WHEN ${point} IS NULL THEN NULL ELSE jsonb_build_object('type','Point',
      'coordinates',jsonb_build_array(ST_X(${point}),ST_Y(${point}))) END point ${boulder?'':',ST_AsGeoJSON(footprint,15)::jsonb shape'}
      FROM rockdev.${boulder?'boulders':'development_place_containers'} WHERE id=$1 FOR UPDATE`,[b.record_id])).rows[0]!;
    const dependents=boulder?(await c.query(`SELECT EXISTS(SELECT 1 FROM rockdev.photo_submissions WHERE boulder_id=$1) OR EXISTS(SELECT 1 FROM rockdev.undrawn_problems WHERE boulder_id=$1 AND archived_at IS NULL) found`,[b.record_id])).rows[0].found:
      (await c.query(`SELECT EXISTS(SELECT 1 FROM rockdev.boulders WHERE parent_place_id=$1 AND tombstoned_at IS NULL) OR EXISTS(SELECT 1 FROM rockdev.development_place_containers WHERE parent_id=$1 AND tombstoned_at IS NULL) found`,[b.record_id])).rows[0].found;
    return {values:{...b.baseline,name:r.name,description:r.notes??'',location:r.point,footprint:boulder?b.baseline.footprint:r.shape},human:Boolean(r.last_human_editor_id||dependents),archived:Boolean(boulder?r.archived_at:r.catalog_archived_at),tombstoned:Boolean(r.tombstoned_at)};
  }
  private async write(c:PoolClient,b:Binding,v:CatalogValues){
    if(b.record_kind==='PROBLEM'){
      await c.query(`UPDATE rockdev.topo_lines SET problem_name=$2,description=$3,grade_value=$4,
        grade_system=CASE WHEN $4::text IS NULL THEN NULL ELSE 'Font' END,metadata_revision=metadata_revision+1 WHERE id=$1`,[b.record_id,v.name,v.description,v.grade]);
      await c.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload) SELECT 'drawing.revision.reconcile',line.drawing_document_id,
        jsonb_build_object('drawingDocumentId',line.drawing_document_id,'requestedBy',line.created_by,'reason','METADATA_CHANGED',
          'idempotencyKey','drawing-revision:'||line.drawing_document_id::text||':catalog:'||line.id::text||':'||line.metadata_revision::text)
        FROM rockdev.topo_lines line WHERE line.id=$1 AND NOT EXISTS(SELECT 1 FROM rockdev.topo_editor_leases lease
          WHERE lease.drawing_document_id=line.drawing_document_id AND lease.released_at IS NULL)
        AND NOT EXISTS(SELECT 1 FROM rockdev.outbox pending WHERE pending.topic='drawing.revision.reconcile' AND pending.aggregate_id=line.drawing_document_id AND pending.delivered_at IS NULL)`,[b.record_id]);
      await c.query('UPDATE rockdev.undrawn_problems SET name=$2,description=$3,grade=$4,revision=revision+1,updated_at=clock_timestamp(),archived_at=CASE WHEN local_edit_at IS NULL THEN NULL ELSE archived_at END WHERE id=$1',[b.record_id,v.name,v.description,v.grade]);return;}
    if(b.record_kind==='BOULDER')await c.query(`UPDATE rockdev.boulders SET name=$2,notes=$3,location=ST_SetSRID(ST_GeomFromGeoJSON($4),4326),
      position_source=CASE WHEN $4::jsonb IS NULL THEN NULL WHEN ST_AsGeoJSON(location)::jsonb IS NOT DISTINCT FROM $4::jsonb THEN position_source ELSE 'CATALOG' END,
      geometry_revision=geometry_revision+CASE WHEN ST_AsGeoJSON(location)::jsonb IS DISTINCT FROM $4::jsonb THEN 1 ELSE 0 END,aggregate_revision=aggregate_revision+1,
      archived_at=CASE WHEN archived_service='rockdev.catalog-import' THEN NULL ELSE archived_at END,
      archive_reason=CASE WHEN archived_service='rockdev.catalog-import' THEN NULL ELSE archive_reason END,archived_service=NULL WHERE id=$1`,[b.record_id,v.name,v.description,v.location?JSON.stringify(v.location):null]);
    // A source can move a place outside the shape grouping gave it. Its point must stay inside its shape,
    // so an automatic shape follows the point, while a shape a person drew keeps the point it already has.
    else await c.query(`WITH incoming AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($4),4326) point,ST_SetSRID(ST_GeomFromGeoJSON($5),4326) shape)
      UPDATE rockdev.development_place_containers place SET name=$2,notes=$3,
      label_point=CASE WHEN incoming.point IS NULL OR incoming.shape IS NULL OR ST_Covers(incoming.shape,incoming.point) OR place.last_human_editor_id IS NULL THEN incoming.point ELSE place.label_point END,
      footprint=CASE WHEN incoming.point IS NULL OR incoming.shape IS NULL OR ST_Covers(incoming.shape,incoming.point) OR place.last_human_editor_id IS NOT NULL THEN incoming.shape
        ELSE ST_Buffer(incoming.point::geography,25)::geometry END,
      footprint_mode=CASE WHEN incoming.point IS NULL OR incoming.shape IS NULL OR ST_Covers(incoming.shape,incoming.point) OR place.last_human_editor_id IS NOT NULL THEN place.footprint_mode ELSE 'PROVISIONAL' END,
      geometry_revision=geometry_revision+1,aggregate_revision=aggregate_revision+1,lifecycle=CASE WHEN catalog_archived_at IS NOT NULL THEN 'DEVELOPMENT_ADVANCED'::rockdev.place_lifecycle ELSE lifecycle END,catalog_archived_at=NULL FROM incoming WHERE place.id=$1`,[b.record_id,v.name,v.description,v.location?JSON.stringify(v.location):null,v.footprint?JSON.stringify(v.footprint):null]);
  }
  private async archive(c:PoolClient,b:Binding){
    if(b.record_kind==='PROBLEM')await c.query('UPDATE rockdev.undrawn_problems SET archived_at=coalesce(archived_at,clock_timestamp()),revision=revision+1 WHERE id=$1',[b.record_id]);
    else if(b.record_kind==='BOULDER')await c.query(`UPDATE rockdev.boulders SET archived_at=clock_timestamp(),archived_service='rockdev.catalog-import',archive_reason='Source evidence withdrawn',aggregate_revision=aggregate_revision+1 WHERE id=$1 AND archived_at IS NULL`,[b.record_id]);
    else await c.query("UPDATE rockdev.development_place_containers SET lifecycle='ARCHIVED',catalog_archived_at=clock_timestamp(),aggregate_revision=aggregate_revision+1 WHERE id=$1 AND catalog_archived_at IS NULL",[b.record_id]);
  }
  private async evidence(c:PoolClient,b:Binding,subject:ReturnType<typeof catalogSubject>,sequence:number){
    const current=(await c.query(`SELECT ST_Equals(location,ST_SetSRID(ST_GeomFromGeoJSON($2),4326)) location_matches,
      standalone_lifecycle lifecycle,archived_at FROM rockdev.boulders WHERE id=$1`,
      [b.record_id,subject.evidence?JSON.stringify(subject.evidence.location):null])).rows[0]!;
    const lineage=(await c.query('SELECT scanner_derived FROM rockdev.catalog_source_bindings WHERE record_id=$1',[b.record_id])).rows[0];
    const eligible=Boolean(!lineage?.scanner_derived&&subject.evidence&&!subject.withdrawn&&!current.archived_at&&current.lifecycle!=='BUSTED'&&current.location_matches);
    const withdrawn=await c.query(`INSERT INTO rockdev.catalog_source_observation_withdrawals(observation_id,sequence,reason)
      SELECT id,$2,'Source observation superseded or withdrawn' FROM rockdev.discovery_observations
      WHERE method='CATALOG_SOURCE' AND observation->>'placeId'=$1 AND (NOT $3 OR observation->>'sourceRevisionId'<>$4)
      ON CONFLICT DO NOTHING`,[b.record_id,sequence,eligible,subject.evidence?.revisionId??null]);
    if(eligible&&subject.evidence){
      await associatePhysicalPlace(c,b.record_id);
      let object=(await c.query<{id:string}>(`SELECT object_id id FROM rockdev.discovery_reviewed_objects WHERE place_id=$1 AND place_kind='BOULDER'
        UNION SELECT object_id FROM rockdev.discovery_boulder_links WHERE boulder_id=$1 UNION SELECT object_id FROM rockdev.discovery_place_matches m WHERE boulder_id=$1 AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_place_match_retirements r WHERE r.object_id=m.object_id) UNION SELECT id FROM rockdev.discovery_objects WHERE boulder_id=$1 LIMIT 1`,[b.record_id])).rows[0]?.id;
      if(!object){object=discoveryUuid(`physical-place:${b.record_id}`);await c.query(`INSERT INTO rockdev.discovery_objects(id,boulder_id,initial_kind,location,footprint)
        SELECT $1,id,feature_kind,location,ST_Buffer(location::geography,2)::geometry FROM rockdev.boulders WHERE id=$2 ON CONFLICT DO NOTHING`,[object,b.record_id]);}
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`discovery-observation:${object}`]);
      const truth=(await c.query('SELECT method FROM rockdev.discovery_effective_observations WHERE object_id=$1',[object])).rows[0];
      if(!truth||truth.method==='CATALOG_SOURCE'){
        const id=discoveryUuid(`catalog-presence:${b.record_id}:${subject.evidence.revisionId}:${object}`);
        const expectedRevision=Number((await c.query('SELECT coalesce(max(revision),0) revision FROM rockdev.discovery_observations WHERE object_id=$1',[object])).rows[0].revision);
        const observation={expectedRevision,observedAt:new Date().toISOString(),requestId:id,objectId:object,placeId:b.record_id,method:'CATALOG_SOURCE',presence:'PRESENT',kind:'BOULDER',location:subject.evidence.location,
          sourceId:b.source_id,sourceSubjectId:b.source_subject_id,sourceRevisionId:subject.evidence.revisionId,citation:subject.evidence.citation,approval:subject.evidence.approval};
        await c.query(`INSERT INTO rockdev.discovery_observations(id,object_id,revision,actor_service,request_sha256,observation,presence,method,observed_at)
          SELECT $1,$2,coalesce(max(revision),0)+1,'rockdev.catalog-import',$3,$4,'PRESENT','CATALOG_SOURCE',clock_timestamp() FROM rockdev.discovery_observations WHERE object_id=$2 ON CONFLICT(id) DO NOTHING`,[id,object,discoveryDigest(observation),JSON.stringify(observation)]);
        await refreshDiscoveryContexts(c,{objectIds:[object]});
      }
    }
    if(withdrawn.rowCount)await new DiscoveryLearningService(this.pool).invalidateStale(c,'Catalog source evidence changed');
  }
  async resolve(actor:string,id:string,choice:'LOCAL'|'INCOMING',expectedLocalSha256:string){
    return discoveryTransaction(this.pool,async c=>{
      const conflict=(await c.query(`SELECT conflict.*,binding.record_id,binding.record_kind,binding.baseline source_baseline
        FROM rockdev.catalog_import_conflicts conflict JOIN rockdev.catalog_source_bindings binding USING(source_id,source_subject_id)
        WHERE conflict.id=$1 FOR UPDATE OF binding`,[id])).rows[0];
      if(!conflict)throw new CatalogImportConflictError('Source conflict unavailable');
      const previous=(await c.query('SELECT choice FROM rockdev.catalog_import_resolutions WHERE conflict_id=$1',[id])).rows[0];
      if(previous){if(previous.choice!==choice)throw new CatalogImportConflictError('Source conflict was already resolved');return {resolved:true};}
      const binding:Binding={...conflict,baseline:conflict.source_baseline};
      const current=await this.current(c,binding),field=conflict.field as keyof CatalogValues;
      if(!Object.hasOwn(current.values,field)&&choice!=='LOCAL')throw new CatalogImportConflictError('Review this source claim before changing its record type');
      const value=Object.hasOwn(current.values,field)?current.values[field]:null;
      if(discoveryDigest(value)!==expectedLocalSha256)throw new CatalogImportConflictError('The local value changed; reload before resolving');
      if(choice==='INCOMING'){
        if(discoveryDigest(binding.baseline[field])!==discoveryDigest(conflict.incoming_value))throw new CatalogImportConflictError('The source changed again; review the newest conflict');
        await c.query("SELECT set_config('rockdev.human_actor_id',$1,true)",[actor]);
        await this.write(c,binding,{...current.values,[field]:conflict.incoming_value});
        if(binding.record_kind==='PROBLEM')await c.query('UPDATE rockdev.undrawn_problems SET local_edit_at=clock_timestamp(),last_editor_id=$2 WHERE id=$1',[binding.record_id,actor]);
        if(binding.record_kind==='BOULDER')await reconcilePlaceGroups(c,actor,randomUUID());
      }
      await c.query('INSERT INTO rockdev.catalog_import_resolutions(conflict_id,actor_user_id,choice) VALUES($1,$2,$3)',[id,actor,choice]);
      await c.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.catalog.conflict.resolved','rockdev.place',$2,$3)`,[actor,binding.record_id,JSON.stringify({conflictId:id,choice,field})]);
      return {resolved:true};
    });
  }
  async source(recordId:string){
    const c=await this.pool.connect();try{
      const binding=(await c.query<Binding>('SELECT * FROM rockdev.catalog_source_bindings WHERE record_id=$1',[recordId])).rows[0];
      if(!binding)return null;
      const current=await this.current(c,binding);
      const conflicts=(await c.query(`SELECT c.* FROM rockdev.catalog_import_conflicts c WHERE source_id=$1 AND source_subject_id=$2
        AND NOT EXISTS(SELECT 1 FROM rockdev.catalog_import_resolutions r WHERE r.conflict_id=c.id) ORDER BY sequence DESC,id LIMIT 100`,[binding.source_id,binding.source_subject_id])).rows;
      const claims=(await c.query<{fact:ReviewedFactRevisionV1}>(`SELECT fact FROM rockdev.catalog_import_heads
        WHERE source_id=$1 AND source_subject_id=$2 AND active ORDER BY sequence DESC LIMIT 100`,[binding.source_id,binding.source_subject_id])).rows.map(row=>({
          revisionId:row.fact.revisionId,field:row.fact.field,value:row.fact.value,uncertain:row.fact.uncertain,
          citation:{pageNumber:row.fact.citation.pageNumber,sourceText:row.fact.citation.sourceText?.slice(0,2000)??null},
        }));
      return {binding,claims,conflicts:conflicts.map(conflict=>({...conflict,currentValue:current.values[conflict.field as keyof CatalogValues]??null,
        expectedLocalSha256:discoveryDigest(current.values[conflict.field as keyof CatalogValues]??null)}))};
    }finally{c.release();}
  }
  async tick(){
    try{
      for(let n=0;n<8;n++)if(!await this.receivePage())break;
      const count=await this.materialize();
      await this.pool.query('UPDATE rockdev.catalog_import_state SET last_error=NULL,last_success_at=clock_timestamp() WHERE singleton');return count;
    }catch(error){
      // Do not persist HTTP headers, provider response bodies or credentials.
      await this.pool.query("UPDATE rockdev.catalog_import_state SET last_error='Source sync failed; inspect the service log and retry' WHERE singleton").catch(()=>undefined);
      throw error;
    }
  }
}
/** Tells RockDB which region each imported area is in, and which areas are one place. */
export async function sourceAreaPlaces(pool:DatabasePool){
  const rows=(await pool.query<{source_id:string;source_subject_id:string;region_id:string|null;region_name:string|null;geometry:unknown;extent:unknown;
    same_source:string|null;same_subject:string|null}>(`
    WITH areas AS (
      SELECT source_id,source_subject_id,record_id,NULL::uuid same_source,NULL::text same_subject FROM rockdev.catalog_source_bindings WHERE record_kind='AREA' AND withdrawn_at IS NULL
      UNION ALL SELECT alias.source_id,alias.source_subject_id,alias.record_id,primary_area.source_id,primary_area.source_subject_id
        FROM rockdev.catalog_area_aliases alias JOIN rockdev.catalog_source_bindings primary_area ON primary_area.record_id=alias.record_id)
    SELECT area.source_id,area.source_subject_id,region.id region_id,region.name region_name,ST_AsGeoJSON(region.label_point)::jsonb geometry,ST_AsGeoJSON(region.footprint)::jsonb extent,
      area.same_source,area.same_subject
    FROM areas area JOIN rockdev.development_place_containers place ON place.id=area.record_id AND place.kind='AREA' AND place.tombstoned_at IS NULL
    LEFT JOIN rockdev.development_place_containers region ON region.id=place.parent_id AND region.kind='REGION' AND region.tombstoned_at IS NULL
    ORDER BY area.source_id,area.source_subject_id`)).rows;
  return rows.map(row=>({sourceId:row.source_id,sourceSubjectId:row.source_subject_id,
    region:row.region_id?{id:row.region_id,name:row.region_name!,geometry:row.geometry??null,extent:row.extent??null}:null,
    sameAs:row.same_source?{sourceId:row.same_source,sourceSubjectId:row.same_subject!}:null}));
}
export async function publishSourceAreaPlaces(pool:DatabasePool,origin:string,token:string,rockdevSourceId:string,previous:{digest?:string}){
  const items=await sourceAreaPlaces(pool),digest=createHash('sha256').update(JSON.stringify(items)).digest('hex');
  if(digest===previous.digest)return false;
  const response=await fetch(`${origin.replace(/\/$/u,'')}/v1/rockdev-projections/source-area-places`,{method:'PUT',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},
    body:JSON.stringify({schemaVersion:1,contract:'rockdev.source-area-places.v1',rockdevSourceId,items})});
  if(!response.ok)throw new Error(`Source area places refused: ${response.status}`);
  previous.digest=digest;
  return true;
}
export function startSourceAreaPlaces(pool:DatabasePool,origin:string,token:string,onError:(error:unknown)=>void){
  const previous:{digest?:string}={};let pending:Promise<unknown>|undefined,stopped=false;
  const run=()=>{if(!pending&&!stopped)pending=(async()=>{
    const identity=(await pool.query<{source_id:string}>('SELECT source_id FROM rockdev.fact_producer_identity WHERE singleton')).rows[0];
    if(identity)await publishSourceAreaPlaces(pool,origin,token,identity.source_id,previous);
  })().catch(onError).finally(()=>{pending=undefined;});};
  const timer=setInterval(run,60000);timer.unref();run();
  return async()=>{stopped=true;clearInterval(timer);await pending;};
}
export function startCatalogSourceImports(importer:CatalogSourceImporter,onError:(error:unknown)=>void){
  let pending:Promise<unknown>|undefined,stopped=false;
  const run=()=>{if(!pending&&!stopped)pending=importer.tick().catch(onError).finally(()=>{pending=undefined;});};
  const timer=setInterval(run,15000);timer.unref();run();
  return async()=>{stopped=true;clearInterval(timer);await pending;};
}
