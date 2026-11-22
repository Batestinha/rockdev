// The release image's bundle settings (e7, 2026-11-22). The shared builder allows 3 GiB with no swap to spare; the bundle
// ran out of a 2 GB heap in rollup's generate phase. The heap is rollup's syntax trees, so this configuration keeps the two
// largest ones out of rollup. Same configuration as vite.config.ts otherwise; vite.config.ts (and so the web typecheck) is
// unchanged. Release-only changes:
// - Cesium is external: the browser imports Cesium's own prebuilt ESM bundle (Build/Cesium/index.js, self-contained) from
//   /cesium/index.js beside its static runtime, when 3D opens, as before. It finds its base URL from import.meta.url,
//   /cesium/, the value CESIUM_BASE_URL is defined as. The build fails if the bundle imports a name Cesium does not export.
// - A country's region outlines (@topomare/administrative-areas/regions/XX.js, generated `export default <JSON>;`) become
//   `export default JSON.parse("<the same JSON>")`: the same data and module, one string instead of a million array nodes.
// - Cesium's static runtime is copied into dist/cesium after the bundle is written, not emitted through rollup.
// - Named imports from 'antd' load the component files the barrel re-exports, not the whole barrel
//   (release-antd-imports.mjs): the same module instances, about half of antd/es and rc-* no longer parsed.
// - Fewer parallel file operations, and no compressed-size report (console output only).
import {cpSync,existsSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {init,parse} from 'es-module-lexer';
import {regionOutlinesPlugin} from './release-region-outlines.mjs';
import {antdImportsPlugin} from './release-antd-imports.mjs';
import base from './vite.config.ts';

const cesiumBuild=fileURLToPath(new URL('../../node_modules/cesium/Build/Cesium/',import.meta.url));
const CESIUM_URL='/cesium/index.js';
const antdBarrel=fileURLToPath(new URL('../../node_modules/antd/es/index.js',import.meta.url));
const flat=plugins=>(plugins??[]).flatMap(plugin=>Array.isArray(plugin)?flat(plugin):[plugin]);

async function cesiumExports(){
  await init;
  return new Set(parse(readFileSync(resolve(cesiumBuild,'index.js'),'utf8'))[1].map(entry=>entry.n));
}

export default env=>{
  const config=typeof base==='function'?base(env):base;
  const parallel=Number(process.env.ROCKDEV_VITE_PARALLEL_FILE_OPS??4);
  let outDir;
  const plugins=flat(config.plugins).map(plugin=>{
    if(!plugin||plugin.name!=='cesium-static-runtime')return plugin;
    // Keep its dev-server middleware; replace its generateBundle emit with a copy once the bundle is on disk.
    const {generateBundle:_emit,...kept}=plugin;
    return {...kept,configResolved(resolved){outDir=resolve(resolved.root,resolved.build.outDir);},
      async writeBundle(_options,bundle){
        // Rollup does not check names imported from an external module, so check them against Cesium's own exports.
        const exported=await cesiumExports(),missing=new Set();let imported=0;
        for(const chunk of Object.values(bundle))if(chunk.type==='chunk')
          for(const name of [...chunk.importedBindings?.cesium??[],...chunk.importedBindings?.[CESIUM_URL]??[]]){
            imported++;if(name!=='*'&&!exported.has(name))missing.add(name);
          }
        if(!imported)throw Error('The bundle imports nothing from Cesium; the release check cannot see its imports');
        if(missing.size)throw Error('Cesium\'s prebuilt bundle does not export: '+[...missing].join(', '));
        console.log(`Cesium external: ${imported} imported bindings, all exported by ${CESIUM_URL}`);
        for(const directory of ['Workers','ThirdParty','Assets','Widgets']){
          const from=resolve(cesiumBuild,directory);
          if(!existsSync(from))throw Error(`Cesium static runtime missing: ${from}`);
          cpSync(from,resolve(outDir,'cesium',directory),{recursive:true});
        }
        cpSync(resolve(cesiumBuild,'index.js'),resolve(outDir,'cesium','index.js'));
      }};
  });
  if(!existsSync(resolve(cesiumBuild,'index.js')))throw Error('Cesium prebuilt bundle missing: '+cesiumBuild);
  const rollupOptions=config.build?.rollupOptions??{};
  if(Array.isArray(rollupOptions.output))throw Error('vite.release.config.mjs expects one rollup output');
  const external=rollupOptions.external;
  if(external!==undefined&&!Array.isArray(external))throw Error('vite.release.config.mjs expects array externals');
  return {...config,plugins:[regionOutlinesPlugin(),...plugins,antdImportsPlugin(antdBarrel)],
    build:{...config.build,reportCompressedSize:false,
      rollupOptions:{...rollupOptions,maxParallelFileOps:parallel,external:[...(external??[]),/^cesium$/u],
        output:{...rollupOptions.output,paths:{...rollupOptions.output?.paths,cesium:CESIUM_URL}}}}};
};
