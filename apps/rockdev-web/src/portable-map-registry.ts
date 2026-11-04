/** Rockexplorer owns which sources are mounted from an offline bundle; Rockdev keeps its names. */
export {replaceOfflineMapSources as replacePortableMapSources,offlineMapSourceAvailable as portableMapSourceAvailable,
  clearOfflineImagery as clearPortableImagery,mountOfflineImagery as mountPortableImagery,offlineImagery as portableImagery} from '@topomare/rockexplorer/map/offline-sources';
