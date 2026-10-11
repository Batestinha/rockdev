import {defineConfig} from 'vite';
import {appendFileSync,createReadStream,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {navigationRuntimePlugin} from '../../navigation-runtime-plugin.js';
import {VitePWA} from 'vite-plugin-pwa';
export default defineConfig({root:fileURLToPath(new URL('./',import.meta.url)),publicDir:false,
  build:{outDir:'/tmp/rockdev-outdoor-navigation-20261011-browser',emptyOutDir:false,assetsInlineLimit:0},
  worker:{format:'es'},
  server:{host:'127.0.0.1',port:5177,strictPort:true,headers:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}},
  preview:{host:'127.0.0.1',port:5177,strictPort:true,headers:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}},
  plugins:[navigationRuntimePlugin(),VitePWA({registerType:'autoUpdate',injectRegister:'auto',manifest:false,
    workbox:{globPatterns:['**/*.{html,js,css,wasm,txt}'],maximumFileSizeToCacheInBytes:32*1024**2,navigateFallback:'/index.html'}}),
    {name:'qualification-results',configurePreviewServer(server){
    server.middlewares.use('/__navigation/',(request,response,next)=>{
      const root=process.env.ROCKDEV_NAVIGATION_TEST_DATA;if(!root)return next();
      const name=(request.url??'').replace(/^\//u,'');
      if(!/^(navigation-dataset\.json|navigation-[a-f0-9]{64}\.nav)$/u.test(name)||!existsSync(root+'/'+name))return next();
      response.setHeader('Content-Type',name.endsWith('.json')?'application/json':'application/octet-stream');createReadStream(root+'/'+name).pipe(response);
    });
    server.middlewares.use('/__result',(request,response)=>{
    let bytes=0,body='';request.on('data',chunk=>{bytes+=chunk.length;if(bytes>65536)request.destroy();else body+=chunk.toString();});
    request.on('end',()=>{try{const result=JSON.stringify({deviceResult:JSON.parse(body)})+'\n';
      if(process.env.ROCKDEV_NAVIGATION_TEST_RESULTS)appendFileSync(process.env.ROCKDEV_NAVIGATION_TEST_RESULTS,result,{mode:0o600});
      process.stdout.write(result);response.end('OK');}catch{response.statusCode=400;response.end();}});
  });}}]});
