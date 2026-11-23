import {describe,it,expect} from 'vitest';
import {SourceTopoFeed,SourceTopoImporter} from '../src/rockdev/source-topo-importer.js';

type Row={operation_id:string;line_id:string;earlier_operation:string|null;earlier_line:boolean;earlier_contribution:string|null;earlier_state:string|null;same:boolean|null;person:boolean};
const importer=(rows:Row[])=>{
  const writes:{sql:string;values:unknown[]}[]=[];
  const client={query:async(sql:string,values:unknown[]=[])=>{
    if(sql.includes('FROM rockdev.source_topo_import_lines n'))return {rows};
    // Record each write as its statement and table only ("UPDATE rockdev.x", "INSERT INTO rockdev.y").
    const head=/^(UPDATE|INSERT INTO)\s+[\w.]+/u.exec(sql.trim());if(head)writes.push({sql:head[0],values});
    return {rows:[],rowCount:1};
  },release:()=>undefined};
  const value=new SourceTopoImporter({connect:async()=>client} as never,{} as never,{} as never) as unknown as {linkRedeliveries:(id:string)=>Promise<string>};
  return {link:()=>value.linkRedeliveries('import-1'),writes};
};
const repeat=(over:Partial<Row>={}):Row=>({operation_id:'new-op',line_id:'line-1',earlier_operation:'old-op',earlier_line:true,
  earlier_contribution:'contribution-1',earlier_state:'APPLIED',same:true,person:false,...over});

describe('a repeated delivery of a page the importer already drew',()=>{
  it('links the earlier contribution instead of recording over the line again',async()=>{
    const t=importer([repeat()]);
    expect(await t.link()).toBe('linked');
    expect(t.writes[0]).toEqual({sql:'UPDATE rockdev.source_topo_import_lines',values:['new-op','contribution-1']});
    expect(t.writes[1]!.values[1]).toBe('source_topo_import.redelivery_linked');
  });
  it('keeps the drawn line when the source changed it, and records the difference',async()=>{
    for(const [person,reason] of [[true,'PERSON_EDITED'],[false,'SOURCE_CHANGED']] as const){
      const t=importer([repeat({same:false,person})]);
      expect(await t.link()).toBe('linked');
      expect(t.writes[1]!.values.slice(1,2)).toEqual(['source_topo_import.line_kept']);
      // detail values: importId, action, operation, line, earlier operation, contribution, state, same, person.
      expect(t.writes[1]!.values[7]).toBe(false);expect(t.writes[1]!.values[8]).toBe(person);
      expect(reason).toBeTruthy();
    }
  });
  it('waits while the earlier import is still drawing',async()=>{
    const t=importer([repeat({earlier_contribution:null,earlier_state:null})]);
    expect(await t.link()).toBe('wait');expect(t.writes).toEqual([]);
  });
  it("keeps someone's own line and fails the import visibly, never recording over it",async()=>{
    const t=importer([repeat({earlier_line:false,earlier_contribution:null,same:null})]);
    expect(await t.link()).toBe('wait');
    expect(t.writes.map(w=>w.sql)).toEqual(['UPDATE rockdev.source_topo_imports','INSERT INTO rockdev.audit_events']);
  });
  it('does nothing when no line is a repeat',async()=>{
    const t=importer([]);expect(await t.link()).toBe('none');expect(t.writes).toEqual([]);
  });
});

describe('a canonical photo admitted after its retained import moves',()=>{
  it.each([false,true])('keeps the inbox line undecided on a holder collision (same holder=%s)',async sameHolder=>{
    const retainedHolder='6658e55e-5a51-4e5b-9b2d-35ffc34edcaf';
    const intendedHolder=sameHolder?retainedHolder:'be1f2a7e-4bee-4c62-8ce8-7b9aa853aa7e';
    const id='57cc46f3-9444-44a0-b4e0-068c5ef5e8be';
    const statements:string[]=[];
    const client={query:async(sql:string,params:unknown[]=[])=>{
      statements.push(sql);
      if(sql.includes('to_regclass'))return {rows:[{present:true}]};
      if(sql.includes('SELECT configured FROM'))return {rows:[{configured:true}]};
      if(sql.includes('SELECT 1 FROM rockdev.climbing_cache_state'))return {rows:[{}],rowCount:1};
      if(sql.includes('FROM rockdev.climbing_cache problem'))return {rows:[{id,boulder_id:intendedHolder}]};
      if(sql.includes('INSERT INTO rockdev.source_topo_imports')){
        const comparesHolder=sql.includes('source_topo_imports.boulder_id=EXCLUDED.boulder_id');
        return {rows:[],rowCount:!comparesHolder||params[1]===retainedHolder?1:0};
      }
      return {rows:[],rowCount:0};
    },release:()=>undefined};
    const row={sequence:'-1',source_id:id,image_sha256:'a'.repeat(64),width:100,height:100,page:1,
      citation:'Verified fixture',provisional:false,lines:[{sourceSubjectId:id,canonicalClimbId:id,mediaOwnerId:intendedHolder,
        label:'Climb fixture',points:[{x:0.2,y:0.3},{x:0.5,y:0.6}]}]};
    const pool={query:async(sql:string)=>sql.includes('to_regclass')?{rows:[{present:true}]}:
      sql.includes('SELECT configured FROM')?{rows:[{configured:true}]}:{rows:[row]},
      connect:async()=>client};
    await new SourceTopoFeed(pool as never,'https://fixture.invalid','unused').admit();
    expect(statements.some(sql=>sql.includes('INSERT INTO rockdev.source_topo_import_lines'))).toBe(sameHolder);
    expect(statements.some(sql=>sql.includes('INSERT INTO rockdev.source_topo_inbox_lines'))).toBe(sameHolder);
    expect(statements.at(-1)).toBe(sameHolder?'COMMIT':'ROLLBACK');
  });
});
