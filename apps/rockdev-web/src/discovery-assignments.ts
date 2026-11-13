import type {AdministrativeAssignment} from '@topomare/rockexplorer/map/administrative-areas';

type Point=[number,number];
type Identity={country:string|null;region:string|null};
export type DiscoveryLocations={points:ReadonlyMap<string,Point>;identities:ReadonlyMap<string,Identity>;language:string;signature:string};
export type LocatedDiscovery={request:DiscoveryLocations;assignments:ReadonlyMap<string,AdministrativeAssignment>};
const identityKey=({country,region}:Identity)=>JSON.stringify([country,region]);

/** Keep only assignments that still describe the current records while resolving additions.
 * Cell keys change with the viewport/grid; their server country/region identities do not.
 * A missing assignment in a completed request is also a cached result (e.g. open ocean). */
export function retainDiscoveryAssignments(request:DiscoveryLocations,previous?:LocatedDiscovery){
  const assignments=new Map<string,AdministrativeAssignment>();
  const points=new Map<string,Point>(),identities=new Map<string,Identity>();
  const known=new Map<string,AdministrativeAssignment|undefined>();
  for(const [key,identity] of previous?.request.identities??[])known.set(identityKey(identity),previous?.assignments.get(key));
  const sameLanguage=request.language===previous?.request.language;
  for(const [key,point] of request.points){
    const old=previous?.request.points.get(key),unchanged=old?.[0]===point[0]&&old?.[1]===point[1];
    const assignment=unchanged?previous?.assignments.get(key):undefined;
    if(assignment)assignments.set(key,assignment);
    if(!unchanged||!sameLanguage)points.set(key,point);
  }
  for(const [key,identity] of request.identities){
    const id=identityKey(identity),assignment=known.get(id);
    if(assignment)assignments.set(key,assignment);
    if(!known.has(id)||!sameLanguage)identities.set(key,identity);
  }
  return {assignments,points,identities};
}
