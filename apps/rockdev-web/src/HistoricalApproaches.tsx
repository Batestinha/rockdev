import {ApproachEditorSurface} from './workspace-approach-map.js';
import {useLanguage} from './language.js';
import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Card,Select,Space,Tag,Typography} from 'antd';
import {type ApproachCoordinate,type ApproachSection,type RockdevHistoricalApproach,type RockdevAccessPlaceResponseV2,
  type RockdevOfflineApproachOperation,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {ApproachMap} from './ApproachMap.js';
import {SectorPicker} from './ApproachOwnersEditor.js';
import {CharacteristicTags} from './TopoProblemDetails.js';
import {loadSharedPlaceAccess,submitSharedApproachOperation} from './shared-access-api.js';

/** Historical Boulder routes stay visible as source records. A curator chooses
 * the Sector and its named entry explicitly before creating its shared path. */
export function HistoricalApproaches({records,online,canEdit,catalog,onChanged}:{records:RockdevHistoricalApproach[];
  online:boolean;canEdit:boolean;catalog?:RockdevMapCatalog;onChanged:()=>void}){
  const {t,tm}=useLanguage();
  const [selected,setSelected]=useState<RockdevHistoricalApproach>(),[sector,setSector]=useState<string>(),
    [sectorName,setSectorName]=useState(''),[access,setAccess]=useState<RockdevAccessPlaceResponseV2>(),
    [entryId,setEntryId]=useState<string>(),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState<string>();
  const pending=useRef<RockdevOfflineApproachOperation|undefined>(undefined),alive=useRef(true);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  useEffect(()=>{
    setAccess(undefined);setEntryId(undefined);pending.current=undefined;
    if(!sector||!online)return;
    const controller=new AbortController();setLoading(true);setError(undefined);
    void loadSharedPlaceAccess(sector,controller.signal).then(value=>{if(!controller.signal.aborted)setAccess(value);})
      .catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:String(e));})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[sector,online]);
  const route=selected?.route,parking=access?.parkings.find(p=>p.parkingId===route?.parkingId&&!p.tombstonedAt),
    entry=access?.accessPoints.find(e=>e.accessPointId===entryId&&!e.tombstonedAt);
  const coordinates:ApproachCoordinate[]=route?route.geometry.coordinates.map(p=>[p[0],p[1]]):[];
  if(parking&&coordinates.length&&JSON.stringify(parking.location.coordinates)!==JSON.stringify(coordinates[0]))coordinates.unshift(parking.location.coordinates);
  if(entry&&coordinates.length&&JSON.stringify(entry.location.coordinates)!==JSON.stringify(coordinates.at(-1)))coordinates.push(entry.location.coordinates);
  const sections:ApproachSection[]=route?[{mode:'FREE',coordinates:route.geometry.coordinates.map(p=>[p[0],p[1]])}]:[];
  if(parking&&route&&JSON.stringify(parking.location.coordinates)!==JSON.stringify(route.geometry.coordinates[0]))
    sections.unshift({mode:'FREE',coordinates:[parking.location.coordinates,route.geometry.coordinates[0]!]});
  if(entry&&route&&JSON.stringify(entry.location.coordinates)!==JSON.stringify(route.geometry.coordinates.at(-1)))
    sections.push({mode:'FREE',coordinates:[route.geometry.coordinates.at(-1)!,entry.location.coordinates]});
  const save=async()=>{
    if(!route||!sector||!parking||!entry||!online)return;
    setBusy(true);setError(undefined);
    try{
      if(!pending.current){const pathId=crypto.randomUUID(),segmentId=crypto.randomUUID();
        pending.current={kind:'APPROACH_CREATE',operationId:crypto.randomUUID(),observedAt:new Date().toISOString(),
          approachId:route.routeId,name:route.name,parkingId:route.parkingId,
          legacyRoute:{routeId:route.routeId,expectedRevision:route.aggregateRevision},
          segments:[{segmentId,sections}],
          paths:[{pathId,entryPointId:entry.accessPointId,segmentIds:[segmentId],notes:route.notes??'',characteristics:[]}],
          owners:[{sectorId:sector,pathId}]};
      }
      await submitSharedApproachOperation(pending.current);
      if(alive.current){pending.current=undefined;setSelected(undefined);setSector(undefined);onChanged();}
    }catch(e){if(alive.current)setError(e instanceof Error?e.message:String(e));}
    finally{if(alive.current)setBusy(false);}
  };
  if(!records.length)return null;
  return <Space direction="vertical" style={{width:'100%'}}>
    <Typography.Title level={5}>{t("Historical approaches")}</Typography.Title>
    <Typography.Paragraph type="secondary">{t("These saved records retain their original destination. Sector reassignment requires an explicit choice.")}</Typography.Paragraph>
    {records.map(record=><Card size="small" key={record.route.routeId} title={record.route.name}>
      <Space wrap><Tag>{record.reassignedApproachId ? t("Reassigned to a Sector") : record.disposition==='SECTOR_REASSIGNMENT_REQUIRED' ? t("Sector reassignment required") : t("Historical record requires repair")}</Tag>
        <Typography.Text>{t("{value1} metres", {value1: Math.round(record.route.distanceMetres)})}</Typography.Text></Space>
      {record.route.notes?<Typography.Paragraph style={{whiteSpace:'pre-wrap'}}>{record.route.notes}</Typography.Paragraph>:null}
      <CharacteristicTags values={record.route.characteristics}/>
      {canEdit&&!record.reassignedApproachId&&record.disposition==='SECTOR_REASSIGNMENT_REQUIRED'?<Button disabled={!online}
        onClick={()=>{setSelected(record);setSector(undefined);setEntryId(undefined);setError(undefined);pending.current=undefined;}}>{t("Reassign to a Sector")}</Button>:null}
    </Card>)}
    <ApproachEditorSurface open={Boolean(selected)} title={t("Reassign historical approach to a Sector")} width="min(1100px, 96vw)"
      onCancel={()=>{if(!busy)setSelected(undefined);}} onOk={()=>void save()} confirmLoading={busy} okText={t("Save Sector reassignment")}
      okButtonProps={{disabled:!online||!parking||!entry||loading}} cancelButtonProps={{disabled:busy}} closable={!busy} maskClosable={!busy}>
      <Space direction="vertical" style={{width:'100%'}}>
        {error?<Alert type="error" showIcon message={tm(error)}/>:null}
        <Typography.Paragraph>{t("The complete saved path and its parking are retained. Any additional endpoint connection is shown as a Free section. Existing characteristics will require review for the Sector path.")}</Typography.Paragraph>
        {!busy?<SectorPicker online={online} excluded={[]} onChange={(id,name)=>{setSector(id);setSectorName(name);}}/>:null}
        {sector?<Typography.Text>{t("Selected Sector: {value1}", {value1: sectorName})}</Typography.Text>:null}
        {access&&!parking?<Alert type="info" message={t("The original parking must serve this Sector before reassignment. Choose a served Sector or update the parking’s Sector associations.")}/>:null}
        <Select aria-label={t("Historical approach’s named Sector entry")} placeholder={t("Choose the Sector’s named entry")} value={entryId??null}
          disabled={!parking||busy} loading={loading} style={{width:'100%'}} options={access?.accessPoints.filter(e=>!e.tombstonedAt).map(e=>({value:e.accessPointId,label:e.name}))??[]}
          onChange={id=>{setEntryId(id);pending.current=undefined;}}/>
        {selected&&coordinates.length?<ApproachMap {...(catalog?{catalog}:{})} online={online} readOnly center={coordinates[0]!}
          drawing={{sections,anchors:[]}} comparisonPaths={route?[route.geometry.coordinates]:[]} onPick={()=>undefined} endpoints={[
            ...(parking?[{id:parking.parkingId,name:parking.name,coordinate:parking.location.coordinates}]:[]),
            ...(entry?[{id:entry.accessPointId,name:entry.name,coordinate:entry.location.coordinates}]:[])]}/>:null}
      </Space>
    </ApproachEditorSurface>
  </Space>;
}
