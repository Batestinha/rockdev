import {useEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';

/** A new document for each account attempt: Google only loads once per window.
 * This is same-origin SDK isolation, not a security boundary. Credentials stay
 * in memory; none are placed in the frame URL, browser storage or its HTML. */
export function Google3DFrame({children}:{children:(frame:Window)=>ReactNode}){
  const iframe=useRef<HTMLIFrameElement>(null);
  const [documentTarget,setDocumentTarget]=useState<Document>();
  useEffect(()=>{
    if(!documentTarget)return;
    const style=documentTarget.createElement('style');
    style.textContent='html,body,#google-3d-root,.site-map{width:100%!important;height:100%!important;min-height:0!important;margin:0!important}';
    const clones:Node[]=[];
    const sync=()=>{
      for(const node of clones)node.parentNode?.removeChild(node);clones.length=0;
      for(const source of document.head.querySelectorAll('style,link[rel="stylesheet"]')){
        const node=source.cloneNode(true);documentTarget.head.append(node);clones.push(node);
      }
      documentTarget.head.append(style);
      documentTarget.documentElement.lang=document.documentElement.lang;
      documentTarget.documentElement.className=document.documentElement.className;
      documentTarget.body.className=document.body.className;
      documentTarget.documentElement.dataset.theme=document.documentElement.dataset.theme??'';
    };
    sync();const observer=new MutationObserver(sync);
    observer.observe(document.head,{childList:true,subtree:true,characterData:true,attributes:true});
    observer.observe(document.documentElement,{attributes:true});observer.observe(document.body,{attributes:true});
    return()=>observer.disconnect();
  },[documentTarget]);
  return <>
    <iframe ref={iframe} title="Google 3D map" src="/google-3d-frame.html" className="site-map"
      style={{width:'100%',border:0,display:'block'}} onLoad={()=>{
        const target=iframe.current?.contentDocument;
        if(target?.location.origin===window.location.origin&&target.location.pathname==='/google-3d-frame.html')setDocumentTarget(target);
      }}/>
    {documentTarget?.defaultView&&documentTarget.getElementById('google-3d-root')?
      createPortal(children(documentTarget.defaultView),documentTarget.getElementById('google-3d-root')!):null}
  </>;
}
