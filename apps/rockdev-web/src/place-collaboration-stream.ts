import {apiRequest} from "@topomare/rockdev-web-ui";

export type CollaborationSnapshot={sequence:number;leases:{actor_user_id:string;field_key:string}[];
  presence:{actor_user_id:string}[];
  activity:{event_kind:string;field_key:string|null;actor_user_id:string|null;occurred_at:string}[]};
export type CollaborationEvent={event_kind:string;field_key?:string;actor_user_id?:string};
export function collaborationActivityLabel(event:{event_kind:string;field_key?:string|null;
  actor_user_id?:string|null}):string{
  const actor=event.actor_user_id?.slice(0,8)??"An editor";
  if(event.event_kind==="COMMIT")return `${actor} saved ${event.field_key??"a field"}`;
  if(event.event_kind==="TOPO_STATUS")return `${actor} changed topo editor status`;
  return `${actor} updated the place`;
}
export function currentCollaborators(snapshot:CollaborationSnapshot):{actor_user_id:string;field_key:string}[]{
  const byActor=new Map<string,{actor_user_id:string;field_key:string}>(snapshot.presence.map(
    (person):[string,{actor_user_id:string;field_key:string}]=>[person.actor_user_id,
      {actor_user_id:person.actor_user_id,field_key:"Viewing"}]));
  for(const lease of snapshot.leases)byActor.set(lease.actor_user_id,lease);
  return [...byActor.values()];
}

/** A fresh snapshot supplies a cursor after a replay gap or a new subscription. */
export function subscribePlaceCollaboration(placeId:string,handlers:{
  onSnapshot?:(snapshot:CollaborationSnapshot)=>void;
  onChange:(event:CollaborationEvent)=>void;
  onRefresh:()=>void;
  onUnavailable?:(message:string)=>void;
}):()=>void{
  let closed=false,stream:EventSource|undefined,retry:number|undefined,connecting=false;
  const snapshotPath=`/v11/rockdev/places/${encodeURIComponent(placeId)}/collaboration`;
  const readSnapshot=async()=>{
    const response=await apiRequest(snapshotPath,{cache:"no-store"});
    if(!response.ok)throw Object.assign(new Error(`Collaboration is unavailable (${response.status})`),
      {status:response.status});
    return await response.json() as CollaborationSnapshot;
  };
  const retryAfter=(milliseconds:number,refresh:boolean)=>{
    if(retry!==undefined)window.clearTimeout(retry);
    retry=window.setTimeout(()=>{retry=undefined;void connect(refresh);},milliseconds);
  };
  const refreshPresence=async()=>{
    try{const snapshot=await readSnapshot();if(!closed)handlers.onSnapshot?.(snapshot);}
    catch(error){if(!closed){handlers.onUnavailable?.(error instanceof Error?error.message:"Collaboration is unavailable");
      if([401,403].includes((error as {status?:number}).status??0)){stream?.close();stream=undefined;}}}
  };
  const connect=async(refresh:boolean)=>{
    if(closed||connecting)return;connecting=true;
    if(refresh)handlers.onRefresh();
    try{
      const snapshot=await readSnapshot();
      if(closed)return;
      handlers.onSnapshot?.(snapshot);
      stream?.close();
      stream=new EventSource(`/api/v11/rockdev/places/${encodeURIComponent(placeId)}/events?after=${snapshot.sequence}`);
      stream.addEventListener("change",event=>{
        try{const change=JSON.parse((event as MessageEvent).data) as CollaborationEvent;
          handlers.onChange(change);
          if(change.event_kind==="FOCUS"||change.event_kind==="BLUR"||
            change.event_kind==="PRESENCE")void refreshPresence();
        }catch{stream?.close();stream=undefined;retryAfter(0,true);}
      });
      stream.addEventListener("refresh_required",()=>{
        stream?.close();stream=undefined;retryAfter(0,true);
      });
      stream.addEventListener("reauthorize",()=>{
        stream?.close();stream=undefined;retryAfter(0,false);
      });
      stream.onerror=()=>{stream?.close();stream=undefined;retryAfter(2_000,true);};
    }catch(error){if(!closed){handlers.onUnavailable?.(error instanceof Error?error.message:
      "Collaboration is unavailable");
      if(![401,403].includes((error as {status?:number}).status??0))retryAfter(5_000,true);}}
    finally{connecting=false;}
  };
  void connect(false);
  return()=>{closed=true;stream?.close();if(retry!==undefined)window.clearTimeout(retry);};
}
