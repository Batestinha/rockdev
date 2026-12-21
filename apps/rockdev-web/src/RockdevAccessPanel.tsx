import { Alert, BodyParagraph, BodyText, Button, Card, ComboBox, ConfirmationDialog, Field, Form, Heading, Input, InputNumber, LoadingIndicator, Space, Tag, TextArea, type FormController, useFormController } from "@topomare/ui";
import {useLanguage} from './language.js';
import type {CharacteristicFilter,CharacteristicMutationValue,CharacteristicReadValue,CharacteristicStars,RockdevApproachRouteRecord,RockdevAccessPlaceResponseV3} from '@topomare/rockdev-contracts';
import type {RockdevPlaceV5} from './current-places.js';

import {MapPinPlus,Navigation,ParkingCircle,Pencil,RefreshCw,Trash2} from "lucide-react";
import {useCallback,useEffect,useMemo,useState} from "react";
import {
  createApproachRoute,createParking,createSectorAccessPoint,loadPlaceAccess,
  retireAccessResource,updateApproachRoute,updateParking,
  updateSectorAccessPoint,
} from "./access-api.js";
import {CharacteristicTags,characteristicStarOptions} from "./TopoProblemDetails.js";
import {sharedApproachesEnabled} from './combined-features.js';
import {SharedApproachPanel} from './SharedApproachPanel.js';
import {formatCoordinateLines,parseCoordinateLines} from './coordinate-text.js';
import {dialogs} from '@topomare/ui';

type AccessData=Awaited<ReturnType<typeof loadPlaceAccess>>;
type Parking=AccessData["parkings"][number];
type AccessPoint=AccessData["accessPoints"][number];
const distanceStarOptions=characteristicStarOptions("APPROACH_DISTANCE");
const steepnessStarOptions=characteristicStarOptions("APPROACH_STEEPNESS");
const safetyStarOptions=characteristicStarOptions("APPROACH_SAFETY");

interface PointFields { name:string;longitude:number;latitude:number;notes?:string;capacity?:number; }
interface RouteFields {
  name:string;parkingId:string;destinationId:string;estimatedMinutes?:number;notes?:string;
  viaCoordinates?:string;steepness?:CharacteristicStars;safety?:CharacteristicStars;
}

function stars(value:CharacteristicReadValue|undefined):CharacteristicStars|undefined{
  // A climb's QUALITY rating is stars on its own scale (0–10), not an approach's 1–3 stars.
  if(!value||value.key==="QUALITY")return undefined;
  return "stars" in value.value?value.value.stars:undefined;
}

function routeFields(route:RockdevApproachRouteRecord):RouteFields{
  const coordinates=formatCoordinateLines(route.geometry.coordinates.slice(1,-1));
  return {name:route.name,parkingId:route.parkingId,
    destinationId:route.destination.kind==="BOULDER"?route.destination.boulderId:route.destination.accessPointId,
    ...(route.estimatedMinutes!==undefined?{estimatedMinutes:route.estimatedMinutes}:{}),
    ...(route.notes!==undefined?{notes:route.notes}:{}),viaCoordinates:coordinates,
    ...(stars(route.characteristics.find(value=>value.key==="APPROACH_STEEPNESS"))!==undefined
      ?{steepness:stars(route.characteristics.find(value=>value.key==="APPROACH_STEEPNESS"))!}:{}),
    ...(stars(route.characteristics.find(value=>value.key==="APPROACH_SAFETY"))!==undefined
      ?{safety:stars(route.characteristics.find(value=>value.key==="APPROACH_SAFETY"))!}:{})};
}

export function RockdevAccessPanel({place,online,canEdit,onChanged,sharedAccess,onSharedAccess,onShowAllAccess,onRoute}:{
  place:RockdevPlaceV5;online:boolean;canEdit:boolean;onChanged:()=>void;sharedAccess?:RockdevAccessPlaceResponseV3;
  onSharedAccess?:(access:RockdevAccessPlaceResponseV3)=>void;onShowAllAccess?:()=>void;onRoute?:(coordinate:[number,number])=>void;
}){
  const {t,tm}=useLanguage();
  const [data,setData]=useState<AccessData>();
  const [loading,setLoading]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string>();
  const [parkingOpen,setParkingOpen]=useState(false);
  const [pointOpen,setPointOpen]=useState(false);
  const [routeOpen,setRouteOpen]=useState(false);
  const [distanceStars,setDistanceStars]=useState<CharacteristicStars[]>([]);
  const [steepnessStars,setSteepnessStars]=useState<CharacteristicStars[]>([]);
  const [safetyStars,setSafetyStars]=useState<CharacteristicStars[]>([]);
  const routeFilters=useMemo<CharacteristicFilter[]>(()=>[
    ...(distanceStars.length?[{key:"APPROACH_DISTANCE" as const,acceptedStars:distanceStars}]:[]),
    ...(steepnessStars.length?[{key:"APPROACH_STEEPNESS" as const,acceptedStars:steepnessStars}]:[]),
    ...(safetyStars.length?[{key:"APPROACH_SAFETY" as const,acceptedStars:safetyStars}]:[]),
  ],[distanceStars,steepnessStars,safetyStars]);
  const [editingParking,setEditingParking]=useState<Parking>();
  const [editingPoint,setEditingPoint]=useState<AccessPoint>();
  const [editingRoute,setEditingRoute]=useState<RockdevApproachRouteRecord>();
  const parkingForm=useFormController<PointFields>();
  const pointForm=useFormController<PointFields>();
  const routeForm=useFormController<RouteFields>();
  const supportsAccess=place.kind==="SECTOR";

  const reload=useCallback(async()=>{
    if(!online||!supportsAccess||sharedApproachesEnabled){setData(undefined);return;}
    setLoading(true);setError(undefined);
    try{setData(await loadPlaceAccess(place.placeId,undefined,{characteristicFilters:routeFilters}));}
    catch(caught){setError(caught instanceof Error?caught.message:"Could not load parking and approaches");}
    finally{setLoading(false);}
  },[online,place.placeId,supportsAccess,routeFilters]);
  useEffect(()=>{void reload();},[reload]);

  const openParking=(parking?:Parking)=>{
    const placeCoordinate=place.kind==="BOULDER"?place.location?.coordinates:place.labelPoint?.coordinates;
    setEditingParking(parking);parkingForm.patchValues(parking?{name:parking.name,
      longitude:parking.location.coordinates[0],latitude:parking.location.coordinates[1],
      ...(parking.capacity!==undefined?{capacity:parking.capacity}:{}),...(parking.notes!==undefined?{notes:parking.notes}:{})}:
      {name:"",...(placeCoordinate?{longitude:placeCoordinate[0],latitude:placeCoordinate[1]}:{})});
    setParkingOpen(true);setError(undefined);
  };
  const saveParking=async()=>{
    const values=await parkingForm.validate();setBusy(true);setError(undefined);
    try{
      const common={mutationId:crypto.randomUUID(),observedAt:new Date().toISOString(),name:values.name,
        location:{type:"Point" as const,coordinates:[values.longitude,values.latitude] as [number,number]},
        ...(values.capacity?{capacity:values.capacity}:{}),...(values.notes?.trim()?{notes:values.notes.trim()}:{}),
        provenance:editingParking?.provenance??{source:"MANUAL" as const},
        placeIds:editingParking?.placeIds??[place.placeId]};
      if(editingParking)await updateParking(editingParking.parkingId,{...common,expectedRevision:editingParking.aggregateRevision});
      else await createParking(common);
      setParkingOpen(false);setEditingParking(undefined);await reload();onChanged();
    }catch(caught){setError(caught instanceof Error?caught.message:"Could not save parking");}
    finally{setBusy(false);}
  };

  const openPoint=(point?:AccessPoint)=>{
    setEditingPoint(point);pointForm.patchValues(point?{name:point.name,longitude:point.location.coordinates[0],
      latitude:point.location.coordinates[1],...(point.notes!==undefined?{notes:point.notes}:{})}:{name:"",...(place.kind!=="BOULDER"&&place.labelPoint?{longitude:place.labelPoint.coordinates[0],latitude:place.labelPoint.coordinates[1]}:{})});
    setPointOpen(true);setError(undefined);
  };
  const savePoint=async()=>{
    if(place.kind!=="SECTOR")return;
    const values=await pointForm.validate();setBusy(true);setError(undefined);
    try{
      const common={mutationId:crypto.randomUUID(),observedAt:new Date().toISOString(),name:values.name,
        location:{type:"Point" as const,coordinates:[values.longitude,values.latitude] as [number,number]},
        ...(values.notes?.trim()?{notes:values.notes.trim()}:{}),provenance:editingPoint?.provenance??{source:"MANUAL" as const}};
      if(editingPoint)await updateSectorAccessPoint(editingPoint.accessPointId,{...common,expectedRevision:editingPoint.aggregateRevision});
      else await createSectorAccessPoint({...common,sectorId:place.placeId});
      setPointOpen(false);setEditingPoint(undefined);await reload();onChanged();
    }catch(caught){setError(caught instanceof Error?caught.message:"Could not save the access point");}
    finally{setBusy(false);}
  };

  const destinations=useMemo(()=>(data?.accessPoints??[]).map(point=>({id:point.accessPointId,label:point.name,
    location:point.location.coordinates,endpoint:{kind:"SECTOR_ACCESS_POINT" as const,accessPointId:point.accessPointId}})),[data?.accessPoints]);
  const openRoute=(route?:RockdevApproachRouteRecord)=>{
    const parkingId=data?.parkings[0]?.parkingId,destinationId=destinations[0]?.id;
    setEditingRoute(route);routeForm.patchValues(route?routeFields(route):{name:"Main approach",
      ...(parkingId?{parkingId}:{}),...(destinationId?{destinationId}:{})});
    setRouteOpen(true);setError(undefined);
  };
  const saveRoute=async()=>{
    const values=await routeForm.validate();
    const parking=data?.parkings.find(item=>item.parkingId===values.parkingId);
    const destination=destinations.find(item=>item.id===values.destinationId);
    if(!parking||!destination)throw new Error("Choose an available parking and destination");
    setBusy(true);setError(undefined);
    try{
      const authored:CharacteristicMutationValue[]=[];
      if(values.steepness)authored.push({key:"APPROACH_STEEPNESS",valueSchemaVersion:1,value:{stars:values.steepness}});
      if(values.safety)authored.push({key:"APPROACH_SAFETY",valueSchemaVersion:1,value:{stars:values.safety}});
      const geometry={type:"LineString" as const,coordinates:[parking.location.coordinates,...parseCoordinateLines(values.viaCoordinates),destination.location]};
      const common={mutationId:crypto.randomUUID(),observedAt:new Date().toISOString(),name:values.name,
        parkingId:parking.parkingId,destination:destination.endpoint,estimatedMinutes:values.estimatedMinutes,
        ...(values.notes?.trim()?{notes:values.notes.trim()}:{}),provenance:editingRoute?.provenance??{source:"MANUAL" as const},
        legs:[{legId:editingRoute?.legs.length===1?editingRoute.legs[0]!.legId:crypto.randomUUID(),
          from:{kind:"PARKING" as const,parkingId:parking.parkingId},to:destination.endpoint,
          direction:"BOTH" as const,geometry}],characteristics:authored};
      if(editingRoute)await updateApproachRoute(editingRoute.routeId,{...common,expectedRevision:editingRoute.aggregateRevision});
      else await createApproachRoute(common);
      setRouteOpen(false);setEditingRoute(undefined);await reload();onChanged();
    }catch(caught){setError(caught instanceof Error?caught.message:"Could not save the approach route");}
    finally{setBusy(false);}
  };

  const retire=(kind:"parkings"|"sector-points"|"routes",id:string,revision:number,label:string)=>{
    dialogs.confirm({ title:`Retire ${label}?`, content:"The retained record remains in audit history.", confirm: { label: "Retire", destructive: true, async onPress(){setBusy(true);setError(undefined);try{await retireAccessResource(kind,id,{mutationId:crypto.randomUUID(),
        expectedRevision:revision,observedAt:new Date().toISOString(),reason:`Retired ${label} from the Rockdev access editor`});
        await reload();onChanged();}catch(caught){setError(caught instanceof Error?caught.message:`Could not retire ${label}`);}finally{setBusy(false);}} } });
  };

  return <Space direction="vertical" size="middle" className="site-detail-stack">
    {error?<Alert tone="error" withIcon title={t("Access changes were not saved")} detail={tm(error)} />:null}
    {sharedApproachesEnabled&&supportsAccess?<SharedApproachPanel key={place.placeId} place={place} online={online} canEdit={canEdit} onChanged={onChanged}
      {...(sharedAccess?{initialAccess:sharedAccess}:{})} {...(onSharedAccess?{onAccess:onSharedAccess}:{})} {...(onShowAllAccess?{onShowAllAccess}:{})} {...(onRoute?{onRoute}:{})}/>:null}
    {!sharedApproachesEnabled&&!online&&supportsAccess?<Alert tone="info" withIcon title={t("Parking and approach geometry are available online. Assigned field-v5 places can still edit characteristics offline.")} />:null}
    {!sharedApproachesEnabled&&online&&supportsAccess?<>
      <Space wrap>
        <Button icon={<RefreshCw size={14}/>} onClick={()=>void reload()} busy={loading} disabled={loading}>{t("Refresh access")}</Button>
        {canEdit&&place.kind==="SECTOR"?<Button icon={<ParkingCircle size={15}/>} onClick={()=>openParking()}>{t("Add parking")}</Button>:null}
        {canEdit&&place.kind==="SECTOR"?<Button icon={<MapPinPlus size={15}/>} onClick={()=>openPoint()}>{t("Add sector access point")}</Button>:null}
        {canEdit&&data?.parkings.length&&destinations.length?<Button variant="primary" icon={<Navigation size={15}/>} onClick={()=>openRoute()}>{t("Add approach")}</Button>:null}
      </Space>
      {loading?<LoadingIndicator />:null}
      <Heading level={4} className="workflow-section-title">{t("Parking")}</Heading>
      {data?.parkings.length?data.parkings.map(parking=><Card size="small" key={parking.parkingId} title={parking.name} extra={canEdit&&parking.placeIds.includes(place.placeId)?<Space><Button size="small" icon={<Pencil size={13}/>} onClick={()=>openParking(parking)}>{t("Edit")}</Button>
          <Button size="small" destructive icon={<Trash2 size={13}/>} onClick={()=>retire("parkings",parking.parkingId,parking.aggregateRevision,"parking")}>{t("Retire")}</Button></Space>:null}>
        <Space wrap><Tag>{parking.location.coordinates[1].toFixed(6)}, {parking.location.coordinates[0].toFixed(6)}</Tag>
          {parking.capacity?<Tag>{t("{value1} spaces", {value1: parking.capacity})}</Tag>:null}{parking.placeIds.length>1?<Tag>{t("Shared by {value1} places", {value1: parking.placeIds.length})}</Tag>:null}</Space>
        {parking.notes?<BodyParagraph>{parking.notes}</BodyParagraph>:null}
      </Card>):<BodyText type="secondary">{t("No applicable parking recorded.")}</BodyText>}
      {place.kind==="SECTOR"?<><Heading level={4} className="workflow-section-title">{t("Sector access points")}</Heading>
        {data?.accessPoints.length?data.accessPoints.map(point=><Card size="small" key={point.accessPointId} title={point.name} extra={canEdit?<Space><Button size="small" icon={<Pencil size={13}/>} onClick={()=>openPoint(point)}>{t("Edit")}</Button>
            <Button size="small" destructive icon={<Trash2 size={13}/>} onClick={()=>retire("sector-points",point.accessPointId,point.aggregateRevision,"access point")}>{t("Retire")}</Button></Space>:null}>
          <Tag>{point.location.coordinates[1].toFixed(6)}, {point.location.coordinates[0].toFixed(6)}</Tag>
          {point.notes?<BodyParagraph>{point.notes}</BodyParagraph>:null}
        </Card>):<BodyText type="secondary">{t("No sector access points recorded.")}</BodyText>}</>:null}
      {place.kind==="SECTOR"?<><Heading level={4} className="workflow-section-title">{t("Saved approaches")}</Heading>
        <Space wrap align="start">
          <ComboBox multiple aria-label={t("Filter approaches by distance stars")} placeholder={t("Any distance")} style={{minWidth:180}} value={distanceStars} onChange={values=>setDistanceStars(values)} options={distanceStarOptions} />
          <ComboBox multiple aria-label={t("Filter approaches by steepness stars")} placeholder={t("Any steepness")} style={{minWidth:180}} value={steepnessStars} onChange={values=>setSteepnessStars(values)} options={steepnessStarOptions} />
          <ComboBox multiple aria-label={t("Filter approaches by safety stars")} placeholder={t("Any safety")} style={{minWidth:180}} value={safetyStars} onChange={values=>setSafetyStars(values)} options={safetyStarOptions} />
        </Space>
        {data?.routes.length?data.routes.map(route=><Card size="small" key={route.routeId} title={route.name} extra={canEdit?<Space><Button size="small" icon={<Pencil size={13}/>} onClick={()=>openRoute(route)}>{t("Edit")}</Button>
            <Button size="small" destructive icon={<Trash2 size={13}/>} onClick={()=>retire("routes",route.routeId,route.aggregateRevision,"approach route")}>{t("Retire")}</Button></Space>:null}>
          <CharacteristicTags values={route.characteristics}/>
          <Space wrap><Tag>{t("{value1} m", {value1: Math.round(route.distanceMetres)})}</Tag>{route.estimatedMinutes?<Tag>{t("{value1} min", {value1: route.estimatedMinutes})}</Tag>:null}
            {route.availability==="NEEDS_REPAIR"?<Tag color="warning">{t("Needs geometry review")}</Tag>:null}</Space>
          {route.notes?<BodyParagraph>{route.notes}</BodyParagraph>:null}
          {route.staleCharacteristics.length?<Alert tone="warning" title={t("Ratings need review after a geometry or endpoint change")} />:null}
        </Card>):<BodyText type="secondary">{t("No saved approach routes.")}</BodyText>}</>:null}
    </>:null}

    <ConfirmationDialog title={editingParking ? t("Edit parking") : t("Add parking")} open={parkingOpen} onDismiss={()=>setParkingOpen(false)} unmountOnClose confirm={{ busy: busy, onPress: ()=>void saveParking() }}>
      <PointForm form={parkingForm} capacity/>
    </ConfirmationDialog>
    <ConfirmationDialog title={editingPoint ? t("Edit sector access point") : t("Add sector access point")} open={pointOpen} onDismiss={()=>setPointOpen(false)} unmountOnClose confirm={{ busy: busy, onPress: ()=>void savePoint() }}>
      <PointForm form={pointForm}/>
    </ConfirmationDialog>
    <ConfirmationDialog title={editingRoute ? t("Edit saved approach") : t("Add saved approach")} open={routeOpen} width={640} onDismiss={()=>setRouteOpen(false)} unmountOnClose confirm={{ busy: busy, onPress: ()=>void saveRoute() }}>
      <Form<RouteFields> controller={routeForm} layout="vertical">
        <Field name="name" label={t("Route name")} rules={[{required:true,whitespace:true,max:240}]}><Input /></Field>
        <Field name="parkingId" label={t("Parking")} rules={[{required:true}]}><ComboBox options={(data?.parkings??[]).map(item=>({value:item.parkingId,label:item.name}))} /></Field>
        <Field name="destinationId" label={t("Destination")} rules={[{required:true}]}><ComboBox options={destinations.map(item=>({value:item.id,label:item.label}))} /></Field>
        <Field name="viaCoordinates" label={t("Route points between start and destination")} description={t("Optional: one latitude, longitude pair per line. Start and destination are added exactly from their saved points.")}>
          <TextArea rows={4} placeholder={"38.69520, -9.42010\n38.69580, -9.41960"} /></Field>
        <Field name="estimatedMinutes" label={t("Estimated walking time (minutes)")} rules={[{type:"number",min:1,max:1440}]}><InputNumber min={1} max={1440} /></Field>
        <Field name="steepness" label={t("Approach steepness")}><ComboBox clearable options={steepnessStarOptions} placeholder={t("Not recorded")} /></Field>
        <Field name="safety" label={t("Approach safety")}><ComboBox clearable options={safetyStarOptions} placeholder={t("Not recorded")} /></Field>
        <Field name="notes" label={t("Approach notes")} rules={[{max:10000}]}><TextArea rows={3} /></Field>
      </Form>
    </ConfirmationDialog>
  </Space>;
}

function PointForm({form,capacity=false}:{form:FormController<PointFields>;capacity?:boolean}){
  const {t,tm}=useLanguage();
  return <Form<PointFields> controller={form} layout="vertical">
    <Field name="name" label={t("Name")} rules={[{required:true,whitespace:true,max:240}]}><Input autoFocus /></Field>
    <Space align="start" wrap><Field name="latitude" label={t("Latitude")} rules={[{required:true,type:"number",min:-90,max:90}]}><InputNumber min={-90} max={90} precision={7} /></Field>
      <Field name="longitude" label={t("Longitude")} rules={[{required:true,type:"number",min:-180,max:180}]}><InputNumber min={-180} max={180} precision={7} /></Field></Space>
    {capacity?<Field name="capacity" label={t("Approximate capacity")} rules={[{type:"number",min:1}]}><InputNumber min={1} /></Field>:null}
    <Field name="notes" label={t("Notes")} rules={[{max:10000}]}><TextArea rows={3} /></Field>
  </Form>;
}
