import {useState} from 'react';
import {Alert,Button,Select,Space,Typography} from 'antd';
import {SourceAssessmentStatus,sourceAssessmentPending,AccessCard,AccessSummary,AscentHistory,ClimbingInformation,PlaceBreadcrumb,ProblemDetails,RopedDetails} from '@topomare/rockexplorer';
import {ClimbDetailsSchema,locationHintOrigin} from '@topomare/rockexplorer/climbing/climb-details';
import {SpatialEvidenceSchema} from '@topomare/rockexplorer/climbing/model';
import {SourceAccessEstimateSchema} from '@topomare/rockexplorer/climbing/access-notes';
import {statedGradeText} from '@topomare/rockexplorer/climbing/route-grade-table';
import {formatCoordinatePoint} from '@topomare/rockexplorer/map/coordinate-search';
import {proposedRecordsFile,type ProposalRecordBasis,type ProposedRecord} from './imports-api.js';
import {downloadFile} from './file-download.js';
import {useLanguage} from './language.js';
import {placeKindPresentation} from './presentation-registry.js';

const elements={name:'Name',photograph:'Rock photograph',line:'Drawn line',location:'Position',sector:'Sector',area:'Area',region:'Region'};
const kindLabels=new Map(Object.entries({
  ...Object.fromEntries(Object.entries(placeKindPresentation).map(([key,{label}])=>[key,label])),
  ROUTE:'Route',PITCH:'Pitch',PROBLEM:'Boulder problem',PARKING:'Parking',APPROACH:'Approach',PATH_SEGMENT:'Path segment',
}));
const spatialReading=SpatialEvidenceSchema.innerType().pick({point:true,horizontalUncertaintyMetres:true}).partial().strip();
const climbReading=ClimbDetailsSchema.pick({rockId:true,routeId:true,sectorId:true,locationHint:true,omissions:true,processing:true}).partial().strip();
const text=(value:unknown)=>typeof value==='string'?value:undefined;
function textField(object:unknown,key:string) {
  return object&&typeof object==='object'?text((object as Record<string,unknown>)[key]):undefined;
}
export function proposalGrade(value:unknown,t:(key:string)=>string):string|undefined {
  const system=textField(value,'system'),grade=textField(value,'value');
  return system&&grade?statedGradeText({system,value:grade},t):grade??text(value)??textField(value,'grade')??textField(value,'original');
}

/** Navigate only identities in this assembly. A proposed parent can be a reference outside the supplied edition. */
export function proposedAncestors(record:ProposedRecord,byId:ReadonlyMap<string,ProposedRecord>) {
  const ancestors:ProposedRecord[]=[],seen=new Set([record.id]);
  let parent=text(record.fields.parentId);
  while(parent&&!seen.has(parent)) {
    const entry=byId.get(parent);
    if(!entry)break;
    seen.add(parent);
    ancestors.push(entry);
    parent=text(entry.fields.parentId);
  }
  return ancestors.reverse();
}

export function ImportRecordPreview({records,proposal}:{records:ProposedRecord[];proposal:ProposalRecordBasis}) {
  const {t}=useLanguage();
  const {climbId}=proposal;
  const [selected,setSelected]=useState(climbId);
  const byId=new Map(records.map(record=>[record.id,record]));
  const record=byId.get(selected)??byId.get(climbId)??records[0];
  if(!record)return null;
  const named=(entry:ProposedRecord)=>text(entry.fields.name)||text(entry.fields.printedLabel)||t('Unnamed record');
  const kindLabel=(kind:string)=>t(kindLabels.get(kind)??'Record');
  const item=(entry:ProposedRecord)=>({id:entry.id,name:named(entry),kind:text(entry.fields.kind)??'',details:entry.fields});
  const current=item(record),fields=record.fields,ancestors=proposedAncestors(record,byId).map(item);
  const climb=climbReading.safeParse(fields.climb).data,spatial=spatialReading.safeParse(fields.spatial).data;
  const grade=proposalGrade(fields.grade,t);
  const coordinates=spatial?.point?.coordinates,estimate=SourceAccessEstimateSchema.safeParse(fields.sourceAccess).data;
  const related=(id:unknown)=>typeof id==='string'?byId.get(id):undefined;
  const parking=related(fields.parkingId),sector=related(fields.sectorId),rock=related(climb?.rockId),route=related(climb?.routeId);
  const sectorId=current.kind==='SECTOR'?record.id:climb?.sectorId;
  const access=sectorId?records.filter(({fields:entry})=>entry.kind==='APPROACH'&&entry.sectorId===sectorId||
    entry.kind==='PARKING'&&Array.isArray(entry.sectorIds)&&entry.sectorIds.includes(sectorId)):[];
  const link=(entry:ProposedRecord)=><Button key={entry.id} type="link" size="small" onClick={()=>setSelected(entry.id)}>{named(entry)}</Button>;
  const hint=climb?.locationHint,origin=locationHintOrigin(ancestors,hint);
  const facts=[
    ...(coordinates?[{label:t('Coordinates'),value:formatCoordinatePoint({longitude:coordinates[0],latitude:coordinates[1]})
      +(typeof spatial?.horizontalUncertaintyMetres==='number'?' · ±'+spatial.horizontalUncertaintyMetres+' m':'')}]:[]),
    ...(hint?[{label:[t('Source whereabouts'),origin?.name].filter(Boolean).join(' · '),value:hint.description}]:[]),
    ...(parking?[{label:t('Parking'),value:link(parking)}]:[]),
    ...(sector?[{label:t('Sector'),value:link(sector)}]:[]),
    ...(rock&&!ancestors.some(parent=>parent.id===rock.id)?[{label:t('Rock'),value:link(rock)}]:[]),
    ...(route&&!ancestors.some(parent=>parent.id===route.id)?[{label:t('Route'),value:link(route)}]:[]),
    ...(access.length?[{label:t('Sector access'),value:<Space wrap>{access.map(link)}</Space>}]:[]),
    ...(estimate&&(estimate.minutes!=null||estimate.metres!=null)?[{label:t('Source estimate'),
      value:[estimate.minutes!=null?estimate.minutes+' min':null,estimate.metres!=null?estimate.metres+' m':null].filter(Boolean).join(' · ')}]:[]),
  ];
  const details=<>{facts.length?<AccessSummary items={facts}/>:null}
    <RopedDetails item={current} related={records.map(item)} section="climbing"/>
    <ClimbingInformation kind={current.kind} characteristics={fields.characteristics} information={fields.information} section="details"/>
    <AscentHistory information={fields.information} firstAscent={textField(fields.roped,'firstAscent')}/>
  </>;
  return <Space direction="vertical" className="workspace-panel-content">
    {records.length>1?<Select aria-label={t('Proposed record')} value={record.id} onChange={setSelected}
      options={records.map(entry=>({value:entry.id,label:[kindLabel(text(entry.fields.kind)??''),named(entry)].join(' · ')}))}/>:null}
    <PlaceBreadcrumb ancestors={ancestors.map(parent=>({placeId:parent.id,name:parent.name}))} current={current.name} onSelect={setSelected}/>
    {record.referenceRevision!=null?<Typography.Text type="secondary">{t('Unchanged record referenced by this proposal')}</Typography.Text>:null}
    {current.kind==='PARKING'||current.kind==='APPROACH'?<AccessCard name={current.name} kind={current.kind==='PARKING'?'parking':'approach'} parkingName={parking&&named(parking)}>
      {text(fields.description)?<p>{text(fields.description)}</p>:null}{details}</AccessCard>:<>
      <ProblemDetails name={current.name} grade={grade} description={text(fields.description)} badges={<Typography.Text type="secondary">{kindLabel(current.kind)}</Typography.Text>}/>
      {details}</>}
    {climb?.omissions?.length?<Alert type="info" message={t('Verified source omissions')} description={<ul>
      {climb.omissions.map(omission=><li key={omission.element}><strong>{t(elements[omission.element])}</strong> · {omission.reason}</li>)}</ul>}/>:null}
    <SourceAssessmentStatus items={sourceAssessmentPending({...fields,id:record.id},ancestors.map(parent=>({...parent.details,id:parent.id})))} expanded/>
    {climb?.processing?.some(work=>!sourceAssessmentPending(climb).some(p=>p.element===work.element&&p.reason===work.reason))?<Alert type="warning" message={t('Processing incomplete')} description={<ul>
      {climb.processing.filter(work=>!sourceAssessmentPending(climb).some(p=>p.element===work.element&&p.reason===work.reason)).map(work=><li key={work.key}><strong>{t(work.status==='FAILED'?'Failed':'Pending')}</strong> · {work.reason}</li>)}</ul>}/>:null}
    <Button type="link" onClick={()=>downloadFile(proposedRecordsFile(proposal,records))}>{t('Download proposed records')}</Button>
  </Space>;
}
