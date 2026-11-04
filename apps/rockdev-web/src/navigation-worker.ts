/// <reference lib="webworker" />
import {announceNavigationWorkerReady,installOfflineNavigationFetch} from '@topomare/rockexplorer/map/offline-navigation-worker';
import {readNavigationAsset} from './navigation-storage.js';
import workerUrl from 'routewasm/worker?url';
installOfflineNavigationFetch(readNavigationAsset);
// The SDK marks its package side-effect free. Loading its bundled worker as an
// asset preserves the message listener that a bare import would lose in Rollup.
await import(/* @vite-ignore */ workerUrl);
announceNavigationWorkerReady();
