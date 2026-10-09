import {startTransition,useEffect,useRef,useState} from 'react';
import {useMapLayers} from '../src/useMapLayers.js';

// Model the surrounding workspace's substantial React tree while real layer
// responses arrive during navigation. The mesh-only fixture previously missed
// synchronous follow-up renders after a transitioned viewport publication.
function WorkspaceRow({revision,index}:{revision:number;index:number}){
  const until=performance.now()+1;while(performance.now()<until){}
  return <span>{revision}:{index}</span>;
}
export function MapDataChurnFixture({observe}:{observe:(value:{responses:number;renders:number})=>void}){
  const [revision,setRevision]=useState(0),responses=useRef(0);
  const raster=useMapLayers(true,{west:-9.16+revision*.000001,east:-9.14,south:38.74,north:38.76});
  useEffect(()=>{const timer=setInterval(()=>startTransition(()=>setRevision(n=>n+1)),450);
    return()=>clearInterval(timer);},[]);
  useEffect(()=>{if(raster.catalog)responses.current++;observe({responses:responses.current,renders:revision});},[raster.catalog]);
  // This observer is diagnostic-only and carries no state back into React.
  observe({responses:responses.current,renders:revision});
  return <div hidden aria-label="Synthetic workspace update load">
    {Array.from({length:65},(_,index)=><WorkspaceRow key={index} revision={revision} index={index}/>)}</div>;
}
