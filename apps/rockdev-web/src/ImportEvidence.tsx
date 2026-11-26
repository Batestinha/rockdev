import {useEffect,useState} from 'react';
import {Button,Typography} from 'antd';
import {TopoCard,TopoViewer} from '@topomare/rockexplorer';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {z} from 'zod';
import {importsPath} from './imports-api.js';
import {useLanguage} from './language.js';

export function ImportEvidence({page,number,quote,image=true}:{page:string;number:number;quote?:string;image?:boolean}) {
  const {t}=useLanguage(),[open,setOpen]=useState(false),[text,setText]=useState('');
  useEffect(()=>{
    if(!open||image)return;
    const controller=new AbortController();
    void apiRequest(importsPath+'/pages/'+page+'/text',{signal:controller.signal,cache:'no-store'}).then(async response=>{
      if(!response.ok)throw new Error();const value=await response.text();if(!controller.signal.aborted)setText(value.slice(0,100000));
    }).catch(()=>{if(!controller.signal.aborted)setText(t('Unable to load source information.'));});
    return ()=>controller.abort();
  },[open,image,page,t]);
  const label=t('Source page {number}',{number});
  return <div><Button type="link" aria-expanded={open} onClick={()=>setOpen(!open)}>{t('Page {number}',{number})}</Button>
    {quote?<Typography.Text>{quote}</Typography.Text>:null}
    {open?(image?<TopoViewer url={'/api'+importsPath+'/pages/'+page+'/image'} alt={label}/>:<Typography.Paragraph>{text}</Typography.Paragraph>):null}
  </div>;
}
const proposedMedia=z.object({assetId:z.string().uuid(),kind:z.enum(['PHOTO','GUIDE_DRAWING','SOURCE_MAP']),attribution:z.string().nullish()});

export function ProposedPhotos({records,proposal}:{records:readonly {fields:Record<string,unknown>}[];proposal:string}) {
  const {t}=useLanguage(),images=new Map<string,z.infer<typeof proposedMedia>>();
  for(const {fields} of records) {
    if(!Array.isArray(fields.media))continue;
    for(const item of fields.media) {
      const media=proposedMedia.safeParse(item);
      if(media.success)images.set(media.data.kind+':'+media.data.assetId,media.data);
    }
  }
  return <>{Array.from(images,([key,media])=>{
    const title=t(media.kind==='GUIDE_DRAWING'?'Guide drawing':media.kind==='SOURCE_MAP'?'Source map':'Climb photograph');
    const caption=media.kind==='PHOTO'?media.attribution:[title,media.attribution].filter(Boolean).join(' · ');
    return <TopoCard key={key} attribution={caption} preview={<TopoViewer
      url={'/api'+importsPath+'/climb-proposals/'+proposal+'/media/'+media.assetId} alt={caption||title}/>}/>;
  })}</>;
}
