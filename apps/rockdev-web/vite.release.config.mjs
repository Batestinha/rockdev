// The release image's bundle settings (e7, 2026-11-22): the shared builder allows 3 GiB, and the bundle alone took ~3.4 GB.
// Same configuration as vite.config.ts, built with fewer parallel file operations and without the compressed-size report
// (console output only). The served files are unchanged.
import base from './vite.config.ts';

export default env=>{
  const config=typeof base==='function'?base(env):base;
  const parallel=Number(process.env.ROCKDEV_VITE_PARALLEL_FILE_OPS??4);
  return {...config,build:{...config.build,reportCompressedSize:false,
    rollupOptions:{...config.build?.rollupOptions,maxParallelFileOps:parallel}}};
};
