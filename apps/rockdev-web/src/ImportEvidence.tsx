import {useEffect,useState} from 'react';
import {Button,Typography} from 'antd';
import {PublishedTopos,TopoCard,TopoViewer} from '@topomare/rockexplorer';
import {MediaReferenceSchema} from '@topomare/rockexplorer/climbing/model';
import {mediaViews} from '@topomare/rockexplorer/climbing/media-views';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {z} from 'zod';
import {importQuery,importsPath} from './imports-api.js';
import {useLanguage} from './language.js';

export function MarkedExcerpt({text,query,limit=480}:{text:string;query:string;limit?:number}) {
  const match=query?text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase()):-1;
  if(match<0)return <>{text.slice(0,limit)}{text.length>limit?'…':''}</>;
  const start=Math.max(0,match-Math.floor(limit/3)),end=Math.min(text.length,Math.max(start+limit,match+query.length));
  return <>{start?'…':''}{text.slice(start,match)}<mark>{text.slice(match,match+query.length)}</mark>{text.slice(match+query.length,end)}{end<text.length?'…':''}</>;
}

export function ImportEvidence({page,number,quote,image=true,highlight}:{page:string;number:number;quote?:string;image?:boolean;highlight?:string}) {
  const {t}=useLanguage(),[open,setOpen]=useState(false),[text,setText]=useState('');
  useEffect(()=>{
    if(!open)return;
    const controller=new AbortController();
    const needle=(highlight||quote||'').slice(0,200);
    void apiRequest(importsPath+'/pages/'+page+'/text'+importQuery({excerpt:1,q:needle}),{signal:controller.signal,cache:'no-store'}).then(async response=>{
      if(!response.ok)throw new Error();const value=await response.text();if(!controller.signal.aborted)setText(value);
    }).catch(()=>{if(!controller.signal.aborted)setText(t('Unable to load source information.'));});
    return ()=>controller.abort();
  },[open,page,quote,highlight,t]);
  const label=t('Source page {number}',{number}),path='/api'+importsPath+'/pages/'+page;
  return <div><Button type="link" aria-expanded={open} onClick={()=>setOpen(!open)}>{t('Page {number}',{number})}</Button>
    {quote?<Typography.Text>{quote}</Typography.Text>:null}
    {open?<div>{image?<TopoViewer url={path+'/image'} alt={label}/>:null}
      {text?<Typography.Paragraph><MarkedExcerpt text={text} query={(highlight||quote||'').slice(0,200)} limit={3000}/></Typography.Paragraph>:null}
      <a href={path+'/text'} target="_blank" rel="noreferrer">{t('Open complete text')}</a> · <a href={path+'/original'} download>{t('Download original')}</a>
    </div>:null}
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
  const documentary=media.filter(item=>item.documentaryPhoto);
  // Keep typed, separately cited photos out of topo grouping and generic fallbacks.
  const documentaryIds=new Set(documentary.map(item=>item.assetId));
  const topos=mediaViews(media).filter(group=>group.members.some(item=>item.kind==='TOPO')).flatMap(group=>group.members);
  const shownPhotos=new Set(topos.filter(item=>item.kind==='PHOTO').map(item=>item.assetId));
  const url=(assetId:string)=>'/api'+importsPath+'/climb-proposals/'+proposal+'/media/'+assetId;
  return <>{documentary.length?<PublishedTopos media={documentary} name={name} imageUrl={item=>url(item.assetId)}/>:null}{topos.length?<PublishedTopos media={topos} name={name} imageUrl={item=>url(item.assetId)}/>:null}
  {Array.from(images,([key,media])=>{
    if(media.kind==='PHOTO'&&(shownPhotos.has(media.assetId)||documentaryIds.has(media.assetId)))return null;
    const title=t(media.kind==='GUIDE_DRAWING'?'Guide drawing':media.kind==='SOURCE_MAP'?'Source map':'Climb photograph');
    const caption=media.kind==='PHOTO'?media.attribution:[title,media.attribution].filter(Boolean).join(' · ');
    return <TopoCard key={key} attribution={caption} preview={<TopoViewer
      url={url(media.assetId)} alt={caption||title}/>}/>;
  })}</>;
}
