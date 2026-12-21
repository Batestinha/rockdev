import { Alert, BodyText, DrawerPanel } from "@topomare/ui";
import {useLanguage} from './language.js';
import {useEffect,useState} from 'react';

import {LocalCartaLegend} from './LocalCartaLegend.js';
import {loadLocalCarta} from './local-carta-api.js';

export function LnegSheetLegendDrawer({code,onClose}:{code:string|undefined;onClose:()=>void}){
  const {t,tm}=useLanguage();
  const [local,setLocal]=useState<Awaited<ReturnType<typeof loadLocalCarta>>>();
  const [error,setError]=useState<string>();
  useEffect(()=>{
    let active=true;setLocal(undefined);setError(undefined);
    if(code)void loadLocalCarta(code).then(value=>{if(active)setLocal(value);})
      .catch(caught=>{if(active)setError(caught instanceof Error?caught.message:'Sheet legend unavailable');});
    return()=>{active=false;};
  },[code]);
  return <DrawerPanel title={local?.sheet.title??(code?t('LNEG sheet {value1}',{value1:code}):t('LNEG sheet'))} open={!!code} onDismiss={onClose} width="min(1020px, 94vw)" unmountOnClose className="lneg-sheet-drawer">
    {error?<Alert tone="info" withIcon title={tm(error)} />:local?<LocalCartaLegend value={local}/>:
      <BodyText>{t('Loading sheet…')}</BodyText>}
  </DrawerPanel>;
}
