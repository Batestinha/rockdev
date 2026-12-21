/// <reference types="vitest/config" />
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath as uiPath } from "node:url";
import { uiNotices } from "../../packages/ui/src/asset-notices.js";
import {coreOfflineAssets} from '@topomare/rockexplorer/map/offline-manifest';
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import {readFileSync,readdirSync,createReadStream,statSync} from 'node:fs';
import {resolve,sep,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {workflowChunksPlugin} from './workflow-chunks-plugin.js';
import {navigationRuntimePlugin} from './navigation-runtime-plugin.js';

export { ROCKDEV_NAVIGATION_FALLBACK_DENYLIST, ROCKDEV_SENSITIVE_NETWORK_ONLY_PATTERNS } from "./src/service-worker-policy.js";
export const ROCKDEV_SERVICE_WORKER_IMPORTS = [] as const;
export const ROCKDEV_OFFLINE_ASSET_GLOBS = [
  "**/*.{js,css,html,svg,woff2,ttf,wasm}", "map-assets/fonts/**/*.pbf", "map-assets/fonts/OFL.txt", "map-assets/fonts/NotoSans-OFL.txt", "navigation-runtime/NOTICE.txt",
] as const;
export const ROCKDEV_OFFLINE_MAXIMUM_ASSET_BYTES = 33_554_432;

export default defineConfig(({ mode,command }) => {
  const environment = loadEnv(mode, process.cwd(), "");
  if(command==='build'&&mode==='production'){
    for(const key of ['VITE_ROCKDEV_SHARED_APPROACHES_ENABLED','VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED'])
      if(environment[key]!=='true')throw new Error(`${key} must be true while compiling the production frontend`);
  }

  const rockdevTarget = environment.ROCKDEV_DEV_API_PROXY_TARGET ?? "http://127.0.0.1:3300";
  const platformTarget =
    environment.ROCKDEV_DEV_PLATFORM_PROXY_TARGET ?? "http://127.0.0.1:3200";
  let startupModules:Set<string>|undefined;
  let outputDirectory=resolve(process.cwd(),'dist');

  return {
    worker:{format:'es'},
    // The shared presenter imports the workspace's TypeScript UI sources.
    test: { server: { deps: { inline: [/@topomare\/(?:rockexplorer|ui|rock(?:db|dev)-web-ui)\//] } } },
    plugins: [tailwindcss(), uiNotices(uiPath(new URL("../../packages/ui/src/", import.meta.url))),
      react(),
      workflowChunksPlugin(),
      {name:'rockdev-build-capabilities',configResolved(config){outputDirectory=resolve(config.root,config.build.outDir);},generateBundle(){
        this.emitFile({type:'asset',fileName:'rockdev-build.json',source:JSON.stringify({schemaVersion:1,
          sharedApproaches:environment.VITE_ROCKDEV_SHARED_APPROACHES_ENABLED==='true',
          offlineField:environment.VITE_ROCKDEV_OFFLINE_FIELD_ENABLED==='true',authoredTrails:true})});
      }},
      navigationRuntimePlugin(),
      {name:'cesium-static-runtime',
        configureServer(server){
          const root=fileURLToPath(new URL('../../node_modules/cesium/Build/Cesium/',import.meta.url));
          server.middlewares.use('/cesium/',(request,response,next)=>{
            let path:string;
            try{path=resolve(root,decodeURIComponent((request.url??'').split('?')[0]!).replace(/^\/+/,''));}
            catch{return next();}
            if(!path.startsWith(root+sep)&&!path.startsWith(root))return next();
            const relative=path.slice(root.length);
            if(!/^(Workers|ThirdParty|Assets|Widgets)\//u.test(relative))return next();
            try{if(!statSync(path).isFile())return next();}catch{return next();}
            // Module workers must themselves opt into the parent's Drawpile
            // isolation policy. This middleware runs before Vite's headers.
            response.setHeader('Cross-Origin-Embedder-Policy','require-corp');
            response.setHeader('Cross-Origin-Resource-Policy','same-origin');
            response.setHeader('content-type',({'.js':'application/javascript','.json':'application/json',
              '.wasm':'application/wasm','.css':'text/css','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml'} as Record<string,string>)[extname(path)]??'application/octet-stream');
            createReadStream(path).pipe(response);
          });
        },
        generateBundle(){
          const root=fileURLToPath(new URL('../../node_modules/cesium/Build/Cesium/',import.meta.url));
          const emit=(relative:string)=>{for(const entry of readdirSync(resolve(root,relative),{withFileTypes:true})){
            const name=relative+'/'+entry.name;if(entry.isDirectory())emit(name);
            else if(entry.isFile())this.emitFile({type:'asset',fileName:'cesium/'+name,source:readFileSync(resolve(root,name))});
          }};
          for(const directory of ['Workers','ThirdParty','Assets','Widgets'])emit(directory);
        }},
      // Keep the app-hosted login handoff in incremental compiled-only images.
      {name:'retain-drawpile-login-handoff',apply:'build',generateBundle(){
        for(const name of ['index.html','handoff.js','style.css'])this.emitFile({type:'asset',
          fileName:`drawpile-auth/${name}`,source:readFileSync(new URL(`../../vendor/drawpile/release/drawpile-auth/${name}`,import.meta.url))});
      }},
      VitePWA({
        strategies: "injectManifest",
        srcDir: "src",
        filename: "sw.ts",
        registerType: "prompt",
        injectRegister: false,
        includeAssets: [
          "icons/rockdev-app.svg",
          "icons/rockdev-app-180.png",
          "icons/rockdev-app-192.png",
          "icons/rockdev-app-512.png",
          "icons/rockdev-app-maskable-512.png",
        ],
        manifest: {
          id: "/",
          name: "RockDev",
          short_name: "RockDev",
          description: "Topo & Maré rock-development workspace",
          start_url: "/",
          scope: "/",
          display: "standalone",
          background_color: "#f5f5f0",
          theme_color: "#143f31",
          orientation: "any",
          categories: ["productivity", "navigation"],
          icons: [
            { src: "/icons/rockdev-app-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
            { src: "/icons/rockdev-app-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
            { src: "/icons/rockdev-app-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          ],
        },
        injectManifest: {
          globPatterns: [...ROCKDEV_OFFLINE_ASSET_GLOBS],
          globIgnores: ['map-assets/fonts/NotoSans-Regular.ttf','map-assets/fonts/NotoSans-Italic.ttf','drawpile-auth/**','cesium/**','assets/cesium-scene-*.js','assets/CesiumPlaceMap-*.js',
            // About 7 MB of region outlines for every country: never precached, fetched per country when needed.
            'assets/administrative-region-*.js'],
          maximumFileSizeToCacheInBytes: ROCKDEV_OFFLINE_MAXIMUM_ASSET_BYTES,
          manifestTransforms:[async entries=>{
            const core=coreOfflineAssets(JSON.parse(readFileSync(resolve(outputDirectory,'.vite/manifest.json'),'utf8')));
            return {manifest:entries.map(entry=>({...entry,core:core.has(entry.url)||/display-terrain-worker-/.test(entry.url)||entry.url.startsWith('icons/')})),warnings:[]};
          }],
        },
      }),
    ],
    define:{CESIUM_BASE_URL:JSON.stringify('/cesium/')},
    build:{manifest:true,rollupOptions:{output:{onlyExplicitManualChunks:true,manualChunks(id,{getModuleInfo}){
      if(/node_modules\/(?:@cesium\/|cesium\/)/u.test(id))return 'cesium-scene';
      // Each country's region outlines (Rockexplorer far-zoom collapse) load only for countries holding places.
      const region=/@topomare\/administrative-areas\/regions\/([A-Z]{2})\.js$/u.exec(id);
      if(region)return 'administrative-region-'+region[1];
      // Keep exactly the existing static startup graph together. Shared imports
      // otherwise split it into dozens of requests before authentication/map
      // startup. Dynamic authoring, admin and 3D workflows stay deferred.
      if(!startupModules){startupModules=new Set<string>();
        const visit=(moduleId:string)=>{if(startupModules!.has(moduleId))return;
          const module=getModuleInfo(moduleId);if(!module)return;startupModules!.add(moduleId);
          module.importedIds.forEach(visit);
        };
        visit(fileURLToPath(new URL('./src/main.tsx',import.meta.url)));
      }
      if(startupModules.has(id))return 'rockdev-core';
    }}}},
    server: {
      host: "127.0.0.1",
      allowedHosts: ["rockdev.localhost"],
      proxy: {
        "/platform-api": {
          target: platformTarget,
          changeOrigin: false,
          rewrite: (path) => path.replace(/^\/platform-api/u, ""),
        },
        "/api": {
          target: rockdevTarget,
          changeOrigin: false,
          rewrite: (path) => path.replace(/^\/api/u, ""),
        },
      },
    },
  };
});
