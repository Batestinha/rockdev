import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import {resolve} from 'node:path';
export default defineConfig({root:resolve('apps/rockdev-web'),publicDir:false,plugins:[react()],worker:{format:'es'},
 define:{CESIUM_BASE_URL:JSON.stringify('/cesium/')},build:{outDir:process.env.ROCKDEV_DETAIL_FIXTURE_OUTPUT??resolve('apps/rockdev-web/detail-fixture-dist'),emptyOutDir:false,
 rollupOptions:{input:resolve('apps/rockdev-web/test/browser-3d-detail.html')}}});
