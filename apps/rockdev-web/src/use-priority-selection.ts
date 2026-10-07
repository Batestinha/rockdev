import {useCallback,useEffect,useRef,useState} from 'react';
import {PrioritySelectionResultSchema,PrioritySelectionPreviewSchema,type PrioritySelectedCell,type PrioritySelectionPreview} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {combineSelection,type SelectionGesture,type SelectionOperation} from './priority-selection.js';

export type ManualSelectionEdit={manualRequestId:string;expectedRevision:number;expectedGeneration:number;pauseAfterCompletion:boolean};
export function usePrioritySelection(online:boolean,manualRequestId?:string) {
  const [cells,setCells]=useState<PrioritySelectedCell[]>([]),[previewCells,setPreviewCells]=useState<PrioritySelectedCell[]>(),[mode,setMode]=useState<SelectionOperation>('REPLACE');
  const [preview,setPreview]=useState<PrioritySelectionPreview>(),[error,setError]=useState<string>(),[busy,setBusy]=useState(false),[count,setCount]=useState<number>();
  const [history,setHistory]=useState<PrioritySelectedCell[][]>([]),revision=useRef(0),controller=useRef<AbortController|undefined>(undefined),current=useRef(cells);current.current=cells;
  const commit=useCallback((next:PrioritySelectedCell[])=>{setHistory(h=>[...h,current.current].slice(-30));setCells(next);},[]);
  const gesture=useCallback(async(g:SelectionGesture)=>{
    const rev=++revision.current;controller.current?.abort();setPreviewCells(undefined);setCount(undefined);
    if('cancel' in g){setBusy(false);return;}
    if(!online){setError('Connect to resolve the survey cells. Your selection is retained.');return;}
    const ac=new AbortController();controller.current=ac;setBusy(true);setError(undefined);
    try{const r=await apiRequest('/v5/rockdev/detector/scanning/selection',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(g.geometry),signal:ac.signal});
      if(!r.ok){const e=await r.json().catch(()=>null);throw Error(e?.message??'Could not resolve selection. Try a smaller rectangle.');}
      const value=PrioritySelectionResultSchema.parse(await r.json());if(revision.current!==rev)return;setCount(value.count);
      if(value.oversized)throw Error(`${value.count} cells intersect this rectangle. The limit is 100; draw a smaller selection.`);
      const next=combineSelection(current.current,value.cells,g.operation);
      if(next.length>100)throw Error(`${next.length} cells would be selected. The limit is 100; remove cells first.`);
      if(g.preview)setPreviewCells(next);else{commit(next);setCount(undefined);}
    }catch(e){if(revision.current===rev&&!ac.signal.aborted)setError(e instanceof Error?e.message:'Could not resolve selection');}
    finally{if(revision.current===rev)setBusy(false);}
  },[online,commit]);
  const loadBatch=useCallback(async(id:string)=>{
    const rev=++revision.current;controller.current?.abort();const ac=new AbortController();controller.current=ac;
    setBusy(true);setError(undefined);setPreviewCells(undefined);setCount(undefined);
    try{
      const r=await apiRequest('/v5/rockdev/detector/scanning/selection',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({manualRequestId:id}),signal:ac.signal});
      if(!r.ok)throw Error('Could not load this selection. Refresh the scanning plan.');
      const value=PrioritySelectionResultSchema.parse(await r.json());if(revision.current!==rev)return false;
      setHistory([]);setCells(value.cells);setPreview(undefined);setMode('ADD');return true;
    }finally{if(revision.current===rev)setBusy(false);}
  },[]);
  useEffect(()=>{setPreview(undefined);if(!cells.length||!online)return;
    const ac=new AbortController();const timer=setTimeout(()=>{void(async()=>{try{
      const coordinates=cells.map(({x,y})=>({x,y}));
      const r=await apiRequest('/v5/rockdev/detector/scanning/preview',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(manualRequestId?{manualRequestId,cells:coordinates}:coordinates),signal:ac.signal});
      if(!r.ok)throw Error('Could not check selection readiness');const result=PrioritySelectionPreviewSchema.parse(await r.json());if(!ac.signal.aborted)setPreview(result);
    }catch(e){if(!ac.signal.aborted)setError(e instanceof Error?e.message:'Could not preview selection');}})();},200);
    return()=>{clearTimeout(timer);ac.abort();};
  },[cells,online,manualRequestId]);
  useEffect(()=>()=>controller.current?.abort(),[]);
  return {cells,displayCells:previewCells??cells,mode,setMode,gesture,loadBatch,preview,error,busy,count,canUndo:history.length>0,
    clear:()=>{void gesture({cancel:true});commit([]);},undo:()=>{void gesture({cancel:true});const last=history.at(-1);if(last){setCells(last);setHistory(h=>h.slice(0,-1));}}};
}
