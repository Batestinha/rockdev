// The release image's bundle settings (e7, 2026-11-22): the shared builder allows 3 GiB, and the bundle alone took ~3.4 GB
// (out of heap at 2 GB: rollup held @cesium/engine's whole source graph for the 3D chunk). Same configuration as
// vite.config.ts, with three release-only changes; vite.config.ts itself (and so the web typecheck) is unchanged:
// - `cesium` resolves to Cesium's own prebuilt ESM bundle (Build/Cesium/index.js, the build its static runtime ships), so
//   rollup parses one module instead of the engine's graph. It reads CESIUM_BASE_URL, which `define` sets as before;
// - Cesium's static runtime (Workers, ThirdParty, Assets, Widgets) is copied into dist/cesium after the bundle is written,
//   not emitted through rollup: the same files at the same paths;
// - fewer parallel file operations, and no compressed-size report (console output only).
import {cpSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import base from './vite.config.ts';

const cesiumBuild=fileURLToPath(new URL('../../node_modules/cesium/Build/Cesium/',import.meta.url));
const flat=plugins=>(plugins??[]).flatMap(plugin=>Array.isArray(plugin)?flat(plugin):[plugin]);

export default env=>{
  const config=typeof base==='function'?base(env):base;
  const parallel=Number(process.env.ROCKDEV_VITE_PARALLEL_FILE_OPS??4);
  let outDir;
  const plugins=flat(config.plugins).map(plugin=>{
    if(!plugin||plugin.name!=='cesium-static-runtime')return plugin;
    // Keep its dev-server middleware; replace its generateBundle emit with a copy once the bundle is on disk.
    const {generateBundle:_emit,...kept}=plugin;
    return {...kept,configResolved(resolved){outDir=resolve(resolved.root,resolved.build.outDir);},
      writeBundle(){
        for(const directory of ['Workers','ThirdParty','Assets','Widgets']){
          const from=resolve(cesiumBuild,directory);
          if(!existsSync(from))throw Error(`Cesium static runtime missing: ${from}`);
          cpSync(from,resolve(outDir,'cesium',directory),{recursive:true});
        }
      }};
  });
  const prebuilt=resolve(cesiumBuild,'index.js');
  if(!existsSync(prebuilt))throw Error(`Cesium prebuilt bundle missing: ${prebuilt}`);
  const aliases=Array.isArray(config.resolve?.alias)?config.resolve.alias
    :Object.entries(config.resolve?.alias??{}).map(([find,replacement])=>({find,replacement}));
  return {...config,plugins,
    resolve:{...config.resolve,alias:[{find:/^cesium$/u,replacement:prebuilt},...aliases]},
    build:{...config.build,reportCompressedSize:false,
      rollupOptions:{...config.build?.rollupOptions,maxParallelFileOps:parallel}}};
};
