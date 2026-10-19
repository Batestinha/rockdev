import {useEffect,useRef,useState} from 'react';
import {Button,Dropdown} from 'antd';
import {ImagePlus,MapPinPlus} from 'lucide-react';
import {useLanguage} from './language.js';

export function ProposalMenu({mobile=false,navigation=false,panelOpen=false,photoEnabled,canPhoto,onChoose}:{
  mobile?:boolean;navigation?:boolean;panelOpen?:boolean;photoEnabled:boolean;canPhoto:boolean;
  onChoose:(method:'coordinates'|'photo')=>void;
}){
  const {t}=useLanguage(),[open,setOpen]=useState(false);
  const trigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!open)return;
    const close=(event:KeyboardEvent)=>{if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();setOpen(false);trigger.current?.focus({preventScroll:true});
    }};
    window.addEventListener('keydown',close,true);
    return()=>window.removeEventListener('keydown',close,true);
  },[open]);
  const button=<Button ref={trigger} className={mobile?'workspace-mobile-propose-fab':''}
    data-panel-open={panelOpen} size={mobile?'middle':'small'} shape={mobile?'round':'default'} type="primary"
    icon={<MapPinPlus size={mobile||navigation?20:17} aria-hidden="true"/>}
    aria-haspopup={photoEnabled?'menu':undefined} aria-expanded={photoEnabled?open:undefined}
    onClick={()=>{if(!photoEnabled)onChoose('coordinates');}}>
    {t('Propose')}{photoEnabled?<span className="proposal-chevron" aria-hidden="true"/>:null}
  </Button>;
  return photoEnabled?<Dropdown trigger={['click']} placement={mobile||navigation?'topRight':'bottomRight'}
    open={open} onOpenChange={setOpen} overlayClassName="proposal-method-menu"
    menu={{items:[
      {key:'coordinates',label:t('From coordinates'),icon:<MapPinPlus size={18} aria-hidden="true"/>},
      {key:'photo',label:t('From geotagged photo'),icon:<ImagePlus size={18} aria-hidden="true"/>,disabled:!canPhoto},
    ],onClick:({key})=>{setOpen(false);onChoose(key as 'coordinates'|'photo');}}}>{button}</Dropdown>:button;
}
