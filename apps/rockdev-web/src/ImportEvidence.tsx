import {useEffect,useState} from 'react';
import {Button,Typography} from 'antd';
import {TopoCard,TopoViewer} from '@topomare/rockexplorer';
import {apiRequest} from '@topomare/rockdev-web-ui';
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
export function ProposedPhotos({records,proposal}:{records:readonly {fields:Record<string,unknown>}[];proposal:string}) {
  const {t}=useLanguage(),photos=new Map<string,string>();
  for(const {fields} of records) {
    if(!Array.isArray(fields.media))continue;
    for(const entry of fields.media)if(entry?.kind==='PHOTO'&&typeof entry.assetId==='string'&&/^[0-9a-f-]{36}$/i.test(entry.assetId))
      photos.set(entry.assetId,typeof entry.attribution==='string'?entry.attribution:'');
  }
  return <>{Array.from(photos,([id,credit])=><TopoCard key={id} attribution={credit} preview={
    <TopoViewer url={'/api'+importsPath+'/climb-proposals/'+proposal+'/media/'+id} alt={credit||t('Climb photograph')}/>}/>)}</>;
}
