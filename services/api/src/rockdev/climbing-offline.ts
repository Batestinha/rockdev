import {AsyncLocalStorage} from 'node:async_hooks';
import {ClimbingClient,ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import {fieldValue} from '@topomare/rockexplorer/climbing/fields';
import type {DatabasePool} from '../database.js';
import {climbingActorCredential} from './climbing-actor.js';
import {ClimbingEditorFields} from './climbing-editor-fields.js';
import type {FieldTarget} from './collaboration-service.js';

type Snapshot=Awaited<ReturnType<ClimbingClient['editorWorkspace']>>&{
  fieldRevisions:(FieldTarget&{revision:number})[];nativeLineIds:string[];
  nativeProblems:Map<string,ClimbingRecord>;undrawnProblems:Awaited<ReturnType<ClimbingClient['editorWorkspace']>>['problems'];
};
/** A workspace retains one authorized owner snapshot and its exact field bases.
 * Native identifiers locate drawings; they never supply climbing values. */
export class ClimbingOffline{
  private readonly context=new AsyncLocalStorage<Snapshot>();
  constructor(private readonly pool:DatabasePool,private readonly owner:ClimbingClient){}
  current(){return this.context.getStore();}
  async run<T>(actor:string,work:()=>Promise<T>):Promise<T>{
    const snapshot=await this.owner.editorWorkspace(climbingActorCredential(actor));
    const problems=new Map(snapshot.problems.map(({record})=>[record.id,record]));
    const lines=(await this.pool.query<{id:string;canonical_problem_id:string}>(`
      SELECT line.id,line.canonical_problem_id FROM rockdev.topo_lines line
      JOIN rockdev.drawing_documents drawing ON drawing.id=line.drawing_document_id
      JOIN rockdev.protected_photos photo ON photo.id=drawing.photo_id
      WHERE canonical_problem_id=ANY($1::text[]) AND line.state='ACTIVE' AND photo.deleted_at IS NULL
      ORDER BY line.id LIMIT 50001`,[[...problems.keys()]])).rows;
    if(lines.length>50_000)throw new ClimbingTransportError(413,'workspace_too_large');
    const fields=new ClimbingEditorFields(this.owner),entries:{target:FieldTarget;record:ClimbingRecord;value:unknown}[]=[];
    const add=(record:ClimbingRecord,id:string,keys:string[])=>{
      for(const fieldKey of keys){const target:FieldTarget={recordKind:record.kind==='PROBLEM'?'PROBLEM':'PLACE',recordId:id,fieldKey};
        entries.push({target,record,value:fieldValue(record,fields.target(target))});}
    };
    for(const place of snapshot.places)add(place.record,place.placeId,['NAME',
      ...(['AREA','SECTOR','BOULDER'].includes(place.kind)?['CHARACTERISTIC_TIDE_DEPENDENT']:[])]);
    for(const line of lines)add(problems.get(line.canonical_problem_id)!,line.id,
      ['PROBLEM_NAME','GRADE_VALUE','DESCRIPTION','CHARACTERISTIC_LANDING','CHARACTERISTIC_HIGHBALL','CHARACTERISTIC_TIDE_DEPENDENT']);
    const drawn=new Set(lines.map(line=>line.canonical_problem_id)),undrawnProblems=snapshot.problems.filter(({record})=>!drawn.has(record.id));
    for(const {record} of undrawnProblems)add(record,record.id,['PROBLEM_NAME','GRADE_VALUE','DESCRIPTION']);
    entries.sort((a,b)=>canonicalValue(a.target).localeCompare(canonicalValue(b.target)));
    const fieldRevisions:Snapshot['fieldRevisions']=[];
    // Row locks serialize with the existing collaboration revision protocol.
    // Bounded transactions avoid holding the entire national workspace locked.
    for(let offset=0;offset<entries.length;offset+=500){
      const batch=entries.slice(offset,offset+500),client=await this.pool.connect();
      try{await client.query('BEGIN');
        const targets=JSON.stringify(batch.map(({target})=>({kind:target.recordKind,id:target.recordId,key:target.fieldKey})));
        await client.query(`INSERT INTO rockdev.collaboration_field_revisions(record_kind,record_id,field_key)
          SELECT kind,id,key FROM jsonb_to_recordset($1::jsonb) AS item(kind text,id uuid,key text)
          ORDER BY kind,id,key ON CONFLICT DO NOTHING`,[targets]);
        // Acquire the locks before reading immutable bases. A joined SELECT FOR
        // UPDATE can wait for a concurrent workspace, then return its new row
        // revision with a basis from the older statement snapshot.
        await client.query(`SELECT current.record_id FROM jsonb_to_recordset($1::jsonb)
          AS item(kind text,id uuid,key text)
          JOIN rockdev.collaboration_field_revisions current ON current.record_kind=item.kind
            AND current.record_id=item.id AND current.field_key=item.key
          ORDER BY current.record_kind,current.record_id,current.field_key FOR UPDATE OF current`,[targets]);
        const rows=(await client.query<{record_kind:'PLACE'|'PROBLEM';record_id:string;field_key:string;revision:string;
          canonical_id:string|null;canonical_revision:string|null;value:unknown}>(`
          SELECT current.*,basis.canonical_id,basis.canonical_revision,basis.value
          FROM jsonb_to_recordset($1::jsonb) AS item(kind text,id uuid,key text)
          JOIN rockdev.collaboration_field_revisions current ON current.record_kind=item.kind AND current.record_id=item.id AND current.field_key=item.key
          LEFT JOIN rockdev.climbing_field_bases basis ON basis.record_kind=current.record_kind AND basis.record_id=current.record_id
            AND basis.field_key=current.field_key AND basis.field_revision=current.revision
          ORDER BY current.record_kind,current.record_id,current.field_key`,[targets])).rows;
        const byKey=new Map(rows.map(row=>[[row.record_kind,row.record_id,row.field_key].join(':'),row]));
        const changed=[];
        for(const {target,record,value} of batch){const row=byKey.get([target.recordKind,target.recordId,target.fieldKey].join(':'))!;
          const same=row.canonical_id===record.id&&canonicalValue(row.value)===canonicalValue(value);
          if(!same&&row.canonical_id===record.id&&Number(row.canonical_revision)>record.revision)
            throw new ClimbingTransportError(409,'workspace_changed');
          const revision=Number(row.revision)+(same?0:1);
          fieldRevisions.push({...target,revision});
          if(!same)changed.push({kind:target.recordKind,id:target.recordId,key:target.fieldKey,revision,
            canonical_id:record.id,canonical_revision:record.revision,value});
        }
        if(changed.length){
          await client.query(`UPDATE rockdev.collaboration_field_revisions current SET revision=item.revision
            FROM jsonb_to_recordset($1::jsonb) AS item(kind text,id uuid,key text,revision bigint)
            WHERE current.record_kind=item.kind AND current.record_id=item.id AND current.field_key=item.key`,[JSON.stringify(changed)]);
          await client.query(`INSERT INTO rockdev.climbing_field_bases(record_kind,record_id,field_key,field_revision,canonical_id,canonical_revision,value)
            SELECT kind,id,key,revision,canonical_id,canonical_revision,coalesce(value,'null'::jsonb) FROM jsonb_to_recordset($1::jsonb)
            AS item(kind text,id uuid,key text,revision bigint,canonical_id text,canonical_revision bigint,value jsonb)`,[JSON.stringify(changed)]);
        }
        await client.query('COMMIT');
      }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
    }
    return this.context.run({...snapshot,fieldRevisions,nativeLineIds:lines.map(line=>line.id),undrawnProblems,
      nativeProblems:new Map(lines.map(line=>[line.id,problems.get(line.canonical_problem_id)!]))},work);
  }
}
