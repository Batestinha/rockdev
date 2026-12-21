import { Alert, BodyParagraph, Button, ConfirmationDialog, LoadingIndicator, Space } from "@topomare/ui";
import {useEffect,useRef,useState} from 'react';

import {ArrowUp,ArrowDown,GripVertical} from 'lucide-react';
import type {BoulderPhotoOrder} from '@topomare/rockdev-contracts';
import {authorizePhotoRead,loadBoulderPhotoOrder,saveBoulderPhotoOrder} from './media-api.js';
import {useLanguage} from './language.js';

export function movePhoto(ids:readonly string[],photoId:string,target:number):string[]{
  const from=ids.indexOf(photoId);if(from<0||target<0||target>=ids.length)return [...ids];
  const next=ids.filter(id=>id!==photoId);next.splice(target,0,photoId);return next;
}
function Thumbnail({id,label}:{id:string;label:string}){
  const [url,setUrl]=useState<string>();
  useEffect(()=>{let active=true;void authorizePhotoRead(id).then(value=>{if(active)setUrl(value.url);}).catch(()=>undefined);return()=>{active=false;};},[id]);
  return url?<img src={url} alt={label} referrerPolicy="no-referrer" style={{width:80,height:60,objectFit:'contain',borderRadius:4}}/>:
    <span style={{width:80,minHeight:60,display:'grid',placeItems:'center'}}>{label}</span>;
}
export function PhotoOrderEditor({boulderId,disabled,onChanged}:{boulderId:string;disabled?:boolean;onChanged:()=>void}){
  const {t}=useLanguage(),[open,setOpen]=useState(false),[order,setOrder]=useState<BoulderPhotoOrder>(),[draft,setDraft]=useState<string[]>([]),
    [busy,setBusy]=useState(false),[error,setError]=useState(''),[refresh,setRefresh]=useState(0),dragged=useRef<string|undefined>(undefined),
    mutation=useRef<{mutationId:string;expectedRevision:number;photoIds:string[]}|undefined>(undefined);
  useEffect(()=>{if(!open)return;const abort=new AbortController();setOrder(undefined);setError('');mutation.current=undefined;
    void loadBoulderPhotoOrder(boulderId,abort.signal).then(value=>{if(!abort.signal.aborted){setOrder(value);setDraft(value.photoIds);}})
      .catch(()=>{if(!abort.signal.aborted)setError(t('Could not load the photo order.'));});return()=>abort.abort();
  },[open,boulderId,refresh,t]);
  const move=(id:string,index:number)=>{mutation.current=undefined;setDraft(current=>movePhoto(current,id,index));};
  const save=async()=>{if(!order||busy)return;setBusy(true);setError('');
    mutation.current??={mutationId:crypto.randomUUID(),expectedRevision:order.revision,photoIds:draft};
    try{await saveBoulderPhotoOrder(boulderId,mutation.current);setOpen(false);onChanged();}
    catch{setError(t('The photo order could not be saved. Retry, or reload if the photos changed.'));}finally{setBusy(false);}
  };
  return <><Button disabled={disabled??false} onClick={()=>setOpen(true)}>{t('Reorder photos')}</Button>
    <ConfirmationDialog title={t('Photo order')} open={open} onDismiss={()=>{if(!busy)setOpen(false);}} confirm={{ onPress: ()=>void save(), label: t('Save order'), busy: busy, disabled:!order?.canReorder||draft.join(',')===order.photoIds.join(',') }}>
      <BodyParagraph>{t('Drag photos or use the arrows. Problem numbers follow this order, then run left to right within each photo.')}</BodyParagraph>
      {error?<Alert tone="error" title={error} action={<Button disabled={busy} onClick={()=>setRefresh(value=>value+1)}>{t('Reload order')}</Button>} />:null}
      {!order&&!error?<LoadingIndicator />:<ol aria-label={t('Boulder photos')} style={{padding:0,listStyle:'none'}}>{draft.map((id,index)=><li key={id}
        draggable={!busy&&order?.canReorder} onDragStart={event=>{dragged.current=id;event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',id);}}
        onDragEnd={()=>{dragged.current=undefined;}} onDragOver={event=>{if(dragged.current&&!busy)event.preventDefault();}}
        onDrop={event=>{event.preventDefault();if(dragged.current&&!busy)move(dragged.current,index);dragged.current=undefined;}}
        style={{display:'flex',alignItems:'center',gap:8,padding:'8px 0',borderBottom:'1px solid var(--rd-border)'}}>
        <GripVertical aria-hidden="true" size={16}/><Thumbnail id={id} label={t('Photo {number}',{number:index+1})}/>
        <span style={{flex:1}}>{t('Photo {number}',{number:index+1})}</span><Space>
          <Button aria-label={t('Move photo {number} earlier',{number:index+1})} icon={<ArrowUp size={18}/>} disabled={busy||!order?.canReorder||index===0} onClick={()=>move(id,index-1)} />
          <Button aria-label={t('Move photo {number} later',{number:index+1})} icon={<ArrowDown size={18}/>} disabled={busy||!order?.canReorder||index===draft.length-1} onClick={()=>move(id,index+1)} />
        </Space></li>)}</ol>}
    </ConfirmationDialog></>;
}
