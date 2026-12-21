import { Button } from "@topomare/ui";

import type {SelectionOperation} from './priority-selection.js';
import {useLanguage} from './language.js';

export function ScanCellSelectionTools({mode,onMode}:{mode:SelectionOperation;onMode:(value:SelectionOperation)=>void}){
  const {t}=useLanguage();
  return <div className="scan-cell-selection-tools" role="group" aria-label={t('Cell selection mode')}>
    {([['TOGGLE','Select / deselect'],['ADD','Add'],['REMOVE','Remove']] as const).map(([value,label])=>
      <Button key={value} aria-pressed={mode===value} variant={mode===value?'primary':'default'} onClick={()=>onMode(value)}>{t(label)}</Button>)}
  </div>;
}
