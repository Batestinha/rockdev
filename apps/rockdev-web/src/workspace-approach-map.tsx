import {createContext,useContext,useEffect,useMemo,useRef,useState,type ComponentProps} from 'react';
import {Alert,Button,Card,Modal,Space,Typography} from 'antd';
import {pathDifficulty,type ApproachCoordinate,type ApproachSection} from '@topomare/rockdev-contracts';
import {trailColor} from './trail-map.js';
import type {ApproachDrawing} from './approach-drawing.js';
import {approachSnapRadiusRing} from './approach-drawing.js';
import {drawingSource} from './approach-auto-drawing.js';
import type {WorkspaceMapEditing} from './workspace-map-editing.js';
import {useLanguage} from './language.js';

export type ApproachMapState={
  center:ApproachCoordinate;drawing?:ApproachDrawing;candidate?:ApproachSection;
  comparisonPaths?:ApproachCoordinate[][];readOnly?:boolean;free?:boolean;radiusMetres?:number;
  endpoints?:{id:string;name:string;coordinate:ApproachCoordinate}[];footprint?:GeoJSON.Polygon;freeFinalEndpoint?:boolean;freeStart?:boolean;
  /** Segment ids that already exist, so the map can tell followed RockDev trails from new drawing. */existing?:string[];
};
export type ApproachMapVertex=import('./map-line-draft.js').MapLineVertex;
export type WorkspaceApproachDraft=import('./map-line-draft.js').MapLineDraft;
export type WorkspaceAccessPathChoice={approachId:string;pathId:string;name:string;preferred:boolean;preferenceTier:number|null};
export type WorkspaceAccessOverlay={
  sectorId:string;
  parkings:{parkingId:string;name:string;coordinate:ApproachCoordinate}[];
  lines:{lineId:string;coordinates:ApproachCoordinate[];preferred:boolean;choices:WorkspaceAccessPathChoice[]}[];
  onParking:(parkingId:string)=>void;onPaths:(choices:WorkspaceAccessPathChoice[])=>void;
};
export const WorkspaceApproachMapContext=createContext<((value:WorkspaceMapEditing|undefined)=>void)|undefined>(undefined);

export function approachMapDraft(state:ApproachMapState):{data:GeoJSON.FeatureCollection;vertices:ApproachMapVertex[]}{
  const features:GeoJSON.Feature[]=[],vertices:ApproachMapVertex[]=[];
  const line=(kind:string,coordinates:ApproachCoordinate[],mode='FREE',color?:string,source?:string)=>{if(coordinates.length>=2)features.push({type:'Feature',properties:{kind,mode,...(color?{color}:{}),...(source?{source}:{})},geometry:{type:'LineString',coordinates}});};
  const existing=new Set(state.existing??[]);
  // New drawing is dashed orange; followed RockDev and OSM paths are solid in their own colours.
  state.drawing?.sections.forEach(section=>{const source=drawingSource(section,existing);
    line('section',section.coordinates,section.mode,source==='NEW'?'#d9822b':section.mode==='FREE'?trailColor(pathDifficulty([section]).difficulty):undefined,source.toLowerCase());});
  if(state.drawing&&state.free)line('anchors',state.drawing.anchors,'FREE','#d9822b','new');
  if(state.candidate)line('candidate',state.candidate.coordinates,state.candidate.mode);
  for(const coordinates of state.comparisonPaths??[])line('candidate',coordinates);
  if(state.footprint)features.push({type:'Feature',properties:{kind:'sector'},geometry:state.footprint});
  if(state.radiusMetres)for(const anchor of state.drawing?.anchors??[])features.push({type:'Feature',properties:{kind:'radius'},geometry:{type:'Polygon',coordinates:[approachSnapRadiusRing(anchor,state.radiusMetres)]}});
  for(const endpoint of state.endpoints??[])vertices.push({id:endpoint.id,label:endpoint.name,coordinate:endpoint.coordinate});
  state.drawing?.sections.forEach((section,sectionIndex)=>section.coordinates.forEach((coordinate,vertex)=>{
    if(!state.readOnly&&section.mode==='FREE'&&!section.traversal&&(vertex>0||state.freeStart&&sectionIndex===0)&&(vertex<section.coordinates.length-1||
      state.freeFinalEndpoint&&sectionIndex===state.drawing!.sections.length-1&&vertex===section.coordinates.length-1))
      vertices.push({id:`section:${sectionIndex}:${vertex}`,coordinate,text:String(vertex+1),label:`Path point ${vertex+1}: drag or use arrow keys`,drag:{section:sectionIndex,vertex}});
  }));
  state.drawing?.anchors.forEach((coordinate,vertex)=>{if(vertex>1&&vertex===state.drawing!.anchors.length-1&&coordinate[0]===state.drawing!.anchors[0]![0]&&coordinate[1]===state.drawing!.anchors[0]![1])return;vertices.push({id:`anchor:${vertex}`,coordinate,text:String(vertex+1),label:`Path point ${vertex+1}`,
    ...(!state.readOnly&&state.free&&(vertex>0||state.freeStart&&!state.drawing?.sections.length)?{drag:{section:-1,vertex}}:{})});});
  return {data:{type:'FeatureCollection',features},vertices};
}

export function WorkspaceApproachMapControls({onMapChange,onPick,onDrag,...state}:ApproachMapState&{
  onMapChange:(value:WorkspaceMapEditing|undefined)=>void;
  onPick:(coordinate:ApproachCoordinate)=>void;onDrag?:(section:number,vertex:number,coordinate:ApproachCoordinate)=>void;
}){
  const {t}=useLanguage(),callbacks=useRef({onPick,onDrag});callbacks.current={onPick,onDrag};
  // Callback and array identities change on panel renders. Publish only actual
  // geometry changes so the workspace/panel bridge cannot trigger a render loop.
  const signature=JSON.stringify(state),stable=useMemo(()=>JSON.parse(signature) as ApproachMapState,[signature]);
  const [frame,setFrame]=useState<WorkspaceMapEditing['geometryFrame']>(),[error,setError]=useState<string>();
  useEffect(()=>{
    onMapChange({coordinatePicking:true,onCoordinatePick:(lng,lat)=>{if(!stable.readOnly)callbacks.current.onPick([lng,lat]);},
      approachDraft:{...approachMapDraft(stable),onDrag:(section,vertex,coordinate)=>callbacks.current.onDrag?.(section,vertex,coordinate)},
      ...(frame?{geometryFrame:frame}:{})});
  },[stable,frame,onMapChange]);
  useEffect(()=>()=>onMapChange(undefined),[onMapChange]);
  const locate=(coordinates:ApproachCoordinate[])=>setFrame({key:Date.now(),coordinates});
  return <Space direction="vertical" className="workspace-approach-map-controls">
    <Typography.Text>{t('Use the main map to place points and draw the approach.')}</Typography.Text>
    <Space wrap><Button onClick={()=>locate([stable.center,...(stable.endpoints??[]).map(e=>e.coordinate),...(stable.drawing?.sections.flatMap(s=>s.coordinates)??[])])}>{t('Locate path')}</Button>
      <Button onClick={()=>{
        if(!navigator.geolocation){setError('GPS positioning is unavailable.');return;}
        navigator.geolocation.getCurrentPosition(position=>{setError(undefined);const point:ApproachCoordinate=[position.coords.longitude,position.coords.latitude];
          locate([point]);if(!stable.readOnly)callbacks.current.onPick(point);},e=>setError(e.message),{enableHighAccuracy:true,timeout:15000});
      }}>{t('Use my location')}</Button></Space>
    {error?<Alert type="warning" message={error}/>:null}
  </Space>;
}

/** Production access editing lives in the side panel, never in a map-blocking modal. */
export function ApproachEditorSurface({onCancel,...props}:Omit<ComponentProps<typeof Modal>,'onCancel'>&{onCancel?:()=>void}){
  const workspace=useContext(WorkspaceApproachMapContext),{t}=useLanguage();
  if(!workspace)return <Modal {...props} {...(onCancel?{onCancel}:{})}/>;
  if(!props.open)return null;
  return <Card size="small" className="workspace-approach-editor" title={props.title} role="region" aria-label={typeof props.title==='string'?props.title:undefined}>
    {props.children}
    <Space wrap style={{marginTop:12}}>
      <Button {...props.cancelButtonProps} disabled={Boolean(props.confirmLoading||props.cancelButtonProps?.disabled)}
        onClick={()=>onCancel?.()}>{props.cancelText??t('Cancel')}</Button>
      {props.footer!==null&&props.onOk?<Button type="primary" {...props.okButtonProps} loading={Boolean(props.confirmLoading)}
        onClick={props.onOk}>{props.okText??t('Save')}</Button>:null}
    </Space>
  </Card>;
}
