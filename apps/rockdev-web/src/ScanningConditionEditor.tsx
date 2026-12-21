import { Button, ComboBox, Input, InputNumber, Space } from "@topomare/ui";
import {useLanguage} from './language.js';

import type {ScanningCondition,RockdevGeoJsonArea} from '@topomare/rockdev-contracts';
const names={BOUNDARY:'Named boundary dataset',AREA:'Drawn or imported area',ADMIN_AREA:'Imported administrative area',GEOLOGY:'Geological units',
  DISTANCE:'Distance',DATA_READY:'Registered source data',COVERAGE:'Published coverage',TERRAIN:'Measured terrain'};
export function newScanningCondition(kind:ScanningCondition['kind']):ScanningCondition{
  switch(kind){
    case 'BOUNDARY':return {kind,snapshotId:'00000000-0000-4000-8000-000000000000',name:'Choose boundary'};
    case 'AREA':return {kind,name:'Survey area',geometry:{type:'Polygon',coordinates:[]}};
    case 'ADMIN_AREA':return {kind,snapshotId:'00000000-0000-4000-8000-000000000000',featureId:'boundary',name:'Choose area'};
    case 'GEOLOGY':return {kind,field:'LITHOLOGY',value:'granite',minimumPercent:50};
    case 'DISTANCE':return {kind,reference:'BOULDERS',metres:2000};
    case 'DATA_READY':return {kind,value:true};
    case 'COVERAGE':return {kind,value:'MISSING'};
    case 'TERRAIN':return {kind,metric:'SLOPE',minimum:0,maximum:45};
  }
}
export function ScanningConditionEditor({value,onChange,boundaries,regions,drawnArea,point,onDraw,onPoint,allowBoundary=true}:
  {value:ScanningCondition;onChange:(v:ScanningCondition)=>void;boundaries:{id:string;dataset:string;status:string}[];
    regions:{id:string;name:string}[];drawnArea:RockdevGeoJsonArea|undefined;point:[number,number]|undefined;
    onDraw:()=>void;onPoint:()=>void;allowBoundary?:boolean}){
  const {t}=useLanguage();
  return <Space direction="vertical" className="priority-condition" style={{width:'100%'}}>
    <ComboBox aria-label={t("Condition type")} value={value.kind} options={Object.entries(names).filter(([key])=>allowBoundary||key!=='BOUNDARY').map(([key,label])=>({value:key,label:t(label)}))} onChange={kind=>onChange(newScanningCondition(kind))} />
    {value.kind==='BOUNDARY'?<ComboBox aria-label={t("Boundary dataset")} value={value.snapshotId} options={boundaries.map(b=>({value:b.id,label:`${b.dataset} · ${b.status.toLowerCase()}`}))} onChange={id=>onChange({...value,snapshotId:id,name:boundaries.find(b=>b.id===id)?.dataset??'Boundary'})} />:null}
    {value.kind==='ADMIN_AREA'?<ComboBox aria-label={t("Imported area")} value={value.snapshotId} options={regions.map(r=>({value:r.id,label:r.name}))} onChange={id=>onChange({...value,snapshotId:id,featureId:id,name:regions.find(r=>r.id===id)?.name??'Imported area'})} />:null}
    {value.kind==='AREA'?<><Input aria-label={t("Area name")} value={value.name} onChange={e=>onChange({...value,name:e.target.value})} />
      <Space><Button onClick={onDraw}>{t("Draw area")}</Button><Button disabled={!drawnArea} onClick={()=>drawnArea&&onChange({...value,geometry:drawnArea})}>{t("Use drawn area")}</Button></Space>
      <small>{value.geometry.coordinates.length ? t("Area selected") : t("Draw or import an area before previewing.")}</small></>:null}
    {value.kind==='GEOLOGY'?<><ComboBox aria-label={t("Geological field")} value={value.field} options={[{value:'LITHOLOGY',label:t("Lithology")},{value:'UNIT',label:t("Unit name")}]} onChange={field=>onChange({...value,field})} />
      <Input aria-label={t("Geological value")} value={value.value} onChange={e=>onChange({...value,value:e.target.value})} />
      <label>{t("Minimum coverage (%) ")}<InputNumber min={0.001} max={100} value={value.minimumPercent} onChange={n=>onChange({...value,minimumPercent:n??50})} /></label></>:null}
    {value.kind==='DISTANCE'?<><ComboBox aria-label={t("Distance reference")} value={value.reference} options={[{value:'BOULDERS',label:t("Recorded boulders")},{value:'POINT',label:t("Chosen point")}]} onChange={reference=>onChange({...value,reference})} />
      <label>{t("Within metres ")}<InputNumber min={0} max={100000} value={value.metres} onChange={n=>onChange({...value,metres:n??0})} /></label>
      {value.reference==='POINT'?<><Space><Button onClick={onPoint}>{t("Pick point")}</Button><Button disabled={!point} onClick={()=>point&&onChange({...value,point})}>{t("Use picked point")}</Button></Space>
        <small>{value.point?`${value.point[1].toFixed(5)}, ${value.point[0].toFixed(5)}`:t('Choose a point.')}</small></>:null}</>:null}
    {value.kind==='DATA_READY'?<ComboBox aria-label={t("Registered source condition")} value={String(value.value)} options={[{value:'true',label:t("Registered")},{value:'false',label:t("Not yet registered")}]} onChange={v=>onChange({...value,value:v==='true'})} />:null}
    {value.kind==='COVERAGE'?<ComboBox aria-label={t("Coverage condition")} value={value.value} options={[{value:'MISSING',label:t("Missing usable coverage")},{value:'OUTDATED',label:t("Updated scans pending")},{value:'READY',label:t("Scans and publication ready")}]} onChange={v=>onChange({...value,value:v})} />:null}
    {value.kind==='TERRAIN'?<><ComboBox aria-label={t("Terrain measurement")} value={value.metric} options={[{value:'SLOPE',label:t("Mean slope (degrees)")},{value:'ROUGHNESS',label:t("Roughness (metres)")}]} onChange={metric=>onChange({...value,metric})} />
      <Space><label>{t("Minimum ")}<InputNumber min={0} max={10000} value={value.minimum} onChange={n=>onChange({...value,minimum:n??0})} /></label>
        <label>{t("Maximum ")}<InputNumber min={0} max={10000} value={value.maximum} onChange={n=>onChange({...value,maximum:n??0})} /></label></Space></>:null}
  </Space>;
}
