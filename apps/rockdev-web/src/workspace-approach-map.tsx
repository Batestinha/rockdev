import { Alert, Button, Card, ConfirmationDialog, DialogPanel, Space } from "@topomare/ui";
import {createContext,useContext,useEffect,useMemo,useRef,useState,type ComponentProps} from 'react';

import {type ApproachCoordinate,type ApproachSection} from '@topomare/rockdev-contracts';
import {presentApproachSections} from '@topomare/rockexplorer/climbing/access-presentation';
import {accessLinePieces} from './access-line-pieces.js';
import {approachPointNumbers} from './approach-point-numbers.js';
import type {ApproachDrawing} from './approach-drawing.js';
import {approachSnapRadiusRing} from './approach-drawing.js';
import {drawingSource} from './approach-auto-drawing.js';
import {savedPointMovable} from './approach-point-editing.js';
import type {WorkspaceMapEditing} from './workspace-map-editing.js';
import {useLanguage} from './language.js';

export type ApproachMapState={
  center:ApproachCoordinate;drawing?:ApproachDrawing;candidate?:ApproachSection;
  /** Follow-paths points that snapped: from the clicked point to where it joins the path. */snapLinks?:[ApproachCoordinate,ApproachCoordinate][];selectedPoint?:number;selectedSection?:number;
  comparisonPaths?:ApproachCoordinate[][];editing?:boolean;readOnly?:boolean;free?:boolean;radiusMetres?:number;
  reviewLabels?:{start:string;end:string};
  endpoints?:{id:string;name:string;coordinate:ApproachCoordinate}[];footprint?:GeoJSON.Polygon|GeoJSON.MultiPolygon;freeFinalEndpoint?:boolean;freeStart?:boolean;
  /** Segment ids that already exist, so the map can tell followed RockDev trails from new drawing. */existing?:string[];
};
export type ApproachMapVertex=import('./map-line-draft.js').MapLineVertex;
export type WorkspaceApproachDraft=import('./map-line-draft.js').MapLineDraft;
export type WorkspaceAccessPathChoice={sectorId?:string;approachId:string;pathId:string;name:string;preferred:boolean;preferenceTier:number|null};
export type WorkspaceAccessOverlay={
  sectorId:string;
  /** The walks' technical passages (core 2.8.1), marked on the map. */
  passages?:import('@topomare/rockexplorer').ExplorerPassageMarker[]|undefined;
  /** Each passage kind's translated name, for the 3D labels (the 2D map translates its own). */
  passageLabels?:Readonly<Record<string,string>>|undefined;
  /** "Obsoleto", for the 3D labels of obsolete walks, passages and parkings. */
  obsoleteLabel?:string|undefined;
  /** unverifiedName: the owner marks the name an unverified reading (core 2.6.2): "<name> · Não verificado" on the map. */
  parkings:{parkingId:string;name:string;estimated?:boolean|undefined;obsolete?:boolean|undefined;unverifiedName?:boolean|undefined;coordinate:ApproachCoordinate}[];
  /** obsolete: awaiting an update from its producer; a shared piece is obsolete only while every path drawing it is. */
  /** endsShortMetres: the walk's owner terminal stops short of its sector (UNREACHED, 2.5.1); only its last piece carries it. */
  lines:{lineId:string;coordinates:ApproachCoordinate[];connectorRanges?:[number,number][];preferred:boolean;obsolete?:boolean|undefined;endsShortMetres?:number|undefined;unverifiedName?:boolean|undefined;choices:WorkspaceAccessPathChoice[]}[];
  onParking:(parkingId:string)=>void;onPaths:(choices:WorkspaceAccessPathChoice[])=>void;
};
export const WorkspaceApproachMapContext=createContext<((value:WorkspaceMapEditing|undefined)=>void)|undefined>(undefined);

export function approachMapDraft(state:ApproachMapState):{data:GeoJSON.FeatureCollection;vertices:ApproachMapVertex[]}{
  const features:GeoJSON.Feature[]=[],vertices:ApproachMapVertex[]=[];
  const line=(kind:string,coordinates:ApproachCoordinate[],mode='FREE',color?:string,source?:string)=>{if(coordinates.length>=2)features.push({type:'Feature',properties:{kind,mode,...(color?{color}:{}),...(source?{source}:{})},geometry:{type:'LineString',coordinates}});};
  const existing=new Set(state.existing??[]);
  // One presentation for the complete edited path; provenance stays in the panel.
  const sectionLine=(kind:string,section:ApproachSection)=>{
    const presented=presentApproachSections([[section]]);if(!presented)return;
    const source=drawingSource(section,existing).toLowerCase();
    for(const piece of accessLinePieces(presented)){
      line(kind,piece.coordinates,section.mode,'#ff9e3d',piece.connector?'connector':source);
      if(state.editing&&piece.connector)features.push({type:'Feature',properties:{kind:'connector-end'},geometry:{type:'Point',coordinates:piece.coordinates.at(-1)!}});
    }
  };
  state.drawing?.sections.forEach(section=>sectionLine('section',section));
  if(state.drawing&&state.free)line('anchors',state.drawing.anchors,'FREE','#ff9e3d','new');
  if(state.candidate)sectionLine('candidate',state.candidate);
  for(const coordinates of state.comparisonPaths??[])line('candidate',coordinates);
  for(const link of state.snapLinks??[])line('snap-link',link);
  if(state.footprint)features.push({type:'Feature',properties:{kind:'sector'},geometry:state.footprint});
  if(state.radiusMetres)for(const anchor of state.drawing?.anchors??[])features.push({type:'Feature',properties:{kind:'radius'},geometry:{type:'Polygon',coordinates:[approachSnapRadiusRing(anchor,state.radiusMetres)]}});
  if(!state.editing)return {data:{type:'FeatureCollection',features},vertices:[]};
  const numbering=state.drawing?approachPointNumbers(state.drawing):undefined;
  const add=(vertex:ApproachMapVertex)=>{const previous=vertices.at(-1);
    if(previous&&previous.text===vertex.text){
      if(vertex.drag||!previous.drag)vertices[vertices.length-1]={...vertex,coordinate:previous.coordinate,selected:Boolean(vertex.selected||previous.selected)};
    }else vertices.push(vertex);
  };
  state.drawing?.sections.forEach((section,sectionIndex)=>{
    const points=section.mode==='FOLLOW'?section.anchors:section.coordinates;
    points.forEach((coordinate,vertex)=>{
      const number=numbering!.sections[sectionIndex]![vertex]!,editable=!state.readOnly&&savedPointMovable(state.drawing!,sectionIndex,vertex,!!state.freeStart,!!state.freeFinalEndpoint,numbering!);
      add({id:`section:${sectionIndex}:${vertex}`,coordinate,text:String(number),label:`Path point ${number}${editable?': drag or use arrow keys':''}`,
        selected:state.selectedSection===sectionIndex&&state.selectedPoint===vertex,
        ...(editable?{drag:{section:sectionIndex,vertex}}:{})});
    });
  });
  state.drawing?.anchors.forEach((coordinate,vertex)=>{
    if(vertex>1&&vertex===state.drawing!.anchors.length-1&&coordinate[0]===state.drawing!.anchors[0]![0]&&coordinate[1]===state.drawing!.anchors[0]![1])return;
    const number=numbering!.active[vertex]!;
    add({id:`anchor:${vertex}`,coordinate,text:String(number),label:`Path point ${number}`,selected:(state.selectedSection??-1)===-1&&state.selectedPoint===vertex,
      ...(!state.readOnly&&(vertex>0||state.freeStart&&!state.drawing?.sections.length)?{drag:{section:-1,vertex}}:{})});
  });
  // Endpoint names do not cover the numbered handle at the same coordinate.
  for(const endpoint of state.endpoints??[])if(!vertices.some(v=>v.coordinate[0]===endpoint.coordinate[0]&&v.coordinate[1]===endpoint.coordinate[1]))
    vertices.push({id:endpoint.id,label:endpoint.name,coordinate:endpoint.coordinate});
  // Review the route itself without overlapping edit handles at short joins.
  // Return to drawing to recover every numbered waypoint and its exact position.
  const first=vertices[0],last=vertices.at(-1);
  const displayed=state.reviewLabels&&first&&last&&first!==last?[
    {id:'review-start',coordinate:first.coordinate,text:'A',label:state.reviewLabels.start},
    {id:'review-end',coordinate:last.coordinate,text:'B',label:state.reviewLabels.end},
  ]:vertices;
  return {data:{type:'FeatureCollection',features},vertices:displayed};
}

export function WorkspaceApproachMapControls({onMapChange,onPick,onDrag,onSelectPoint,...state}:ApproachMapState&{
  onMapChange:(value:WorkspaceMapEditing|undefined)=>void;
  onSelectPoint?:(index:number,section?:number)=>void;onPick:(coordinate:ApproachCoordinate)=>void;onDrag?:(section:number,vertex:number,coordinate:ApproachCoordinate)=>void;
}){
  const {t}=useLanguage(),callbacks=useRef({onPick,onDrag,onSelectPoint});callbacks.current={onPick,onDrag,onSelectPoint};
  // Callback and array identities change on panel renders. Publish only actual
  // geometry changes so the workspace/panel bridge cannot trigger a render loop.
  const signature=JSON.stringify(state),stable=useMemo(()=>JSON.parse(signature) as ApproachMapState,[signature]);
  const [frame,setFrame]=useState<WorkspaceMapEditing['geometryFrame']>(),[error,setError]=useState<string>();
  useEffect(()=>{
    onMapChange({coordinatePicking:true,onCoordinatePick:(lng,lat)=>{if(!stable.readOnly)callbacks.current.onPick([lng,lat]);},
      approachDraft:{...approachMapDraft(stable),onDrag:(section,vertex,coordinate)=>callbacks.current.onDrag?.(section,vertex,coordinate),onSelectVertex:(index,section)=>callbacks.current.onSelectPoint?.(index,section)},
      ...(frame?{geometryFrame:frame}:{})});
  },[stable,frame,onMapChange]);
  useEffect(()=>()=>onMapChange(undefined),[onMapChange]);
  const locate=(coordinates:ApproachCoordinate[])=>setFrame({key:Date.now(),coordinates});
  return <Space direction="vertical" className="workspace-approach-map-controls">
    <Space wrap><Button onClick={()=>locate([stable.center,...(stable.endpoints??[]).map(e=>e.coordinate),...(stable.drawing?.sections.flatMap(s=>s.coordinates)??[]),...(stable.drawing?.anchors??[])])}>{t('Locate path')}</Button>
      <Button onClick={()=>{
        if(!navigator.geolocation){setError('GPS positioning is unavailable.');return;}
        navigator.geolocation.getCurrentPosition(position=>{setError(undefined);const point:ApproachCoordinate=[position.coords.longitude,position.coords.latitude];
          locate([point]);if(!stable.readOnly)callbacks.current.onPick(point);},e=>setError(e.message),{enableHighAccuracy:true,timeout:15000});
      }}>{t('Use my location')}</Button></Space>
    {error?<Alert tone="warning" title={error} />:null}
  </Space>;
}

/** Production access editing lives in the side panel, never in a map-blocking modal. */
export function ApproachEditorSurface({onDismiss,confirm,...props}:ComponentProps<typeof ConfirmationDialog>){
  const workspace=useContext(WorkspaceApproachMapContext),{t}=useLanguage();
  if(!workspace)return confirm
    ? <ConfirmationDialog {...props} onDismiss={onDismiss} confirm={confirm} />
    : <DialogPanel {...props} onDismiss={onDismiss} />;
  if(!props.open)return null;
  const {label,onPress,...button}=confirm??{};
  return <Card size="small" className="workspace-approach-editor" title={props.title} role="region" aria-label={typeof props.title==='string'?props.title:undefined}>
    {props.children}
    <Space wrap style={{marginTop:12}}>
      <Button {...props.cancelButton} disabled={Boolean(button.busy||props.cancelButton?.disabled)} onClick={onDismiss}>{props.cancelLabel??t('Cancel')}</Button>
      {onPress?<Button variant="primary" {...button} onClick={onPress}>{label??t('Save')}</Button>:null}
    </Space>
  </Card>;
}
