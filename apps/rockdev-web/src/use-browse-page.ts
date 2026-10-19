import {useCallback,useEffect,useRef,useState} from 'react';

/** Preserve loaded pages while a view is hidden or its records are refreshed.
 * A different query cancels old requests; revalidation replaces all loaded
 * pages together so an edit never sends the user back to the first page. */
export function useBrowsePage<T>(
  load:(cursor:string|undefined,signal:AbortSignal)=>Promise<{items:T[];nextCursor:string|null}>,
  enabled=true,visible=true,refreshRevision=0,
){
  const [items,setItems]=useState<T[]>(),[next,setNext]=useState<string|null>(null);
  const [error,setError]=useState<string>(),[loading,setLoading]=useState(false);
  const active=useRef<AbortController|undefined>(undefined),visibleRef=useRef(visible);visibleRef.current=visible;
  const pages=useRef(0),failedCursor=useRef<string|undefined>(undefined),failedRefresh=useRef(false);
  const revision=useRef(refreshRevision),needsRefresh=useRef(false);
  const request=useCallback((cursor?:string)=>{
    if(!enabled||!visibleRef.current||active.current)return;
    const controller=new AbortController();active.current=controller;setLoading(true);setError(undefined);failedRefresh.current=false;
    void load(cursor,controller.signal).then(page=>{
      if(controller.signal.aborted)return;
      if(page.nextCursor!==null&&page.nextCursor===cursor)throw Error('Browse pagination did not advance');
      pages.current=cursor?pages.current+1:1;
      setItems(current=>cursor?[...(current??[]),...page.items]:page.items);setNext(page.nextCursor);failedCursor.current=undefined;
    }).catch(caught=>{
      if(controller.signal.aborted)return;
      failedCursor.current=cursor;setError(caught instanceof Error?caught.message:'Browse unavailable');
    }).finally(()=>{if(active.current===controller){active.current=undefined;setLoading(false);}});
  },[enabled,load]);
  const refresh=useCallback(()=>{
    if(!enabled||!visibleRef.current||active.current)return;
    needsRefresh.current=false;
    const controller=new AbortController();active.current=controller;setLoading(true);setError(undefined);
    const count=Math.max(1,pages.current);
    void (async()=>{
      const refreshed:T[]=[];const seen=new Set<string>();let cursor:string|undefined,following:string|null=null,loaded=0;
      for(;loaded<count;){
        const page=await load(cursor,controller.signal);if(controller.signal.aborted)return;
        refreshed.push(...page.items);following=page.nextCursor;loaded++;
        if(following===null)break;
        if(following===cursor||seen.has(following))throw Error('Browse pagination did not advance');
        seen.add(following);cursor=following;
      }
      pages.current=loaded;failedRefresh.current=false;failedCursor.current=undefined;
      setItems(refreshed);setNext(following);
    })().catch(caught=>{
      if(!controller.signal.aborted){failedRefresh.current=true;setError(caught instanceof Error?caught.message:'Browse unavailable');}
    }).finally(()=>{if(active.current===controller){active.current=undefined;setLoading(false);}});
  },[enabled,load]);
  useEffect(()=>{
    setItems(undefined);setNext(null);setError(undefined);setLoading(false);pages.current=0;
    failedCursor.current=undefined;failedRefresh.current=false;needsRefresh.current=false;
    request();return()=>{active.current?.abort();active.current=undefined;};
  },[request]);
  useEffect(()=>{
    if(revision.current!==refreshRevision){revision.current=refreshRevision;needsRefresh.current=true;}
    if(!visible||active.current)return;
    if(needsRefresh.current)refresh();
    else if(items===undefined&&!error&&!loading)request();
  },[visible,refreshRevision,items,error,loading,request,refresh]);
  return {items,next,error,loading,retry:()=>failedRefresh.current?refresh():request(failedCursor.current),
    loadMore:()=>{if(next)request(next);}};
}
