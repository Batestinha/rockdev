import type {MapLocationService} from './map-location-service.js';
import {useEffect,useMemo,useRef,useState} from 'react';
import type {NavigationRequest} from '@topomare/rockdev-contracts';
import {RockdevNavigationController,type NavigationState} from './navigation-controller.js';
import {createNavigationProvider} from './navigation-provider.js';
export function useNavigation(online:boolean,actorId:string|undefined,location?:MapLocationService){
  const connected=useRef(online);connected.current=online;
  const [state,setState]=useState<NavigationState>({phase:'IDLE',pending:false,follow:false});
  const [origin,setOrigin]=useState<[number,number]>(),[destination,setDestination]=useState<[number,number]>();
  const [mode,setMode]=useState<NavigationRequest['mode']>('walking');
  const controller=useMemo(()=>new RockdevNavigationController(createNavigationProvider(()=>connected.current),setState,location?.geolocation),[actorId,location]);
  useEffect(()=>{controller.stop();setOrigin(undefined);setDestination(undefined);return()=>controller.stop();},[controller]);
  return {state,controller,origin,setOrigin:(value:[number,number])=>{controller.stop();setOrigin(value);},
    destination,setDestination:(value:[number,number])=>{controller.stop();setDestination(value);},mode,
    setMode:(value:NavigationRequest['mode'])=>{controller.stop();setMode(value);}};
}
