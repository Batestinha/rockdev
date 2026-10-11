import {useRef,useState,type DragEvent} from 'react';
import {Alert,Button,Space,Typography} from 'antd';
import {Camera,ImagePlus} from 'lucide-react';
import {useLanguage} from './language.js';

/** Acquire original files only. Each caller owns validation, uploads and saving. */
export function PhotoSourcePicker({multiple=false,disabled=false,label='Photo selection',
  inputLabel='Choose photo',cameraLabel='Take photo',chooseLabel,onFiles}:{
  multiple?:boolean;disabled?:boolean;label?:string;inputLabel?:string;cameraLabel?:string;
  chooseLabel?:string;onFiles:(files:File[])=>void|Promise<void>;
}){
  const {t,tm}=useLanguage();
  const library=useRef<HTMLInputElement>(null),camera=useRef<HTMLInputElement>(null);
  const dragDepth=useRef(0),selecting=useRef(false);
  const [dragging,setDragging]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState<string>();
  const blocked=disabled||busy;
  const select=async(files:File[])=>{
    if(disabled||selecting.current||!files.length)return;
    if(!multiple&&files.length!==1){setError('Choose only one photo for this action.');return;}
    selecting.current=true;setBusy(true);setError(undefined);
    try{await onFiles(files);}
    catch(caught){setError(caught instanceof Error?caught.message:'Could not select photos.');}
    finally{selecting.current=false;setBusy(false);}
  };
  const fileDrag=(event:DragEvent)=>event.dataTransfer.types.includes('Files');
  return <section className="photo-source-picker" aria-label={t(label)} aria-disabled={blocked}
    data-dragging={dragging&&!blocked}
    onDragEnter={event=>{if(!fileDrag(event))return;event.preventDefault();event.stopPropagation();
      if(++dragDepth.current===1&&!blocked)setDragging(true);}}
    onDragOver={event=>{if(!fileDrag(event))return;event.preventDefault();event.stopPropagation();event.dataTransfer.dropEffect=blocked?'none':'copy';}}
    onDragLeave={event=>{if(!fileDrag(event))return;event.preventDefault();event.stopPropagation();
      if(--dragDepth.current<=0){dragDepth.current=0;setDragging(false);}}}
    onDrop={event=>{if(!fileDrag(event))return;event.preventDefault();event.stopPropagation();dragDepth.current=0;setDragging(false);
      if(!blocked)void select(Array.from(event.dataTransfer.files));}}>
    <Typography.Text className="photo-source-drop-hint" type="secondary">
      {t(multiple?'Drop photos here':'Drop one photo here')}
    </Typography.Text>
    <Space wrap className="photo-source-actions">
      <Button icon={<ImagePlus size={16} aria-hidden="true"/>} disabled={blocked} onClick={()=>library.current?.click()}>
        {chooseLabel?t(chooseLabel):<><span className="photo-source-desktop">{t('Browse photos')}</span>
          <span className="photo-source-mobile">{t(multiple?'Choose photos':'Choose photo')}</span></>}
      </Button>
      <Button className="photo-source-camera" icon={<Camera size={16} aria-hidden="true"/>}
        disabled={blocked} onClick={()=>camera.current?.click()}>{t('Take photo')}</Button>
    </Space>
    <input ref={library} className="photo-file-input" type="file" multiple={multiple}
      accept="image/jpeg,image/png,image/webp" aria-label={t(inputLabel)} disabled={blocked}
      onChange={event=>{const files=Array.from(event.currentTarget.files??[]);event.currentTarget.value='';void select(files);}}/>
    <input ref={camera} className="photo-file-input" type="file" capture="environment"
      accept="image/jpeg,image/png,image/webp" aria-label={t(cameraLabel)} disabled={blocked}
      onChange={event=>{const files=Array.from(event.currentTarget.files??[]);event.currentTarget.value='';void select(files);}}/>
    {error?<Alert type="error" message={tm(error)}/>:null}
  </section>;
}
