import {useMemo,useRef} from 'react';
import type {MapLocationService} from './map-location-service.js';
import {useExplorerNavigation} from '@topomare/rockexplorer/map/use-explorer-navigation';
import {loadFerrostar} from './ferrostar-loader.js';
import {createNavigationProvider} from './navigation-provider.js';
export function useNavigation(online:boolean,actorId:string|undefined,location?:MapLocationService){
  const connected=useRef(online);connected.current=online;
  const provider=useMemo(()=>createNavigationProvider(()=>connected.current),[actorId]);
  return useExplorerNavigation(provider,loadFerrostar,actorId,location);
}
