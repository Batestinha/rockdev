import {fileURLToPath} from 'node:url';
import type {Plugin} from 'vite';

/** Bind retries to this build's hashed chunks; never mix a newer release into an open editor. */
export function workflowChunksPlugin():Plugin{
  return {name:'rockdev-workflow-chunk-urls',apply:'build',enforce:'pre',transform(source,id){
    if(!/\/(?:RockdevWorkspace|DeferredMediaPanel|WorkspaceMap)\.tsx$/u.test(id))return;
    const code=source.replace(/workflowChunkUrl\('([A-Za-z]+)'\)/gu,(_match,name:string)=>{
      const reference=this.emitFile({type:'chunk',id:fileURLToPath(new URL(`./src/${name}.tsx`,import.meta.url))});
      return `import.meta.ROLLUP_FILE_URL_${reference}`;
    });
    return code===source?undefined:{code,map:null};
  }};
}
