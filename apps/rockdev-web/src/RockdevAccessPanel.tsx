import {useLanguage} from './language.js';
import type {
  CharacteristicFilter,
  CharacteristicMutationValue,
  CharacteristicReadValue,
  CharacteristicStars,
  RockdevApproachRouteRecord,
  RockdevPlaceV5,
} from "@topomare/rockdev-contracts";
import {
  Alert,Button,Card,Form,Input,InputNumber,Modal,Select,Space,Spin,Tag,Typography,
} from "antd";
import type {FormInstance} from "antd";
import {MapPinPlus,Navigation,ParkingCircle,Pencil,RefreshCw,Trash2} from "lucide-react";
import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {
  createApproachRoute,createParking,createSectorAccessPoint,loadPlaceAccess,
  retireAccessResource,updateApproachRoute,updateParking,
  updateSectorAccessPoint,
} from "./access-api.js";
import {useRockdevOffline} from "./RockdevOfflineContext.js";
import {commitField,focusField,readField,releaseField} from "./collaboration-api.js";
import {CharacteristicTags,characteristicStarOptions} from "./TopoProblemDetails.js";
import {sharedApproachesEnabled} from './combined-features.js';
import {SharedApproachPanel} from './SharedApproachPanel.js';

type AccessData=Awaited<ReturnType<typeof loadPlaceAccess>>;
type Parking=AccessData["parkings"][number];
type AccessPoint=AccessData["accessPoints"][number];
const distanceStarOptions=characteristicStarOptions("APPROACH_DISTANCE");
const steepnessStarOptions=characteristicStarOptions("APPROACH_STEEPNESS");
const safetyStarOptions=characteristicStarOptions("APPROACH_SAFETY");

interface TideFields { enabled:boolean;heightMetres?:number;referenceStation?:string; }
interface PointFields { name:string;longitude:number;latitude:number;notes?:string;capacity?:number; }
interface RouteFields {
  name:string;parkingId:string;destinationId:string;estimatedMinutes?:number;notes?:string;
  viaCoordinates?:string;steepness?:CharacteristicStars;safety?:CharacteristicStars;
}

function directMutation(value:CharacteristicReadValue):CharacteristicMutationValue|undefined{
  if(value.resolution!=="DIRECT")return undefined;
  return {key:value.key,valueSchemaVersion:value.valueSchemaVersion,value:value.value} as CharacteristicMutationValue;
}

function coordinateLines(value:string|undefined):[number,number][]{
  if(!value?.trim())return [];
  return value.split(/\r?\n/u).filter(line=>line.trim()).map((line,index)=>{
    const parts=line.split(",").map(part=>Number(part.trim()));
    if(parts.length!==2||!Number.isFinite(parts[0])||!Number.isFinite(parts[1])||
      parts[0]! < -180||parts[0]! > 180||parts[1]! < -90||parts[1]! > 90){
      throw new Error(`Route point ${index+1} must be longitude, latitude`);
    }
    return [parts[0]!,parts[1]!] as [number,number];
  });
}

function stars(value:CharacteristicReadValue|undefined):CharacteristicStars|undefined{
  return value&&"stars" in value.value?value.value.stars:undefined;
}

function routeFields(route:RockdevApproachRouteRecord):RouteFields{
  const coordinates=route.geometry.coordinates.slice(1,-1).map(point=>`${point[0]}, ${point[1]}`).join("\n");
  return {name:route.name,parkingId:route.parkingId,
    destinationId:route.destination.kind==="BOULDER"?route.destination.boulderId:route.destination.accessPointId,
    ...(route.estimatedMinutes!==undefined?{estimatedMinutes:route.estimatedMinutes}:{}),
    ...(route.notes!==undefined?{notes:route.notes}:{}),viaCoordinates:coordinates,
    ...(stars(route.characteristics.find(value=>value.key==="APPROACH_STEEPNESS"))!==undefined
      ?{steepness:stars(route.characteristics.find(value=>value.key==="APPROACH_STEEPNESS"))!}:{}),
    ...(stars(route.characteristics.find(value=>value.key==="APPROACH_SAFETY"))!==undefined
      ?{safety:stars(route.characteristics.find(value=>value.key==="APPROACH_SAFETY"))!}:{})};
}

export function RockdevAccessPanel({place,online,canEdit,onChanged}:{
  place:RockdevPlaceV5;online:boolean;canEdit:boolean;onChanged:()=>void;
}){
  const {t,tm}=useLanguage();
  const offline=useRockdevOffline();
  const [data,setData]=useState<AccessData>();
  const [loading,setLoading]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string>();
  const [notice,setNotice]=useState<string>();
  const [characteristicQueued,setCharacteristicQueued]=useState(false);
  const [characteristics,setCharacteristics]=useState<CharacteristicReadValue[]>(place.characteristics);
  const [tideOpen,setTideOpen]=useState(false);
  const tideBase=useRef<{revision:number;value:unknown}|undefined>(undefined);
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
  const [tideForm]=Form.useForm<TideFields>();
  const [parkingForm]=Form.useForm<PointFields>();
  const [pointForm]=Form.useForm<PointFields>();
  const [routeForm]=Form.useForm<RouteFields>();
  const workspace=offline.snapshot?.workspace;
  const offlineRevision=(workspace?.schemaVersion===11||(workspace?.schemaVersion===12||workspace?.schemaVersion===13))?workspace.fieldRevisions.find(field=>
    field.recordKind==="PLACE"&&field.recordId===place.placeId&&field.fieldKey==="CHARACTERISTIC_TIDE_DEPENDENT")?.revision:undefined;
  const canEditCharacteristics=(["AREA","SECTOR","BOULDER"] as string[]).includes(place.kind)&&
    (online?place.management.renameMode!=="NONE":Boolean(offline.unlocked&&offlineRevision));
  const supportsAccess=(["AREA","SECTOR","BOULDER"] as string[]).includes(place.kind);

  const reload=useCallback(async()=>{
    if(!online||!supportsAccess||sharedApproachesEnabled){setData(undefined);return;}
    setLoading(true);setError(undefined);
    try{setData(await loadPlaceAccess(place.placeId,undefined,{characteristicFilters:routeFilters}));}
    catch(caught){setError(caught instanceof Error?caught.message:"Could not load parking and approaches");}
    finally{setLoading(false);}
  },[online,place.placeId,supportsAccess,routeFilters]);
  useEffect(()=>{setCharacteristics(place.characteristics);},[place.characteristics]);
  useEffect(()=>{void reload();},[reload]);

  const tide=characteristics.find(value=>value.key==="TIDE_DEPENDENT");
  const openTide=async()=>{
    try{
      const saved=online?await readField({recordKind:"PLACE",recordId:place.placeId,
        fieldKey:"CHARACTERISTIC_TIDE_DEPENDENT"}):undefined;
      tideBase.current=saved?{revision:saved.fieldRevision,value:saved.value}:undefined;
      const source=saved
        ?saved.value as {value?:{maximumUsableHeightMetres?:number;referenceStation?:string}}|null
        :tide?.key==="TIDE_DEPENDENT"?tide:null;
      tideForm.resetFields();
      tideForm.setFieldsValue({enabled:Boolean(source),
        ...(source?.value?.maximumUsableHeightMetres!==undefined
          ?{heightMetres:source.value.maximumUsableHeightMetres}:{}),
        ...(source?.value?.referenceStation!==undefined
          ?{referenceStation:source.value.referenceStation}:{})});
      setTideOpen(true);setError(undefined);setNotice(undefined);
    }catch(caught){setError(caught instanceof Error?caught.message:"Could not load the current tide value");}
  };
  const saveTide=async()=>{
    const values=await tideForm.validateFields();
    const desired:CharacteristicMutationValue|undefined=values.enabled?{key:"TIDE_DEPENDENT",valueSchemaVersion:1,value:{
      ...(values.heightMetres?{maximumUsableHeightMetres:values.heightMetres,
        referenceStation:values.referenceStation?.trim(),datum:"CHART_DATUM" as const}:{})}}:undefined;
    const current=online?tideBase.current?.value??null:tide?directMutation(tide):undefined;
    const same=JSON.stringify(current)===JSON.stringify(desired);
    if(same){setTideOpen(false);return;}
    const observedAt=new Date().toISOString();
    setBusy(true);setError(undefined);
    try{
      if(online){
        const target={recordKind:"PLACE" as const,recordId:place.placeId,fieldKey:"CHARACTERISTIC_TIDE_DEPENDENT"};
        if(!tideBase.current)throw new Error("Reload the current tide value before saving");
        const lease=await focusField(target);
        try{await commitField(target,{mutationId:crypto.randomUUID(),leaseId:lease.leaseId,
          expectedFieldRevision:tideBase.current.revision,value:desired??null});}
        finally{await releaseField(target,lease.leaseId);}
        setCharacteristics(desired?[{...desired,resolution:"DIRECT",sourceSubject:{kind:"PLACE",subjectId:place.placeId},observedAt}]:[]);
      }else{
        if((workspace?.schemaVersion!==11&&(workspace?.schemaVersion!==12&&workspace?.schemaVersion!==13))||!offlineRevision)throw new Error("Refresh and unlock the saved workspace");
        await offline.queueFieldOperation({recordKind:"PLACE",recordId:place.placeId,
          fieldKey:"CHARACTERISTIC_TIDE_DEPENDENT",mutationId:crypto.randomUUID(),
          expectedFieldRevision:offlineRevision,value:desired??null,observedAt});
        setCharacteristics(desired?[{...desired,resolution:"DIRECT",sourceSubject:{kind:"PLACE",subjectId:place.placeId},observedAt}]:[]);
        setCharacteristicQueued(true);
        setNotice("Characteristic draft queued for grant and revision checks");
      }
      setTideOpen(false);onChanged();
    }catch(caught){
      const conflict=caught as Error&{code?:string;current?:{value?:unknown;fieldRevision?:number}};
      setError(conflict.code==="field_stale"
        ?`Tide value changed. Current: ${JSON.stringify(conflict.current?.value)}. Your draft: ${JSON.stringify(desired??null)}.`
        :caught instanceof Error?caught.message:"Could not save the characteristic");
    }
    finally{setBusy(false);}
  };

  const openParking=(parking?:Parking)=>{
    const placeCoordinate=place.kind==="BOULDER"?place.location?.coordinates:place.labelPoint.coordinates;
    setEditingParking(parking);parkingForm.setFieldsValue(parking?{name:parking.name,
      longitude:parking.location.coordinates[0],latitude:parking.location.coordinates[1],
      ...(parking.capacity!==undefined?{capacity:parking.capacity}:{}),...(parking.notes!==undefined?{notes:parking.notes}:{})}:
      {name:"",longitude:placeCoordinate?.[0]??0,latitude:placeCoordinate?.[1]??0});
    setParkingOpen(true);setError(undefined);
  };
  const saveParking=async()=>{
    const values=await parkingForm.validateFields();setBusy(true);setError(undefined);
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
    setEditingPoint(point);pointForm.setFieldsValue(point?{name:point.name,longitude:point.location.coordinates[0],
      latitude:point.location.coordinates[1],...(point.notes!==undefined?{notes:point.notes}:{})}:{name:"",longitude:place.kind!=="BOULDER"?place.labelPoint.coordinates[0]:0,
      latitude:place.kind!=="BOULDER"?place.labelPoint.coordinates[1]:0});
    setPointOpen(true);setError(undefined);
  };
  const savePoint=async()=>{
    if(place.kind!=="SECTOR")return;
    const values=await pointForm.validateFields();setBusy(true);setError(undefined);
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

  const destinations=useMemo(()=>place.kind==="BOULDER"&&place.location?[{id:place.placeId,label:place.name,
    location:place.location.coordinates,endpoint:{kind:"BOULDER" as const,boulderId:place.placeId}}]:
    (data?.accessPoints??[]).map(point=>({id:point.accessPointId,label:point.name,location:point.location.coordinates,
      endpoint:{kind:"SECTOR_ACCESS_POINT" as const,accessPointId:point.accessPointId}})),[data?.accessPoints,place]);
  const openRoute=(route?:RockdevApproachRouteRecord)=>{
    const parkingId=data?.parkings[0]?.parkingId,destinationId=destinations[0]?.id;
    setEditingRoute(route);routeForm.setFieldsValue(route?routeFields(route):{name:"Main approach",
      ...(parkingId?{parkingId}:{}),...(destinationId?{destinationId}:{})});
    setRouteOpen(true);setError(undefined);
  };
  const saveRoute=async()=>{
    const values=await routeForm.validateFields();
    const parking=data?.parkings.find(item=>item.parkingId===values.parkingId);
    const destination=destinations.find(item=>item.id===values.destinationId);
    if(!parking||!destination)throw new Error("Choose an available parking and destination");
    setBusy(true);setError(undefined);
    try{
      const authored:CharacteristicMutationValue[]=[];
      if(values.steepness)authored.push({key:"APPROACH_STEEPNESS",valueSchemaVersion:1,value:{stars:values.steepness}});
      if(values.safety)authored.push({key:"APPROACH_SAFETY",valueSchemaVersion:1,value:{stars:values.safety}});
      const geometry={type:"LineString" as const,coordinates:[parking.location.coordinates,...coordinateLines(values.viaCoordinates),destination.location]};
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
    Modal.confirm({title:`Retire ${label}?`,content:"The retained record remains in audit history.",okText:"Retire",okButtonProps:{danger:true},
      async onOk(){setBusy(true);setError(undefined);try{await retireAccessResource(kind,id,{mutationId:crypto.randomUUID(),
        expectedRevision:revision,observedAt:new Date().toISOString(),reason:`Retired ${label} from the Rockdev access editor`});
        await reload();onChanged();}catch(caught){setError(caught instanceof Error?caught.message:`Could not retire ${label}`);}finally{setBusy(false);}}});
  };

  return <Space direction="vertical" size="middle" className="site-detail-stack">
    <Card size="small" title={t("Characteristics")} extra={canEditCharacteristics&&!characteristicQueued?<Button size="small" icon={<Pencil size={14}/>} onClick={openTide}>{t("Edit")}</Button>:null}>
      <CharacteristicTags values={characteristics}/>
      <Typography.Paragraph type="secondary">{t("Absence means not recorded. Place characteristics do not automatically apply to descendants.")}</Typography.Paragraph>
    </Card>
    {notice?<Alert type="success" showIcon message={tm(notice)}/>:null}
    {error?<Alert type="error" showIcon message={t("Access changes were not saved")} description={tm(error)}/>:null}
    {sharedApproachesEnabled&&supportsAccess?<SharedApproachPanel key={place.placeId} place={place} online={online} canEdit={canEdit} onChanged={onChanged}/>:null}
    {!sharedApproachesEnabled&&!online&&supportsAccess?<Alert type="info" showIcon message={t("Parking and approach geometry are available online. Assigned field-v5 places can still edit characteristics offline.")}/>:null}
    {!sharedApproachesEnabled&&online&&supportsAccess?<>
      <Space wrap>
        <Button icon={<RefreshCw size={14}/>} onClick={()=>void reload()} loading={loading}>{t("Refresh access")}</Button>
        {canEdit&&(place.kind==="AREA"||place.kind==="SECTOR")?<Button icon={<ParkingCircle size={15}/>} onClick={()=>openParking()}>{t("Add parking")}</Button>:null}
        {canEdit&&place.kind==="SECTOR"?<Button icon={<MapPinPlus size={15}/>} onClick={()=>openPoint()}>{t("Add sector access point")}</Button>:null}
        {canEdit&&data?.parkings.length&&destinations.length?<Button type="primary" ghost icon={<Navigation size={15}/>} onClick={()=>openRoute()}>{t("Add approach")}</Button>:null}
      </Space>
      {loading?<Spin/>:null}
      <Typography.Title level={5}>{t("Parking")}</Typography.Title>
      {data?.parkings.length?data.parkings.map(parking=><Card size="small" key={parking.parkingId} title={parking.name}
        extra={canEdit&&parking.placeIds.includes(place.placeId)?<Space><Button size="small" icon={<Pencil size={13}/>} onClick={()=>openParking(parking)}>{t("Edit")}</Button>
          <Button size="small" danger icon={<Trash2 size={13}/>} onClick={()=>retire("parkings",parking.parkingId,parking.aggregateRevision,"parking")}>{t("Retire")}</Button></Space>:null}>
        <Space wrap><Tag>{parking.location.coordinates[1].toFixed(6)}, {parking.location.coordinates[0].toFixed(6)}</Tag>
          {parking.capacity?<Tag>{t("{value1} spaces", {value1: parking.capacity})}</Tag>:null}{parking.placeIds.length>1?<Tag>{t("Shared by {value1} places", {value1: parking.placeIds.length})}</Tag>:null}</Space>
        {parking.notes?<Typography.Paragraph>{parking.notes}</Typography.Paragraph>:null}
      </Card>):<Typography.Text type="secondary">{t("No applicable parking recorded.")}</Typography.Text>}
      {place.kind==="SECTOR"?<><Typography.Title level={5}>{t("Sector access points")}</Typography.Title>
        {data?.accessPoints.length?data.accessPoints.map(point=><Card size="small" key={point.accessPointId} title={point.name}
          extra={canEdit?<Space><Button size="small" icon={<Pencil size={13}/>} onClick={()=>openPoint(point)}>{t("Edit")}</Button>
            <Button size="small" danger icon={<Trash2 size={13}/>} onClick={()=>retire("sector-points",point.accessPointId,point.aggregateRevision,"access point")}>{t("Retire")}</Button></Space>:null}>
          <Tag>{point.location.coordinates[1].toFixed(6)}, {point.location.coordinates[0].toFixed(6)}</Tag>
          {point.notes?<Typography.Paragraph>{point.notes}</Typography.Paragraph>:null}
        </Card>):<Typography.Text type="secondary">{t("No sector access points recorded.")}</Typography.Text>}</>:null}
      {(place.kind==="SECTOR"||place.kind==="BOULDER")?<><Typography.Title level={5}>{t("Saved approaches")}</Typography.Title>
        <Space wrap align="start">
          <Select mode="multiple" aria-label={t("Filter approaches by distance stars")} placeholder={t("Any distance")}
            style={{minWidth:180}} value={distanceStars} onChange={values=>setDistanceStars(values)} options={distanceStarOptions}/>
          <Select mode="multiple" aria-label={t("Filter approaches by steepness stars")} placeholder={t("Any steepness")}
            style={{minWidth:180}} value={steepnessStars} onChange={values=>setSteepnessStars(values)} options={steepnessStarOptions}/>
          <Select mode="multiple" aria-label={t("Filter approaches by safety stars")} placeholder={t("Any safety")}
            style={{minWidth:180}} value={safetyStars} onChange={values=>setSafetyStars(values)} options={safetyStarOptions}/>
        </Space>
        {data?.routes.length?data.routes.map(route=><Card size="small" key={route.routeId} title={route.name}
          extra={canEdit?<Space><Button size="small" icon={<Pencil size={13}/>} onClick={()=>openRoute(route)}>{t("Edit")}</Button>
            <Button size="small" danger icon={<Trash2 size={13}/>} onClick={()=>retire("routes",route.routeId,route.aggregateRevision,"approach route")}>{t("Retire")}</Button></Space>:null}>
          <CharacteristicTags values={route.characteristics}/>
          <Space wrap><Tag>{t("{value1} m", {value1: Math.round(route.distanceMetres)})}</Tag>{route.estimatedMinutes?<Tag>{t("{value1} min", {value1: route.estimatedMinutes})}</Tag>:null}
            {route.availability==="NEEDS_REPAIR"?<Tag color="warning">{t("Needs geometry review")}</Tag>:null}</Space>
          {route.notes?<Typography.Paragraph>{route.notes}</Typography.Paragraph>:null}
          {route.staleCharacteristics.length?<Alert type="warning" message={t("Ratings need review after a geometry or endpoint change")}/>:null}
        </Card>):<Typography.Text type="secondary">{t("No saved approach routes.")}</Typography.Text>}</>:null}
    </>:null}

    <Modal title={t("Tide characteristic")} open={tideOpen} confirmLoading={busy} onOk={()=>void saveTide()} onCancel={()=>setTideOpen(false)} destroyOnHidden>
      <Form<TideFields> form={tideForm} layout="vertical"><Form.Item name="enabled" label={t("Recorded value")}><Select options={[{value:true,label:t("Tide dependent")},{value:false,label:t("Not recorded")}]}/></Form.Item>
        <Form.Item noStyle shouldUpdate>{({getFieldValue})=>getFieldValue("enabled")?<>
          <Form.Item name="heightMetres" label={t("Maximum usable tide height (metres)")} rules={[{type:"number",min:0.01,max:20}]}><InputNumber min={0.01} max={20} step={0.1}/></Form.Item>
          <Form.Item noStyle shouldUpdate>{({getFieldValue:read})=>read("heightMetres")?<Form.Item name="referenceStation" label={t("Reference station")} rules={[{required:true,whitespace:true,max:240}]}><Input suffix={t("chart datum")} placeholder={t("Cascais")}/></Form.Item>:null}</Form.Item>
        </>:null}</Form.Item>
      </Form>
    </Modal>
    <Modal title={editingParking ? t("Edit parking") : t("Add parking")} open={parkingOpen} confirmLoading={busy} onOk={()=>void saveParking()} onCancel={()=>setParkingOpen(false)} destroyOnHidden>
      <PointForm form={parkingForm} capacity/>
    </Modal>
    <Modal title={editingPoint ? t("Edit sector access point") : t("Add sector access point")} open={pointOpen} confirmLoading={busy} onOk={()=>void savePoint()} onCancel={()=>setPointOpen(false)} destroyOnHidden>
      <PointForm form={pointForm}/>
    </Modal>
    <Modal title={editingRoute ? t("Edit saved approach") : t("Add saved approach")} open={routeOpen} width={640} confirmLoading={busy} onOk={()=>void saveRoute()} onCancel={()=>setRouteOpen(false)} destroyOnHidden>
      <Form<RouteFields> form={routeForm} layout="vertical">
        <Form.Item name="name" label={t("Route name")} rules={[{required:true,whitespace:true,max:240}]}><Input/></Form.Item>
        <Form.Item name="parkingId" label={t("Parking")} rules={[{required:true}]}><Select options={(data?.parkings??[]).map(item=>({value:item.parkingId,label:item.name}))}/></Form.Item>
        <Form.Item name="destinationId" label={t("Destination")} rules={[{required:true}]}><Select options={destinations.map(item=>({value:item.id,label:item.label}))}/></Form.Item>
        <Form.Item name="viaCoordinates" label={t("Route points between start and destination")} extra="Optional: one longitude, latitude pair per line. Start and destination are added exactly from their saved points.">
          <Input.TextArea rows={4} placeholder={"-9.42010, 38.69520\n-9.41960, 38.69580"}/></Form.Item>
        <Form.Item name="estimatedMinutes" label={t("Estimated walking time (minutes)")} rules={[{type:"number",min:1,max:1440}]}><InputNumber min={1} max={1440}/></Form.Item>
        <Form.Item name="steepness" label={t("Approach steepness")}><Select allowClear options={steepnessStarOptions} placeholder={t("Not recorded")}/></Form.Item>
        <Form.Item name="safety" label={t("Approach safety")}><Select allowClear options={safetyStarOptions} placeholder={t("Not recorded")}/></Form.Item>
        <Form.Item name="notes" label={t("Approach notes")} rules={[{max:10000}]}><Input.TextArea rows={3}/></Form.Item>
      </Form>
    </Modal>
  </Space>;
}

function PointForm({form,capacity=false}:{form:FormInstance<PointFields>;capacity?:boolean}){
  const {t,tm}=useLanguage();
  return <Form<PointFields> form={form} layout="vertical">
    <Form.Item name="name" label={t("Name")} rules={[{required:true,whitespace:true,max:240}]}><Input autoFocus/></Form.Item>
    <Space align="start"><Form.Item name="longitude" label={t("Longitude")} rules={[{required:true,type:"number",min:-180,max:180}]}><InputNumber min={-180} max={180} precision={7}/></Form.Item>
      <Form.Item name="latitude" label={t("Latitude")} rules={[{required:true,type:"number",min:-90,max:90}]}><InputNumber min={-90} max={90} precision={7}/></Form.Item></Space>
    {capacity?<Form.Item name="capacity" label={t("Approximate capacity")} rules={[{type:"number",min:1}]}><InputNumber min={1}/></Form.Item>:null}
    <Form.Item name="notes" label={t("Notes")} rules={[{max:10000}]}><Input.TextArea rows={3}/></Form.Item>
  </Form>;
}
