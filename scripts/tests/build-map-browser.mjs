// Immutable production-mode browser fixture: no development HMR or user session.
import {build} from "vite";
import react from "@vitejs/plugin-react";
import {VitePWA} from "vite-plugin-pwa";
import {ROCKDEV_OFFLINE_ASSET_GLOBS,ROCKDEV_OFFLINE_MAXIMUM_ASSET_BYTES,
  ROCKDEV_NAVIGATION_FALLBACK_DENYLIST,ROCKDEV_SERVICE_WORKER_IMPORTS} from "../../apps/rockdev-web/vite.config.ts";
import {mkdir,readFile,readdir,writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {isAbsolute,join,resolve} from "node:path";

const artifacts=process.env.ROCKDEV_MAP_BROWSER_ARTIFACTS;
if(!artifacts||!isAbsolute(artifacts))throw Error("An absolute isolated browser artifact directory is required");
const output=join(artifacts,`map-browser-static-${Date.now()}`);await mkdir(output,{mode:0o700});
await build({root:resolve("apps/rockdev-web"),configFile:false,plugins:[react(),VitePWA({
  registerType:"autoUpdate",injectRegister:"auto",manifest:false,
  workbox:{globPatterns:[...ROCKDEV_OFFLINE_ASSET_GLOBS],maximumFileSizeToCacheInBytes:ROCKDEV_OFFLINE_MAXIMUM_ASSET_BYTES,
    importScripts:[...ROCKDEV_SERVICE_WORKER_IMPORTS],navigateFallback:"/test/browser-map.html",
    navigateFallbackDenylist:ROCKDEV_NAVIGATION_FALLBACK_DENYLIST},
})],
  resolve:{alias:{"@topomare/rockdev-contracts":resolve("packages/contracts/src/index.ts")}},
  build:{outDir:output,emptyOutDir:false,minify:false,target:"es2022",rollupOptions:{input:resolve("apps/rockdev-web/test/browser-map.html")}},
});
const files=[];
async function visit(directory,prefix=""){
  for(const entry of await readdir(directory,{withFileTypes:true})){
    const relative=prefix+entry.name,path=join(directory,entry.name);
    if(entry.isDirectory())await visit(path,relative+"/");
    else if(entry.isFile()){const bytes=await readFile(path);files.push({path:relative,byteSize:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")});}
  }
}
await visit(output);files.sort((a,b)=>a.path.localeCompare(b.path));
const receipt={output,mode:"production",hmr:false,entry:"test/browser-map.html",files};
await writeFile(join(output,"fixture-build.receipt.json"),JSON.stringify(receipt,null,2)+"\n");
await writeFile(join(artifacts,"map-browser-static-current.json"),JSON.stringify({output})+"\n");
console.log(JSON.stringify({output,files:files.length}));
