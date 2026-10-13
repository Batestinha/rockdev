// Apply to every worker mode. Native libraries otherwise size caches and BLAS
// thread pools against host RAM/CPUs instead of this worker's admission budget.
export function nativeEnvironment():NodeJS.ProcessEnv {
  return {...Object.fromEntries([
    'PATH','LANG','LC_ALL','PROJ_DATA','GDAL_DATA','GDAL_DRIVER_PATH',
    'GEOTIFF_CSV','GTIFF_REPORT_COMPD_CS','REPORT_COMPD_CS','ROCKDEV_PIPELINE_CONTROL',
  ].flatMap(name=>process.env[name]===undefined?[]:[[name,process.env[name]!]])),
  // PDAL needs a home directory even when reading local LAS/LAZ. Production
  // runs as a numeric UID with no passwd entry; use the private container tmpfs.
  HOME:'/tmp',
  GDAL_CACHEMAX:'64',GDAL_NUM_THREADS:'1',OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1',
  MKL_NUM_THREADS:'1',NUMEXPR_NUM_THREADS:'1',VECLIB_MAXIMUM_THREADS:'1',
  // The production worker uses a numeric UID without a passwd/home entry.
  // Torch must not derive its cache path through getpass.getuser().
  TORCHINDUCTOR_CACHE_DIR:'/tmp/rockdev-discovery-torchinductor',
  TORCH_HOME:'/tmp/rockdev-discovery-torch',HF_HOME:'/tmp/rockdev-discovery-hf',
  PYTHONDONTWRITEBYTECODE:'1',MALLOC_ARENA_MAX:'2',
  HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',TOKENIZERS_PARALLELISM:'false'};
}
