import {useLanguage} from './language.js';
import {useEffect,useState,type ReactNode} from "react";
import {Typography} from "antd";
import {ExplorerProvider,TopoViewer,ClimbLinePending,type TopoPresentation,type TopoProblemDetails} from '@topomare/rockexplorer';
import '@topomare/rockexplorer/styles.css';
import {authorizeTopoPreview} from "./media-api.js";

export function TopoPreview({ photoId, alt, revisionId, updating, lineMissing, problems, actions, pendingReasons=[],withholdPreview=false }: {
  actions?:ReactNode;pendingReasons?:readonly string[];withholdPreview?:boolean;
  problems?:readonly TopoProblemDetails[]|undefined;photoId: string; alt: string; revisionId?: string; updating: boolean; lineMissing: boolean;
}) {
  const {t,tm}=useLanguage();
  const [image, setImage] = useState<{photoId:string;url:string;presentation?:TopoPresentation}>();
  const url=image?.photoId===photoId?image.url:undefined;
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if(withholdPreview)return;
    const controller=new AbortController();
    let pending:HTMLImageElement|undefined;
    let timeout:number|undefined;
    setError(undefined);
    void authorizeTopoPreview(photoId,controller.signal).then((authorization) => {
      if(controller.signal.aborted)return;
      pending=new window.Image();
      pending.referrerPolicy="no-referrer";
      const failed=()=>{
        if(!controller.signal.aborted)setError("The updated preview could not load. Retry preview.");
      };
      timeout=window.setTimeout(failed,45_000);
      pending.onload=()=>{
        window.clearTimeout(timeout);
        if(!controller.signal.aborted){setImage({photoId,url:authorization.url,...(authorization.presentation?{presentation:authorization.presentation}:{})});setError(undefined);}
      };
      pending.onerror=()=>{window.clearTimeout(timeout);failed();};
      pending.src=authorization.url;
    }).catch((caught) => {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Preview unavailable");
    });
    return () => {
      controller.abort();window.clearTimeout(timeout);
      if(pending){pending.onload=null;pending.onerror=null;pending.src="";}
    };
  }, [photoId, revisionId, retry,withholdPreview]);
  if(withholdPreview)return <div className="topo-preview"><ExplorerProvider t={t}>
    {pendingReasons.map(reason=><ClimbLinePending key={reason} reason={reason} expanded/>)}{actions}
  </ExplorerProvider></div>;
  return <div className="topo-preview">
    <ExplorerProvider t={t}>{pendingReasons.map(reason=><ClimbLinePending key={reason} reason={reason}/>)}</ExplorerProvider>
    <ExplorerProvider t={t}><TopoViewer url={url} alt={alt} error={error?tm(error):undefined}
      problems={problems} actions={actions} presentation={image?.photoId===photoId?image.presentation:undefined} pending={updating} onRetry={()=>setRetry(value=>value+1)}/></ExplorerProvider>
    {lineMissing ? <Typography.Text type="secondary">{t("No route line is visible yet. Open topo editor to draw it.")}</Typography.Text> : null}
  </div>;
}

