import {createContext,useContext} from 'react';

/** Asks the workspace map for one coordinate: the dialog asking steps aside, the person clicks the map, and the
 * promise settles with the point, or with undefined when they cancel. Outside a workspace there is no map. */
export type RopedMapPick=(label:string)=>Promise<[number,number]|undefined>;
export const RopedMapPickContext=createContext<RopedMapPick|undefined>(undefined);
export const useRopedMapPick=()=>useContext(RopedMapPickContext);
