import type { RockdevPlaceKind, RockdevPlaceLifecycle, RockdevPlacePageResponse, RockdevPlaceV3, RockdevPlaceBrowseEntry } from "@topomare/rockdev-contracts";
import { Alert, Button, List, Space, Tag, Typography } from "antd";
import { useEffect,useState } from "react";
import { loadPlacePage } from "./place-api.js";
import { offlinePlacePage } from "./hierarchy-model.js";
import { lifecyclePresentation,placeKindPresentation } from "./presentation-registry.js";
export function PlaceSearchResults({q,kind,lifecycle,includeArchived,online,offlinePlaces,refreshVersion,onSelectPlace,ancestorPlaceId,description,limit=50}: {
  q:string;kind:RockdevPlaceKind|undefined;lifecycle:RockdevPlaceLifecycle|undefined;includeArchived:boolean;
  online:boolean;offlinePlaces:RockdevPlaceV3[]|undefined;refreshVersion:number;onSelectPlace:(id:string,entry:RockdevPlaceBrowseEntry)=>void;
  ancestorPlaceId?:string;description?:string;limit?:number;
}) {
  const [page,setPage]=useState<RockdevPlacePageResponse>(),[loading,setLoading]=useState(false),[error,setError]=useState<string>();
  const [cursors,setCursors]=useState<(string|undefined)[]>([undefined]),[revision,setRevision]=useState(0);const cursor=cursors.at(-1);
  useEffect(()=>{setCursors([undefined]);},[q,kind,lifecycle,includeArchived,online,offlinePlaces,refreshVersion,ancestorPlaceId,limit]);
  useEffect(()=>{
    const controller=new AbortController();setLoading(true);setPage(undefined);setError(undefined);
    const timer=setTimeout(()=>{
      const query={q,kind,lifecycle,includeArchived,cursor,ancestorPlaceId,limit};
      const pending=online?loadPlacePage("SEARCH",query,controller.signal):Promise.resolve().then(()=>{
        if(!offlinePlaces)throw new Error("Download a field workspace before searching offline");return offlinePlacePage(offlinePlaces,"SEARCH",query);
      });
      void pending.then(result=>{if(!controller.signal.aborted)setPage(result);}).catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error?error.message:"Place search failed");})
        .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    },180);
    return()=>{clearTimeout(timer);controller.abort();};
  },[q,kind,lifecycle,includeArchived,online,offlinePlaces,refreshVersion,cursor,revision,ancestorPlaceId,limit]);
  return <section aria-label="Place search results" style={{marginBottom:16}}>
    <Typography.Paragraph>{description??(online?"Search all places. Select a result to inspect it and locate it on the map.":"Search places in the downloaded field workspace.")}</Typography.Paragraph>
    {error?<Alert type="error" message={error} action={<Button onClick={()=>{setCursors([undefined]);setRevision(value=>value+1);}}>Refresh search</Button>}/>:null}
    <List loading={loading} dataSource={page?.places??[]} locale={{emptyText:error?"Search is unavailable.":"No places match these filters."}} renderItem={place=><List.Item>
      <List.Item.Meta title={<Button type="link" onClick={()=>onSelectPlace(place.placeId,place)}>{place.name}</Button>}
        description={<Space direction="vertical" size={2}><Typography.Text type="secondary">{place.breadcrumbs.map(parent=>parent.name).join(" / ")||"Region"}</Typography.Text>
          <Space><Tag>{placeKindPresentation[place.kind].label}</Tag><Tag color={lifecyclePresentation[place.lifecycle].color}>{lifecyclePresentation[place.lifecycle].label}</Tag>{!place.location?<Tag>Unlocated</Tag>:null}</Space></Space>}/>
    </List.Item>}/>
    <Space><Button disabled={loading||cursors.length===1} onClick={()=>setCursors(values=>values.slice(0,-1))}>Previous results</Button>
      <Button disabled={loading||!page?.nextCursor} onClick={()=>{if(page?.nextCursor)setCursors(values=>[...values,page.nextCursor!]);}}>Next results</Button></Space>
  </section>;
}
