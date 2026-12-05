import {describe,expect,it} from 'vitest';
import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {supersededCanonicalSourcePhotos,type NativeSourcePhoto,type NativeSourceLine,type SourceImportLine} from '../src/rockdev/current-source-topo.js';
import {readFileSync} from 'node:fs';

function fixture(){
  const photos:NativeSourcePhoto[]=['old','new','manual'].map(id=>({photo_id:id,drawing_id:id+'-drawing',image_sha256:id,source_owned:id!=='manual'}));
  const lines:NativeSourceLine[]=photos.flatMap(photo=>['one','two'].map(route=>({
    id:photo.photo_id+'-'+route,drawing_document_id:photo.drawing_id!,canonical_problem_id:route,source_owned:photo.source_owned})));
  const imports:SourceImportLine[]=photos.slice(0,2).flatMap(photo=>lines.filter(line=>line.drawing_document_id===photo.drawing_id).map(line=>({
    photo_id:photo.photo_id,boulder_id:'holder',source_id:'source',source_page:8,image_sha256:photo.image_sha256,
    line_id:line.id,source_problem_id:line.canonical_problem_id,state:'APPLIED',provisional:false,human_ink:false})));
  imports.push({...imports[0]!,line_id:null,source_problem_id:null});
  const problems=['one','two'].map(id=>({id,parentId:'owner-holder',stage:'PUBLISHED',sources:[{sourceId:'source',subjectId:id+'-subject'}],
    media:[{id:'new-media',provider:'CATALOG',kind:'PHOTO',status:'READY',sha256:'new',
      preparation:{sourceId:'source',sourcePages:[8],outputSha256:'new',outcome:'CLEANED'}}],
    climb:{drawings:[{photoId:'new-media',photoSha256:'new'}],processing:[]}})) as unknown as ClimbingRecord[];
  return {photos,lines,imports,problems};
}
function select(f:ReturnType<typeof fixture>){return [...supersededCanonicalSourcePhotos(f.photos,f.lines,f.imports,f.problems,'owner-holder')];}

describe('source-owned topo presentation',()=>{
  it('excludes only the replaced source view, retaining another editable photo and the immutable inputs',()=>{
    const f=fixture(),before=JSON.stringify(f);
    expect(select(f)).toEqual(['old']);
    expect(JSON.stringify(f)).toBe(before);
    expect(select(f)).toEqual(['old']);
  });
  it('preserves manual, human-modified, missing and crossed source relations',()=>{
    for(const change of [
      (f:ReturnType<typeof fixture>)=>{f.photos[0]!.source_owned=false;},
      (f:ReturnType<typeof fixture>)=>{f.lines[0]!.source_owned=false;},
      (f:ReturnType<typeof fixture>)=>{f.imports[0]!.human_ink=true;},
      (f:ReturnType<typeof fixture>)=>{f.imports.push({...f.imports[0]!,source_id:'other-source'});},
      (f:ReturnType<typeof fixture>)=>{f.imports.push({...f.imports[0]!,image_sha256:'different-body'});},
      (f:ReturnType<typeof fixture>)=>{f.imports.push({...f.imports[0]!,state:'PENDING',line_id:null,source_problem_id:null});},
      (f:ReturnType<typeof fixture>)=>{f.imports.push({...f.imports[0]!,state:'APPLIED',line_id:null});},
      (f:ReturnType<typeof fixture>)=>{f.imports.push({...f.imports[0]!,state:'FAILED'});},
      (f:ReturnType<typeof fixture>)=>{f.imports.push({...f.imports[0]!,provisional:true});},
      (f:ReturnType<typeof fixture>)=>{f.imports[0]!.source_problem_id='other';},
      (f:ReturnType<typeof fixture>)=>{f.imports.splice(1,1);},
      (f:ReturnType<typeof fixture>)=>{f.imports[2]!.source_page=9;},
      (f:ReturnType<typeof fixture>)=>{f.imports[2]!.boulder_id='other';},
      (f:ReturnType<typeof fixture>)=>{f.imports[2]!.image_sha256='other';},
      (f:ReturnType<typeof fixture>)=>{f.lines[2]!.canonical_problem_id='other';},
    ]){const f=fixture();change(f);expect(select(f)).toEqual([]);}
  });
  it('preserves old or other genuinely current source views and missing owner evidence',()=>{
    for(const change of [
      (f:ReturnType<typeof fixture>)=>{f.problems.pop();},
      (f:ReturnType<typeof fixture>)=>{f.problems[0]!.sources=[];},
      (f:ReturnType<typeof fixture>)=>{f.problems[0]!.parentId='other';},
      (f:ReturnType<typeof fixture>)=>{f.problems[0]!.climb!.drawings=[];},
      (f:ReturnType<typeof fixture>)=>{f.problems[0]!.media.splice(0);},
      (f:ReturnType<typeof fixture>)=>{f.problems[0]!.media.push({...f.problems[0]!.media[0]!,sha256:'old'});},
      (f:ReturnType<typeof fixture>)=>{f.problems[0]!.climb!.drawings.push({...f.problems[0]!.climb!.drawings[0]!,photoSha256:'old'});},
      (f:ReturnType<typeof fixture>)=>{Object.assign(f.problems[0]!.climb!,{processing:[{element:'line',status:'PENDING'}]});},
    ]){const f=fixture();change(f);expect(select(f)).toEqual([]);}
  });
  it('does not choose between two competing proven successors',()=>{
    const f=fixture();
    const n={photo_id:'third',drawing_id:'third-drawing',image_sha256:'third',source_owned:true};
    f.photos.push(n);
    for(const l of f.lines.slice(2,4))f.lines.push({...l,id:l.id+'-third',drawing_document_id:n.drawing_id});
    for(const l of f.imports.slice(2,4))f.imports.push({...l,photo_id:n.photo_id,image_sha256:n.image_sha256,line_id:l.line_id+'-third'});
    for(const r of f.problems){const added={...r.media[0]!,id:'third-media',sha256:'third',preparation:{...r.media[0]!.preparation!,outputSha256:'third'}};
      r.media.push(added); r.climb!.drawings.push({...r.climb!.drawings[0]!,photoId:added.id,photoSha256:'third'});}
    expect(select(f)).toEqual([]);
  });
  it.runIf(Boolean(process.env.ROCKDEV_NATIVE_SOURCE_SUPERSESSION_CASE))('reopens the independently archived current owner and native evidence projection',()=>{
    const f=JSON.parse(readFileSync(process.env.ROCKDEV_NATIVE_SOURCE_SUPERSESSION_CASE!,'utf8'));
    expect(f.imports.every((r:SourceImportLine)=>typeof r.provisional==='boolean'&&r.state==='APPLIED')).toBe(true);
    expect([...supersededCanonicalSourcePhotos(f.photos,f.lines,f.imports,f.problems,f.ownerPlaceId)]).toEqual(f.expected);
  });
});

it.runIf(Boolean(process.env.ROCKDEV_NATIVE_SOURCE_SUPERSESSION_CASE&&process.env.ROCKDEV_NATIVE_SOURCE_SUPERSESSION_PLACE))
  ('runs the ordinary manifest compiler with five genuine current owner roots and the historical native roster',async()=>{
    const path=process.env.ROCKDEV_NATIVE_SOURCE_SUPERSESSION_CASE!;
    const f=JSON.parse(readFileSync(path,'utf8'));
    const owner=JSON.parse(readFileSync(process.env.ROCKDEV_NATIVE_SOURCE_SUPERSESSION_PLACE!,'utf8'));
    const place=owner.ownerRocks.find((r:{id:string})=>r.id===f.ownerPlaceId).state.record;
    const {renderManifest}=await import('../src/rockdev/climbing-render-sync.js');
    // SQL projection double only: owner/line identities and source proof are
    // the archived originals; ordinal metadata needed by the stock compiler
    // is synthetic. The private operator exercises the actual SQL separately.
    const calls:string[]=[];
    const q=async(sql:string)=>{
      calls.push(sql);
      if(sql.includes('SELECT record FROM rockdev.climbing_cache WHERE id'))return {rows:[{record:place}]};
      if(sql.includes('FROM rockdev.climbing_media_bindings binding'))return {rows:f.photos};
      if(sql.includes('FROM rockdev.topo_lines'))return {rows:f.lines.map((r:unknown,i:number)=>({...r as object,stable_code:String(i+1),metadata_revision:'1'}))};
      if(sql.includes('SELECT record FROM rockdev.climbing_cache'))return {rows:f.problems.map((r:{id:string})=>({record:{...r,revision:f.rootRevisions?.[r.id]??4}}))};
      if(sql.includes('FROM rockdev.source_topo_imports'))return {rows:f.imports};
      throw Error('unexpected SQL');
    };
    const result=await renderManifest({query:q} as unknown as Parameters<typeof renderManifest>[0],f.ownerPlaceId,false);
    expect(result!.photos.map(p=>p.photoId)).toEqual(f.photos.filter((p:{photo_id:string})=>!f.expected.includes(p.photo_id)).map((p:{photo_id:string})=>p.photo_id));
    expect(result!.photos[0]!.problemIds).toHaveLength(5);
    const associations=calls.find(sql=>sql.includes('FROM rockdev.source_topo_imports'))!;
    // The actual ordinary SQL must bring back every association by candidate
    // photo ID, not pre-discard the source/bytes/state we are trying to prove.
    const where=associations.slice(associations.lastIndexOf('WHERE i.photo_id'));
    expect(where).toContain('i.photo_id=ANY($1::uuid[])');
    expect(where).not.toMatch(/i\.(source_id|image_sha256|state|provisional)\s*(=|IN)/u);
    f.imports.push({...f.imports.find((x:SourceImportLine)=>x.photo_id===f.expected[0]),source_id:'unrelated-source',image_sha256:'conflicting-bytes',state:'PENDING'});
    const crossed=await renderManifest({query:q} as unknown as Parameters<typeof renderManifest>[0],f.ownerPlaceId,false);
    expect(crossed!.photos.map(p=>p.photoId).sort()).toEqual(f.photos.map((p:{photo_id:string})=>p.photo_id).sort());
  });


describe('reviewed native render cache admission',()=>{
  it('fails closed before compiler or writes if the current owner cache proof is absent or false',async()=>{
    const {ClimbingRenderSync}=await import('../src/rockdev/climbing-render-sync.js');
    for(const evidence of [[],[{current:false}]]){
      const calls:string[]=[];let released=false;
      const client={query:async(sql:string)=>{
        calls.push(sql);
        if(sql.includes('pg_try_advisory_xact_lock'))return {rows:[{locked:true}]};
        if(sql.includes('SELECT EXISTS(SELECT 1 FROM rockdev.climbing_cache_state'))return {rows:evidence};
        if(sql.startsWith('BEGIN')||sql.startsWith('SET LOCAL')||sql==='ROLLBACK')return {rows:[]};
        throw Error('unexpected compiler or write');
      },release:()=>{released=true;}};
      const sync=new ClimbingRenderSync({connect:async()=>client} as never);
      const reviewed={} as Parameters<ClimbingRenderSync['reconcilePlace']>[1];
      await expect(sync.reconcilePlace('fixture',reviewed)).rejects.toThrow('Native owner cache is not current');
      expect(calls).toHaveLength(5);expect(calls.at(-1)).toBe('ROLLBACK');expect(released).toBe(true);
    }
  });
});
