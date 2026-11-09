import {useLanguage} from './language.js';
import {useState} from 'react';
import {Alert,Button,Image,Pagination,Typography} from 'antd';
import type {RockdevCurrentPlacePromotionSnapshot} from '@topomare/rockdev-contracts';
import {authorizePhotoRead} from './media-api.js';

function PhotoPreview({id,index}:{id:string;index:number}){
  const {t,tm}=useLanguage();
  const [url,setUrl]=useState<string>(),[error,setError]=useState<string>(),[loading,setLoading]=useState(false);
  const load=async()=>{setLoading(true);setError(undefined);try{setUrl((await authorizePhotoRead(id)).url);}
    catch(e){setError(e instanceof Error?e.message:'Photo preview unavailable');}finally{setLoading(false);}};
  return <div>{url?<Image src={url} alt={t("Snapshot photo {value1}", {value1: index})} style={{maxHeight:240,objectFit:'contain'}}/>:
    <Button loading={loading} onClick={()=>void load()}>{t("View photo {value1}", {value1: index})}</Button>}
    {error?<Alert type="warning" message={tm(error)}/>:null}</div>;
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
        <Typography.Paragraph>{exported ? t("Verified topo · {value1} semantic lines", {value1: exported.lineIds.length}) : t("Protected source photo")}</Typography.Paragraph>
        {topo?.entityKind==='TOPO'?topo.lines.map(line=>{
          const ref=line.problem.kind==='SOURCE'?line.problem.localRef:undefined;
          const problem=snapshot.envelope.changes.find(c=>c.entityKind==='PROBLEM'&&c.localRef===ref);
          return <p key={line.layerId}><strong>{line.label}</strong>{problem?.entityKind==='PROBLEM'?<> · {problem.name}<br/>
            {/* A grade printed without a system shows its value alone, never the UNSPECIFIED placeholder. */}
            {'gradeSystem' in problem&&problem.gradeSystem&&problem.gradeSystem!=='UNSPECIFIED'?`${problem.gradeSystem} `:null}{'gradeValue' in problem?problem.gradeValue:null}<br/>
            {'description' in problem?problem.description:null}</>:null}</p>;
        }):null}
      </article>;
    })}
    {photos.length>12?<Pagination size="small" current={page} pageSize={12} total={photos.length} onChange={setPage} showSizeChanger={false}/>:null}
  </>;
}
