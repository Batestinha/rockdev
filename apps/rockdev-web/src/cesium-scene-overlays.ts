import {discoveryMapModel} from './discovery-map.js';
import {moveSceneCamera,viewCamera} from './cesium-map-camera.js';
import {containerCamera} from '@topomare/rockexplorer/map/container-zoom';
import {mapPanelRightInset} from '@topomare/rockexplorer/map/selection-camera';
import {authoredTrailHit} from './trail-map.js';
import {accessLinePieces} from './access-line-pieces.js';
import {CesiumRockPatternFills,isRockPatternFeature} from './cesium-rock-patterns.js';
import {rockPatternMeanColor} from './rock-type-pattern.js';
import {osmMakiSvg} from './osm-label-rendering.js';
import {placeNameOnMap} from './map-overlay-policy.js';
import {drapedBoundaryPoints,fillMissingHeights} from './cesium-draped-boundary.js';
import {retainOsmLabelCollisions} from './cesium-osm-label-collisions.js';
import {osmLabelText,osmLabelStyle} from '@topomare/rockdev-contracts';
import {outdoorWayFacts,outdoorDashMask,OUTDOOR_OFFICIAL_ROUTE,OUTDOOR_AUTHORED_DASH,OUTDOOR_LINE_HALO,OUTDOOR_WATER} from '@topomare/rockexplorer/map/vocabulary';
import {APPROACH_COLOR,PREFERRED_APPROACH_COLOR} from '@topomare/rockexplorer/map/access-presentation';
import {obsoletePresentation} from '@topomare/rockexplorer/map/obsolete-presentation';
import {ArcType,JulianDate,Cartesian2,Cartesian3,ClassificationType,Color,Credit,CustomDataSource,HeightReference,HorizontalOrigin,
  LabelStyle,PropertyBag,PolygonHierarchy,PolylineDashMaterialProperty,PolylineOutlineMaterialProperty,VerticalOrigin,
  Cartographic,ConstantProperty,type ConstantPositionProperty,type Entity,type Viewer} from 'cesium';
import {buildMapNodesV1,isCountGroup,mapNodeSelectionAncestors,mapPlaceOverlapV1} from '@topomare/rockexplorer/map/hierarchy';
import {discoveryGroupImage,discoveryGroupImageId,groupImageFactory,groupImageId} from '@topomare/rockexplorer/map/group-artwork';
import {disciplineMixes,placeIcon} from './map-icons.js';
import type {WorkspaceMapProps} from './workspace-map-types.js';
import type {MapViewport} from './map-view-policy.js';
import {markerImage,lifecyclePresentation,candidateDisplay,candidateStageLabel,placeMarkerKey,
  RESTRICTED_TRAIL_CASING} from './presentation-registry.js';
import {candidateMarkerImageId,discoveryMarkerImage} from './discovery-marker.js';
import {artworkRevision,markerDisplaySize} from './place-artwork.js';
import {detectorAreaVisible,isCurrentDetectorCandidate} from './detector-map-policy.js';
import {opportunityHit} from './map-opportunities.js';
import {mapPlacePriority} from './map-place-priority.js';
import {geometryDraftGeoJson} from './place-geometry-map.js';
import {discoveryCoverageGeoJson} from './discovery-coverage-layer.js';
import {buildingMapFacts} from './map-annotations.js';
import type {OsmSceneFeature} from './osm-overlay-features.js';
import type {ThematicFeature} from './thematic-features.js';
import {OSM_CREDIT_HTML} from './map-credit.js';
import {CesiumSurfaceAnchors} from './cesium-surface-anchors.js';
import {CesiumIdleWork} from './cesium-idle-work.js';
import {retainStaticCesiumSymbols} from './cesium-static-symbols.js';
import {osmRoadStyle,OSM_ROAD_CASING} from './osm-roads.js';
import {osmWaterStyle} from './osm-water.js';
import {authorityRouteHit,collectMapHits,markerHit,placeMapHit,candidateMapHit,osmMapHit,scanMapHit,accessMapHits,type MapHit} from './map-hits.js';
import {accessLabelPoint,labelledAccessLines} from './access-label-placement.js';
import {containerFootprintStyle,orderedContainerFootprints,mapHitHighlightColor,CONTAINER_BOUNDARY_CASING} from './container-footprint-style.js';

type Point=readonly number[];
type Action={priority:number;run:()=>void;hits?:()=>MapHit[];gymGroup?:boolean};
const position=(coordinate:Point)=>Cartesian3.fromDegrees(coordinate[0]!,coordinate[1]!);
const BOUNDARY_LIFT_METRES=1,BOUNDARY_MOVE_METRES=2,BOUNDARY_FIRST_DRAW_MS=500,BOUNDARY_QUIET_MS=3000,BOUNDARY_MAXIMUM_WAIT_MS=20000;
/** The whole ring from the first known height on. It shows through the surface,
 * so a point still waiting for its own height only looks slightly offset. */
const boundaryPositions=(points:readonly Point[],anchors:readonly ConstantPositionProperty[])=>{
  const time=JulianDate.now(); // Constant properties ignore the time.
  const known=anchors.map(anchor=>{const surface=anchor.getValue(time);return surface?Cartographic.fromCartesian(surface).height:undefined;});
  const heights=fillMissingHeights(known);
  if(!heights)return [];
  return points.map((point,i)=>Cartesian3.fromDegrees(point[0]!,point[1]!,heights[i]!+BOUNDARY_LIFT_METRES));
};
const color=(value:string,alpha=1)=>Color.fromCssColorString(value).withAlpha(alpha);

/** Labels draw over busy photography, where thin 13 px text with a thick outline turns grey. */
const CESIUM_LABEL_FONT='600 16px "Noto Sans"';
/** Entity collections batch markers into GPU billboards, not thousands of DOM
 * nodes. RockDev/OSM data only: never sample/export Google's mesh as evidence. */
export class CesiumSceneOverlays {
  readonly data=new CustomDataSource('RockDev workspace');
  readonly osm=new CustomDataSource('OpenStreetMap');
  readonly highlightData=new CustomDataSource('Selection highlight');
  readonly thematic=new CustomDataSource('Dataset overlays');
  readonly boundaries=new CustomDataSource('Place boundaries');
  private readonly boundaryRecords=new Map<string,{signature:string;entity:Entity;points:readonly Point[];anchors:readonly ConstantPositionProperty[]}>();
  private boundaryKeep=new Set<string>();
  private boundaryRefresh:ReturnType<typeof setTimeout>|undefined;
  private boundaryPendingSince:number|undefined;
  private readonly thematicRecords=new Map<string,{signature:string;ids:string[]}>();
  private thematicFeatures:readonly ThematicFeature[]|undefined;
  private props:WorkspaceMapProps|undefined;
  private readonly actions=new Map<string,Action>();
  private readonly osmActions=new Map<string,Action>();
  private readonly thematicActions=new Map<string,Action>();
  private readonly images=new Map<string,HTMLCanvasElement>();
  private readonly rockPatterns:CesiumRockPatternFills|undefined;
  private readonly osmCredit=new Credit(OSM_CREDIT_HTML,true);
  private readonly anchors:CesiumSurfaceAnchors;
  private readonly boundaryAnchors:CesiumSurfaceAnchors;
  private readonly idle:CesiumIdleWork;
  private osmUpdate:AbortController|undefined;
  private readonly osmRecords=new Map<string,{signature:string;ids:string[];kind:OsmSceneFeature['kind']}>();
  private roadsVisible=true;
  private osmProps:WorkspaceMapProps|undefined;
  private removeStaticSymbols:(()=>void)|undefined;
  private removeIdleClustering:(()=>void)|undefined;
  private destroyed=false;
  constructor(private readonly viewer:Viewer,getHeight:(point:Cartographic)=>number|undefined){
    this.anchors=new CesiumSurfaceAnchors(viewer,getHeight);
    // Its own queue, so outlines do not wait behind every label on the map.
    this.boundaryAnchors=new CesiumSurfaceAnchors(viewer,getHeight);
    this.boundaryAnchors.onSampled=()=>this.scheduleBoundaryRefresh();
    this.idle=new CesiumIdleWork(viewer);
    this.rockPatterns=CesiumRockPatternFills.supported(viewer)?new CesiumRockPatternFills(viewer):undefined;
    this.osm.clustering.enabled=false;
    void viewer.dataSources.add(this.data);
    void viewer.dataSources.add(this.highlightData);
    void viewer.dataSources.add(this.thematic);
    void viewer.dataSources.add(this.boundaries);
    void viewer.dataSources.add(this.osm).then(()=>{if(!this.destroyed){
      this.removeStaticSymbols=retainStaticCesiumSymbols(viewer,this.osm);
      this.removeIdleClustering=retainOsmLabelCollisions(viewer,this.osm);
    }});
  }
  action(picks:unknown[]){
    const actions=picks.flatMap(p=>{const entity=(p as {id?:Entity|Entity[]})?.id;
      return (Array.isArray(entity)?entity:[entity]).flatMap(item=>{const action=item?.id?(this.actions.get(item.id)??this.osmActions.get(item.id)??this.thematicActions.get(item.id)):undefined;
        return action?[action]:[];});});
    if(!actions.length)return;
    const gymGroup=actions.find(action=>action.gymGroup);if(gymGroup)return gymGroup;
    if(this.props?.onMapHits)return {priority:0,run:()=>{
      const collection=collectMapHits(actions.flatMap(action=>action.hits?.()??[]),{truncated:picks.length>=64});
      if(collection.hits.length)this.props?.onMapHits?.(collection);
    }};
    return actions.sort((a,b)=>b.priority-a.priority)[0];
  }
  setInteractionProps(props:WorkspaceMapProps){this.props=props;this.osmProps=props;}
  highlight(hit:MapHit|undefined){
    const source=this.highlightData;source.entities.removeAll();if(!hit){this.viewer.scene.requestRender();return;}
    const draw=(geometry:GeoJSON.Geometry,index='0'):void=>{
      const id='highlight:'+index;
      if(geometry.type==='Point')this.marker(source,id,geometry.coordinates,hit.name,this.glyph('◎','#facc15'),46);
      else if(geometry.type==='MultiPoint')geometry.coordinates.forEach((coordinates,i)=>draw({type:'Point',coordinates},index+':'+i));
      else if(geometry.type==='LineString')this.line(source,id,geometry.coordinates,'#facc15',7);
      else if(geometry.type==='MultiLineString')geometry.coordinates.forEach((coordinates,i)=>this.line(source,id+':'+i,coordinates,'#facc15',7));
      else if(geometry.type==='Polygon'||geometry.type==='MultiPolygon')this.area(source,id,geometry,mapHitHighlightColor(hit,this.props?.containerColors),.12,5,
        mapHitHighlightColor(hit,this.props?.containerColors),undefined,false,{zIndex:999,casing:CONTAINER_BOUNDARY_CASING});
      else geometry.geometries.forEach((part,i)=>draw(part,index+':'+i));
    };draw(hit.geometry);this.viewer.scene.requestRender();
  }
  private image(key:string,pixels:()=>ImageData){
    const previous=this.images.get(key);if(previous)return previous;
    const data=pixels(),canvas=document.createElement('canvas');canvas.width=data.width;canvas.height=data.height;
    canvas.getContext('2d')!.putImageData(data,0,0);
    if(this.images.size>=512)this.images.delete(this.images.keys().next().value!);
    this.images.set(key,canvas);return canvas;
  }
  private glyph(text:string,fill='#fffdf7',selected=false,ink='#102a43'){
    return this.image('glyph:'+text+fill+selected+ink,()=>{
      const canvas=document.createElement('canvas');canvas.width=canvas.height=80;const ctx=canvas.getContext('2d')!;
      ctx.beginPath();ctx.arc(40,40,34,0,Math.PI*2);ctx.fillStyle=fill;ctx.fill();
      ctx.lineWidth=selected?7:4;ctx.strokeStyle=selected?'#102a43':'#fff';ctx.stroke();
      ctx.fillStyle=ink;ctx.font='bold 26px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(text,40,41);
      return ctx.getImageData(0,0,80,80);
    });
  }
  private marker(source:CustomDataSource,id:string,coordinate:Point,title:string,image:HTMLCanvasElement|string,size=36,label=false,labelText=title,verticalOrigin=VerticalOrigin.CENTER){
    return source.entities.add({id,name:title,...this.anchors.at(coordinate,source===this.osm?'osm':source===this.thematic?'thematic':undefined),
      billboard:{image,width:size,height:size,verticalOrigin,
        heightReference:HeightReference.NONE,disableDepthTestDistance:Number.POSITIVE_INFINITY},
      ...(label?{label:{text:labelText,font:CESIUM_LABEL_FONT,style:LabelStyle.FILL_AND_OUTLINE,
        fillColor:Color.fromCssColorString('#172b36'),outlineColor:Color.WHITE,outlineWidth:3,
        heightReference:HeightReference.NONE,pixelOffset:new Cartesian2(0,(verticalOrigin===VerticalOrigin.BOTTOM?0:size/2)+7),
        verticalOrigin:VerticalOrigin.TOP,horizontalOrigin:HorizontalOrigin.CENTER,
        disableDepthTestDistance:Number.POSITIVE_INFINITY}}:{})});
  }
  private line(source:CustomDataSource,id:string,coordinates:readonly Point[],stroke:string,width=3,dashed:boolean|readonly number[]=false,restricted=false,zIndex=2,casing?:string,alpha=1,dashWidth=width){
    if(coordinates.length<2)return;
    source.entities.add({id,polyline:{positions:coordinates.map(position),width:width+(casing?2:0),clampToGround:true,zIndex,
      classificationType:ClassificationType.BOTH,
      material:dashed?new PolylineDashMaterialProperty({color:color(stroke),dashLength:typeof dashed==='boolean'?16:dashWidth*dashed.reduce((sum,n)=>sum+n,0),...(typeof dashed==='boolean'?{}:{dashPattern:outdoorDashMask(dashed)})}):
        restricted||casing?new PolylineOutlineMaterialProperty({color:color(stroke),outlineColor:color(casing??RESTRICTED_TRAIL_CASING),outlineWidth:casing?1:2}):color(stroke,alpha)}});
  }
  /** A place boundary that stays continuous, like on the 2D map: it rides just above the
   * sampled surface and shows through whatever hides it. A line classified onto the mesh
   * breaks wherever a cliff or ridge hides it. Kept between syncs because a static line
   * builds asynchronously: rebuilding it on every sync can leave it never drawn. */
  private boundaryLine(id:string,coordinates:readonly Point[],stroke:string,width:number,casing?:string,alpha=1){
    if(coordinates.length<2)return;
    this.boundaryKeep.add(id);
    const signature=JSON.stringify([coordinates,stroke,width,casing,alpha]);
    const points=drapedBoundaryPoints(coordinates),anchors=points.map(point=>this.boundaryAnchors.at(point).position);
    const record=this.boundaryRecords.get(id);
    if(record?.signature===signature)return;
    if(record)this.boundaries.entities.remove(record.entity);
    const material=casing?new PolylineOutlineMaterialProperty({color:color(stroke),outlineColor:color(casing),outlineWidth:1}):color(stroke,alpha);
    // Constant positions on purpose: Cesium ignores depthFailMaterial on polylines with changing positions.
    const entity=this.boundaries.entities.add({id,polyline:{width:width+(casing?2:0),arcType:ArcType.NONE,material,depthFailMaterial:material,positions:boundaryPositions(points,anchors)}});
    this.boundaryRecords.set(id,{signature,entity,points,anchors});
  }
  /** A static line takes seconds to build and is not drawn until it finishes, so replacing
   * it too often leaves nothing on screen. Show a line as soon as it has any height, then
   * wait for sampling to go quiet. Sampling restarts as tiles refine, so also bound the wait. */
  private scheduleBoundaryRefresh(){
    if(!this.boundaryRecords.size)return;
    const now=Date.now();this.boundaryPendingSince??=now;
    const undrawn=[...this.boundaryRecords.values()].some(({entity})=>!(entity.polyline?.positions?.getValue(JulianDate.now()) as Cartesian3[]|undefined)?.length);
    // An undrawn line is due a fixed time after the first pending sample. Anchors sample in idle slices, a sample
    // every few hundred milliseconds, so restarting a short wait on each one never let the first draw happen.
    const wait=undrawn?Math.max(0,this.boundaryPendingSince+BOUNDARY_FIRST_DRAW_MS-now)
      :Math.min(BOUNDARY_QUIET_MS,Math.max(0,this.boundaryPendingSince+BOUNDARY_MAXIMUM_WAIT_MS-now));
    clearTimeout(this.boundaryRefresh);
    this.boundaryRefresh=setTimeout(()=>{this.boundaryRefresh=undefined;this.boundaryPendingSince=undefined;if(!this.destroyed)this.refreshBoundaries();},wait);
  }
  /** Moves boundaries onto the heights known so far, and only if they really moved. */
  private refreshBoundaries(){
    const time=JulianDate.now();
    for(const {entity,points,anchors} of this.boundaryRecords.values()){
      const next=boundaryPositions(points,anchors),current=entity.polyline?.positions?.getValue(time) as Cartesian3[]|undefined;
      if(current?.length===next.length&&next.every((point,i)=>Cartesian3.equalsEpsilon(point,current[i]!,0,BOUNDARY_MOVE_METRES)))continue;
      entity.polyline!.positions=new ConstantProperty(next);
    }
    this.viewer.scene.requestRender();
  }
  private area(source:CustomDataSource,id:string,geometry:GeoJSON.Polygon|GeoJSON.MultiPolygon,
    stroke:string,opacity:number,width=2,fill=stroke,action?:Action,dashed=false,boundary?:{zIndex:number;casing?:string;lineOpacity?:number;draped?:boolean}){
    const polygons=geometry.type==='Polygon'?[geometry.coordinates]:geometry.coordinates;
    polygons.forEach((rings,index)=>{
      if(!rings[0]?.length)return;const key=id+':'+index;
      if(opacity>0)source.entities.add({id:key,polygon:{
        hierarchy:new PolygonHierarchy(rings[0].map(position),rings.slice(1).map(ring=>new PolygonHierarchy(ring.map(position)))),
        material:color(fill,opacity),classificationType:ClassificationType.CESIUM_3D_TILE,...(boundary?{zIndex:boundary.zIndex}:{}),
      }});
      if(action)(source===this.osm?this.osmActions:this.actions).set(key,action);
      rings.forEach((ring,i)=>{
        if(width&&boundary?.draped)this.boundaryLine(key+':edge:'+i,ring,stroke,width,boundary.casing,boundary.lineOpacity);
        else if(width)this.line(source,key+':edge:'+i,ring,stroke,width,dashed,false,boundary?.zIndex??2,boundary?.casing,boundary?.lineOpacity);
        if(action)(source===this.osm?this.osmActions:this.actions).set(key+':edge:'+i,action);});
    });
  }
  sync(props:WorkspaceMapProps,view:MapViewport,profile:Point[]=[]){
    this.props=props;
    this.syncThematic(props.thematicFeatures);
    this.anchors.begin('workspace');this.boundaryAnchors.begin('boundaries');this.boundaryKeep=new Set();
    const source=this.data;source.entities.suspendEvents();
    try{
      source.entities.removeAll();this.actions.clear();
      const places=new Map(props.hierarchyPlaces.map(p=>[p.placeId,p]));
      const selected=mapNodeSelectionAncestors([...(props.selectedNodePlaceIds??[]),...(props.selectedPlaceId?[props.selectedPlaceId]:[])],props.hierarchyPlaces);
      const discovery=props.discoveryModel??discoveryMapModel(props);
      const nodes=buildMapNodesV1(props.hierarchyPlaces,view.zoom,view,props.hierarchyExpansion,discovery.hierarchyOptions);
      const containerTarget=(node:Parameters<typeof containerCamera>[0])=>containerCamera(node,{...view.containerScreen??{
        width:this.viewer.canvas.clientWidth,height:Math.max(1,this.viewer.canvas.clientHeight-(props.mapBottomInset??0)),bearing:viewCamera(this.viewer).bearing},
        rightInset:mapPanelRightInset(this.viewer.canvas)});
      // Groups and containers are ringed by the disciplines they hold, as on the 2D map (Rockexplorer 1.21.0).
      const mixes=disciplineMixes(props.hierarchyPlaces);
      for(const node of nodes){
        if(isCountGroup(node)){
          const active=node.children.some(child=>selected.has(child.placeId)),icon=groupImageId(node,mixes);
          this.marker(source,node.key,node.point,String(node.immediateMemberCount),
            this.image(`${icon}:${artworkRevision()}`,groupImageFactory(icon)!),markerDisplaySize(view.zoom,active));
          this.actions.set(node.key,{priority:active?320:300,gymGroup:true,run:()=>node.nextExpansionZoom!==null?moveSceneCamera(this.viewer,{...viewCamera(this.viewer),...(node.kind==='COUNT_GROUP'&&node.area?containerTarget(node):undefined)??{center:node.point,zoom:node.nextExpansionZoom}}):props.onNodeSelect?.(node)});
          continue;
        }
        if(node.kind!=='PLACE')continue;const place=places.get(node.placeId);if(!place||place.kind==='SEARCH_AREA')continue;
        const key='place:'+place.placeId,active=selected.has(place.placeId),icon=placeIcon(place,mixes);
        this.marker(source,key,node.point,place.name+' · '+lifecyclePresentation[place.lifecycle].label,
          this.image(icon.id+artworkRevision(),icon.image),markerDisplaySize(view.zoom,active),placeNameOnMap(place.kind,view.zoom,props.namesEnabled),place.name);
        this.actions.set(key,{priority:mapPlacePriority(place,active),hits:()=>[markerHit(placeMapHit(place)!)],run:()=>{
          const peers=nodes.filter(n=>n.kind==='PLACE');
          const overlap=mapPlaceOverlapV1(peers,node.key,view.zoom,props.hierarchyPlaces);
          if(props.onNodeSelect)props.onNodeSelect(overlap??node);else props.onSelect(place.placeId);
        }});
      }
      const candidates=props.showDetectorCandidates?(props.detectorCandidates??[]).filter(isCurrentDetectorCandidate):[];
      const areaAction=(candidate:typeof candidates[number],active:boolean):Action=>({priority:active?100:1,
        hits:()=>[markerHit(candidateMapHit(candidate))],run:()=>props.onDetectorCandidateSelect?.(candidate.candidateId)});
      // Cluster point markers independently of their area geometry, as in 2D and Google 3D.
      for(const candidate of candidates){
        const active=candidate.candidateId===props.selectedDetectorCandidateId;
        if(!candidate.footprint||!detectorAreaVisible(active))continue;
        const display=candidateDisplay(candidate);
        this.area(source,'candidate-area:'+candidate.candidateId,candidate.footprint,
          display.color,active?.22:.1,active?3:1.6,display.color,areaAction(candidate,active),true);
      }
      for(const node of discovery.nodes(view.zoom,props.hierarchyExpansion,view)){
        const family=discovery.family(node),active=discovery.selected(node,props.selectedPlaceId,props.selectedDetectorCandidateId);
        if(node.kind==='GROUP'){
          const label=discovery.label(node),icon=discoveryGroupImageId(family,label,active);
          const marker=this.marker(source,node.key,node.point,node.count+(family==='SEARCH_AREA'?' search areas':' opportunities'),
            this.image(icon,()=>discoveryGroupImage(family,label,active)),markerDisplaySize(view.zoom,active));
          marker.billboard!.pixelOffset=new ConstantProperty(new Cartesian2(...node.offset));
          this.actions.set(node.key,{priority:active?110:family==='SEARCH_AREA'?40:30,gymGroup:node.nextExpansionZoom!==null,
            hits:()=>discovery.members(node).slice(0,1001).map(opportunityHit),
            run:()=>node.nextExpansionZoom!==null?moveSceneCamera(this.viewer,{...viewCamera(this.viewer),...(node.area?containerTarget(node):undefined)??{center:node.point,zoom:node.nextExpansionZoom}}):props.onCandidateGroupSelect?.(discovery.choice(node))});
          continue;
        }
        const opportunity=discovery.byKey.get(node.key);if(!opportunity)continue;
        if(opportunity.kind==='PLACE'){
          const place=opportunity.place,kind=placeMarkerKey(place);
          this.marker(source,opportunity.key,node.point,place.name+' · '+lifecyclePresentation[place.lifecycle].label,
            this.image(kind+place.lifecycle+artworkRevision(),()=>markerImage(kind,place.lifecycle)),markerDisplaySize(view.zoom,active),placeNameOnMap(place.kind,view.zoom,props.namesEnabled),place.name);
          this.actions.set(opportunity.key,{priority:active?100:1,hits:()=>[opportunityHit(opportunity)],run:()=>props.onSelect(place.placeId)});
          continue;
        }
        const candidate=opportunity.candidate,id=opportunity.key,display=candidateDisplay(candidate);
        this.marker(source,id,candidate.location.coordinates,display.label+' · '+candidateStageLabel(candidate.status),
          this.image(candidateMarkerImageId(candidate)+artworkRevision(),()=>discoveryMarkerImage(display.artwork,candidate.status)),markerDisplaySize(view.zoom,active));
        this.actions.set(id,{priority:active?100:1,hits:()=>[markerHit(candidateMapHit(candidate))],run:()=>props.onDetectorCandidateSelect?.(candidate.candidateId)});
      }
      if(props.fanNode?.kind==='COUNT_GROUP'){
        const children=props.fanNode.children.slice(0,32),radius=Math.min(110,Math.max(48,children.length*12));
        const scale=360/(512*2**view.zoom);
        children.forEach((child,i)=>{
          const angle=-Math.PI/2+i*2*Math.PI/children.length,center=props.fanNode!.point,
            coordinate:[number,number]=[center[0]+Math.cos(angle)*radius*scale,center[1]-Math.sin(angle)*radius*scale*Math.cos(center[1]*Math.PI/180)],
            key='fan:'+child.placeId,place=places.get(child.placeId),kind=placeMarkerKey(place??{kind:child.kind}),
            lifecycle=place?.lifecycle??'DEVELOPMENT_STARTED';
          this.marker(source,key,coordinate,child.name,this.image(kind+lifecycle+artworkRevision(),()=>markerImage(kind,lifecycle)),markerDisplaySize(view.zoom),true);
          this.line(source,key+':line',[child.point,coordinate],'#102a43',2);
          this.actions.set(key,{priority:600,hits:()=>place?[markerHit(placeMapHit(place)!)]:[],run:()=>props.onSelect(child.placeId)});
        });
      }
      if(props.geographicSelection)this.marker(source,'geographic',props.geographicSelection.location.coordinates,
        props.geographicSelection.name,this.glyph('⌖'),40,true);
      if(props.scanningOrigin)this.marker(source,'origin',props.scanningOrigin,'Scanning plan expansion center',this.glyph('⌖','#0e7490'),28);
      if(props.draftMarker)this.marker(source,'draft',props.draftMarker,'Draft position',this.glyph('+','#facc15'),32);
      for(const item of orderedContainerFootprints(props.containerFootprints??(props.selectedFootprint?[{place:props.selectedFootprint,active:true,interactive:false}]:[]))){
        const place=item.place;if(!place.footprint)continue;const style=containerFootprintStyle(place.kind,item.active,props.containerColors,item.faded);
        this.area(source,'footprint:'+place.placeId,place.footprint,style.color,style.opacity,style.width,
          style.color,item.interactive?{priority:1,hits:()=>[placeMapHit(place)!],run:()=>props.onSelect(place.placeId)}:undefined,
          false,item.faded?{zIndex:style.order,lineOpacity:style.lineOpacity,draped:true}:{zIndex:style.order,casing:style.casing,draped:true});
      }
      const coverage=discoveryCoverageGeoJson(props.scanCoverage,props.showScanCoverage===true,props.scanCoverageStale===true,
        props.selectedScanCellIds,props.coverageMode,props.coverageOpacity);
      for(const f of coverage.features)if(f.geometry.type==='Polygon'||f.geometry.type==='MultiPolygon'){
        const p=f.properties!;this.area(source,'coverage:'+f.id,f.geometry,p.selected?'#facc15':String(p.borderColor),
          Number(p.opacity),p.selected?5:Number(p.borderWidth),String(p.color),
          {priority:-20,hits:()=>[scanMapHit(f)],run:()=>props.onScanCoverageSelect?.(String(f.id))});
      }
      for(const cell of props.prioritySelection??[])this.area(source,'selection:'+cell.id,cell.geometry,'#facc15',0,5);
      (props.priorityRulePreview??[]).forEach((cell,i)=>this.area(source,'rule:'+i,cell.geometry,'#06b6d4',0,3,'#06b6d4',undefined,true));
      if(props.priorityRuleArea)this.area(source,'rule-area',props.priorityRuleArea,'#06b6d4',0,3,'#06b6d4',undefined,true);
      if(props.geologyOutline)this.area(source,'geology-outline',props.geologyOutline,'#e11d48',0,3);
      for(const cell of props.scanningCells??[]){
        const key='scan:'+cell.x+':'+cell.y;this.area(source,key,cell.geometry,cell.unknown.length?'#d97706':cell.stageId?'#0891b2':'#64748b',0,2);
        cell.mask.components.forEach((part,i)=>{if(part.geometry)this.area(source,key+':mask:'+i,part.geometry,
          part.kind==='URBAN'?'#b45309':'#7e22ce',.25,0);});
      }
      const drafts=[...geometryDraftGeoJson(props.geometryDraft).features,...(props.approachDraft?.data.features??[])];
      drafts.forEach((feature,i)=>{
        const p=feature.properties??{},g=feature.geometry,key='geometry:'+i,stroke=typeof p.color==='string'?p.color:p.kind==='candidate'?'#eab308':p.kind==='radius'?'#06b6d4':'#7c3aed';
        if(g.type==='Point')this.marker(source,key,g.coordinates,String(p.name??p.kind),this.glyph(
          p.index===undefined?'•':String(Number(p.index)+1),p.selected?'#facc15':'#fffdf7'),p.selected?28:22);
        else if(g.type==='LineString')this.line(source,key,g.coordinates,stroke,3,p.source==='connector'?[1,2]:p.kind==='candidate');
        else if(g.type==='Polygon'||g.type==='MultiPolygon')this.area(source,key,g,stroke,.12,2);
      });
      this.line(source,'profile',profile,'#d4380d',3,true);
      if(props.accessOverlay){
        const overlay=props.accessOverlay;
        const hits=accessMapHits(overlay);
        // One label per name within 250 m (11-21: two "Acesso Ponta Atlântica" labels overlapped): preferred, then current walks first.
        const labelText=(line:typeof overlay.lines[number])=>{const names=[...new Set(line.choices.map(choice=>choice.name))].join(' / ');
          return line.obsolete===true?`${names} · ${overlay.obsoleteLabel??'Obsolete'}`:names;};
        const labelled=labelledAccessLines(overlay.lines,labelText,line=>line.obsolete===true?2:line.preferred?0:1);
        for(const line of overlay.lines){
          const key='access:'+line.lineId,pieces=accessLinePieces(line);
          const action={priority:150,hits:()=>hits.filter(hit=>line.choices.some(choice=>hit.key===`approach:${choice.approachId}:${choice.pathId}`)),run:()=>overlay.onPaths(line.choices)};
          // An obsolete walk (awaiting an update from its producer) stays visible but reads as obsolete, as on the 2D map: grey,
          // labelled "Obsoleto", never preferred, under the current walks (the user's rule; e7 2026-11-20 for 3D).
          const obsolete=line.obsolete===true,preferred=line.preferred&&!obsolete;
          pieces.forEach((piece,index)=>{const pieceKey=key+':'+index;
            // A preferred walk sits above every other approach line (halo, stroke and centre), as on the 2D map.
            const width=preferred?5:4,dash=piece.connector?[1,2]:false,z=obsolete?28:preferred?33:30;
            this.line(source,pieceKey+':halo',piece.coordinates,OUTDOOR_LINE_HALO,width+4,dash,false,z,undefined,obsolete?obsoletePresentation.lineOpacity:1,width);
            this.line(source,pieceKey,piece.coordinates,obsolete?obsoletePresentation.color:preferred?PREFERRED_APPROACH_COLOR:APPROACH_COLOR,width,dash,false,z+1,undefined,obsolete?obsoletePresentation.lineOpacity:1);
            if(preferred)this.line(source,pieceKey+':centre',piece.coordinates,OUTDOOR_LINE_HALO,1.2,dash,false,z+2,undefined,1,width);
            if(!props.approachDraft){this.actions.set(pieceKey+':halo',action);if(line.preferred)this.actions.set(pieceKey+':centre',action);}
            if(!props.approachDraft)this.actions.set(pieceKey,action);
          });
          if(labelled.has(line.lineId)){const labelKey=key+':label';this.marker(source,labelKey,accessLabelPoint(line)!,
            labelText(line),this.glyph('·',obsolete?obsoletePresentation.color:preferred?PREFERRED_APPROACH_COLOR:APPROACH_COLOR),8,true);
            if(!props.approachDraft)this.actions.set(labelKey,action);}
        }
        for(const parking of overlay.parkings){
          // The shared parking pin, the artwork the legend shows; it stands on its tip.
          const key='parking:'+parking.parkingId,caption=parking.obsolete?`${parking.name} · ${overlay.obsoleteLabel??'Obsolete'}`:parking.name;this.marker(source,key,parking.coordinate,caption,this.image('parking:'+artworkRevision(),()=>markerImage('PARKING','DEVELOPMENT_STARTED')),36,true,caption,VerticalOrigin.BOTTOM);
          if(!props.approachDraft)this.actions.set(key,{priority:160,hits:()=>hits.filter(hit=>hit.key==='parking:'+parking.parkingId),run:()=>overlay.onParking(parking.parkingId)});
        }
        // Technical passages (core 2.8.1), as on the 2D map: red for a high one (rappel, via ferrata, climbing), amber
        // otherwise, labelled with its kind, with a dashed drop to its bottom; they follow their walk, above it.
        for(const passage of overlay.passages??[]){
          // An obsolete walk's passage is grey and labelled "Obsoleto": never read as part of today's walk.
          const kind=overlay.passageLabels?.[passage.kind]??passage.kind,key='passage:'+passage.id;
          const color=passage.obsolete?obsoletePresentation.color:passage.high?'#b42318':'#b7791f',label=passage.obsolete?`${kind} · ${overlay.obsoleteLabel??'Obsolete'}`:kind;
          if(passage.bottom)this.line(source,key+':drop',[passage.point,passage.bottom],color,2.5,[1,1],false,36);
          this.marker(source,key,passage.point,label,this.glyph(passage.high?'!':'•',color,false,'#ffffff'),22,true,label);
        }
      }
    }finally{
      source.entities.resumeEvents();
      for(const [id,record] of this.boundaryRecords)if(!this.boundaryKeep.has(id)){this.boundaries.entities.remove(record.entity);this.boundaryRecords.delete(id);}
      this.boundaryAnchors.end();this.anchors.end();this.viewer.scene.requestRender();
    }
  }
  private syncThematic(features:readonly ThematicFeature[]|undefined){
    if(features===this.thematicFeatures)return;
    const source=this.thematic,keep=new Set<string>();this.anchors.begin('thematic');source.entities.suspendEvents();
    try{
      for(const f of features??[]){
        keep.add(f.key);
        if(f.geometry.type==='Point')this.anchors.at(f.geometry.coordinates,'thematic');
        const signature=JSON.stringify([f.geometry,f.outline,f.color,f.opacity,f.highlight,f.label,f.name,f.rockTypeIds,f.mixed,f.stack,f.lineWidth,f.authorityRoute,f.authoredTrail]),previous=this.thematicRecords.get(f.key);
        if(previous?.signature===signature)continue;
        for(const id of previous?.ids??[]){source.entities.removeById(id);this.thematicActions.delete(id);}
        const start=source.entities.values.length;
        if(f.geometry.type==='Point')this.marker(source,'thematic:'+f.key,f.geometry.coordinates,f.name,this.glyph(f.label??'•',f.color),f.label?24:14);
        else if(f.geometry.type==='LineString'||f.geometry.type==='MultiLineString'){
          (f.geometry.type==='LineString'?[f.geometry.coordinates]:f.geometry.coordinates).forEach((line,i)=>{
            const width=f.authorityRoute?OUTDOOR_OFFICIAL_ROUTE.width:f.lineWidth??(f.highlight?3:1.5),order=f.highlight?998:f.authorityRoute?10:f.authoredTrail?12:-30+(f.stack??0);
            const dash=f.authorityRoute?OUTDOOR_OFFICIAL_ROUTE.dash:f.authoredTrail?OUTDOOR_AUTHORED_DASH:false;
            if(dash)this.line(source,`thematic:${f.key}:${i}:casing`,line,OUTDOOR_LINE_HALO,width*1.8,dash,false,order,undefined,1,width);
            this.line(source,`thematic:${f.key}:${i}`,line,f.color,width,dash,false,order+(dash?1:0));
          });
        }else{
          // Mixed rock-type stripes are drawn unlit by CesiumRockPatternFills;
          // the entity keeps only their edges. Without material support it
          // fills with the stripes' mean colour, as Google 3D does.
          const mixed=isRockPatternFeature(f),patterned=mixed&&!!this.rockPatterns;
          this.area(source,'thematic:'+f.key,f.geometry,f.color,patterned?0:f.opacity,f.outline!==undefined?0:f.highlight?3:1.5,mixed?rockPatternMeanColor(f.rockTypeIds):f.color,undefined,false,{zIndex:f.highlight?998:-30+(f.stack??0)});
          f.outline?.forEach((line,index)=>this.line(source,`thematic:${f.key}:outline:${index}`,line,f.color,f.lineWidth??(f.highlight?3:1.5),false,false,f.highlight?998:-30+(f.stack??0)));
        }
        if((f.authorityRoute||f.authoredTrail)&&f.label&&(f.geometry.type==='LineString'||f.geometry.type==='MultiLineString')){
          const line=f.geometry.type==='LineString'?f.geometry.coordinates:f.geometry.coordinates[0]!;
          this.marker(source,'thematic:'+f.key+':label',line[Math.floor(line.length/2)]!,f.label,this.glyph('·',f.color),8,true);
        }
        const ids=source.entities.values.slice(start).map(entity=>entity.id);
        if(f.authorityRoute||f.authoredTrail){const hit=f.authoredTrail?authoredTrailHit(f.authoredTrail,f.geometry):authorityRouteHit(f.authorityRoute!,f.geometry);
          for(const id of ids)this.thematicActions.set(id,{priority:80,hits:()=>[hit],run:()=>this.props?.onMapHits?.(collectMapHits([hit]))});}
        this.thematicRecords.set(f.key,{signature,ids});
      }
      for(const [key,record] of this.thematicRecords)if(!keep.has(key)){
        for(const id of record.ids){source.entities.removeById(id);this.thematicActions.delete(id);}this.thematicRecords.delete(key);
      }
      this.thematicFeatures=features;this.rockPatterns?.sync(features??[]);
    }finally{source.entities.resumeEvents();this.anchors.end();}
  }
  yieldForOsm(signal:AbortSignal){return this.idle.yield(signal);}
  setRoadsVisible(visible:boolean){
    if(this.roadsVisible===visible)return;this.roadsVisible=visible;
    // Turning a layer off must not depend on a successful next network read.
    this.osm.entities.suspendEvents();
    try{for(const record of this.osmRecords.values())if(record.kind==='ROAD')for(const id of record.ids){
      const entity=this.osm.entities.getById(id);if(entity)entity.show=visible;
    }}finally{this.osm.entities.resumeEvents();this.viewer.scene.requestRender();}
  }
  async syncOsm(features:OsmSceneFeature[],props:WorkspaceMapProps,requestSignal?:AbortSignal){
    this.osmUpdate?.abort();const update=this.osmUpdate=new AbortController();this.osmProps=props;
    const signal=requestSignal?AbortSignal.any([requestSignal,update.signal]):update.signal;
    const source=this.osm,retained=new Set(features.map(feature=>'osm:'+feature.key));
    await Promise.all([document.fonts.load(CESIUM_LABEL_FONT),document.fonts.load('italic '+CESIUM_LABEL_FONT)]);
    await this.idle.yield(signal);
    // Register the complete ownership set before any batch can yield. Another
    // workspace update must not evict an unchanged OSM position in between.
    this.anchors.begin('osm');
    for(const feature of features){const g=feature.geometry;
      if(feature.kind==='ROAD'||feature.kind==='TRAIL'||feature.kind==='BUILDING'||feature.kind==='WATER')continue;
      const point=g.type==='Point'?g.coordinates:g.type==='LineString'?g.coordinates[Math.floor(g.coordinates.length/2)]:undefined;
      if(point)this.anchors.at(point);
    }
    this.anchors.end();
    if(features.length)this.viewer.creditDisplay.addStaticCredit(this.osmCredit);
    let sliceStarted=performance.now(),operations=0;
    const yieldBatch=async()=>{
      if(++operations<24&&performance.now()-sliceStarted<4)return;
      this.viewer.scene.requestRender();await this.idle.yield(signal);operations=0;sliceStarted=performance.now();
    };
    for(const [id,record] of this.osmRecords){if(retained.has(id))continue;
      for(const entityId of record.ids){source.entities.removeById(entityId);this.osmActions.delete(entityId);}
      this.osmRecords.delete(id);await yieldBatch();
    }
    for(const feature of features){
        signal.throwIfAborted();
        const id='osm:'+feature.key,p=feature.properties,g=feature.geometry,name=osmLabelText(p);
        const signature=JSON.stringify([feature.kind,p,g,props.namesEnabled!==false]),previous=this.osmRecords.get(id);
        if(previous?.signature===signature){if(performance.now()-sliceStarted>=4)await yieldBatch();continue;}
        for(const entityId of previous?.ids??[]){source.entities.removeById(entityId);this.osmActions.delete(entityId);}
        const start=source.entities.values.length;
        if(feature.kind==='WATER'){
          // Below roads and trails, and not selectable.
          if(g.type==='LineString'){const style=osmWaterStyle(p);this.line(source,id,g.coordinates,style.color,style.width,style.seasonal?OUTDOOR_WATER.seasonalDash:false,false,-1);}
        }else if(feature.kind==='ROAD'&&g.type==='LineString'){
          const style=p.highway?outdoorWayFacts(p):osmRoadStyle(p);
          // Ground primitives are batched by material, not insertion order.
          // An explicit stack keeps the wider casing below its fill, and both
          // below trails/editor lines even after an asynchronous rebuild.
          this.line(source,id+':casing',g.coordinates,style.casing,style.width+3,style.surfaceDash,false,0,undefined,1,2);
          this.line(source,id,g.coordinates,style.color,style.width,false,false,1);
          const action={priority:-10,hits:()=>[osmMapHit('ROAD',feature.key,g,p)],run:()=>undefined};
          this.osmActions.set(id,action);this.osmActions.set(id+':casing',action);
        }else if(feature.kind==='TRAIL'&&g.type==='LineString'){
          const style=outdoorWayFacts(p);
          this.line(source,id+':halo',g.coordinates,OUTDOOR_LINE_HALO,style.width*1.9,style.dash,false,2,undefined,1,style.width);
          this.line(source,id+':casing',g.coordinates,style.casing,style.width*1.5,style.dash,false,3,undefined,1,style.width);
          this.line(source,id,g.coordinates,style.color,style.width,style.dash,false,4);
          if(style.viaFerrata)this.line(source,id+':cable',g.coordinates,style.color,1,false,false,5);
          const action={priority:-10,hits:()=>[osmMapHit('TRAIL',feature.key,g,p)],run:()=>this.osmProps?.onTrailSegment?.(p)};
          this.osmActions.set(id,action);this.osmActions.set(id+':casing',action);this.osmActions.set(id+':halo',action);if(style.viaFerrata)this.osmActions.set(id+':cable',action);
        }else if(feature.kind==='BUILDING'&&g.type==='Polygon'){
          this.area(source,id,g,'#c9c6be',.2,1,'#c9c6be',{priority:-30,hits:()=>[osmMapHit('BUILDING',feature.key,g,p)],run:()=>this.osmProps?.onBuildingSelect?.(buildingMapFacts(p))});
        }else{
          const point=g.type==='Point'?g.coordinates:g.type==='LineString'?g.coordinates[Math.floor(g.coordinates.length/2)]:undefined;
          if(!point)continue;
          if(name&&props.namesEnabled!==false){
            const style=osmLabelStyle(p);
            source.entities.add({id,...this.anchors.at(point,'osm'),label:{text:name,font:`${style.italic?'italic ':''}${CESIUM_LABEL_FONT}`,style:LabelStyle.FILL_AND_OUTLINE,
              fillColor:color(style.color),outlineColor:color('#fffdf4'),outlineWidth:3,
              horizontalOrigin:HorizontalOrigin.CENTER,verticalOrigin:VerticalOrigin.CENTER,
              heightReference:HeightReference.NONE,disableDepthTestDistance:Number.POSITIVE_INFINITY}});
          }else if(!name&&feature.kind==='POI'){
            const svg=osmMakiSvg(p);if(!svg)continue;
            this.marker(source,id,point,'','data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg),20,false);
          }else continue;
          const hitKind=feature.kind==='POI'?'POI':p.label_group==='roads'?'ROAD':p.label_group==='trails'?'TRAIL':'POI';
          this.osmActions.set(id,{priority:-10,hits:()=>[osmMapHit(hitKind,feature.key,g,p)],run:()=>undefined});
        }
        const added=source.entities.values.slice(start);
        if(feature.kind==='LABEL'||feature.kind==='POI')for(const entity of added)entity.properties=new PropertyBag({osmPriority:Number(p.priority??osmLabelStyle(p).priority),osmIdentity:feature.key});
        if(feature.kind==='ROAD')for(const entity of added)entity.show=this.roadsVisible;
        this.osmRecords.set(id,{signature,ids:added.map(entity=>entity.id),kind:feature.kind});
        await yieldBatch();
    }
    signal.throwIfAborted();if(!features.length)this.viewer.creditDisplay.removeStaticCredit(this.osmCredit);
    this.viewer.scene.requestRender();
  }
  refineHeights(){this.anchors.refine();this.boundaryAnchors.refine();}
  setActive(active:boolean){this.anchors.setActive(active);this.boundaryAnchors.setActive(active);this.idle.setActive(active);}
  destroy(){this.destroyed=true;this.osmUpdate?.abort();this.removeIdleClustering?.();this.removeStaticSymbols?.();this.idle.destroy();this.rockPatterns?.destroy();this.osmRecords.clear();if(!this.viewer.isDestroyed()){this.viewer.creditDisplay.removeStaticCredit(this.osmCredit);
    clearTimeout(this.boundaryRefresh);this.viewer.dataSources.remove(this.boundaries,true);this.boundaryRecords.clear();this.viewer.dataSources.remove(this.data,true);this.viewer.dataSources.remove(this.osm,true);this.viewer.dataSources.remove(this.highlightData,true);this.viewer.dataSources.remove(this.thematic,true);}
    this.boundaryAnchors.destroy();this.anchors.destroy();this.actions.clear();this.osmActions.clear();this.thematicActions.clear();this.images.clear();this.thematicRecords.clear();this.thematicFeatures=undefined;}
}
