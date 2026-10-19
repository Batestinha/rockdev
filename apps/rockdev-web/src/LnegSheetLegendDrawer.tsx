import {useLanguage} from './language.js';
import {useEffect,useState} from 'react';
import {Alert,Drawer,Typography} from 'antd';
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
  return <Drawer title={local?.sheet.title??(code?t('LNEG sheet {value1}',{value1:code}):t('LNEG sheet'))}
    open={!!code} onClose={onClose} width="min(1020px, 94vw)" destroyOnHidden className="lneg-sheet-drawer">
    {error?<Alert type="info" showIcon message={tm(error)}/>:local?<LocalCartaLegend value={local}/>:
      <Typography.Text>{t('Loading sheet…')}</Typography.Text>}
  </Drawer>;
}
