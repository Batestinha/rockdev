import {ApproachGradeReader} from '../src/approach-grade-reader.js';
import type {ApproachNetworkManifest} from '@topomare/rockdev-contracts';
Object.assign(window,{async readGrades(manifest:ApproachNetworkManifest,text:string,abort=false){
  const reader=new ApproachGradeReader(),controller=new AbortController();
  try{
    const request=reader.read(manifest,manifest.shards[0]!.shardId,new Blob([text]),new Set(['osm-way-123-0-1']),controller.signal);
    if(abort)controller.abort();
    return {edges:await request};
  }catch(error){return {error:String(error)};}finally{reader.dispose();}
}});
