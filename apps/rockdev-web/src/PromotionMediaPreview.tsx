import { Alert, BodyParagraph, Button, Image, Pager } from "@topomare/ui";
import {useLanguage} from './language.js';
import {useState} from 'react';

import {GradeChip} from '@topomare/rockexplorer';
import type {RockdevCurrentPlacePromotionSnapshot} from '@topomare/rockdev-contracts';
import {authorizePhotoRead} from './media-api.js';

function PhotoPreview({id,index}:{id:string;index:number}){
  const {t,tm}=useLanguage();
  const [url,setUrl]=useState<string>(),[error,setError]=useState<string>(),[loading,setLoading]=useState(false);
  const load=async()=>{setLoading(true);setError(undefined);try{setUrl((await authorizePhotoRead(id)).url);}
    catch(e){setError(e instanceof Error?e.message:'Photo preview unavailable');}finally{setLoading(false);}};
  return <div>{url?<Image src={url} alt={t("Snapshot photo {value1}", {value1: index})} style={{maxHeight:240,objectFit:'contain'}} />:
    <Button busy={loading} onClick={()=>void load()}>{t("View photo {value1}", {value1: index})}</Button>}
    {error?<Alert tone="warning" title={tm(error)} />:null}</div>;
}
export function PromotionMediaPreview({snapshot}:{snapshot:RockdevCurrentPlacePromotionSnapshot}){
  const {t,tm}=useLanguage();
  const [page,setPage]=useState(1),photos=snapshot.media.photos;
  return <>
    {photos.slice((page-1)*12,page*12).map((photo,index)=>{
      const topo=snapshot.envelope.changes.find(c=>c.entityKind==='TOPO'&&'drawingDocumentId' in c&&c.drawingDocumentId===photo.drawingDocumentId);
      const exported=snapshot.media.exports.find(e=>e.drawingDocumentId===photo.drawingDocumentId);
      return <article className="promotion-photo-preview" key={photo.id}>
        <PhotoPreview id={photo.id} index={(page-1)*12+index+1}/>
        <BodyParagraph>{exported ? t("Verified topo · {value1} semantic lines", {value1: exported.lineIds.length}) : t("Protected source photo")}</BodyParagraph>
        {topo?.entityKind==='TOPO'?topo.lines.map(line=>{
          const ref=line.problem.kind==='SOURCE'?line.problem.localRef:undefined;
          const problem=snapshot.envelope.changes.find(c=>c.entityKind==='PROBLEM'&&c.localRef===ref);
          return <p key={line.layerId}><strong>{line.label}</strong>{problem?.entityKind==='PROBLEM'?<> · {problem.name}<br/>
            {'gradeValue' in problem&&problem.gradeValue?<GradeChip grade={problem.gradeValue}/>:null}<br/>
            {'description' in problem?problem.description:null}</>:null}</p>;
        }):null}
      </article>;
    })}
    {photos.length>12?<Pager page={page} pageSize={12} total={photos.length} onPageChange={setPage} />:null}
  </>;
}
