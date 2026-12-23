import type {PoolClient} from 'pg';
import {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {FieldEditSchema,fieldPatch} from '@topomare/rockexplorer/climbing/fields';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';

export function ownerFixture(id:string,name:string,overrides:Partial<ClimbingRecord>={}){
  let record=ClimbingRecordSchema.parse({id,revision:10,kind:'BOULDER',parentId:'fixture-sector',name,description:'',visibility:'PUBLIC',
    stage:'DEVELOPMENT_STARTED',generated:false,spatial:{point:{type:'Point',coordinates:[-8.5,40]},footprint:null,precision:'PRECISE',horizontalUncertaintyMetres:5,evidenceIds:[]},
    sources:[],characteristics:[],media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null,...overrides});
  const versions=new Map<number,ClimbingRecord>([[record.revision,structuredClone(record)]]);
  const receipts=new Map<string,{digest:string;record:ClimbingRecord}>();
  const credentials:string[]=[];let loseReply=false,allowed=true,writes=0;
  const transport=async(input:string|URL|Request,init?:RequestInit)=>{
    credentials.push(new Headers(init?.headers).get('x-topomare-climbing-credential')!);
    if(!allowed)return new Response('{}',{status:403});
    if(init?.method==='GET')return Response.json(record);
    const edit=FieldEditSchema.parse(JSON.parse(String(init?.body))),digest=canonicalValue(edit),old=receipts.get(edit.mutationId);
    if(old){if(old.digest!==digest)return new Response('{}',{status:409});
      return Response.json({record:old.record,sequence:String(old.record.revision),replayed:true});}
    const basis=versions.get(edit.expectedRevision);if(!basis)return new Response('{}',{status:409});
    try{record={...record,...fieldPatch(record,basis,edit),revision:record.revision+1};}
    catch{return new Response('{}',{status:409});}
    versions.set(record.revision,structuredClone(record));writes++;
    receipts.set(edit.mutationId,{digest,record:structuredClone(record)});
    if(loseReply){loseReply=false;throw Error('connection lost after owner commit');}
    return Response.json({record,sequence:String(record.revision),replayed:false});
  };
  return {client:new ClimbingClient('https://owner.invalid','x'.repeat(43),transport as typeof fetch),credentials,
    async replicate(db:PoolClient){
      await db.query('UPDATE rockdev.climbing_cache_state SET configured=true,ready=true,refreshed_at=clock_timestamp()');
      await db.query(`INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record) VALUES($1,$2,true,'{}',$3)
        ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,record=excluded.record`,[record.id,record.revision,JSON.stringify(record)]);
    },
    get writes(){return writes;},get record(){return record;},loseNextReply(){loseReply=true;},revoke(){allowed=false;},
    sourceEdit(patch:Partial<ClimbingRecord>){record={...record,...patch,revision:record.revision+1};versions.set(record.revision,structuredClone(record));}};
}
