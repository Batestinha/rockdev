import {useLanguage} from './language.js';
import {useEffect,useState} from "react";
import {Alert,Button,Image,Skeleton,Typography} from "antd";
import {authorizeTopoPreview} from "./media-api.js";

export function TopoPreview({ photoId, alt, revisionId, updating, lineMissing }: {
  photoId: string; alt: string; revisionId?: string; updating: boolean; lineMissing: boolean;
}) {
  const {t,tm}=useLanguage();
  const [image, setImage] = useState<{photoId:string;url:string}>();
  const url=image?.photoId===photoId?image.url:undefined;
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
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
        if(!controller.signal.aborted){setImage({photoId,url:authorization.url});setError(undefined);}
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
  }, [photoId, revisionId, retry]);
  return <div className="topo-preview">
    {url ? <Image src={url} alt={alt} className="boulder-photo" referrerPolicy="no-referrer"
      preview={{ mask: "Open large viewer" }} /> : !error ? <Skeleton.Image active /> : null}
    {error ? <Alert type="warning" message={t("Preview unavailable")} description={tm(error)}
        action={<Button onClick={() => setRetry(value => value + 1)}>{t("Retry preview")}</Button>} /> : null}
    {updating ? <Typography.Text type="secondary">{t("Updating preview…")}</Typography.Text> : null}
    {lineMissing ? <Typography.Text type="secondary">{t("No route line is visible yet. Open topo editor to draw it.")}</Typography.Text> : null}
  </div>;
}

