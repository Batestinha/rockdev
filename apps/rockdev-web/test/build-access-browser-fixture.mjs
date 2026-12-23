import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {build as buildVite} from 'vite';
import tailwindcss from '@tailwindcss/vite';

export function accessStyles(root) {
  // The dialog backdrop and focus layers rely on the same generated utilities as the app.
  return {name:'fixture-ui',setup(builder) {
    builder.onLoad({filter:/[/\\]rockdev-web[/\\]src[/\\]ui\.css$/}, async ({path:input}) => {
      const result = await buildVite({root,configFile:false,plugins:[tailwindcss()],logLevel:'error',
        build:{write:false,assetsInlineLimit:2_000_000,rollupOptions:{input}}});
      const style = result.output.find(asset => asset.fileName.endsWith('.css'));
      assert(style?.source, 'Expected the compiled shared stylesheet');
      return {contents:style.source,loader:'css'};
    });
  }};
}

export async function buildAccessBrowserFixture(root=path.resolve(import.meta.dirname,'../../..'),entryPoint='apps/rockdev-web/test/browser-main-map-access.tsx'){
  const built=await build({absWorkingDir:root,entryPoints:[entryPoint],bundle:true,write:false,
    format:'esm',platform:'browser',jsx:'automatic',target:'es2022',outfile:'fixture.js',external:['/map-assets/*'],
    loader:{'.woff2':'dataurl'},plugins:[accessStyles(root),{name:'unused-fixture-workers',setup(builder){builder.onResolve({filter:/\?worker&inline$/},args=>({path:args.path,namespace:'unused-worker'}));
      builder.onLoad({filter:/.*/,namespace:'unused-worker'},()=>({contents:'export default class UnusedWorker {}',loader:'js'}));}}],
    define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'}});
  const worker=await build({absWorkingDir:root,entryPoints:['apps/rockdev-web/src/approach-network-worker.ts'],bundle:true,write:false,format:'esm',platform:'browser',target:'es2022',define:{'process.env.NODE_ENV':'"production"'}});
  const grades=await build({absWorkingDir:root,entryPoints:['apps/rockdev-web/src/approach-grade-worker.ts'],bundle:true,write:false,format:'esm',platform:'browser',target:'es2022',define:{'process.env.NODE_ENV':'"production"'}});
  return new Map([...built.outputFiles.map(file=>[path.basename(file.path),file.contents]),['approach-network-worker.ts',worker.outputFiles[0].contents],['approach-grade-worker.ts',grades.outputFiles[0].contents]]);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const output=process.argv[2];assert(output&&output===path.resolve(output),'An absolute new output directory is required');
  const assets=await buildAccessBrowserFixture();await mkdir(output,{mode:0o700});
  for(const [name,bytes] of assets)await writeFile(path.join(output,name),bytes,{mode:0o600,flag:'wx'});
  console.log(JSON.stringify({output,files:[...assets.keys()]}));
}
