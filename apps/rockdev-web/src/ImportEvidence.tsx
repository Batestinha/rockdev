import {useEffect,useState} from 'react';
import {Button,Typography} from 'antd';
import {PublishedTopos,TopoCard,TopoViewer} from '@topomare/rockexplorer';
import {MediaReferenceSchema} from '@topomare/rockexplorer/climbing/model';
import {mediaViews} from '@topomare/rockexplorer/climbing/media-views';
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
const proposedMedia=z.object({assetId:z.string().uuid(),kind:z.enum(['PHOTO','GUIDE_DRAWING','SOURCE_MAP','TOPO']),attribution:z.string().nullish(),status:z.string().optional()});

export function ProposedPhotos({records,proposal,name}:{records:readonly {fields:Record<string,unknown>}[];proposal:string;name:string}) {
  const {t}=useLanguage(),images=new Map<string,z.infer<typeof proposedMedia>>();
  const media:z.infer<typeof MediaReferenceSchema>[]=[];
  for(const {fields} of records) {
    if(!Array.isArray(fields.media))continue;
    for(const item of fields.media) {
      const parsed=proposedMedia.safeParse(item);
      if(!parsed.success||parsed.data.status==='ARCHIVED')continue;
      if(parsed.data.kind==='PHOTO'||parsed.data.kind==='TOPO') {
        const reference=MediaReferenceSchema.safeParse(item);
        if(reference.success)media.push(reference.data);
      }
      if(parsed.data.kind!=='TOPO')images.set(parsed.data.kind+':'+parsed.data.assetId,parsed.data);
    }
  }
  const topos=mediaViews(media).filter(group=>group.members.some(item=>item.kind==='TOPO')).flatMap(group=>group.members);
  const shownPhotos=new Set(topos.filter(item=>item.kind==='PHOTO').map(item=>item.assetId));
  const url=(assetId:string)=>'/api'+importsPath+'/climb-proposals/'+proposal+'/media/'+assetId;
  return <>{topos.length?<PublishedTopos media={topos} name={name} imageUrl={item=>url(item.assetId)}/>:null}
  {Array.from(images,([key,media])=>{
    if(media.kind==='PHOTO'&&shownPhotos.has(media.assetId))return null;
    const title=t(media.kind==='GUIDE_DRAWING'?'Guide drawing':media.kind==='SOURCE_MAP'?'Source map':'Climb photograph');
    const caption=media.kind==='PHOTO'?media.attribution:[title,media.attribution].filter(Boolean).join(' · ');
    return <TopoCard key={key} attribution={caption} preview={<TopoViewer
      url={url(media.assetId)} alt={caption||title}/>}/>;
  })}</>;
}
